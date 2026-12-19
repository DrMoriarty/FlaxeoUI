import fs from 'fs'
import path from 'path'
import multer from 'multer'
import type { Express, Request, Response } from 'express'
import type { AppContext, JsonObject } from '../types'
import {
  asBool,
  errorMessage,
  firstString,
  modelDirectory,
  modelPath,
  parseStepLine,
  removeDir,
  removeFile,
  resolveInputDirectory,
  resolveInputFile,
  resolveOutputFile,
  spawnLoggedProcess,
  waitForProcess
} from '../utils'
import { formatHumanizedError, humanizeCliError } from '../../shared/cliErrors'
import { inferFamily } from '../../shared/modelFamilies'
import { VIDEO_MOTION_REQUIRED_ERROR, videoMotionIssue } from '../../shared/videoPreflight'
import {
  advancePhase,
  detectPhaseFromLine,
  phaseLabel,
  type GenerationPhase
} from '../../shared/generationPhases'
import type { ParsedStep } from '../utils'
import { invalidateModelsCache } from '../modelsCache'
import type { ProgressPhase } from '../types'
import {
  addAdetailerArgs,
  addGenerationArgs,
  addHardwareArgs,
  addModelArgs,
  addOptionalArgs,
  addPromptModelExtras,
  assertLoraFilesPresent,
  ensureBinaryExecutable,
  getSdCliPath,
  pushArg
} from '../sd'
import {
  addDglArgs,
  addHiresArgs,
  expectedImageOutputs,
  isHiresModelUpscaler,
  resolveInpaintStrength,
  resolveVideoOutputFormat,
  videoOutputFilename
} from '../../shared/sdArgHelpers'
import { requestOwner, isDesktopOrAdmin } from '../members'
import { ensureFfmpegAvailable } from '../ffmpeg'
import { cachedHelp, getCapabilities } from '../capabilitiesCache'
import { checkArgValues } from '../../shared/sdOptionCatalog'
import { collectOutputFilenames } from '../../shared/outputFilenames'
import { runOnLoadedModel, stopLoadedModel } from '../loadedModel'
import {
  loadSharp,
  planCliImageOutput,
  publishCliImageOutputs,
  watchCliImageOutputs,
  type CliImageOutputPlan
} from '../outputCompress'

function pushNumericArgIfPresent(args: string[], flag: string, value: unknown): void {
  if (value === '' || value == null) return
  const n = Number(value)
  if (!Number.isFinite(n)) return
  args.push(flag, String(value))
}

interface UploadRequest extends Request {
  pmImagesDir?: string
  kontextRefDir?: string
  files?: Express.Multer.File[] | Record<string, Express.Multer.File[]>
  file?: Express.Multer.File
}

const UPLOAD_LIMITS = {
  fileSize: 50 * 1024 * 1024,
  files: 16,
  fields: 200,
  parts: 220,
  fieldNameSize: 100,
  fieldSize: 1024 * 1024
}

function uploadMiddleware(ctx: AppContext) {
  return multer({
    limits: UPLOAD_LIMITS,
    storage: multer.diskStorage({
      destination: (req: UploadRequest, file, cb) => {
        if (file.fieldname === 'kontextRefImage') {
          if (!req.kontextRefDir) {
            req.kontextRefDir = path.join(ctx.paths.tempDir, `kontext_${Date.now()}`)
            fs.mkdirSync(req.kontextRefDir, { recursive: true })
          }
          cb(null, req.kontextRefDir)
          return
        }

        if (
          file.fieldname === 'controlNetImage' ||
          file.fieldname === 'initImage' ||
          file.fieldname === 'ipAdapterImage'
        ) {
          cb(null, ctx.paths.tempDir)
          return
        }

        if (!req.pmImagesDir) {
          req.pmImagesDir = path.join(ctx.paths.tempDir, `pm_${Date.now()}`)
          fs.mkdirSync(req.pmImagesDir, { recursive: true })
        }
        cb(null, req.pmImagesDir)
      },
      filename: (_req, file, cb) =>
        cb(null, `${Date.now()}_${file.originalname || file.fieldname}.png`)
    })
  }).fields([
    { name: 'pmImages', maxCount: 4 },
    { name: 'kontextRefImage', maxCount: 8 },
    { name: 'controlNetImage', maxCount: 1 },
    { name: 'initImage', maxCount: 1 },
    { name: 'ipAdapterImage', maxCount: 1 }
  ])
}

function sendCliBusy(ctx: AppContext, res: Response): void {
  const owner = ctx.state.activeOwner
  const human = humanizeCliError(
    `GENERATION_BUSY: ${owner ? `${owner} is generating` : 'Another generation is already running'}`
  )
  res.status(409).json({
    message: formatHumanizedError(human),
    error: 'GENERATION_BUSY',
    owner: owner || undefined,
    title: human.title,
    detail: human.detail,
    hint: human.hint
  })
}

/** Returns false if a response was already sent (busy). */
export function ensureCliIdle(ctx: AppContext, res: Response): boolean {
  if (ctx.state.cliProcess || ctx.state.activeOwner) {
    sendCliBusy(ctx, res)
    return false
  }
  return true
}

/**
 * Populate the capability cache before argv is built — the arg builders are sync,
 * so they read it via hasFlagCached(). Failure is non-fatal: the builders fall back
 * to the legacy flag spellings.
 */
async function warmCapabilities(ctx: AppContext): Promise<void> {
  try {
    await getCapabilities(getSdCliPath(ctx))
  } catch {
    /* probe failures fall back to legacy spellings */
  }
}

type StageInfo = { current: number; total: number; label: string }

