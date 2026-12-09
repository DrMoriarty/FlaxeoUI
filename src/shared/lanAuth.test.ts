import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  hostMatchesAddress,
  isLoopbackAddress,
  isValidLanHostname,
  loopbackHostAllowed,
  loopbackOriginAllowed
} from './lanAuth.ts'

describe('LAN request validation', () => {
  it('recognizes loopback without trusting lookalike hosts', () => {
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true)
    assert.equal(loopbackHostAllowed('localhost:3000'), true)
    assert.equal(loopbackHostAllowed('127.0.0.1:3000'), true)
    assert.equal(loopbackHostAllowed('localhost.attacker.test'), false)
    assert.equal(isLoopbackAddress('127.255.255.255'), true)
    assert.equal(isLoopbackAddress('127.0.0.999'), false)
  })

  it('matches only the selected LAN address', () => {
    assert.equal(hostMatchesAddress('192.168.1.20:3443', '192.168.1.20'), true)
    assert.equal(hostMatchesAddress('192.168.1.21:3443', '192.168.1.20'), false)
  })

  it('validates strict hostnames only', () => {
    assert.equal(isValidLanHostname('vasya-ubuntu.local'), true)
    assert.equal(isValidLanHostname('Server-1.Example.Com'), true)
    assert.equal(isValidLanHostname(''), false)
    assert.equal(isValidLanHostname(undefined), false)
    assert.equal(isValidLanHostname('*.local'), false)
    assert.equal(isValidLanHostname('vasya_ubuntu.local'), false)
    assert.equal(isValidLanHostname('-bad-.local'), false)
    assert.equal(isValidLanHostname('bad..local'), false)
    assert.equal(isValidLanHostname('x'.repeat(254)), false)
  })

  it('accepts the configured hostname in Host header', () => {
    assert.equal(
      hostMatchesAddress('vasya-ubuntu.local:3001', '192.168.1.20', 'vasya-ubuntu.local'),
      true
    )
    assert.equal(
      hostMatchesAddress('VASYA-UBUNTU.LOCAL:3001', '192.168.1.20', 'vasya-ubuntu.local'),
      true
    )
    assert.equal(
      hostMatchesAddress('vasya-ubuntu.local', '192.168.1.20', 'vasya-ubuntu.local'),
      true
    )
  })

  it('rejects lookalike hostnames and subdomains', () => {
    assert.equal(hostMatchesAddress('evil.test:3001', '192.168.1.20', 'vasya-ubuntu.local'), false)
    assert.equal(
      hostMatchesAddress('sub.vasya-ubuntu.local:3001', '192.168.1.20', 'vasya-ubuntu.local'),
      false
    )
    assert.equal(
      hostMatchesAddress('vasya-ubuntu.local.evil.test:3001', '192.168.1.20', 'vasya-ubuntu.local'),
      false
    )
    assert.equal(
      hostMatchesAddress('vasya-ubuntu.local.attacker.test', '192.168.1.20', 'vasya-ubuntu.local'),
      false
    )
  })

  it('keeps IP-only behavior when hostname is absent or invalid', () => {
    assert.equal(hostMatchesAddress('vasya-ubuntu.local:3001', '192.168.1.20'), false)
    assert.equal(hostMatchesAddress('vasya-ubuntu.local:3001', '192.168.1.20', ''), false)
    assert.equal(hostMatchesAddress('vasya-ubuntu.local:3001', '192.168.1.20', '*.local'), false)
    assert.equal(hostMatchesAddress('192.168.1.20:3001', '192.168.1.20', '*.local'), true)
  })

  it('allows only loopback origins on the desktop listener', () => {
    assert.equal(loopbackOriginAllowed('null'), false)
    assert.equal(loopbackOriginAllowed('http://localhost:5173'), true)
    assert.equal(loopbackOriginAllowed('https://127.0.0.1:3000'), true)
    assert.equal(loopbackOriginAllowed('ftp://localhost'), false)
    assert.equal(loopbackOriginAllowed('http://localhost.attacker.test'), false)
    assert.equal(loopbackOriginAllowed('https://evil.example'), false)
  })
})
