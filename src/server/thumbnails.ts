/**
 * Lazy on-disk thumbnails for generated outputs.
 *
 * `GET /thumbs/:filename` serves a small webp (~256px long edge) for any image
 * that lives in the Image output folder. The thumbnail is generated on the
 * first request with sharp (loaded via loadSharp — the native module stays
 * external in the esbuild bundle), cached under `<dataPath>/thumbs/` and
 * invalidated when the source mtime changes. When sharp is unavailable, the
 * source is not an image, or encoding fails, the request falls back to a
 * redirect onto the full-size static file under `/output/:filename`.
 *
 * Filename safety mirrors the `/output` endpoint: only a single safe path
 * segment is accepted (the LAN policy pattern), and the source path is
 * resolved with the shared sandbox resolver, so traversal (`../`, encoded
 * separators, absolute paths, symlinks pointing outside) is rejected.
 */
import fs from 'fs'
import path from 'path'
import type { Express, Request, Response } from 'express'
import type { AppContext } from './types'
import { loadSharp } from './outputCompress'
import { resolveStoredPath } from '../shared/pathSecurity'

const THUMB_LONG_EDGE = 256
const THUMB_QUALITY = 70

/** One path segment only: LAN policy uses the same shape for /thumbs. */
const SAFE_FILENAME = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif|avif)$/i

function thumbsDir(ctx: AppContext): string {
  return path.join(ctx.paths.root, 'thumbs')
}

/** Cache entry for a source file: the full source name keeps png/avif stems apart. */
function cachePath(ctx: AppContext, filename: string): string {
  return path.join(thumbsDir(ctx), `${filename}.webp`)
}

function isFresh(cache: string, sourceMtimeMs: number): boolean {
  try {
    return fs.statSync(cache).mtimeMs >= sourceMtimeMs
  } catch {
    return false
  }
}

function redirectToFallback(response: Response, filename: string): void {
  response.redirect(`/output/${encodeURIComponent(filename)}`)
}

async function encodeThumbnail(sourcePath: string, destination: string): Promise<boolean> {
  const sharp = loadSharp()
  if (!sharp) return false
  const staging = `${destination}.${process.pid}.tmp`
  try {
    await sharp(sourcePath)
      .rotate()
      .resize({
        width: THUMB_LONG_EDGE,
        height: THUMB_LONG_EDGE,
        fit: 'inside',
        withoutEnlargement: true
      })
      .webp({ quality: THUMB_QUALITY })
      .toFile(staging)
    // Atomic publish: concurrent first requests never expose a partial file.
    fs.renameSync(staging, destination)
    return true
  } catch (error) {
    console.warn(`[thumbnails] encode failed for ${path.basename(sourcePath)}:`, error)
    try {
      fs.rmSync(staging, { force: true })
    } catch {
      /* ignore */
    }
    return false
  }
}

/**
 * Serve (and lazily create) the thumbnail for one output image.
 * Registers `GET /thumbs/:filename`; HEAD is answered by Express via the GET route.
 */
export function registerThumbnailRoutes(app: Express, ctx: AppContext): void {
  app.get('/thumbs/:filename', (request: Request, response: Response) => {
    const filename = String(request.params.filename ?? '')

    // Path-segment shape first: anything with separators, dot segments or odd
    // characters is refused outright — never redirected (the redirect target
    // would have to be trusted, and it is not).
    if (!SAFE_FILENAME.test(filename) || filename.includes('..')) {
      response.status(400).json({ error: 'Invalid thumbnail filename' })
      return
    }
    // Anything that is not a thumbnailed image kind falls back to the full file.
    if (!IMAGE_EXTENSION.test(filename)) {
      redirectToFallback(response, filename)
      return
    }

    // Sandbox-resolve inside the Image output folder (same resolver as /output
    // consumers): missing files and anything escaping the folder fall back.
    const sourcePath = resolveStoredPath(filename, ctx.paths.outputDir, [ctx.paths.outputDir])
    if (!sourcePath) {
      redirectToFallback(response, filename)
      return
    }

    let sourceMtimeMs: number
    try {
      sourceMtimeMs = fs.statSync(sourcePath).mtimeMs
    } catch {
      redirectToFallback(response, filename)
      return
    }

    const cache = cachePath(ctx, filename)
    if (isFresh(cache, sourceMtimeMs)) {
      response.type('image/webp')
      response.setHeader('Cache-Control', 'no-cache')
      fs.createReadStream(cache)
        .on('error', () => redirectToFallback(response, filename))
        .pipe(response)
      return
    }

    fs.mkdirSync(thumbsDir(ctx), { recursive: true })
    void encodeThumbnail(sourcePath, cache).then((encoded) => {
      if (!encoded || !isFresh(cache, sourceMtimeMs)) {
        redirectToFallback(response, filename)
        return
      }
      response.type('image/webp')
      response.setHeader('Cache-Control', 'no-cache')
      fs.createReadStream(cache)
        .on('error', () => redirectToFallback(response, filename))
        .pipe(response)
    })
  })
}