async function runCli(
  ctx: AppContext,
  args: string[],
  label: string,
  stage?: StageInfo,
  owner?: string,
  batchTotal = 1
): Promise<{ cancelled: boolean }> {
  if (ctx.state.cliProcess) {
    throw new Error('GENERATION_BUSY: Another generation is already running')
  }
  if (ctx.state.cliCancelRequested) return { cancelled: true }
  // Readable errors for values sd-cli would reject with a usage dump.
  const help = cachedHelp()
  if (help) checkArgValues(args, help)

  const activeBackend = ctx.getActiveBackendPath()
  const startedAt = Date.now()
  const logStart = ctx.state.serverLogs.length
  let phase: GenerationPhase = 'starting'
  ctx.state.progressBus.emit('start', {
    label,
    startedAt,
    phase,
    phaseLabel: phaseLabel(phase),
    stageCurrent: stage?.current,
    stageTotal: stage?.total,
    stageLabel: stage?.label,
    owner,
    batchIndex: 0,
    batchTotal
  })
  ctx.state.progress = {
    current: 0,
    total: 0,
    itPerSec: 0,
    label,
    startedAt,
    updatedAt: startedAt,
    phase: phase as ProgressPhase,
    phaseLabel: phaseLabel(phase),
    stageCurrent: stage?.current,
    stageTotal: stage?.total,
    stageLabel: stage?.label,
    owner,
    batchIndex: 0,
    batchTotal
  }

  const cliPath = getSdCliPath(ctx)
  ensureBinaryExecutable(cliPath)
  ctx.state.cliProcess = spawnLoggedProcess(ctx, cliPath, args, label, {
    cwd: activeBackend
  })

  // sd-cli answers a bad flag with its full usage block, which pushes the actual
  // error out of the 24-line tail below — so keep the first one we see.
  let firstErrorLine = ''

  // sd-cli restarts the step counter for every image of a batch; track which one
  // is running so the UI can show one progress bar per image, not all at once.
  let lastStep = -1
  let batchIndex = 0

  const onChunk = (data: Buffer): void => {
    const text = data.toString()
    const lines = text.split('\n')
    for (const line of lines) {
      if (
        !firstErrorLine &&
        /(unknown|unrecognized|invalid|unsupported)\s+(argument|option|flag)|^\s*error:|^\[E\]\s/i.test(
          line
        )
      ) {
        firstErrorLine = line.trim()
      }
      const nextPhase = advancePhase(phase, detectPhaseFromLine(line))
      if (nextPhase !== phase) {
        phase = nextPhase
        emitPhase(ctx, phase, label, startedAt, stage)
      }
      const parsed = parseStepLine(line)
      if (parsed) {
        // Steps imply sampling
        if (phase !== 'sampling' && phase !== 'decoding' && phase !== 'saving') {
          phase = 'sampling'
        }
        if (lastStep >= 0 && parsed.current < lastStep) batchIndex++
        lastStep = parsed.current
        updateProgress(ctx, parsed, label, startedAt, phase, stage, batchIndex, batchTotal)
      }
    }
  }
  ctx.state.cliProcess.stdout?.on('data', onChunk)
  ctx.state.cliProcess.stderr?.on('data', onChunk)

  try {
    return await waitForProcess(ctx.state.cliProcess, label, {
      // Only the cancel route / shutdown cleanup ever signal cliProcess; the
      // flag is what separates a user cancel from an unexpected crash.
      isCancelled: () => ctx.state.cliCancelRequested
    })
  } catch (error: unknown) {
    // Attach recent process output so humanizeCliError can detect OOM / missing files.
    // The spawn header ("====", "[label] Command: .../sd-cli", "[label] Args: ...",
    // "[label] Working directory: ...") and the close "[label] EXIT:" line are logged
    // on every run and merely name the sd-cli path — strip them so classification is
    // driven by actual error lines, not incidental words in the header.
    const isHeaderLine = (line: string): boolean =>
      /^=+$/.test(line) ||
      /^\[[\d:]+\]\s+\[[^\]]+\]\s+(?:Command|Args|Working directory|EXIT):/.test(line)
    const tail = ctx.state.serverLogs
      .slice(logStart)
      .join('')
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !isHeaderLine(line))
      .slice(-24)
      .join('\n')
    const base = errorMessage(error) || 'CLI failed'
    const parts = [base, firstErrorLine, tail].filter(Boolean)
    throw new Error(parts.join('\n'))
  } finally {
    ctx.state.cliProcess = null
    ctx.state.progress = null
    ctx.state.progressBus.emit('end', {})
  }
}

function emitPhase(
  ctx: AppContext,
  phase: GenerationPhase,
  label: string,
  startedAt: number,
  stage?: { current: number; total: number; label: string }
): void {
  const prev = ctx.state.progress
  const p = {
    current: prev?.current ?? 0,
    total: prev?.total ?? 0,
    itPerSec: prev?.itPerSec ?? 0,
    label,
    startedAt,
    updatedAt: Date.now(),
    phase: phase as ProgressPhase,
    phaseLabel: phaseLabel(phase),
    stageCurrent: stage?.current,
    stageTotal: stage?.total,
    stageLabel: stage?.label,
    owner: prev?.owner,
    batchIndex: prev?.batchIndex ?? 0,
    batchTotal: prev?.batchTotal ?? 1
  }
  ctx.state.progress = p
  ctx.state.progressBus.emit('progress', p)
}

function updateProgress(
  ctx: AppContext,
  parsed: ParsedStep,
  label: string,
  startedAt: number,
  phase: GenerationPhase = 'sampling',
  stage?: StageInfo,
  batchIndex = 0,
  batchTotal = 1
): void {
  const owner = ctx.state.progress?.owner
  const p = {
    current: parsed.current,
    total: parsed.total,
    itPerSec: parsed.itPerSec,
    label,
    startedAt,
    updatedAt: Date.now(),
    phase: phase as ProgressPhase,
    phaseLabel: phaseLabel(phase),
    stageCurrent: stage?.current,
    stageTotal: stage?.total,
    stageLabel: stage?.label,
    owner,
    batchIndex,
    batchTotal
  }
  ctx.state.progress = p
  ctx.state.progressBus.emit('progress', p)
}

/**
 * Mime type of a live preview buffer: sd-cli writes png for single-frame
 * previews and animated .webp for multi-frame (video) previews.
 */
function previewContentType(buffer: Buffer): string {
  return buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF'
    ? 'image/webp'
    : 'image/png'
}

function watchPreviewFile(ctx: AppContext, previewPath: string): () => void {
  let lastSize = 0
  let lastMtimeMs = 0
  const interval = setInterval(() => {
    try {
      if (!fs.existsSync(previewPath)) return
      const stat = fs.statSync(previewPath)
      const mtimeMs = stat.mtimeMs
      // Skip full read when file has not changed (size + mtime gate)
      if (stat.size === 0 || (stat.size === lastSize && mtimeMs === lastMtimeMs)) return
      lastSize = stat.size
      lastMtimeMs = mtimeMs
      const buffer = fs.readFileSync(previewPath)
      if (buffer.length > 0) {
        ctx.state.previewImageBuffer = buffer
        ctx.state.previewEtag = `"${stat.size}-${Math.floor(mtimeMs)}"`
      }
    } catch {
      // File locked by writer, skip this tick
    }
  }, 400)
  return () => {
    clearInterval(interval)
    ctx.state.previewImageBuffer = null
    ctx.state.previewTempFile = null
    ctx.state.previewEtag = null
  }
}

function fileFromUpload(req: UploadRequest, field: string): string | null {
  if (!req.files || Array.isArray(req.files)) return null
  const files = req.files?.[field]
  return files?.[0]?.path || null
}

function filesFromUpload(req: UploadRequest, field: string): string[] {
  if (!req.files || Array.isArray(req.files)) return []
  const files = req.files?.[field]
  if (!files?.length) return []
  return files.map((file) => file.path).filter(Boolean)
}

function removeTemporaryFiles(
  dirs: Array<string | null> = [],
  files: Array<string | null | undefined> = []
): void {
  dirs.forEach(removeDir)
  files.forEach((file) => removeFile(file || undefined))
}

/** After image CLI success: publish staged PNG→AVIF when configured, then respond. */
async function sendCliImageResult(
  ctx: AppContext,
  res: Response,
  result: { cancelled: boolean },
  plan: CliImageOutputPlan,
  failedMessage: string,
  batchCount = 1
): Promise<void> {
  if (result.cancelled) {
    if (plan.stageDir) {
      try {
        fs.rmSync(plan.stageDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
    res.json({ message: 'Cancelled' })
    return
  }

  const filenames = await publishCliImageOutputs(ctx, plan, batchCount)
  if (filenames.length > 0) {
    res.json({
      message: 'Complete',
      filenames,
      filename: filenames[0]
    })
    return
  }

  const human = humanizeCliError(failedMessage)
  res.status(500).json({
    message: formatHumanizedError(human),
    error: failedMessage,
    title: human.title,
    detail: human.detail,
    hint: human.hint
  })
}

export function sendCliFailure(
  res: Response,
  error: unknown,
  fallback = 'CLI operation failed'
): void {
  const raw = errorMessage(error) || fallback
  const human = humanizeCliError(raw)
  res.status(500).json({
    message: formatHumanizedError(human),
    error: raw,
    title: human.title,
    detail: human.detail,
    hint: human.hint
  })
}

function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === 'string' && !!item.trim())
  if (typeof value !== 'string') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && !!item.trim())
      : []
  } catch {
    return []
  }
}

