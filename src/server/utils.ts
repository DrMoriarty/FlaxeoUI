import fs from 'fs'
import http from 'http'
import https from 'https'
import net from 'net'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { IncomingMessage } from 'http'
import type { AppContext } from './types'
import { isModelDirectoryKey } from '../shared/storage'
import { resolveStoredPath } from '../shared/pathSecurity'
import {
  buildPidNormalizedSafetensorsHeader,
  parseSafetensorsHeader,
  safetensorsHeaderLength,
  NET_PREFIX
} from '../shared/pidTensorNames'

export { resolveStoredPath } from '../shared/pathSecurity'

export function asBool(value: unknown): boolean {
  return value === true || value === 'true' || value === '1' || value === 1
}

export function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Hard cap so long gen sessions don't grow unbounded memory / status payloads. */
const MAX_SERVER_LOG_ENTRIES = 2500

export function appendLog(ctx: AppContext, msg: string): void {
  ctx.state.serverLogs.push(msg)
  if (ctx.state.serverLogs.length > MAX_SERVER_LOG_ENTRIES) {
    ctx.state.serverLogs.splice(0, ctx.state.serverLogs.length - MAX_SERVER_LOG_ENTRIES)
  }
  ctx.state.logBus.emit('log', msg)
}

export { listFiles } from '../shared/listFiles'

export function modelDirectory(ctx: AppContext, subdir: string): string {
  return isModelDirectoryKey(subdir)
    ? ctx.paths.modelDirs[subdir]
    : path.join(ctx.paths.modelsDir, subdir)
}

export function modelPath(ctx: AppContext, subdir: string, file?: string): string | undefined {
  if (!file || path.isAbsolute(file)) return undefined
  return (
    resolveStoredPath(
      file,
      modelDirectory(ctx, subdir),
      [modelDirectory(ctx, subdir)],
      'file',
      'model'
    ) || undefined
  )
}

export function roundTo(value: unknown, fallback: number, multiple: number): number {
  const parsed = Number(value)
  return Math.round((Number.isFinite(parsed) ? parsed : fallback) / multiple) * multiple
}

export function safeOutputPath(ctx: AppContext, filename: string): string | null {
  return resolveStoredPath(filename, ctx.paths.outputDir, [ctx.paths.outputDir])
}

export function resolveInputFile(ctx: AppContext, value: unknown): string | null {
  return resolveStoredPath(value, ctx.paths.outputDir, [
    ctx.paths.outputDir,
    ctx.paths.tempDir,
    ...Object.values(ctx.paths.modelDirs)
  ])
}

export function resolveOutputFile(ctx: AppContext, value: unknown): string | null {
  return resolveStoredPath(value, ctx.paths.outputDir, [ctx.paths.outputDir])
}

export function resolveInputDirectory(ctx: AppContext, value: unknown): string | null {
  return resolveStoredPath(
    value,
    ctx.paths.outputDir,
    [ctx.paths.outputDir, ctx.paths.tempDir, ...Object.values(ctx.paths.modelDirs)],
    'directory'
  )
}

export function getLocalIP(): string {
  const nets = os.networkInterfaces()
  for (const name of Object.keys(nets)) {
    for (const netInfo of nets[name] || []) {
      if (netInfo.family === 'IPv4' && !netInfo.internal) return netInfo.address
    }
  }
  return 'localhost'
}

export function findAvailablePort(startPort: number, host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(startPort, host, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : startPort
      server.close(() => resolve(port))
    })
    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') resolve(findAvailablePort(startPort + 1, host))
      else reject(error)
    })
  })
}

export function fetchJson<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'FlaxeoUI' } }, (response) => {
        if (
          (response.statusCode === 301 || response.statusCode === 302) &&
          response.headers.location
        ) {
          fetchJson<T>(response.headers.location).then(resolve).catch(reject)
          return
        }

        let data = ''
        response.on('data', (chunk) => (data += chunk))
        response.on('end', () => {
          try {
            resolve(JSON.parse(data))
          } catch (error) {
            reject(error)
          }
        })
      })
      .on('error', reject)
  })
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_DOWNLOAD_REDIRECTS = 8

/**
 * Download a remote file to disk. Follows HTTP(S) redirects (HF CDN uses 302/307
 * to cas-bridge / LFS hosts). Supports large multi-hundred-MB model weights.
 */
