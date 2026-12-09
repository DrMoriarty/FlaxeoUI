import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LAN_QUICK_SESSION_LIFETIME_MS,
  LAN_SECURE_SESSION_LIFETIME_MS,
  computeSessionRenewal,
  lanSessionLifetimeMs
} from './lan.ts'

const HOUR_MS = 60 * 60 * 1000

describe('LAN session lifetimes', () => {
  it('uses 8 h for HTTPS and 15 min for HTTP', () => {
    assert.equal(LAN_SECURE_SESSION_LIFETIME_MS, 8 * HOUR_MS)
    assert.equal(LAN_QUICK_SESSION_LIFETIME_MS, 15 * 60 * 1000)
    assert.equal(lanSessionLifetimeMs('https'), 8 * HOUR_MS)
    assert.equal(lanSessionLifetimeMs('http'), 15 * 60 * 1000)
  })
})

describe('computeSessionRenewal', () => {
  it('renews when less than half of the lifetime remains', () => {
    const now = 1_000_000
    const lifetime = 8 * HOUR_MS
    // 1 min left of an 8 h session — well under half
    const expiresAt = now + 60_000
    const renewal = computeSessionRenewal({ transport: 'https', now, expiresAt })
    assert.equal(renewal.renewed, true)
    assert.equal(renewal.lifetimeMs, lifetime)
    assert.equal(renewal.expiresAt, now + lifetime)
  })

  it('renews exactly below the half-lifetime boundary', () => {
    const now = 500_000
    const lifetime = 15 * 60 * 1000
    // Just under half remaining → renew
    const renewal = computeSessionRenewal({
      transport: 'http',
      now,
      expiresAt: now + Math.floor(lifetime / 2) - 1
    })
    assert.equal(renewal.renewed, true)
    assert.equal(renewal.expiresAt, now + lifetime)
  })

  it('does not renew when half or more of the lifetime remains', () => {
    const now = 2_000_000
    const lifetime = 8 * HOUR_MS
    const expiresAt = now + lifetime - 1 // almost the full lifetime left
    const renewal = computeSessionRenewal({ transport: 'https', now, expiresAt })
    assert.equal(renewal.renewed, false)
    assert.equal(renewal.expiresAt, expiresAt, 'expiresAt must stay untouched')
  })

  it('does not renew exactly at the half-lifetime boundary', () => {
    const now = 1_000
    const lifetime = 15 * 60 * 1000
    const renewal = computeSessionRenewal({
      transport: 'http',
      now,
      expiresAt: now + lifetime / 2
    })
    assert.equal(renewal.renewed, false)
    assert.equal(renewal.expiresAt, now + lifetime / 2)
  })

  it('returns 8 h for HTTPS and 15 min for HTTP when renewing', () => {
    const now = 42_000
    const https = computeSessionRenewal({ transport: 'https', now, expiresAt: now + 1 })
    assert.equal(https.renewed, true)
    assert.equal(https.lifetimeMs, 8 * HOUR_MS)
    assert.equal(https.expiresAt, now + 8 * HOUR_MS)

    const http = computeSessionRenewal({ transport: 'http', now, expiresAt: now + 1 })
    assert.equal(http.renewed, true)
    assert.equal(http.lifetimeMs, 15 * 60 * 1000)
    assert.equal(http.expiresAt, now + 15 * 60 * 1000)
  })

  it('does not renew an already expired session', () => {
    const now = 10_000
    const renewal = computeSessionRenewal({ transport: 'https', now, expiresAt: now - 1 })
    assert.equal(renewal.renewed, false)
    assert.equal(renewal.expiresAt, now - 1)
  })
})