function copyPhotoMakerGallery(
  ctx: AppContext,
  body: JsonObject,
  req: UploadRequest
): string | null {
  let pmImagesDir = req.pmImagesDir || null
  const localImages = parseJsonArray(body.photoMakerImages)
  const galleryImages = parseJsonArray(body.pmGalleryImages)
  const allImages = [
    ...localImages.map((file) => resolveInputFile(ctx, file)),
    ...galleryImages.map((file) => resolveOutputFile(ctx, file))
  ].filter(Boolean) as string[]

  for (const imgPath of allImages) {
    if (!pmImagesDir) {
      pmImagesDir = path.join(ctx.paths.tempDir, `pm_${Date.now()}`)
      fs.mkdirSync(pmImagesDir, { recursive: true })
    }
    fs.copyFileSync(imgPath, path.join(pmImagesDir, path.basename(imgPath)))
  }
  return pmImagesDir
}

/** Reference images (uploads first, then library paths), resolved to files on disk. */
function refImagesFor(ctx: AppContext, body: JsonObject, req: UploadRequest): string[] {
  return [
    ...filesFromUpload(req, 'kontextRefImage'),
    ...parseJsonArray(body.kontextRefPaths),
    ...parseJsonArray(body.refImages),
    firstString(body.kontextRefPath, body.kontextRefGallery)
  ]
    .filter(Boolean)
    .map((file) => resolveInputFile(ctx, file as string))
    .filter(Boolean) as string[]
}

/** Inpaint mask from a library path (workflows); the Create editor uploads to /api/inpaint. */
function maskFor(ctx: AppContext, body: JsonObject): string | undefined {
  return resolveInputFile(ctx, firstString(body.maskPath)) || undefined
}

function initImageFor(ctx: AppContext, body: JsonObject, req: UploadRequest): string | undefined {
  const initImage = fileFromUpload(req, 'initImage') || firstString(body.initImagePath)
  return (initImage && resolveInputFile(ctx, initImage)) || undefined
}

/** Save sd-server's images where sd-cli would have written them, then publish as usual. */
async function writeServerImages(
  ctx: AppContext,
  plan: CliImageOutputPlan,
  images: Buffer[]
): Promise<string[]> {
  const target = plan.cliOutputPath
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (target.includes('%03d'))
    images.forEach((image, i) =>
      fs.writeFileSync(target.replace('%03d', String(i).padStart(3, '0')), image)
    )
  else fs.writeFileSync(target, images[0])
  const filenames = await publishCliImageOutputs(ctx, plan, images.length)
  if (!filenames.length) throw new Error('Generation failed - no output file')
  return filenames
}

function buildImageArgs(
  ctx: AppContext,
  body: JsonObject,
  req: UploadRequest,
  outputPath: string
): { args: string[]; cleanupDirs: Array<string | null>; cleanupFiles: string[] } {
  const args: string[] = []
  const prompt = String(body.prompt || '')
  addModelArgs(ctx, args, body)
  addGenerationArgs(args, body, outputPath, { width: 1024, height: 1024, cfg: 7, multiple: 64 })
  addOptionalArgs(args, body)

  const batchCount = parseInt(String(body.batchCount || body.batch_count || 1), 10)
  if (batchCount > 1) args.push('-b', String(batchCount))
  addHardwareArgs(args, body, prompt)
  // A DGL script turns this into a -M dgl run instead of img_gen
  addDglArgs(args, body)
  assertLoraFilesPresent(ctx, body, prompt)
  addPromptModelExtras(ctx, args, body, prompt)

  // Multi-ref images for Kontext / Qwen Image Edit (`-r` can be repeated)
  const allRefPaths = refImagesFor(ctx, body, req)
  for (const refPath of allRefPaths) args.push('-r', refPath)

  // Multi-ref DiT edit (PR #1780): --ref-image-args "preset=…,key=value,…"
  // When the unified flag is present, do not also send deprecated --increase-ref-index /
  // --disable-auto-resize-ref-image (they are superseded by preset / ref_index_mode / resize keys).
  if (allRefPaths.length > 0) {
    const refArgs = firstString(body.refImageArgs, body.ref_image_args)
    if (refArgs) {
      const flagName = firstString(body.refImageCliFlag, body.ref_image_cli_flag)
      const flag =
        flagName === '--ref-image-mode' || flagName === 'ref-image-mode'
          ? '--ref-image-mode'
          : '--ref-image-args'
      args.push(flag, refArgs)
    } else {
      // Legacy binaries only: old standalone toggles
      if (asBool(body.increaseRefIndex)) args.push('--increase-ref-index')
      if (asBool(body.disableAutoResizeRefImage)) args.push('--disable-auto-resize-ref-image')
    }
  }

  const initImage = initImageFor(ctx, body, req)
  if (initImage) {
    args.push('-i', initImage)
    pushArg(args, '--strength', body.img2imgStrength ?? body.strength)
    const mask = maskFor(ctx, body)
    if (mask) args.push('--mask', mask)
  }

  // NOTE: no `--upscale-model` here — the upscaler belongs to the dedicated
  // `-M upscale` run (`runUpscaleJob`), not to generate/img2img invocations.
  const taesdModel = modelPath(ctx, 'taesd', firstString(body.taesdModel))
  if (taesdModel) args.push('--taesd', taesdModel)
  appendLivePreviewArgs(ctx, args, body)

  const pmImagesDir = copyPhotoMakerGallery(ctx, body, req)
  const photoMaker = modelPath(ctx, 'photomaker', firstString(body.photoMaker))
  if (photoMaker) {
    args.push('--photo-maker', photoMaker)
    if (pmImagesDir && fs.existsSync(pmImagesDir) && fs.readdirSync(pmImagesDir).length > 0)
      args.push('--pm-id-images-dir', pmImagesDir)
    pushArg(args, '--pm-style-strength', body.pmStyleStrength)
    const pmIdEmbedsPath = resolveInputFile(ctx, body.pmIdEmbedsPath)
    if (pmIdEmbedsPath) args.push('--pm-id-embed-path', pmIdEmbedsPath)
  }

  const controlNet = modelPath(ctx, 'controlnet', firstString(body.controlNet))
  if (controlNet) {
    args.push('--control-net', controlNet)
    const controlImage =
      fileFromUpload(req, 'controlNetImage') ||
      firstString(body.controlImagePath, body.controlNetImageGallery, body.controlImage)
    if (controlImage) {
      const resolved = resolveInputFile(ctx, controlImage)
      if (resolved) args.push('--control-image', resolved)
    }
    pushArg(args, '--control-strength', body.controlStrength)
    if (asBool(body.applyCanny)) args.push('--canny')
  }

  addImageConditioningArgs(ctx, args, body, fileFromUpload(req, 'ipAdapterImage'))

  // Post-generation ADetailer (YOLOv8) — only when enabled + detector present
  addAdetailerArgs(ctx, args, body, { requireEnabled: true })

  args.push('-v')
  return {
    args,
    cleanupDirs: [pmImagesDir, req.kontextRefDir || null],
    cleanupFiles: [
      ...filesFromUpload(req, 'kontextRefImage'),
      fileFromUpload(req, 'controlNetImage'),
      fileFromUpload(req, 'initImage'),
      fileFromUpload(req, 'ipAdapterImage')
    ].filter(Boolean) as string[]
  }
}