export function downloadFile(
  url: string,
  destPath: string,
  options: {
    onProgress?: (receivedBytes: number, totalBytes: number | null) => void
    registerCancel?: (cancel: () => void) => void
    /** Hugging Face access token for gated repos — sent to huggingface.co only, never to CDNs */
    huggingFaceToken?: string
    /** Civitai API key for models that need a login — sent to civitai.com only */
    civitaiToken?: string
  } = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false
    let file: fs.WriteStream | null = null
    let activeRequest: http.ClientRequest | null = null
    let activeResponse: IncomingMessage | null = null

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      try {
        activeResponse?.destroy()
      } catch {
        /* ignore */
      }
      file?.destroy()
      fs.unlink(destPath, () => undefined)
      reject(error)
    }

    options.registerCancel?.(() => {
      try {
        activeRequest?.destroy(new Error('Download cancelled'))
      } catch {
        /* ignore */
      }
      fail(new Error('Download cancelled'))
    })

    const doDownload = (downloadUrl: string, redirectDepth: number): void => {
      if (redirectDepth > MAX_DOWNLOAD_REDIRECTS) {
        fail(new Error(`Download failed: too many redirects (>${MAX_DOWNLOAD_REDIRECTS})`))
        return
      }

      let parsed: URL
      try {
        parsed = new URL(downloadUrl)
      } catch {
        fail(new Error(`Download failed: invalid URL`))
        return
      }

      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        fail(new Error(`Download failed: only http(s) supported`))
        return
      }

      const transport = parsed.protocol === 'http:' ? http : https
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: '*/*'
      }
      if (
        options.huggingFaceToken &&
        parsed.protocol === 'https:' &&
        parsed.hostname === 'huggingface.co'
      ) {
        headers.Authorization = `Bearer ${options.huggingFaceToken}`
      }
      if (
        options.civitaiToken &&
        parsed.protocol === 'https:' &&
        (parsed.hostname === 'civitai.com' || parsed.hostname.endsWith('.civitai.com'))
      ) {
        headers.Authorization = `Bearer ${options.civitaiToken}`
      }
      activeRequest = transport
        .get(parsed, { headers }, (response) => {
          activeResponse = response
          const code = response.statusCode || 0

          if (REDIRECT_STATUSES.has(code) && response.headers.location) {
            response.resume()
            let nextUrl: string
            try {
              nextUrl = new URL(response.headers.location, parsed).toString()
            } catch {
              fail(new Error(`Download failed: bad redirect location`))
              return
            }
            doDownload(nextUrl, redirectDepth + 1)
            return
          }

          if (code !== 200) {
            response.resume()
            const gated = (code === 401 || code === 403) && parsed.hostname === 'huggingface.co'
            fail(
              new Error(
                gated
                  ? `Download failed: HTTP ${code} — this Hugging Face repo is gated. Accept its license on huggingface.co and add an access token on the Models page.`
                  : `Download failed: HTTP ${code}`
              )
            )
            return
          }

          const total = response.headers['content-length']
            ? parseInt(response.headers['content-length'], 10)
            : null
          let received = 0
          try {
            fs.mkdirSync(path.dirname(destPath), { recursive: true })
          } catch {
            /* parent may already exist */
          }
          file = fs.createWriteStream(destPath)
          response.on('data', (chunk: Buffer) => {
            received += chunk.length
            options.onProgress?.(received, Number.isFinite(total) ? total : null)
          })
          response.on('error', (error) => fail(error))
          response.pipe(file)
          file.on('finish', () => {
            file?.close()
            if (settled) return
            settled = true
            resolve(destPath)
          })
          file.on('error', (error) => {
            fail(error)
          })
        })
        .on('error', fail)
    }

    console.log(`[Backend] Starting download from ${url} to ${destPath}`)
    doDownload(url, 0)
  })
}

/** Header JSON of real-world safetensors models stays well under this;
 * a larger "length" means the 8-byte magic was misread (not safetensors). */
const SAFETENSORS_MAX_HEADER_BYTES = 64 * 1024 * 1024

export type PidNormalizationResult = 'renamed' | 'skipped'

/**
 * Post-download fix for PiD conversions shipped without the `net.` tensor-name
 * prefix (sd.cpp detects the PiD family from tensor-key prefixes — see
 * src/shared/pidTensorNames.ts). Rewrites only the safetensors header:
 * writes 8-byte length + new JSON + the original data section, byte-for-byte,
 * into a temp file and atomically replaces the original. Everything that is
 * not an unprefixed PiD file (already-prefixed nvfp4 variants, other
 * families, non-safetensors files, truncated downloads) is left untouched.
 */
