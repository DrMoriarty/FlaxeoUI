import express, { type NextFunction, type Request, type Response } from 'express'
import path from 'path'
import { createContext } from './context'
import { findAvailablePort } from './utils'
import { registerCoreRoutes } from './routes/core'
import { registerGenerationRoutes } from './routes/generation'
import { registerMediaRoutes } from './routes/media'
import { registerBackendRoutes } from './routes/backend'
import { registerNetworkRoutes, updateLocalNetworkUrl } from './routes/network'
import { registerLibraryRoutes } from './routes/library'
import { registerWorkflowRoutes } from './routes/workflows'
import { registerHubRoutes } from './routes/hub'
import { registerThumbnailRoutes } from './thumbnails'
import { createLanSecurity } from './lanSecurity'
import {
  readRendererSnapshotAsset,
  rendererManifestSignature,
  validateRendererSnapshot,
  type ValidatedRendererSnapshot
} from '../shared/rendererSnapshot'

const ctx = createContext()
const app = express()

app.set('case sensitive routing', true)
app.set('strict routing', true)
const lanSecurity = createLanSecurity(app, ctx)
app.use(express.json({ limit: '2mb' }))
lanSecurity.installAuthorizationAndRoutes()
app.use('/output', express.static(ctx.paths.outputDir))
registerThumbnailRoutes(app, ctx)

let rendererSnapshot: ValidatedRendererSnapshot | null = null
const rendererRoot = path.resolve(__dirname, '..', 'renderer')
let rendererSignature: string | null = null
let rendererRefresh: Promise<void> | null = null
let rendererRefreshFailedAt = 0
try {
  rendererSnapshot = validateRendererSnapshot(rendererRoot)
  ctx.state.lanWebReady = true
  console.log(`[Server] Validated LAN renderer: ${rendererSnapshot.buildId}`)
} catch (error) {
  console.error('[Server] LAN renderer unavailable:', error)
}
rendererSignature = rendererSnapshot ? rendererManifestSignature(rendererRoot) : null

/**
 * A rebuild replaces `out/renderer` while this process keeps running; the
 * validated snapshot holds all asset contents in memory, so without a refresh
 * the LAN/browser UI would serve the previous build until the server restarts.
 * Re-validate when the manifest on disk changes; if the refresh fails (build
 * still in progress), keep serving the last good snapshot.
 */
function refreshRendererSnapshot(): Promise<void> {
  rendererRefresh ??= (async () => {
    try {
      const next = validateRendererSnapshot(rendererRoot)
      rendererSnapshot = next
      ctx.state.lanWebReady = true
      rendererSignature = rendererManifestSignature(rendererRoot)
      console.log(`[Server] Reloaded LAN renderer: ${next.buildId}`)
    } catch {
      rendererRefreshFailedAt = Date.now()
    } finally {
      rendererRefresh = null
    }
  })()
  return rendererRefresh
}

async function serveRendererSnapshot(request: Request, response: Response, next: NextFunction) {
  if (!rendererSnapshot || !['GET', 'HEAD'].includes(request.method)) return next()
  if (
    request.path.toLowerCase().startsWith('/api') ||
    request.path.toLowerCase().startsWith('/output') ||
    request.path.toLowerCase().startsWith('/thumbs')
  )
    return next()

  const signature = rendererManifestSignature(rendererRoot)
  if (signature !== rendererSignature && Date.now() - rendererRefreshFailedAt > 2000) {
    await refreshRendererSnapshot()
  }
  if (!rendererSnapshot) return next()
  try {
    const body = readRendererSnapshotAsset(rendererSnapshot, request.path)
    response.type(path.extname(request.path === '/' ? 'index.html' : request.path))
    response.send(request.method === 'HEAD' ? undefined : body)
  } catch {
    next()
  }
}

app.use(serveRendererSnapshot)

registerCoreRoutes(app, ctx)
registerGenerationRoutes(app, ctx)
registerMediaRoutes(app, ctx)
registerBackendRoutes(app, ctx)
registerNetworkRoutes(app, ctx)
registerLibraryRoutes(app, ctx)
registerWorkflowRoutes(app, ctx)
registerHubRoutes(app, ctx)

console.log('[Server] Initializing...')
const keepAlive = setInterval(() => undefined, 1000)

findAvailablePort(ctx.port, ctx.host)
  .then((port) => {
    ctx.state.server = app.listen(port, ctx.host, async () => {
      updateLocalNetworkUrl(ctx)
      console.log(`Web UI: http://127.0.0.1:${port}`)
      console.log(`[Server] Running on port: ${port}`)
      if (process.env.FLAXEO_LAN_ENABLED === '1') {
        try {
          await lanSecurity.start({
            enabled: true,
            address: process.env.FLAXEO_LAN_ADDRESS,
            hostname: process.env.FLAXEO_LAN_HOSTNAME?.trim() || undefined,
            transport: process.env.FLAXEO_LAN_TRANSPORT === 'http' ? 'http' : 'https',
            accessLevel:
              process.env.FLAXEO_LAN_ACCESS_LEVEL === 'gallery' ||
              process.env.FLAXEO_LAN_ACCESS_LEVEL === 'control' ||
              process.env.FLAXEO_LAN_ACCESS_LEVEL === 'admin'
                ? process.env.FLAXEO_LAN_ACCESS_LEVEL
                : 'generation',
            keyPath: process.env.FLAXEO_LAN_KEY_PATH,
            certPath: process.env.FLAXEO_LAN_CERT_PATH
          })
        } catch (error) {
          console.error('[Server] Failed to start secure LAN listener:', error)
        }
      }
    })
  })
  .catch((error) => {
    clearInterval(keepAlive)
    console.error('Failed to find available port:', error)
    process.exit(1)
  })

async function cleanup(): Promise<void> {
  console.log('[Server] Cleanup...')
  await lanSecurity.stop()
  if (ctx.state.cliProcess) ctx.state.cliProcess.kill()
  if (ctx.state.sdProcess) ctx.state.sdProcess.kill()
  process.exit()
}

process.on('SIGINT', cleanup)
process.on('SIGTERM', cleanup)