/**
 * Hires fix, IP-Adapter (SD1.5/SDXL style reference) and PuLID (FLUX identity).
 * Model files resolve inside their model folders; reference images inside output/temp.
 */
function addImageConditioningArgs(
  ctx: AppContext,
  args: string[],
  body: JsonObject,
  ipAdapterUpload: string | null
): void {
  if (asBool(body.hiresEnabled)) {
    const upscaler = firstString(body.hiresUpscaler)
    if (isHiresModelUpscaler(upscaler)) {
      // Model-backed upscaler: only accept a file that exists in models/hires_upscalers.
      // sd-cli wants its folder plus the bare name (no path, no extension) — docs/ltx2.md.
      const resolved = modelPath(ctx, 'hires_upscalers', upscaler)
      if (resolved) {
        args.push('--hires-upscalers-dir', path.dirname(resolved))
        addHiresArgs(args, {
          ...body,
          hiresUpscaler: path.basename(resolved, path.extname(resolved))
        })
      } else {
        addHiresArgs(args, { ...body, hiresUpscaler: '' })
      }
    } else {
      addHiresArgs(args, body)
    }
  }

  const ipAdapter = modelPath(ctx, 'ip_adapter', firstString(body.ipAdapterModel))
  const ipImage = ipAdapterUpload || resolveInputFile(ctx, firstString(body.ipAdapterImage))
  if (ipAdapter && ipImage) {
    args.push('--ip-adapter', ipAdapter, '--ip-adapter-image', ipImage)
    pushNumericArgIfPresent(args, '--ip-adapter-strength', body.ipAdapterStrength)
  }

  const pulidWeights = modelPath(ctx, 'pulid', firstString(body.pulidWeights))
  const pulidIdentity = modelPath(ctx, 'pulid', firstString(body.pulidIdEmbedding))
  if (pulidWeights && pulidIdentity) {
    args.push('--pulid-weights', pulidWeights, '--pulid-id-embedding', pulidIdentity)
    pushNumericArgIfPresent(args, '--pulid-id-weight', body.pulidIdWeight)
  }
}

/**
 * Shared --preview / --preview-path for generate-cli, inpaint and vid_gen.
 * `ext` picks the preview file format: image runs decode a single-frame .png,
 * multi-frame (video) previews support only .avi/.webm/animated .webp — .webp
 * is the one an <img> can render, and /api/preview-image sniffs its mime type.
 */
function appendLivePreviewArgs(
  ctx: AppContext,
  args: string[],
  body: JsonObject,
  ext = 'png'
): void {
  const method = firstString(body.livePreviewMethod, body.live_preview_method)
  if (!method) return
  const previewPath = path.join(ctx.paths.tempDir, `preview_${Date.now()}.${ext}`)
  args.push('--preview', method, '--preview-path', previewPath, '--preview-interval', '1')
  ctx.state.previewTempFile = previewPath
}

function buildInpaintArgs(
  ctx: AppContext,
  body: JsonObject,
  initImage: string,
  maskPath: string | null,
  outputPath: string
): string[] {
  const args: string[] = []
  const prompt = String(body.prompt || '')
  addModelArgs(ctx, args, body)
  // sd-cli: -i init, --mask editable region (white), --strength denoise amount
  args.push('-i', initImage)
  if (maskPath) args.push('--mask', maskPath)
  const strength = resolveInpaintStrength(body)
  args.push('--strength', String(strength))
  addGenerationArgs(args, body, outputPath, { width: 1024, height: 1024, cfg: 7, multiple: 64 })
  addOptionalArgs(args, body)
  addHardwareArgs(args, body, prompt)
  assertLoraFilesPresent(ctx, body, prompt)
  addPromptModelExtras(ctx, args, body, prompt)
  appendLivePreviewArgs(ctx, args, body)
  args.push('-v')
  return args
}

function buildVideoArgs(
  ctx: AppContext,
  body: JsonObject,
  req: UploadRequest,
  outputPath: string
): { args: string[]; tempFiles: Array<string | null> } {
  const args = ['-M', 'vid_gen']

  // Normalize diffusion name for addModelArgs (standard AnimateDiff uses -m)
  const loadMode = firstString(body.loadMode) || 'split'
  const diffusionName =
    firstString(body.diffusionModel, body.diffusion_model, body.standardModel) || ''
  const modelBody: JsonObject = {
    ...body,
    loadMode,
    diffusionModel: diffusionName,
    diffusion_model: diffusionName
  }
  addModelArgs(ctx, args, modelBody)

  const highNoiseName = firstString(body.highNoiseDiffusionModel, body.high_noise_diffusion_model)
  const highNoise = highNoiseName ? modelPath(ctx, 'diffusion', highNoiseName) : undefined
  const motionName = firstString(body.motionModule, body.motion_module, body.motionModuleModel)
  const motionPath = motionName ? modelPath(ctx, 'animatediff', motionName) : undefined

  // AnimateDiff: --motion-module under models/animatediff/
  if (motionPath) args.push('--motion-module', motionPath)

  const initImg =
    fileFromUpload(req, 'initImage') ||
    fileFromUpload(req, 'reference_image') ||
    resolveInputFile(ctx, firstString(body.initImagePath))
  if (initImg) {
    args.push('-i', initImg)
    // img2video / I2V denoise strength (AnimateDiff docs: ~0.75)
    const strength = body.strength ?? body.img2imgStrength ?? body.img2img_strength
    if (strength !== '' && strength != null) pushArg(args, '--strength', strength)
  }

  // FLF2V end frame
  const endImg =
    fileFromUpload(req, 'endImage') ||
    fileFromUpload(req, 'end_img') ||
    resolveInputFile(ctx, firstString(body.endImagePath, body.end_img, body.endImg))
  if (endImg) args.push('--end-img', endImg)

  // VACE control video: directory of frames in lexicographic order
  const controlVideo = resolveInputDirectory(
    ctx,
    firstString(body.controlVideo, body.control_video, body.controlVideoPath)
  )
  if (controlVideo) args.push('--control-video', controlVideo)

  // Reference images (-r) and MiniMax-H3 Ref2VA references (cannot mix with -i/--end-img)
  for (const ref of parseJsonArray(body.refImages)) {
    const resolved = resolveInputFile(ctx, ref)
    if (resolved) args.push('-r', resolved)
  }
  if (!initImg && !endImg) {
    const refVideos = parseJsonArray(body.refVideos)
      .map((dir) => resolveInputDirectory(ctx, dir))
      .filter(Boolean) as string[]
    const refVideoAudios = parseJsonArray(body.refVideoAudios)
      .map((file) => resolveInputFile(ctx, file))
      .filter(Boolean) as string[]
    refVideos.forEach((dir) => args.push('--ref-video', dir))
    // Audio pairs by index with --ref-video, so never send more than there are videos
    refVideoAudios.slice(0, refVideos.length).forEach((wav) => args.push('--ref-video-audio', wav))
    for (const wav of parseJsonArray(body.refAudios)) {
      const resolved = resolveInputFile(ctx, wav)
      if (resolved) args.push('--ref-audio', resolved)
    }
  }

  const genDefaults = motionPath
    ? { width: 512, height: 512, cfg: 8.0, multiple: 64 }
    : { width: 832, height: 480, cfg: 6.0, multiple: 16 }
  addGenerationArgs(args, body, outputPath, genDefaults)
  const defaultFrames = motionPath ? 16 : 33
  args.push('--video-frames', String(body.videoFrames || body.video_frames || defaultFrames))
  const defaultFps = motionPath ? 8 : 24
  const fps = parseInt(String(body.fps ?? defaultFps), 10)
  if (Number.isFinite(fps) && fps > 0) args.push('--fps', String(fps))

  // Flow-shift is Wan/DiT; do not force it for AnimateDiff
  if (!motionPath) {
    const fsVal = body.flowShift ?? body.flow_shift
    const camel = Number(body.flowShift)
    // addOptionalArgs() below already appends --flow-shift from body.flowShift,
    // so only push here when that call will not (legacy snake_case key or the
    // 3.0 default) — the UI-selected value must appear exactly once in argv.
    const camelCovered =
      body.flowShift !== '' &&
      body.flowShift != null &&
      body.flowShift !== false &&
      Number.isFinite(camel) &&
      camel !== 0
    if (!camelCovered) {
      if (fsVal !== '' && fsVal != null && Number(fsVal) !== 0) {
        args.push('--flow-shift', String(fsVal))
      } else {
        args.push('--flow-shift', '3.0')
      }
    }
  }

  if (!motionPath) {
    pushNumericArgIfPresent(args, '--vace-strength', body.vaceStrength ?? body.vace_strength)
    pushNumericArgIfPresent(args, '--moe-boundary', body.moeBoundary ?? body.moe_boundary)

    // High-noise suite (Wan2.2 MoE and similar)
    if (highNoise || body.highNoiseSteps != null || body.highNoiseCfg != null) {
      pushArg(args, '--high-noise-cfg-scale', body.highNoiseCfg ?? body.highNoiseCfgScale)
      pushArg(args, '--high-noise-steps', body.highNoiseSteps)
      pushArg(
        args,
        '--high-noise-sampling-method',
        body.highNoiseSampler ?? body.highNoiseSamplingMethod
      )
      pushArg(args, '--high-noise-guidance', body.highNoiseGuidance)
      pushArg(args, '--high-noise-eta', body.highNoiseEta)
      pushArg(args, '--high-noise-slg-scale', body.highNoiseSlgScale)
      pushArg(args, '--high-noise-skip-layers', body.highNoiseSkipLayers)
      pushArg(args, '--high-noise-skip-layer-start', body.highNoiseSkipLayerStart)
      pushArg(args, '--high-noise-skip-layer-end', body.highNoiseSkipLayerEnd)
      pushArg(args, '--high-noise-img-cfg-scale', body.highNoiseImgCfgScale)
    }
  }

  addOptionalArgs(args, body)
  addHardwareArgs(args, body, String(body.prompt || ''))
  assertLoraFilesPresent(ctx, body, String(body.prompt || ''))
  addPromptModelExtras(ctx, args, body, String(body.prompt || ''))
  // sd-cli multi-frame previews (vid_gen) support .avi/.webm/animated .webp;
  // .webp is the only one <img> renders, so the live preview shows motion.
  appendLivePreviewArgs(ctx, args, body, 'webp')
  args.push('-v')
  const tempFiles = [
    fileFromUpload(req, 'initImage'),
    fileFromUpload(req, 'reference_image'),
    fileFromUpload(req, 'endImage'),
    fileFromUpload(req, 'end_img')
  ]
  return { args, tempFiles }
}