export async function normalizePidSafetensorsFile(
  filePath: string
): Promise<PidNormalizationResult> {
  if (!filePath.toLowerCase().endsWith('.safetensors')) return 'skipped'

  let handle: fs.promises.FileHandle
  try {
    handle = await fs.promises.open(filePath, 'r')
  } catch {
    return 'skipped'
  }

  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return 'skipped'

    const magic = Buffer.alloc(8)
    const magicRead = await handle.read(magic, 0, 8, 0)
    if (magicRead.bytesRead < 8) return 'skipped'
    const headerLength = safetensorsHeaderLength(magic)
    if (headerLength == null || headerLength < 2) return 'skipped'
    if (headerLength > SAFETENSORS_MAX_HEADER_BYTES || 8 + headerLength > stat.size)
      return 'skipped'

    const headerBytes = Buffer.alloc(headerLength)
    const headerRead = await handle.read(headerBytes, 0, headerLength, 8)
    if (headerRead.bytesRead < headerLength) return 'skipped'
    const dataLength = stat.size - 8 - headerLength

    const normalized = buildPidNormalizedSafetensorsHeader(headerBytes.toString('utf8'), dataLength)
    if (normalized.action !== 'rename') return 'skipped'

    const tempPath = `${filePath}.normalize-${process.pid}-${Date.now()}.tmp`
    const newHeaderBytes = Buffer.from(normalized.json, 'utf8')
    try {
      const out = fs.createWriteStream(tempPath, { flags: 'wx' })
      await new Promise<void>((resolve, reject) => {
        const dataStream = fs.createReadStream(filePath, { start: 8 + headerLength })
        dataStream.on('error', reject)
        out.on('error', reject)
        out.on('finish', () => resolve())
        const length = Buffer.alloc(8)
        length.writeBigUInt64LE(BigInt(newHeaderBytes.length))
        out.write(length, () => {
          out.write(newHeaderBytes, () => {
            dataStream.pipe(out)
          })
        })
      })
      const outHandle = await fs.promises.open(tempPath, 'r+')
      try {
        await outHandle.sync()
      } finally {
        await outHandle.close()
      }

      // Verify the temp file before replacing the original: the rewritten
      // header must parse and carry the same tensors under net.-prefixed keys.
      const check = await fs.promises.open(tempPath, 'r')
      try {
        const tempStat = await check.stat()
        const checkMagic = Buffer.alloc(8)
        const checkMagicRead = await check.read(checkMagic, 0, 8, 0)
        const checkLength =
          checkMagicRead.bytesRead === 8 ? safetensorsHeaderLength(checkMagic) : null
        if (
          checkLength == null ||
          8 + checkLength > tempStat.size ||
          tempStat.size - 8 - checkLength !== dataLength
        ) {
          throw new Error('rewritten safetensors header failed verification (length)')
        }
        const checkBytes = Buffer.alloc(checkLength)
        const checkRead = await check.read(checkBytes, 0, checkLength, 8)
        if (checkRead.bytesRead < checkLength) {
          throw new Error('rewritten safetensors header failed verification (read)')
        }
        const parsed = parseSafetensorsHeader(checkBytes.toString('utf8'), dataLength)
        if (
          !parsed.ok ||
          parsed.header.tensors.length !== normalized.renamed ||
          parsed.header.tensors.some((tensor) => !tensor.key.startsWith(NET_PREFIX))
        ) {
          throw new Error('rewritten safetensors header failed verification (content)')
        }
      } finally {
        await check.close()
      }

      await fs.promises.rename(tempPath, filePath)
    } catch (error: unknown) {
      try {
        await fs.promises.unlink(tempPath)
      } catch {
        /* temp may not exist yet */
      }
      throw error
    }

    return 'renamed'
  } finally {
    await handle.close()
  }
}

