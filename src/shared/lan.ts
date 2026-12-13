import { LAN_ACCESS_LEVELS, type LanAccessLevel } from './lanPolicy.ts'

export type { LanAccessLevel } from './lanPolicy.ts'

export type LanTransport = 'http' | 'https'

export interface LanSharingOptions {
  address?: string
  transport: LanTransport
  accessLevel: LanAccessLevel
}

export interface LanInterface {
  name: string
  address: string
}

export interface LanSharingStatus {
  enabled: boolean
  transport: LanTransport
  accessLevel: LanAccessLevel
  selectedAddress: string | null
  interfaces: LanInterface[]
  url: string | null
  pairingCode: string | null
  pairingExpiresAt: number | null
  certificateFingerprint: string | null
  sessionCount: number
  devices: LanPairedDevice[]
  error?: string
}

export interface LanPairedDevice {
  id: string
  address: string
  userAgent: string
  createdAt: number
  lastSeenAt: number
  expiresAt: number
  accessLevel: LanAccessLevel
  /** Display name the teammate chose when pairing */
  name?: string
}

export function isLanTransport(value: unknown): value is LanTransport {
  return value === 'http' || value === 'https'
}

export function isLanAccessLevel(value: unknown): value is LanAccessLevel {
  return (LAN_ACCESS_LEVELS as readonly unknown[]).includes(value)
}

/**
 * Resolve the access level a LAN listener may actually run with for a given
 * transport. Elevated levels are HTTPS-only: the `admin` level over plain
 * HTTP is a hard startup error (never a silent downgrade), while lower
 * levels keep the legacy behaviour of dropping to `generation` on HTTP.
 */
export function resolveLanAccessLevelForTransport(
  transport: LanTransport,
  requested: LanAccessLevel
): LanAccessLevel {
  if (transport === 'http') {
    if (requested === 'admin')
      throw new Error('LAN access level admin requires the HTTPS transport')
    return 'generation'
  }
  return requested
}

export function isPrivateIpv4(address: string): boolean {
  const octets = address.split('.').map(Number)
  if (
    octets.length !== 4 ||
    octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  )
    return false
  return (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168)
  )
}

/** Full lifetime of a paired-device session: 8 h on HTTPS, 15 min on plain HTTP. */
export const LAN_SECURE_SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000
export const LAN_QUICK_SESSION_LIFETIME_MS = 15 * 60 * 1000

export function lanSessionLifetimeMs(transport: LanTransport): number {
  return transport === 'https' ? LAN_SECURE_SESSION_LIFETIME_MS : LAN_QUICK_SESSION_LIFETIME_MS
}

export interface SessionRenewalInput {
  transport: LanTransport
  /** Current server time (ms epoch) */
  now: number
  /** Current session expiry (ms epoch) */
  expiresAt: number
}

export interface SessionRenewal {
  /** True when the session was extended to the full lifetime */
  renewed: boolean
  /** Full session lifetime for the transport (8 h / 15 min) */
  lifetimeMs: number
  /** New expiry — unchanged from the input when not renewed */
  expiresAt: number
}

/**
 * Sliding expiration for LAN sessions: a request arriving on a still-valid
 * session with less than half of the full lifetime remaining extends the
 * session to the full lifetime again. Idle sessions keep their original
 * expiry — the short HTTP window doubles as an inactivity timeout.
 */
export function computeSessionRenewal(input: SessionRenewalInput): SessionRenewal {
  const lifetimeMs = lanSessionLifetimeMs(input.transport)
  const remaining = input.expiresAt - input.now
  if (remaining <= 0 || remaining * 2 >= lifetimeMs) {
    return { renewed: false, lifetimeMs, expiresAt: input.expiresAt }
  }
  return { renewed: true, lifetimeMs, expiresAt: input.now + lifetimeMs }
}

/**
 * A paired LAN session as stored in the server's in-memory `sessions` map:
 * the paired-device metadata plus the SHA-256 base64url hash of the session
 * token (the token itself is never kept server-side).
 */
export interface LanSessionRecord extends LanPairedDevice {
  tokenHash: string
}