export interface JobOptions {
  label: string
  stage?: StageInfo
  /** Keep PNG even when the store format is AVIF (workflow intermediates) */
  forcePng?: boolean
  /** Output file name prefix */
  prefix?: string
}

export interface JobResult {
  cancelled: boolean
  filenames: string[]
}

function uploadedPaths(req: UploadRequest): string[] {
  if (!req.files || Array.isArray(req.files)) return []
  return Object.values(req.files)
    .flat()
    .map((file) => file.path)
    .filter(Boolean)
}

function removeStage(plan: CliImageOutputPlan): void {
  if (!plan.stageDir) return
  try {
    fs.rmSync(plan.stageDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

/** Marks who owns the GPU for the whole call (one route, or every step of a workflow). */
export async function runAsOwner<T>(
  ctx: AppContext,
  owner: string,
  fn: () => Promise<T>
): Promise<T> {
  ctx.state.activeOwner = owner
  ctx.state.cliCancelRequested = false
  try {
    await warmCapabilities(ctx)
    return await fn()
  } finally {
    ctx.state.activeOwner = null
  }
}

function sendJobResult(res: Response, result: JobResult): void {
  if (result.cancelled) {
    res.json({ message: 'Cancelled' })
    return
  }
  res.json({ message: 'Complete', filenames: result.filenames, filename: result.filenames[0] })
}

function jobOwner(ctx: AppContext): string | undefined {
  return ctx.state.activeOwner ?? undefined
}

/** Text-to-image / img2img / ref edit via sd-cli. Throws on failure. */
export async function runImageJob(
  ctx: AppContext,
  body: JsonObject,
  req: UploadRequest | null,
  opts: JobOptions
): Promise<JobResult> {
  const batchCount = Math.max(
    1,
    Math.min(16, parseInt(String(body.batchCount || body.batch_count || 1), 10) || 1)
  )
  body.batchCount = batchCount
  // Batches and Qwen Image Layered both write an image sequence
  const outputs = expectedImageOutputs(body)
  const stamp = Date.now()
  const prefix = opts.prefix || 'gen'
  const pngFilename = outputs > 1 ? `${prefix}_${stamp}_%03d.png` : `${prefix}_${stamp}.png`
  const imagePlan = planCliImageOutput(
    ctx,
    pngFilename,
    opts.forcePng ? { format: 'png' } : undefined
  )
  const upload = req || ({} as UploadRequest)

  // "Keep the model loaded": same request, served by sd-server when it can take it
  try {
    const served = await runOnLoadedModel(
      ctx,
      body,
      {
        init: initImageFor(ctx, body, upload),
        mask: maskFor(ctx, body),
        refs: refImagesFor(ctx, body, upload)
      },
      (images) => writeServerImages(ctx, imagePlan, images),
      opts.label
    )
    if (served) {
      if (served.cancelled) removeStage(imagePlan)
      removeTemporaryFiles(
        [upload.pmImagesDir || null, upload.kontextRefDir || null],
        uploadedPaths(upload)
      )
      return served
    }
  } catch (error) {
    removeStage(imagePlan)
    removeTemporaryFiles(
      [upload.pmImagesDir || null, upload.kontextRefDir || null],
      uploadedPaths(upload)
    )
    throw error
  }
  stopLoadedModel(ctx, 'this run needs sd-cli')

  const { args, cleanupDirs, cleanupFiles } = buildImageArgs(
    ctx,
    body,
    upload,
    imagePlan.cliOutputPath
  )
  if (outputs > 1 && !args.includes('--output-begin-idx')) {
    args.push('--output-begin-idx', '0')
  }

  ctx.state.previewImageBuffer = null
  const stopWatching = ctx.state.previewTempFile
    ? watchPreviewFile(ctx, ctx.state.previewTempFile)
    : null

  // Batch runs write one image at a time — surface each finished image to the
  // feed while the rest of the batch is still sampling.
  const incrementalNames: string[] = []
  const stopBatchWatch =
    outputs > 1
      ? watchCliImageOutputs(ctx, imagePlan, (names) => {
          incrementalNames.push(...names)
          ctx.state.progressBus.emit('image', { filenames: names })
        })
      : null

  try {
    const result = await runCli(ctx, args, opts.label, opts.stage, jobOwner(ctx), outputs)
    if (stopBatchWatch) await stopBatchWatch()
    if (result.cancelled) {
      removeStage(imagePlan)
      return { cancelled: true, filenames: [] }
    }
    const published = await publishCliImageOutputs(ctx, imagePlan, outputs)
    // PNG mode leaves files in outputDir, so the final publish re-lists what the
    // batch watcher already reported — merge order-preserving and idempotent.
    const filenames = [...new Set([...incrementalNames, ...published])]
    if (!filenames.length) throw new Error('Generation failed - no output file')
    return { cancelled: false, filenames }
  } catch (error) {
    if (stopBatchWatch) await stopBatchWatch()
    removeStage(imagePlan)
    throw error
  } finally {
    const previewFile = ctx.state.previewTempFile
    if (stopWatching) stopWatching()
    if (previewFile) {
      removeFile(previewFile)
      ctx.state.previewTempFile = null
    }
    ctx.state.previewImageBuffer = null
    removeTemporaryFiles(cleanupDirs, cleanupFiles)
  }
}

export async function runVideoJob(
  ctx: AppContext,
  body: JsonObject,
  req: UploadRequest | null,
  opts: JobOptions
): Promise<JobResult> {
  // Preflight before any GPU work: Create's video mode only runs native video
  // models or an SD 1.5 checkpoint with an AnimateDiff motion module — sd.cpp
  // rejects everything else minutes into weight loading ("requires a video or
  // dedicated DGL workflow"). When the checkpoint's family is resolvable and
  // image-only and no motion module resolves on disk, reject here instead of
  // burning the load; an unresolvable name keeps today's runtime classifier.
  const diffusionName =
    firstString(body.diffusionModel, body.diffusion_model, body.standardModel) || ''
  const motionName = firstString(body.motionModule, body.motion_module, body.motionModuleModel)
  const motionPath = motionName ? modelPath(ctx, 'animatediff', motionName) : undefined
  const motionIssue = videoMotionIssue(inferFamily(diffusionName), !!motionPath)
  if (motionIssue) throw new Error(`${VIDEO_MOTION_REQUIRED_ERROR}: ${motionIssue}`)

  // Preflight before any GPU work: sd-cli muxes mp4 through FFmpeg, so a
  // missing FFmpeg would otherwise surface only at save time (~minutes later).
  // avi/webm/webp are written natively and need no FFmpeg.
  const format = resolveVideoOutputFormat(body)
  if (format === 'mp4') await ensureFfmpegAvailable()
  const filename = videoOutputFilename(opts.prefix || 'video', Date.now(), format)
  const outputPath = path.join(ctx.paths.outputDir, filename)
  const { args, tempFiles } = buildVideoArgs(ctx, body, req || ({} as UploadRequest), outputPath)
  stopLoadedModel(ctx, 'video runs through sd-cli')

  ctx.state.previewImageBuffer = null
  const stopWatching = ctx.state.previewTempFile
    ? watchPreviewFile(ctx, ctx.state.previewTempFile)
    : null

  try {
    const result = await runCli(ctx, args, opts.label, opts.stage, jobOwner(ctx))
    if (result.cancelled) return { cancelled: true, filenames: [] }
    // sd-cli may append its own container extension (e.g. an -o path whose
    // extension it does not write); collectOutputFilenames tolerates that.
    const filenames = collectOutputFilenames(outputPath, 1)
    if (!filenames.length) throw new Error('Video generation failed - no output file')
    return { cancelled: false, filenames }
  } finally {
    const previewFile = ctx.state.previewTempFile
    if (stopWatching) stopWatching()
    if (previewFile) {
      removeFile(previewFile)
      ctx.state.previewTempFile = null
    }
    ctx.state.previewImageBuffer = null
    removeTemporaryFiles([], tempFiles)
  }
}

export async function runUpscaleJob(
  ctx: AppContext,
  body: JsonObject,
  sourcePath: string,
  opts: JobOptions
): Promise<JobResult> {
  const upscaleModel = modelPath(ctx, 'upscale', firstString(body.upscaleModel, body.upscale_model))
  if (!upscaleModel) {
    throw new Error('UPSCALE_MODEL_REQUIRED: Place an ESRGAN or MoSR model in models/upscale.')
  }
  // CLI upscale writes an image file; always stage as PNG then honor store format.
  const imagePlan = planCliImageOutput(
    ctx,
    `${opts.prefix || 'upscale'}_${Date.now()}.png`,
    opts.forcePng ? { format: 'png' } : undefined
  )
  const args: string[] = ['-M', 'upscale', '-i', sourcePath, '-o', imagePlan.cliOutputPath]
  args.push('--upscale-model', upscaleModel)

  const repeats = parseInt(String(body.upscaleRepeats ?? body.upscale_repeats ?? 1), 10)
  if (Number.isFinite(repeats) && repeats > 1) args.push('--upscale-repeats', String(repeats))

  const tileSize = parseInt(String(body.upscaleTileSize ?? body.upscale_tile_size ?? 0), 10)
  if (Number.isFinite(tileSize) && tileSize > 0) args.push('--upscale-tile-size', String(tileSize))

  addHardwareArgs(args, body)
  args.push('-v')

  try {
    const logStart = ctx.state.serverLogs.length
    const result = await runCli(ctx, args, opts.label, opts.stage, jobOwner(ctx))
    if (result.cancelled) {
      removeStage(imagePlan)
      return { cancelled: true, filenames: [] }
    }
    const failedLine = findUpscaleLoadFailureLine(ctx, upscaleModel, logStart)
    if (failedLine) throw new Error(`${UPSCALE_NO_OP_MESSAGE} (${failedLine})`)
    await assertUpscaleChangedImage(imagePlan.cliOutputPath, sourcePath)
    const filenames = await publishCliImageOutputs(ctx, imagePlan)
    if (!filenames.length) throw new Error('Upscale failed - no output file')
    return { cancelled: false, filenames }
  } catch (error) {
    removeStage(imagePlan)
    // A no-op upscale leaves the input image copied to the output — drop it so
    // the gallery never shows the "result" the error just complained about.
    try {
      if (fs.existsSync(imagePlan.cliOutputPath)) fs.unlinkSync(imagePlan.cliOutputPath)
    } catch {
      /* ignore */
    }
    throw error
  }
}

const UPSCALE_NO_OP_MESSAGE =
  'UPSCALE_MODEL_FAILED: Upscale model failed to load — the output is identical to the input. ' +
  'The model may use an unsupported architecture (sd.cpp supports ESRGAN-format models).'

/**
 * sd-cli exits 0 and still copies the input to the output when --upscale-model
 * cannot load — the only trace is a warning on stdout/stderr. Scan the run's
 * log slice for a load-failure line that mentions the upscale model file.
 */
function findUpscaleLoadFailureLine(
  ctx: AppContext,
  upscaleModel: string,
  logStart: number
): string {
  const name = path.basename(upscaleModel)
  const stem = name.replace(/\.[^.]+$/, '')
  const text = ctx.state.serverLogs.slice(logStart).join('').replace(/\r/g, '')
  for (const line of text.split('\n')) {
    if (
      /unable to load|could not load|failed to load|unsupported|invalid arch/i.test(line) &&
      (line.includes(name) || line.includes(stem) || /upscale/i.test(line))
    ) {
      return line.trim()
    }
  }
  return ''
}

/**
 * Backstop when the warning text is not recognized: a real upscale always
 * changes the pixel dimensions. Equal width AND height means the model never
 * ran. Image read failures (sharp unavailable / exotic codec) are not fatal.
 */
async function assertUpscaleChangedImage(outputPath: string, sourcePath: string): Promise<void> {
  const sharp = loadSharp()
  if (!sharp) return
  try {
    const [outputMeta, sourceMeta] = await Promise.all([
      sharp(outputPath).metadata(),
      sharp(sourcePath).metadata()
    ])
    if (
      outputMeta.width &&
      outputMeta.height &&
      outputMeta.width === sourceMeta.width &&
      outputMeta.height === sourceMeta.height
    ) {
      throw new Error(UPSCALE_NO_OP_MESSAGE)
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('UPSCALE_MODEL_FAILED')) throw error
    // Otherwise: image inspection failed — rely on the log sniff alone.
  }
}

function adetailerRequestError(
  ctx: AppContext,
  body: JsonObject
): { message: string; error: string } | null {
  if (!firstString(body.diffusionModel, body.diffusion_model)) {
    return {
      message: 'No model selected. Select a diffusion model for the ADetailer inpaint pass.',
      error: 'MODEL_REQUIRED'
    }
  }
  if (!modelPath(ctx, 'adetailer', firstString(body.adetailerModel, body.ad_model, body.adModel))) {
    return {
      message:
        'ADetailer detector required. Place a converted YOLOv8 .safetensors in models/adetailer.',
      error: 'ADETAILER_MODEL_REQUIRED'
    }
  }
  return null
}

/**
 * Standalone ADetailer repair on an existing image (-M adetailer).
 * Requires diffusion weights + YOLO detector under models/adetailer.
 */
export async function runAdetailerJob(
  ctx: AppContext,
  body: JsonObject,
  sourcePath: string,
  opts: JobOptions
): Promise<JobResult> {
  const invalid = adetailerRequestError(ctx, body)
  if (invalid) throw new Error(`${invalid.error}: ${invalid.message}`)
  const adName = firstString(body.adetailerModel, body.ad_model, body.adModel)

  const imagePlan = planCliImageOutput(
    ctx,
    `${opts.prefix || 'adetailer'}_${Date.now()}.png`,
    opts.forcePng ? { format: 'png' } : undefined
  )
  const args: string[] = ['-M', 'adetailer']
  addModelArgs(ctx, args, body)
  args.push('-i', sourcePath)

  const prompt = String(body.prompt || body.adetailerPrompt || '')
  // Prefer ad prompts when provided; generation args still need -p
  const genBody: JsonObject = {
    ...body,
    prompt: prompt || 'detailed',
    negative_prompt: body.negative_prompt ?? body.adetailerNegativePrompt ?? '',
    // Standalone mode: strength is the detail denoise when not overridden in extra-ad-args
    strength: body.strength ?? body.adetailerDenoisingStrength ?? body.img2imgStrength ?? 0.4
  }
  addGenerationArgs(args, genBody, imagePlan.cliOutputPath, {
    width: 1024,
    height: 1024,
    cfg: 7,
    multiple: 64
  })
  // Detail denoise: adetailer mode inherits --strength (docs)
  pushArg(args, '--strength', genBody.strength)

  addOptionalArgs(args, body)
  addHardwareArgs(args, body, prompt)
  assertLoraFilesPresent(ctx, body, prompt)
  addPromptModelExtras(ctx, args, body, prompt)
  addAdetailerArgs(
    ctx,
    args,
    { ...body, adetailerEnabled: true, adetailerModel: adName },
    { requireEnabled: false }
  )
  args.push('-v')
  stopLoadedModel(ctx, 'face fix runs through sd-cli')

  try {
    const result = await runCli(ctx, args, opts.label, opts.stage, jobOwner(ctx))
    if (result.cancelled) {
      removeStage(imagePlan)
      return { cancelled: true, filenames: [] }
    }
    const filenames = await publishCliImageOutputs(ctx, imagePlan)
    if (!filenames.length) throw new Error('ADetailer failed - no output file')
    return { cancelled: false, filenames }
  } catch (error) {
    removeStage(imagePlan)
    throw error
  }
}

export function registerGenerationRoutes(app: Express, ctx: AppContext): void {
  app.post('/api/generate-cli', uploadMiddleware(ctx), async (req: UploadRequest, res) => {
    if (!ensureCliIdle(ctx, res)) {
      removeTemporaryFiles([req.pmImagesDir || null, req.kontextRefDir || null], uploadedPaths(req))
      return
    }
    const body = req.body || {}
    if (!firstString(body.diffusionModel, body.diffusion_model)) {
      return res.status(400).json({
        message:
          'No model selected. Please select a model in the sidebar (Model Configuration section).',
        error: 'MODEL_REQUIRED'
      })
    }
    await runAsOwner(ctx, requestOwner(ctx, res), async () => {
      try {
        const result = await runImageJob(ctx, body, req, { label: 'CLI-GEN' })
        sendJobResult(res, result)
      } catch (error: unknown) {
        sendCliFailure(res, error, 'CLI generation failed')
      }
    })
  })

  app.post('/api/cancel-cli', (_req, res) => {
    ctx.state.cliCancelRequested = true
    if (ctx.state.cliProcess) {
      ctx.state.cliProcess.kill('SIGTERM')
      ctx.state.previewImageBuffer = null
      if (ctx.state.previewTempFile) {
        removeFile(ctx.state.previewTempFile)
        ctx.state.previewTempFile = null
      }
      if (ctx.state.convertOutputPath) {
        removeFile(ctx.state.convertOutputPath)
        ctx.state.convertOutputPath = null
      }
      res.json({ message: 'Cancelled' })
    } else {
      res.json({ message: 'No CLI process running' })
    }
  })

  app.get('/api/preview-image', (req, res) => {
    if (!ctx.state.previewImageBuffer) {
      const fallback = ctx.state.previewTempFile
      if (fallback && fs.existsSync(fallback)) {
        try {
          const stat = fs.statSync(fallback)
          const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`
          if (req.headers['if-none-match'] === etag) {
            return res.status(304).end()
          }
          res.set({
            'Content-Type': path.extname(fallback) === '.webp' ? 'image/webp' : 'image/png',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            Pragma: 'no-cache',
            Expires: '0',
            ETag: etag
          })
          return res.sendFile(fallback)
        } catch {
          return res.status(404).json({ message: 'No preview available' })
        }
      }
      return res.status(404).json({ message: 'No preview available' })
    }

    const etag = ctx.state.previewEtag || `"${ctx.state.previewImageBuffer.length}"`
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end()
    }

    res.set({
      // Video previews are animated .webp files (sd-cli multi-frame preview
      // formats); everything else sd-cli writes is a single-frame png.
      'Content-Type': previewContentType(ctx.state.previewImageBuffer),
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
      ETag: etag
    })
    res.send(ctx.state.previewImageBuffer)
  })

  const inpaintUpload = multer({
    limits: UPLOAD_LIMITS,
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, ctx.paths.tempDir),
      filename: (_req, file, cb) => cb(null, `${file.fieldname}_${Date.now()}.png`)
    })
  })
  app.post(
    '/api/inpaint',
    inpaintUpload.fields([
      { name: 'initImage', maxCount: 1 },
      { name: 'mask', maxCount: 1 }
    ]),
    async (req: UploadRequest, res) => {
      if (!ensureCliIdle(ctx, res)) return
      ctx.state.cliCancelRequested = false
      await warmCapabilities(ctx)

      const body = req.body || {}
      const initImg =
        fileFromUpload(req, 'initImage') || resolveInputFile(ctx, firstString(body.initImagePath))
      if (!initImg) return res.status(400).json({ message: 'Init image required' })

      const imagePlan = planCliImageOutput(ctx, `inpaint_${Date.now()}.png`)
      const maskPath = fileFromUpload(req, 'mask')
      ctx.state.previewImageBuffer = null
      const args = buildInpaintArgs(ctx, body, initImg, maskPath, imagePlan.cliOutputPath)
      const tempFiles = [fileFromUpload(req, 'initImage'), maskPath]

      let stopWatching: (() => void) | null = null
      if (ctx.state.previewTempFile) {
        stopWatching = watchPreviewFile(ctx, ctx.state.previewTempFile)
      }

      ctx.state.activeOwner = requestOwner(ctx, res)
      try {
        const served = await runOnLoadedModel(
          ctx,
          { ...body, strength: resolveInpaintStrength(body) },
          { init: initImg, mask: maskPath || undefined, refs: [] },
          (images) => writeServerImages(ctx, imagePlan, images.slice(0, 1)),
          'INPAINT'
        )
        if (served) return sendJobResult(res, served)
        stopLoadedModel(ctx, 'this run needs sd-cli')
        const result = await runCli(ctx, args, 'INPAINT', undefined, ctx.state.activeOwner)
        await sendCliImageResult(ctx, res, result, imagePlan, 'Inpainting failed - no output file')
      } catch (error: unknown) {
        if (imagePlan.stageDir) {
          try {
            fs.rmSync(imagePlan.stageDir, { recursive: true, force: true })
          } catch {
            /* ignore */
          }
        }
        sendCliFailure(res, error, 'Inpainting failed')
      } finally {
        ctx.state.activeOwner = null
        const previewFile = ctx.state.previewTempFile
        if (stopWatching) stopWatching()
        if (previewFile) {
          removeFile(previewFile)
          ctx.state.previewTempFile = null
        }
        ctx.state.previewImageBuffer = null
        removeTemporaryFiles([], tempFiles)
      }
    }
  )

  const videoUpload = multer({
    limits: UPLOAD_LIMITS,
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, ctx.paths.tempDir),
      filename: (_req, _file, cb) => cb(null, `video_init_${Date.now()}.png`)
    })
  })
  app.post(
    '/api/generate-video',
    videoUpload.fields([
      { name: 'initImage', maxCount: 1 },
      { name: 'reference_image', maxCount: 1 },
      { name: 'endImage', maxCount: 1 },
      { name: 'end_img', maxCount: 1 }
    ]),
    async (req: UploadRequest, res) => {
      if (!ensureCliIdle(ctx, res)) {
        removeTemporaryFiles([], uploadedPaths(req))
        return
      }
      const body = req.body || {}
      await runAsOwner(ctx, requestOwner(ctx, res), async () => {
        try {
          const result = await runVideoJob(ctx, body, req, { label: 'VIDEO' })
          sendJobResult(res, result)
        } catch (error: unknown) {
          sendCliFailure(res, error, 'Video generation failed')
        }
      })
    }
  )

  app.post('/api/upscale', async (req, res) => {
    if (!ensureCliIdle(ctx, res)) return
    const body = (req.body || {}) as JsonObject
    const sourcePath = resolveOutputFile(ctx, firstString(body.filename, body.source, body.image))
    if (!sourcePath) return res.status(400).json({ message: 'Source image not found' })
    if (!modelPath(ctx, 'upscale', firstString(body.upscaleModel, body.upscale_model)))
      return res.status(400).json({
        message: 'Upscale model required. Place an ESRGAN model in models/upscale.',
        error: 'UPSCALE_MODEL_REQUIRED'
      })
    await runAsOwner(ctx, requestOwner(ctx, res), async () => {
      try {
        sendJobResult(res, await runUpscaleJob(ctx, body, sourcePath, { label: 'UPSCALE' }))
      } catch (error: unknown) {
        sendCliFailure(res, error, 'Upscale failed')
      }
    })
  })

  app.post('/api/adetailer', async (req, res) => {
    if (!ensureCliIdle(ctx, res)) return
    const body = (req.body || {}) as JsonObject
    const sourcePath = resolveOutputFile(ctx, firstString(body.filename, body.source, body.image))
    if (!sourcePath) return res.status(400).json({ message: 'Source image not found' })
    const invalid = adetailerRequestError(ctx, body)
    if (invalid) return res.status(400).json(invalid)
    await runAsOwner(ctx, requestOwner(ctx, res), async () => {
      try {
        sendJobResult(res, await runAdetailerJob(ctx, body, sourcePath, { label: 'ADETAILER' }))
      } catch (error: unknown) {
        sendCliFailure(res, error, 'ADetailer failed')
      }
    })
  })

  app.post('/api/convert', async (req, res) => {
    if (!isDesktopOrAdmin(res)) return res.status(403).json({ error: 'Desktop only' })
    if (!ensureCliIdle(ctx, res)) return
    ctx.state.cliCancelRequested = false

    const { sourceType, sourceModel, outputFormat, outputName, deleteSource } = req.body || {}
    const shouldDeleteSource = deleteSource === true
    if (!sourceType || !sourceModel || !outputFormat || !outputName)
      return res.status(400).json({ success: false, error: 'Missing required parameters' })
    const allowedSourceTypes = new Set([
      'diffusion',
      'uncond_diffusion',
      'vae',
      'llm',
      't5xxl',
      'clip',
      'clip_vision'
    ])
    if (!allowedSourceTypes.has(String(sourceType)))
      return res.status(400).json({ success: false, error: 'Unsupported source model category' })

    const safeSourceModel = path.basename(String(sourceModel))
    const safeOutputName = path.basename(String(outputName))
    if (safeSourceModel !== String(sourceModel) || safeOutputName !== String(outputName))
      return res.status(400).json({ success: false, error: 'Invalid model filename' })

    const sourceDirectory = modelDirectory(ctx, String(sourceType))
    const sourcePath = modelPath(ctx, String(sourceType), safeSourceModel)
    const outputPath = path.join(sourceDirectory, safeOutputName)
    if (!sourcePath)
      return res.status(400).json({ success: false, error: 'Source model not found' })
    if (fs.existsSync(outputPath))
      return res.status(400).json({ success: false, error: 'Output file already exists' })
    const args = ['-M', 'convert', '-m', sourcePath, '-o', outputPath, '--type', outputFormat, '-v']
    try {
      ctx.state.convertOutputPath = outputPath
      await runCli(ctx, args, 'CONVERT')
      // New GGUF on disk — drop model list cache
      invalidateModelsCache()
      const success = fs.existsSync(outputPath)
      if (success && shouldDeleteSource) {
        // Guard: only ever delete quantizable weights — never gguf/bin/ckpt sources
        if (sourcePath.toLowerCase().endsWith('.safetensors')) {
          try {
            fs.unlinkSync(sourcePath)
          } catch (unlinkError: unknown) {
            // Cleanup is non-fatal: a successful conversion must never be reported as failed
            return res.json({
              success: true,
              outputPath: outputName,
              sourceDeleteError: `Conversion succeeded, but the original file could not be deleted: ${errorMessage(unlinkError)}`
            })
          }
        }
      }
      res.json({ success, outputPath: outputName })
    } catch (error: unknown) {
      const raw = errorMessage(error)
      const human = humanizeCliError(raw)
      res.status(500).json({
        success: false,
        error: formatHumanizedError(human),
        message: formatHumanizedError(human),
        title: human.title,
        detail: human.detail,
        hint: human.hint
      })
    } finally {
      ctx.state.convertOutputPath = null
    }
  })
}
