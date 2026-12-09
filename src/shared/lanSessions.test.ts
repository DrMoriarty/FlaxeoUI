import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { describe, it } from 'node:test'
import { restoreLanSessions, serializeLanSessions, type LanSessionRecord } from './lan.ts'

const NOW = 1_700_000_000_000

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('base64url')
}

function validRecord(overrides: Partial<LanSessionRecord> = {}): LanSessionRecord {
  return {
    id: 'device-1',
    tokenHash: hashToken('token-1'),
    address: '192.168.1.50',
    userAgent: 'Mozilla/5.0',
    createdAt: NOW - 60_000,
    lastSeenAt: NOW - 30_000,
    expiresAt: NOW + 60_000,
    accessLevel: 'generation',
    ...overrides
  }
}

describe('serializeLanSessions', () => {
  it('writes only token hashes and metadata — never the token itself', () => {
    const token = 'super-secret-session-token-value'
    const sessions = new Map<string, LanSessionRecord>([
      [hashToken(token), validRecord({ tokenHash: hashToken(token) })]
    ])
    const json = JSON.stringify(serializeLanSessions(sessions))
    assert.ok(!json.includes(token), 'raw token must not appear in the file')
    assert.ok(
      !json.includes(Buffer.from(token).toString('base64')),
      'base64 of token must not appear'
    )
    assert.ok(
      !json.includes(crypto.createHash('sha256').update(token).digest('hex')),
      'hex digest must not appear'
    )
    // The one-way hash is the only trace of the token — as the map key.
    assert.ok(json.includes(hashToken(token)), 'token hash (map key) must be persisted')
  })

  it('produces a versioned document with plain record copies', () => {
    const record = validRecord()
    const file = serializeLanSessions(new Map([[record.tokenHash, record]]))
    assert.equal(file.version, 1)
    assert.deepEqual(file.sessions, [record])
    assert.notEqual(file.sessions[0], record, 'records must be copied, not referenced')
  })
})

describe('restoreLanSessions', () => {
  it('roundtrips valid records through serialize → JSON → restore', () => {
    const sessions = new Map<string, LanSessionRecord>([
      [hashToken('token-a'), validRecord({ tokenHash: hashToken('token-a'), id: 'a' })],
      [
        hashToken('token-b'),
        validRecord({
          tokenHash: hashToken('token-b'),
          id: 'b',
          address: '10.0.0.7',
          accessLevel: 'gallery',
          name: ' Alice '
        })
      ]
    ])
    const json = JSON.stringify(serializeLanSessions(sessions))
    const restored = restoreLanSessions(JSON.parse(json), NOW)
    assert.equal(restored.size, 2)
    assert.deepEqual(restored.get(hashToken('token-a')), sessions.get(hashToken('token-a')))
    assert.deepEqual(restored.get(hashToken('token-b')), sessions.get(hashToken('token-b')))
  })

  it('drops already-expired sessions (including exactly-at-expiry)', () => {
    const file = {
      version: 1,
      savedAt: NOW,
      sessions: [
        validRecord({ tokenHash: hashToken('live'), expiresAt: NOW + 1 }),
        validRecord({ tokenHash: hashToken('edge'), expiresAt: NOW }),
        validRecord({ tokenHash: hashToken('past'), expiresAt: NOW - 1 })
      ]
    }
    const restored = restoreLanSessions(file, NOW)
    assert.equal(restored.size, 1)
    assert.ok(restored.has(hashToken('live')))
  })

  it('drops malformed records but keeps valid siblings', () => {
    const good = validRecord({ tokenHash: hashToken('good') })
    const file = {
      version: 1,
      savedAt: NOW,
      sessions: [
        good,
        null,
        'nope',
        [],
        { ...good, tokenHash: 'not-a-hash' },
        { ...good, tokenHash: 42 },
        { ...good, id: '' },
        { ...good, address: '' },
        { ...good, userAgent: 7 },
        { ...good, createdAt: 'yesterday' },
        { ...good, lastSeenAt: Number.POSITIVE_INFINITY },
        { ...good, accessLevel: 'root' },
        { ...good, expiresAt: 'soon' }
      ]
    }
    const restored = restoreLanSessions(file, NOW)
    assert.equal(restored.size, 1)
    assert.deepEqual(restored.get(hashToken('good')), good)
  })

  it('returns an empty map for structurally wrong documents', () => {
    for (const raw of [null, 42, 'x', [], {}, { version: 2, sessions: [] }, { version: 1 }]) {
      assert.equal(restoreLanSessions(raw, NOW).size, 0, `raw: ${JSON.stringify(raw)}`)
    }
  })

  it('keeps the hash as the map key and tolerates duplicate hashes', () => {
    const record = validRecord()
    const file = { version: 1, savedAt: NOW, sessions: [record, { ...record, id: 'dup' }] }
    const restored = restoreLanSessions(file, NOW)
    assert.equal(restored.size, 1)
    assert.ok(restored.has(record.tokenHash))
    assert.equal(restored.get(record.tokenHash)?.id, 'dup', 'last duplicate wins')
  })

  it('normalizes optional name and over-long userAgent', () => {
    const file = {
      version: 1,
      savedAt: NOW,
      sessions: [
        validRecord({ name: 'Teammate', userAgent: 'U'.repeat(500) }),
        validRecord({ tokenHash: hashToken('no-name'), name: 123 })
      ]
    }
    const restored = restoreLanSessions(file, NOW)
    assert.equal(restored.get(validRecord().tokenHash)?.name, 'Teammate')
    assert.equal(restored.get(validRecord().tokenHash)?.userAgent?.length, 240)
    const noName = restored.get(hashToken('no-name'))
    assert.ok(noName)
    assert.equal(noName.name, undefined)
  })
})