export interface LanSessionsFile {
  version: 1
  savedAt: number
  sessions: LanSessionRecord[]
}

/** SHA-256 digested with `digest('base64url')` is always 43 characters of [A-Za-z0-9_-]. */
const TOKEN_HASH_PATTERN = /^[A-Za-z0-9_-]{43}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function boundedString(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null
}

/**
 * Serialize the live sessions map for the on-disk sessions file. Only the
 * one-way token-hash (the map key) and the paired-device metadata are
 * written — session tokens never exist server-side, so the file cannot
 * leak them.
 */
export function serializeLanSessions(
  sessions: ReadonlyMap<string, LanSessionRecord>
): LanSessionsFile {
  return {
    version: 1,
    savedAt: Date.now(),
    sessions: [...sessions.values()].map((session) => ({ ...session }))
  }
}

/**
 * Restore sessions from a parsed sessions file: validates every record and
 * silently drops malformed entries and sessions that already expired. The
 * returned map is keyed by token hash, ready to seed the live sessions map.
 */
export function restoreLanSessions(raw: unknown, now: number): Map<string, LanSessionRecord> {
  const sessions = new Map<string, LanSessionRecord>()
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.sessions)) return sessions
  for (const entry of raw.sessions) {
    if (!isRecord(entry)) continue
    const tokenHash = boundedString(entry.tokenHash, 64)
    if (!tokenHash || !TOKEN_HASH_PATTERN.test(tokenHash)) continue
    const id = boundedString(entry.id, 128)
    const address = boundedString(entry.address, 64)
    const userAgent = typeof entry.userAgent === 'string' ? entry.userAgent.slice(0, 240) : null
    const createdAt = finiteNumber(entry.createdAt)
    const lastSeenAt = finiteNumber(entry.lastSeenAt)
    const expiresAt = finiteNumber(entry.expiresAt)
    if (!id || !address || userAgent === null || !isLanAccessLevel(entry.accessLevel)) continue
    if (createdAt === null || lastSeenAt === null || expiresAt === null) continue
    if (expiresAt <= now) continue
    sessions.set(tokenHash, {
      id,
      tokenHash,
      address,
      userAgent,
      createdAt,
      lastSeenAt,
      expiresAt,
      accessLevel: entry.accessLevel,
      ...(typeof entry.name === 'string' && entry.name.length > 0
        ? { name: entry.name.slice(0, 120) }
        : {})
    })
  }
  return sessions
}

/**
 * Build a Vue hash-router-safe pairing URL.
 * Prefer `#/text2image?pair=…` so the app boots on a real route.
 */
export function buildLanPairingUrl(baseUrl: string, pairingCode: string): string {
  const root = baseUrl.replace(/\/+$/, '')
  return `${root}/#/text2image?pair=${encodeURIComponent(pairingCode)}`
}

/**
 * Extract a one-time pairing code from a browser location-like object.
 * Supports:
 * - `#/text2image?pair=CODE` (preferred)
 * - `#pair=CODE` (legacy QR)
 * - `?pair=CODE` search params
 */
export function extractLanPairingCode(locationLike: {
  hash?: string
  search?: string
}): string | null {
  const search = typeof locationLike.search === 'string' ? locationLike.search : ''
  if (search) {
    const fromSearch = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get(
      'pair'
    )
    if (fromSearch?.trim()) return fromSearch.trim()
  }

  const hash = typeof locationLike.hash === 'string' ? locationLike.hash : ''
  if (!hash) return null
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return null

  // Preferred: /text2image?pair=CODE or text2image?pair=CODE
  const queryIndex = raw.indexOf('?')
  if (queryIndex >= 0) {
    const fromHashQuery = new URLSearchParams(raw.slice(queryIndex + 1)).get('pair')
    if (fromHashQuery?.trim()) return fromHashQuery.trim()
  }

  // Legacy: pair=CODE (entire hash is query-like)
  if (raw.includes('=') && !raw.startsWith('/')) {
    const fromLegacy = new URLSearchParams(raw).get('pair')
    if (fromLegacy?.trim()) return fromLegacy.trim()
  }

  return null
}
