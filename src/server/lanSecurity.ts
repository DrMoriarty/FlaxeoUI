import crypto, { X509Certificate } from 'crypto'
import dns from 'dns'
import fs from 'fs'
import http from 'http'
import https from 'https'
import { dirname } from 'path'
import path from 'path'
import { TLSSocket } from 'tls'
import os from 'os'
import type { Express, NextFunction, Request, Response } from 'express'
import type { AppContext } from './types'
import { findAvailablePort } from './utils'
import {
  buildLanPairingUrl,
  computeSessionRenewal,
  isLanAccessLevel,
  isLanTransport,
  isPrivateIpv4,
  lanSessionLifetimeMs,
  resolveLanAccessLevelForTransport,
  restoreLanSessions,
  serializeLanSessions,
  type LanAccessLevel,
  type LanSessionRecord,
  type LanSharingStatus,
  type LanTransport
} from '../shared/lan'
import { evaluateLanRequest } from '../shared/lanPolicy'
import { cleanMemberName } from '../shared/library'
import { ensureLanCertificate } from './lanCertificate'
import {
  hostMatchesAddress,
  isLoopbackAddress,
  isValidLanHostname,
  loopbackHostAllowed,
  loopbackOriginAllowed,
  normalizeIpAddress
} from '../shared/lanAuth'

const PAIRING_LIFETIME_MS = 10 * 60 * 1000
const MAX_PAIR_ATTEMPTS_PER_MINUTE = 5
const SECURE_SESSION_COOKIE = '__Host-flaxeo'
const QUICK_SESSION_COOKIE = 'flaxeo-local'

interface LanConfig {
  enabled: boolean
  address?: string
  hostname?: string
  transport?: LanTransport
  accessLevel?: LanAccessLevel
  keyPath?: string
  certPath?: string
}

const SESSIONS_PERSIST_DEBOUNCE_MS = 500

function secureEqual(left: string, right: string): boolean {
  if (!left || !right) return false
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer)
}

function cookieValue(request: Request, name: string): string | null {
  for (const part of String(request.headers.cookie || '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim()
  }
  return null
}

function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('base64url')
}

/**
 * Resolve a LAN hostname (e.g. an mDNS `.local` name) to a private IPv4 address
 * usable as the bind address for the LAN listener. Uses the OS resolver
 * (getaddrinfo), so `.local` names resolve via avahi/mDNS on Linux.
 */
async function resolveLanHostnameAddress(hostname: string): Promise<string> {
  try {
    const { address } = await dns.promises.lookup(hostname, { family: 4 })
    if (isPrivateIpv4(address)) return address
  } catch {
    // Fall through to the explicit error below.
  }
  throw new Error(`Cannot resolve LAN hostname '${hostname}' to a private IPv4 address`)
}

/**
 * Pick the first private IPv4 interface (sorted like the Electron main
 * process does) as the LAN bind address. Used by standalone `node server.js`
 * runs where no `FLAXEO_LAN_ADDRESS` was handed over by the main process.
 */
function detectLanAddress(): string | undefined {
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, entries]) =>
      (entries || [])
        .filter(
          (entry) => entry.family === 'IPv4' && !entry.internal && isPrivateIpv4(entry.address)
        )
        .map((entry) => ({ name, address: entry.address }))
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
    .map((entry) => entry.address)[0]
}

function securityHeaders(response: Response): void {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  )
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
}