export function spawnLoggedProcess(
  ctx: AppContext,
  command: string,
  args: string[],
  label: string,
  options: { cwd?: string; shell?: boolean } = {}
): ChildProcess {
  const timestamp = new Date().toISOString().split('T')[1].split('.')[0]
  const header = [
    `\n${'='.repeat(80)}`,
    `[${timestamp}] [${label}] Command: ${command}`,
    `[${timestamp}] [${label}] Args: ${args.join(' ')}`,
    options.cwd ? `[${timestamp}] [${label}] Working directory: ${options.cwd}` : '',
    `${'='.repeat(80)}\n`
  ]
    .filter(Boolean)
    .join('\n')
  console.log(header)
  appendLog(ctx, `${header}\n`)

  const child = spawn(command, args, options)

  // Avoid uncaught "Error: write EPIPE" when Electron/console pipe is closed
  // (common after child crash during LoRA load / OOM). Still keep server logs.
  const writeConsole = (stream: NodeJS.WriteStream, msg: string): void => {
    try {
      if (!stream.destroyed && stream.writable) stream.write(msg)
    } catch {
      /* ignore EPIPE / closed stream */
    }
  }

  child.stdout?.on('data', (data) => {
    const msg = data.toString()
    writeConsole(process.stdout, msg)
    appendLog(ctx, msg)
  })
  child.stderr?.on('data', (data) => {
    const msg = data.toString()
    writeConsole(process.stderr, msg)
    appendLog(ctx, msg)
  })
  child.on('error', (error) => {
    appendLog(ctx, `\n[${label}] spawn error: ${errorMessage(error)}\n`)
  })
  child.on('close', (code) => {
    const ts = new Date().toISOString().split('T')[1].split('.')[0]
    appendLog(ctx, `\n[${ts}] [${label}] EXIT: ${code}\n`)
  })
  return child
}

export function waitForProcess(
  child: ChildProcess,
  label: string,
  options: { isCancelled?: () => boolean } = {}
): Promise<{ cancelled: boolean }> {
  return new Promise((resolve, reject) => {
    child.on('close', (code, signal) => {
      const ts = new Date().toISOString().split('T')[1].split('.')[0]
      console.log(`\n${'='.repeat(80)}`)
      console.log(`[${ts}] [${label}] Process exited with code: ${code}`)
      console.log(`${'='.repeat(80)}\n`)
      if (code === 0) resolve({ cancelled: false })
      else if (code === null) {
        // Only the server itself sends signals to the child (cancel route →
        // SIGTERM, server shutdown → default signal); an unexpected signal
        // death (SIGABRT/SIGSEGV from a crash) must NOT read as "Cancelled".
        if (options.isCancelled?.()) resolve({ cancelled: true })
        else
          reject(
            new Error(`CLI exited on ${signal || 'a signal'} (code null) — the backend crashed`)
          )
      } else reject(new Error(`CLI exited with code ${code}`))
    })
    child.on('error', reject)
  })
}

export function removeFile(filePath?: string): void {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
  } catch (error) {
    console.error('Failed to remove file:', error)
  }
}

export function removeDir(dirPath?: string | null): void {
  if (!dirPath) return
  try {
    if (fs.existsSync(dirPath)) fs.rmSync(dirPath, { recursive: true, force: true })
  } catch (error) {
    console.error('Failed to remove directory:', error)
  }
}

export interface ParsedStep {
  current: number
  total: number
  itPerSec: number
}

const RE_SAMPLING_STEP = /sampling\s+step\s+(\d+)\s*\/\s*(\d+)/i
const RE_STEP = /(?:^|\s)step\s+(\d+)\s*\/\s*(\d+)/i
const RE_BAR_STEP = /\|[^\r\n]*\|\s*(\d+)\s*\/\s*(\d+)\s*-\s*([\d.]+)\s*(s\/it|it\/s)/i
const RE_IT_PER_SEC = /(?:it\/s[:=]\s*([\d.]+)|([\d.]+)\s*it\/s)/i

export function parseStepLine(line: string): ParsedStep | null {
  const barMatch = line.match(RE_BAR_STEP)
  if (barMatch) {
    const current = parseInt(barMatch[1], 10)
    const total = parseInt(barMatch[2], 10)
    const speed = parseFloat(barMatch[3])
    const itPerSec = barMatch[4].toLowerCase() === 's/it' && speed > 0 ? 1 / speed : speed
    return { current, total, itPerSec }
  }

  const samplingMatch = line.match(RE_SAMPLING_STEP) || line.match(RE_STEP)
  if (!samplingMatch) return null
  const current = parseInt(samplingMatch[1], 10)
  const total = parseInt(samplingMatch[2], 10)
  const itMatch = line.match(RE_IT_PER_SEC)
  const itPerSec = itMatch ? parseFloat(itMatch[1] || itMatch[2]) : 0
  return { current, total, itPerSec }
}