export function createLanSecurity(app: Express, ctx: AppContext) {
  let lanServer: http.Server | https.Server | null = null
  let address: string | null = null
  let hostname: string | null = null
  let port: number | null = null
  let transport: LanTransport = 'https'
  let accessLevel: LanAccessLevel = 'generation'
  let certificateFingerprint: string | null = null
  let pairingCode = ''
  let pairingExpiresAt = 0
  const sessions = new Map<string, LanSessionRecord>()
  const pairingAttempts = new Map<string, number[]>()
  const sessionsFile = ctx.paths.lanSessionsFile
  const controlToken = process.env.FLAXEO_CONTROL_TOKEN || ''
  const desktopToken = process.env.FLAXEO_DESKTOP_TOKEN || ''

  function rotatePairingCode(): void {
    pairingCode = crypto.randomBytes(16).toString('base64url')
    pairingExpiresAt = Date.now() + PAIRING_LIFETIME_MS
  }

  // --- Session persistence -------------------------------------------------
  // The sessions map survives server-process restarts: only SHA-256 token
  // hashes and paired-device metadata are written to disk (session tokens
  // never exist server-side), so a leaked file does not expose tokens.

  let persistTimer: NodeJS.Timeout | null = null

  function loadPersistedSessions(): void {
    if (!sessionsFile) return
    try {
      const restored = restoreLanSessions(
        JSON.parse(fs.readFileSync(sessionsFile, 'utf8')),
        Date.now()
      )
      for (const [hash, session] of restored) sessions.set(hash, session)
      if (restored.size) console.log(`[Server] Restored ${restored.size} LAN session(s) from disk`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT')
        console.error('[Server] Failed to restore LAN sessions:', error)
    }
  }

  function persistSessionsNow(): void {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (!sessionsFile) return
    try {
      fs.mkdirSync(dirname(sessionsFile), { recursive: true })
      const temporaryPath = `${sessionsFile}.tmp`
      fs.writeFileSync(temporaryPath, JSON.stringify(serializeLanSessions(sessions), null, 2), {
        mode: 0o600
      })
      fs.renameSync(temporaryPath, sessionsFile)
    } catch (error) {
      console.error('[Server] Failed to persist LAN sessions:', error)
    }
  }

  /** Debounced save: first change after a flush starts the timer, later changes ride along. */
  function schedulePersistSessions(): void {
    if (!sessionsFile || persistTimer) return
    persistTimer = setTimeout(() => {
      persistTimer = null
      persistSessionsNow()
    }, SESSIONS_PERSIST_DEBOUNCE_MS)
    persistTimer.unref?.()
  }

  loadPersistedSessions()

  function clearExpiredSessions(): void {
    const now = Date.now()
    let removed = false
    for (const [hash, session] of sessions) {
      if (session.expiresAt <= now) {
        sessions.delete(hash)
        removed = true
      }
    }
    if (removed) schedulePersistSessions()
    for (const [remoteAddress, attempts] of pairingAttempts) {
      const active = attempts.filter((time) => now - time < 60_000)
      if (active.length) pairingAttempts.set(remoteAddress, active)
      else pairingAttempts.delete(remoteAddress)
    }
  }

  function lanUrl(): string | null {
    if (!lanServer?.listening || !port) return null
    const host = hostname ?? address
    return host ? `${transport}://${host}:${port}` : null
  }

  function status(): Omit<LanSharingStatus, 'interfaces'> {
    clearExpiredSessions()
    if (lanServer?.listening && pairingExpiresAt <= Date.now()) rotatePairingCode()
    return {
      enabled: Boolean(lanServer?.listening && address && port),
      transport,
      accessLevel,
      selectedAddress: address,
      url: lanUrl(),
      pairingCode: lanServer?.listening ? pairingCode : null,
      pairingExpiresAt: lanServer?.listening ? pairingExpiresAt : null,
      certificateFingerprint,
      sessionCount: sessions.size,
      devices: [...sessions.values()]
        .map((session) => ({
          id: session.id,
          address: session.address,
          userAgent: session.userAgent,
          createdAt: session.createdAt,
          lastSeenAt: session.lastSeenAt,
          expiresAt: session.expiresAt,
          accessLevel: session.accessLevel
        }))
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    }
  }

  async function stop(): Promise<void> {
    // Full flush before clearing: paired devices must survive a restart of
    // the server process (graceful shutdown or LAN being disabled).
    persistSessionsNow()
    sessions.clear()
    pairingAttempts.clear()
    const current = lanServer
    lanServer = null
    address = null
    hostname = null
    port = null
    certificateFingerprint = null
    if (current)
      await new Promise<void>((resolve) => {
        current.close(() => resolve())
        current.closeAllConnections()
      })
    ctx.state.networkStatus.lan = { enabled: false, url: null }
  }

  async function start(config: LanConfig): Promise<void> {
    if (!config.enabled) {
      await stop()
      return
    }
    if (!ctx.state.lanWebReady) throw new Error('LAN renderer is unavailable or failed validation')
    let bindAddress = config.address
    if (!bindAddress && config.hostname)
      bindAddress = await resolveLanHostnameAddress(config.hostname)
    if (!bindAddress) bindAddress = detectLanAddress()
    if (!bindAddress) throw new Error('LAN address is not configured')
    if (!isPrivateIpv4(bindAddress))
      throw new Error(`LAN address ${bindAddress} is not a private IPv4`)

    const nextTransport = isLanTransport(config.transport) ? config.transport : 'https'
    const requestedAccessLevel = isLanAccessLevel(config.accessLevel)
      ? config.accessLevel
      : 'generation'
    // Admin is HTTPS-only: over plain HTTP the whole start must fail instead
    // of silently downgrading the elevated level (see shared guard + tests).
    const nextAccessLevel = resolveLanAccessLevelForTransport(nextTransport, requestedAccessLevel)
    let server: http.Server | https.Server
    let fingerprint: string | null = null
    if (nextTransport === 'https') {
      let keyPath = config.keyPath
      let certPath = config.certPath
      if (!keyPath || !certPath) {
        // Standalone (`node server.js`) runs without the Electron main process,
        // which normally provisions the certificate: generate it on the fly
        // under the data root. Explicit env paths keep the existing behaviour.
        // A valid configured hostname is included as a DNS SAN.
        const certificate = await ensureLanCertificate(
          bindAddress,
          path.join(ctx.paths.root, 'lan-security'),
          isValidLanHostname(config.hostname) ? config.hostname.toLowerCase() : undefined
        )
        keyPath = certificate.keyPath
        certPath = certificate.certPath
      }
      const key = fs.readFileSync(keyPath)
      const cert = fs.readFileSync(certPath)
      server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, app)
      fingerprint = new X509Certificate(cert).fingerprint256
    } else {
      server = http.createServer(app)
    }

    const selectedPort = await findAvailablePort(ctx.port + 1, bindAddress)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(selectedPort, bindAddress, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const previous = lanServer
    lanServer = server
    address = bindAddress
    hostname = isValidLanHostname(config.hostname) ? config.hostname.toLowerCase() : null
    port = selectedPort
    transport = nextTransport
    accessLevel = nextAccessLevel
    certificateFingerprint = fingerprint
    rotatePairingCode()
    // Sessions are kept across listener restarts within the process — they
    // were restored from disk at startup and expire on their own; expired
    // entries are pruned by `clearExpiredSessions`.
    pairingAttempts.clear()
    ctx.state.networkStatus.lan = {
      enabled: true,
      url: lanUrl()
    }
    const lanDisplayUrl = lanUrl()
    if (lanDisplayUrl)
      console.log(`[Server] ${transport === 'https' ? 'Secure' : 'Quick'} LAN UI: ${lanDisplayUrl}`)
    if (lanDisplayUrl)
      console.log(
        `[Server] LAN pairing link: ${buildLanPairingUrl(
          lanDisplayUrl,
          pairingCode
        )} (one-time code, valid for ${PAIRING_LIFETIME_MS / 60_000} minutes)`
      )
    if (previous) {
      previous.close()
      previous.closeAllConnections()
    }
  }

  function isInternalRequest(request: Request): boolean {
    const authorization = String(request.headers.authorization || '')
    return (
      isLoopbackAddress(request.socket.localAddress) &&
      isLoopbackAddress(request.socket.remoteAddress) &&
      Boolean(controlToken) &&
      secureEqual(authorization, `Bearer ${controlToken}`)
    )
  }

  function isDesktopRequest(request: Request): boolean {
    const suppliedHeader = String(request.headers['x-flaxeo-desktop-token'] || '')
    const tokenizedStream =
      request.path === '/api/logs/stream' || request.path === '/api/generation/progress'
    const suppliedStreamToken =
      tokenizedStream && typeof request.query.desktopToken === 'string'
        ? request.query.desktopToken
        : ''
    return Boolean(
      desktopToken &&
      (secureEqual(suppliedHeader, desktopToken) || secureEqual(suppliedStreamToken, desktopToken))
    )
  }

  /**
   * Issue (or re-issue) the session cookie for the current transport.
   * Shared by the pairing handler and the sliding-expiration renewal in
   * `sessionForRequest`.
   */
  function issueSessionCookie(response: Response, sessionToken: string, lifetimeMs: number): void {
    const cookieName = transport === 'https' ? SECURE_SESSION_COOKIE : QUICK_SESSION_COOKIE
    const secure = transport === 'https' ? '; Secure' : ''
    response.setHeader(
      'Set-Cookie',
      `${cookieName}=${sessionToken}; Path=/; Max-Age=${Math.floor(lifetimeMs / 1000)}${secure}; HttpOnly; SameSite=Strict`
    )
  }

  function sessionForRequest(request: Request, response?: Response): LanSessionRecord | null {
    clearExpiredSessions()
    for (const cookieName of [SECURE_SESSION_COOKIE, QUICK_SESSION_COOKIE]) {
      const token = cookieValue(request, cookieName)
      if (!token) continue
      const session = sessions.get(tokenHash(token))
      if (!session) continue
      session.lastSeenAt = Date.now()
      const renewal = computeSessionRenewal({
        transport,
        now: session.lastSeenAt,
        expiresAt: session.expiresAt
      })
      if (renewal.renewed) {
        session.expiresAt = renewal.expiresAt
        schedulePersistSessions()
        if (response) issueSessionCookie(response, token, renewal.lifetimeMs)
      }
      return session
    }
    return null
  }

  // Cheap socket/Host/Origin checks are installed before any body parser.
  function transportMiddleware(request: Request, response: Response, next: NextFunction): void {
    const localAddress = normalizeIpAddress(request.socket.localAddress)
    const loopback = isLoopbackAddress(localAddress)
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined

    if (loopback) {
      if (!loopbackHostAllowed(request.headers.host)) {
        response.status(403).json({ error: 'Origin or host not allowed' })
        return
      }
      if (request.method === 'OPTIONS') {
        if (origin !== 'null' && !loopbackOriginAllowed(origin)) {
          response.status(403).json({ error: 'Origin not allowed' })
          return
        }
        response.setHeader('Access-Control-Allow-Origin', origin || 'null')
        response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Flaxeo-Desktop-Token')
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        response.setHeader('Access-Control-Allow-Credentials', 'true')
        response.setHeader('Vary', 'Origin')
        response.sendStatus(204)
        return
      }
      const allowedOrigin =
        !origin || (origin === 'null' ? isDesktopRequest(request) : loopbackOriginAllowed(origin))
      if (!allowedOrigin) {
        response.status(403).json({ error: 'Origin not allowed' })
        return
      }
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin)
        response.setHeader('Access-Control-Allow-Credentials', 'true')
        response.setHeader('Vary', 'Origin')
      }
      next()
      return
    }

    const tlsMatches =
      transport === 'https'
        ? request.socket instanceof TLSSocket
        : !(request.socket instanceof TLSSocket)
    if (!address || localAddress !== address || !tlsMatches) {
      response.status(403).json({ error: 'LAN listener not available' })
      return
    }
    if (!hostMatchesAddress(request.headers.host, address, hostname || undefined)) {
      response.status(403).json({ error: 'Host not allowed' })
      return
    }

    securityHeaders(response)
    const expectedOrigin = `${transport}://${request.headers.host}`
    if (origin && origin !== expectedOrigin) {
      response.status(403).json({ error: 'Origin not allowed' })
      return
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && origin !== expectedOrigin) {
      response.status(403).json({ error: 'Origin required' })
      return
    }
    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Origin', expectedOrigin)
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
      response.setHeader('Access-Control-Allow-Credentials', 'true')
      response.setHeader('Vary', 'Origin')
      response.sendStatus(204)
      return
    }
    next()
  }

  app.use(transportMiddleware)

  function installAuthorizationAndRoutes(): void {
    app.use((request, response, next) => {
      if (isLoopbackAddress(request.socket.localAddress)) {
        next()
        return
      }

      const lowerPath = request.path.toLowerCase()
      if (
        !lowerPath.startsWith('/api') &&
        !lowerPath.startsWith('/output') &&
        !lowerPath.startsWith('/thumbs')
      ) {
        next()
        return
      }

      const session = sessionForRequest(request, response)
      const decision = evaluateLanRequest({
        method: request.method,
        path: request.path,
        paired: Boolean(session),
        accessLevel: session?.accessLevel || accessLevel
      })
      if (!decision.allowed) {
        response.status(decision.reason === 'pairing-required' ? 401 : 403).json({
          error:
            decision.reason === 'pairing-required'
              ? 'Pairing required'
              : decision.reason === 'insufficient-access'
                ? 'This paired device does not have permission for this action'
                : 'Remote endpoint not allowed'
        })
        return
      }
      if (session) response.locals.lanSession = session
      next()
    })

    app.get('/api/auth/status', (request, response) => {
      const loopback = isLoopbackAddress(request.socket.localAddress)
      const session = loopback ? null : sessionForRequest(request, response)
      response.json({
        paired: loopback || Boolean(session),
        transport,
        accessLevel: session?.accessLevel || accessLevel,
        name: session?.name || undefined
      })
    })

    app.post('/api/auth/pair', (request, response) => {
      if (isLoopbackAddress(request.socket.localAddress)) {
        response.json({ paired: true, accessLevel: 'control' })
        return
      }
      const remoteAddress = normalizeIpAddress(request.socket.remoteAddress) || 'unknown'
      const now = Date.now()
      const attempts = (pairingAttempts.get(remoteAddress) || []).filter(
        (time) => now - time < 60_000
      )
      if (attempts.length >= MAX_PAIR_ATTEMPTS_PER_MINUTE) {
        response.status(429).json({ error: 'Too many pairing attempts. Try again shortly.' })
        return
      }
      attempts.push(now)
      pairingAttempts.set(remoteAddress, attempts)
      const suppliedCode = typeof request.body?.code === 'string' ? request.body.code : ''
      if (pairingExpiresAt <= now || !secureEqual(suppliedCode, pairingCode)) {
        response.status(401).json({ error: 'Pairing code is invalid or expired.' })
        return
      }

      const sessionToken = crypto.randomBytes(32).toString('base64url')
      const lifetime = lanSessionLifetimeMs(transport)
      const hash = tokenHash(sessionToken)
      sessions.set(hash, {
        id: crypto.randomUUID(),
        tokenHash: hash,
        address: remoteAddress,
        userAgent: String(request.headers['user-agent'] || 'Unknown browser').slice(0, 240),
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now + lifetime,
        accessLevel,
        name: cleanMemberName(request.body?.name) || undefined
      })
      schedulePersistSessions()
      rotatePairingCode()
      issueSessionCookie(response, sessionToken, lifetime)
      response.json({ paired: true, accessLevel })
    })

    app.post('/api/auth/profile', (request, response) => {
      const session = sessionForRequest(request, response)
      if (!session) {
        response.status(401).json({ error: 'Pairing required' })
        return
      }
      session.name = cleanMemberName(request.body?.name) || undefined
      schedulePersistSessions()
      response.json({ name: session.name })
    })

    app.post('/api/auth/logout', (request, response) => {
      const session = sessionForRequest(request)
      if (session) {
        sessions.delete(session.tokenHash)
        schedulePersistSessions()
      }
      response.setHeader('Set-Cookie', [
        `${SECURE_SESSION_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`,
        `${QUICK_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`
      ])
      response.json({ paired: false })
    })

    app.get('/api/internal/lan', (request, response) => {
      if (!isInternalRequest(request)) return response.status(403).json({ error: 'Access denied' })
      response.json(status())
    })

    app.post('/api/internal/lan', async (request, response) => {
      if (!isInternalRequest(request)) return response.status(403).json({ error: 'Access denied' })
      try {
        await start(request.body as LanConfig)
        response.json(status())
      } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : String(error) })
      }
    })

    app.post('/api/internal/lan/rotate', (request, response) => {
      if (!isInternalRequest(request)) return response.status(403).json({ error: 'Access denied' })
      rotatePairingCode()
      response.json(status())
    })

    app.post('/api/internal/lan/revoke', (request, response) => {
      if (!isInternalRequest(request)) return response.status(403).json({ error: 'Access denied' })
      const deviceId = typeof request.body?.deviceId === 'string' ? request.body.deviceId : ''
      if (deviceId) {
        for (const [hash, session] of sessions) {
          if (session.id === deviceId) sessions.delete(hash)
        }
      } else {
        sessions.clear()
      }
      schedulePersistSessions()
      rotatePairingCode()
      response.json(status())
    })
  }

  return { start, stop, status, installAuthorizationAndRoutes }
}
