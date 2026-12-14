import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LAN_ACCESS_LEVELS,
  classifyLanEndpoint,
  evaluateLanRequest,
  isCanonicalLanMediaId,
  isLanRequestAllowed,
  lanAccessIncludes,
  type LanAccessLevel,
  type LanEndpointClass,
  type LanPolicyDecision
} from './lanPolicy.ts'

function expectClass(
  endpointClass: LanEndpointClass,
  endpoints: ReadonlyArray<readonly [string, string]>
): void {
  for (const [method, path] of endpoints) {
    assert.equal(classifyLanEndpoint(method, path), endpointClass, `${method} ${path}`)
  }
}

describe('LAN endpoint policy', () => {
  it('defines the access-level hierarchy', () => {
    assert.deepEqual(LAN_ACCESS_LEVELS, ['generation', 'gallery', 'control', 'admin'])
    assert.equal(lanAccessIncludes('generation', 'generation'), true)
    assert.equal(lanAccessIncludes('generation', 'gallery'), false)
    assert.equal(lanAccessIncludes('gallery', 'generation'), true)
    assert.equal(lanAccessIncludes('gallery', 'control'), false)
    assert.equal(lanAccessIncludes('control', 'gallery'), true)
    assert.equal(lanAccessIncludes(null, 'generation'), false)
  })

  it('ranks admin above every other level', () => {
    assert.equal(lanAccessIncludes('admin', 'generation'), true)
    assert.equal(lanAccessIncludes('admin', 'gallery'), true)
    assert.equal(lanAccessIncludes('admin', 'control'), true)
    assert.equal(lanAccessIncludes('admin', 'admin'), true)
    assert.equal(lanAccessIncludes('generation', 'admin'), false)
    assert.equal(lanAccessIncludes('gallery', 'admin'), false)
    assert.equal(lanAccessIncludes('control', 'admin'), false)
    assert.equal(lanAccessIncludes(null, 'admin'), false)
    assert.equal(lanAccessIncludes(undefined, 'admin'), false)
  })

  it('lets admin sessions reach every non-public endpoint class', () => {
    const allowed = (method: string, path: string): boolean =>
      isLanRequestAllowed({ method, path, paired: true, accessLevel: 'admin' })
    assert.equal(allowed('GET', '/api/models'), true)
    assert.equal(allowed('POST', '/api/generate-cli'), true)
    assert.equal(allowed('GET', '/api/gallery'), true)
    assert.equal(allowed('DELETE', '/api/media/media_01'), true)
    assert.equal(allowed('POST', '/api/stop'), true)
    assert.equal(allowed('POST', '/api/library/save'), true)
    assert.equal(allowed('GET', '/api/sessions/ses-abc'), true)
    assert.equal(allowed('GET', '/output/gen_123.png'), true)
  })

  it('makes only the exact authentication pairs public', () => {
    expectClass('public', [
      ['GET', '/api/auth/status'],
      ['POST', '/api/auth/pair']
    ])

    assert.equal(classifyLanEndpoint('POST', '/api/auth/status'), null)
    assert.equal(classifyLanEndpoint('GET', '/api/auth/pair'), null)
    assert.equal(classifyLanEndpoint('GET', '/api/auth/logout'), null)
  })

  it('classifies the paired generation allowlist', () => {
    expectClass('generation', [
      ['GET', '/api/models'],
      ['GET', '/api/remote/status'],
      ['POST', '/api/generate-cli'],
      ['POST', '/api/inpaint'],
      ['POST', '/api/generate-video'],
      ['POST', '/api/upscale'],
      ['POST', '/api/adetailer'],
      ['POST', '/api/cancel'],
      ['POST', '/api/cancel-cli'],
      ['GET', '/api/preview-image'],
      ['GET', '/api/generation/progress'],
      ['POST', '/api/image/params'],
      ['GET', '/api/export-image'],
      ['POST', '/api/auth/logout'],
      ['GET', '/output/gen_123.png'],
      ['GET', '/output/gen_123.avif'],
      ['HEAD', '/output/video_123.mp4'],
      ['GET', '/api/media/123e4567-e89b-12d3-a456-426614174000/content'],
      ['GET', '/api/media/media_01/export']
    ])
  })

  it('classifies thumbnail requests like output files', () => {
    expectClass('generation', [
      ['GET', '/thumbs/gen_1.webp'],
      ['HEAD', '/thumbs/gen_1.png']
    ])
    assert.equal(classifyLanEndpoint('POST', '/thumbs/gen_1.webp'), null)
    assert.equal(classifyLanEndpoint('GET', '/thumbs/video_1.mp4'), null)
    // Traversal and encoded separators must never classify.
    assert.equal(classifyLanEndpoint('GET', '/thumbs/../image.png'), null)
    assert.equal(classifyLanEndpoint('GET', '/thumbs/..%2fimage.png'), null)
    const thumbAllowed = (method: string, path: string, accessLevel: LanAccessLevel): boolean =>
      isLanRequestAllowed({ method, path, paired: true, accessLevel })
    assert.equal(thumbAllowed('GET', '/thumbs/gen_1.webp', 'generation'), true)
    assert.equal(thumbAllowed('GET', '/thumbs/gen_1.webp', 'gallery'), true)
  })

  it('adds gallery listing only at gallery level', () => {
    expectClass('gallery', [['GET', '/api/gallery']])
    assert.equal(classifyLanEndpoint('POST', '/api/gallery'), null)
  })

  it('classifies only ID-based deletion and explicit control routes as control', () => {
    expectClass('control', [
      ['DELETE', '/api/media/media_01'],
      ['GET', '/api/status'],
      ['POST', '/api/stop'],
      ['GET', '/api/logs'],
      ['GET', '/api/logs/stream'],
      ['POST', '/api/logs/clear']
    ])

    assert.equal(classifyLanEndpoint('POST', '/api/media/media_01'), null)
    assert.equal(classifyLanEndpoint('DELETE', '/api/media/media_01/content'), null)
    assert.equal(classifyLanEndpoint('POST', '/api/delete'), null)
  })

  it('uses strict canonical media IDs', () => {
    const valid = [
      'a',
      'media_01',
      'a-b_c-9',
      '123e4567-e89b-12d3-a456-426614174000',
      'a'.repeat(64)
    ]
    const invalid = [
      '',
      'Media_01',
      '-media',
      'media-',
      '_media',
      'media_',
      'a'.repeat(65),
      '.',
      '..',
      'a.b',
      'a/b',
      'a%2fb',
      'a b',
      'caf\u00e9'
    ]

    for (const id of valid) assert.equal(isCanonicalLanMediaId(id), true, id)
    for (const id of invalid) assert.equal(isCanonicalLanMediaId(id), false, id)
  })

  it('rejects non-canonical and malformed method/path variants', () => {
    const rejected: ReadonlyArray<readonly [string, string]> = [
      ['get', '/api/models'],
      ['Get', '/api/models'],
      ['GET', '/API/models'],
      ['GET', '/api/Models'],
      ['GET', '/api/models/'],
      ['GET', '/api//models'],
      ['GET', '//api/models'],
      ['GET', '/api%2fmodels'],
      ['GET', '/api%2Fmodels'],
      ['GET', '/api%5cmodels'],
      ['GET', '/api\\models'],
      ['GET', '/api/./models'],
      ['GET', '/api/x/../models'],
      ['GET', '/api/models?refresh=1'],
      ['GET', 'api/models'],
      ['GET ', '/api/models'],
      ['HEAD', '/api/models'],
      ['OPTIONS', '/api/models']
    ]

    for (const [method, path] of rejected) {
      assert.equal(classifyLanEndpoint(method, path), null, `${method} ${path}`)
    }
    assert.equal(classifyLanEndpoint('GET', '/api/models\0'), null)
    assert.equal(classifyLanEndpoint(undefined, '/api/models'), null)
    assert.equal(classifyLanEndpoint('GET', undefined), null)
  })

  it('never classifies sensitive desktop and internal routes', () => {
    const forbidden: ReadonlyArray<readonly [string, string]> = [
      ['POST', '/api/backend/capabilities'],
      ['POST', '/api/backend/releases'],
      ['POST', '/api/backend/detect'],
      ['POST', '/api/backend/devices'],
      ['POST', '/api/downloads/clear-completed'],
      ['GET', '/api/file'],
      ['POST', '/api/open-folder'],
      ['GET', '/api/network/status'],
      ['GET', '/api/internal/lan'],
      ['POST', '/api/internal/lan/rotate'],
      ['GET', '/output/../image.png'],
      ['GET', '/api/unknown']
    ]

    for (const [method, path] of forbidden) {
      assert.equal(classifyLanEndpoint(method, path), null, `${method} ${path}`)
    }
  })

  it('requires pairing and enforces cumulative access levels', () => {
    const allowedAt = (
      accessLevel: LanAccessLevel,
      method: string,
      path: string,
      paired = true
    ): boolean => isLanRequestAllowed({ method, path, paired, accessLevel })

    assert.equal(allowedAt('generation', 'GET', '/api/auth/status', false), true)
    assert.equal(allowedAt('generation', 'POST', '/api/auth/pair', false), true)
    assert.equal(allowedAt('generation', 'GET', '/api/models', false), false)
    assert.equal(allowedAt('generation', 'GET', '/api/models'), true)
    assert.equal(allowedAt('generation', 'GET', '/api/gallery'), false)
    assert.equal(allowedAt('gallery', 'GET', '/api/models'), true)
    assert.equal(allowedAt('gallery', 'GET', '/api/gallery'), true)
    assert.equal(allowedAt('gallery', 'POST', '/api/stop'), false)
    assert.equal(allowedAt('control', 'GET', '/api/gallery'), true)
    assert.equal(allowedAt('control', 'POST', '/api/stop'), true)
    assert.equal(allowedAt('control', 'GET', '/api/backend/config'), false)
    // Quantization is admin-level: model conversion rewrites files under models/.
    assert.equal(allowedAt('control', 'POST', '/api/convert'), false)
    assert.equal(allowedAt('admin', 'GET', '/api/models'), true)
    assert.equal(allowedAt('admin', 'GET', '/api/gallery'), true)
    assert.equal(allowedAt('admin', 'POST', '/api/stop'), true)
    assert.equal(allowedAt('admin', 'GET', '/api/backend/config'), true)
    assert.equal(allowedAt('admin', 'POST', '/api/convert'), true)
  })

  it('returns actionable deny decisions for middleware', () => {
    assert.deepEqual(
      evaluateLanRequest({
        method: 'GET',
        path: '/api/unknown',
        paired: true,
        accessLevel: 'control'
      }),
      { allowed: false, endpointClass: null, reason: 'unknown-endpoint' }
    )
    assert.deepEqual(
      evaluateLanRequest({
        method: 'GET',
        path: '/api/gallery',
        paired: false,
        accessLevel: 'gallery'
      }),
      { allowed: false, endpointClass: 'gallery', reason: 'pairing-required' }
    )
    assert.deepEqual(
      evaluateLanRequest({
        method: 'POST',
        path: '/api/stop',
        paired: true,
        accessLevel: 'gallery'
      }),
      { allowed: false, endpointClass: 'control', reason: 'insufficient-access' }
    )
  })

  it('still denies unknown and never-classified endpoints for admin sessions', () => {
    const denied = (method: string, path: string): LanPolicyDecision =>
      evaluateLanRequest({ method, path, paired: true, accessLevel: 'admin' })
    assert.deepEqual(denied('GET', '/api/unknown'), {
      allowed: false,
      endpointClass: null,
      reason: 'unknown-endpoint'
    })
    assert.deepEqual(denied('GET', '/api/internal/lan'), {
      allowed: false,
      endpointClass: null,
      reason: 'unknown-endpoint'
    })
    assert.deepEqual(denied('GET', '/api/models/'), {
      allowed: false,
      endpointClass: null,
      reason: 'unknown-endpoint'
    })
    assert.deepEqual(denied('GET', '/api/network/status'), {
      allowed: false,
      endpointClass: null,
      reason: 'unknown-endpoint'
    })
  })
})

describe('team library endpoints', () => {
  it('keeps persistent workflow image imports desktop-only', () => {
    for (const accessLevel of ['generation', 'gallery', 'control', 'admin'] as const) {
      assert.equal(
        isLanRequestAllowed({
          paired: true,
          accessLevel,
          method: 'POST',
          path: '/api/workflows/images'
        }),
        false
      )
    }
  })
  it('lets generation devices create in sessions but not edit the library', () => {
    const base = { paired: true, accessLevel: 'generation' as const }
    const allowed = (method: string, path: string): boolean =>
      isLanRequestAllowed({ ...base, method, path })
    assert.equal(allowed('GET', '/api/library'), true)
    assert.equal(allowed('POST', '/api/workflows/run'), true)
    assert.equal(allowed('POST', '/api/auth/profile'), true)
    assert.equal(allowed('POST', '/api/uploads'), true)
    assert.equal(allowed('GET', '/api/sessions'), true)
    assert.equal(allowed('GET', '/api/sessions/ses-abc'), true)
    assert.equal(allowed('POST', '/api/sessions/ses-abc/rows'), true)
    assert.equal(allowed('DELETE', '/api/sessions/ses-abc/rows/row-1'), true)
    assert.equal(allowed('DELETE', '/api/sessions/ses-abc'), false)
    assert.equal(allowed('GET', '/api/sessions/ses-abc/rows/../x'), false)
    assert.equal(allowed('POST', '/api/library/save'), false)
  })

  it('lets gallery devices delete sessions and control devices edit', () => {
    const gallery = { paired: true, accessLevel: 'gallery' as const }
    assert.equal(
      isLanRequestAllowed({ ...gallery, method: 'DELETE', path: '/api/sessions/ses-abc' }),
      true
    )
    assert.equal(
      isLanRequestAllowed({ ...gallery, method: 'POST', path: '/api/library/delete' }),
      false
    )
    const control = { paired: true, accessLevel: 'control' as const }
    assert.equal(
      isLanRequestAllowed({ ...control, method: 'POST', path: '/api/library/save' }),
      true
    )
  })

  it('keeps library settings below admin and opens engine probes to admin only', () => {
    const control = { paired: true, accessLevel: 'control' as const }
    assert.equal(
      isLanRequestAllowed({ ...control, method: 'POST', path: '/api/library/settings' }),
      false
    )
    assert.equal(
      isLanRequestAllowed({ ...control, method: 'GET', path: '/api/backend/devices' }),
      false
    )
    const admin = { paired: true, accessLevel: 'admin' as const }
    assert.equal(
      isLanRequestAllowed({ ...admin, method: 'POST', path: '/api/library/settings' }),
      true
    )
    assert.equal(
      isLanRequestAllowed({ ...admin, method: 'GET', path: '/api/backend/devices' }),
      true
    )
  })
})

describe('model library endpoints', () => {
  it('lets paired devices read model files but keeps the HF token below admin', () => {
    const base = { paired: true, accessLevel: 'control' as const }
    assert.equal(isLanRequestAllowed({ ...base, method: 'GET', path: '/api/models/files' }), true)
    assert.equal(
      isLanRequestAllowed({ ...base, method: 'GET', path: '/api/models/hf-token' }),
      false
    )
    assert.equal(
      isLanRequestAllowed({ ...base, method: 'POST', path: '/api/models/hf-token' }),
      false
    )
    const admin = { paired: true, accessLevel: 'admin' as const }
    assert.equal(
      isLanRequestAllowed({ ...admin, method: 'GET', path: '/api/models/hf-token' }),
      true
    )
    assert.equal(
      isLanRequestAllowed({ ...admin, method: 'POST', path: '/api/models/hf-token' }),
      true
    )
  })
})

describe('admin-class server configuration endpoints', () => {
  /** Every endpoint pair the admin level must be able to reach. */
  const adminEndpoints: ReadonlyArray<readonly [string, string]> = [
    ['GET', '/api/backend/config'],
    ['POST', '/api/backend/config'],
    ['POST', '/api/backend/set-active'],
    ['POST', '/api/backend/use-custom'],
    ['POST', '/api/backend/download'],
    ['POST', '/api/backend/remove'],
    ['POST', '/api/loaded-model'],
    ['POST', '/api/stop'],
    ['GET', '/api/models/hf-token'],
    ['POST', '/api/models/hf-token'],
    ['GET', '/api/models/civitai-token'],
    ['POST', '/api/models/civitai-token'],
    ['POST', '/api/models/download'],
    ['GET', '/api/downloads'],
    ['POST', '/api/downloads/dl_1700000000000_ab12cd/cancel'],
    ['POST', '/api/library/settings'],
    ['GET', '/api/backend/releases'],
    ['GET', '/api/backend/detect'],
    ['GET', '/api/backend/capabilities'],
    ['GET', '/api/backend/devices']
  ]

  it('admits a paired admin session to every configuration endpoint', () => {
    for (const [method, path] of adminEndpoints) {
      assert.equal(
        isLanRequestAllowed({ method, path, paired: true, accessLevel: 'admin' }),
        true,
        `${method} ${path}`
      )
    }
  })

  it('rejects lower access levels with insufficient-access', () => {
    for (const accessLevel of ['generation', 'gallery', 'control'] as const) {
      for (const [method, path] of adminEndpoints) {
        const decision = evaluateLanRequest({ method, path, paired: true, accessLevel })
        // /api/stop is control-class: control sessions may use it, admin too.
        const isStop = path === '/api/stop'
        if (accessLevel === 'control' && isStop) {
          assert.equal(decision.allowed, true, `${method} ${path} @ ${accessLevel}`)
          continue
        }
        assert.deepEqual(
          decision,
          {
            allowed: false,
            endpointClass: isStop ? 'control' : 'admin',
            reason: 'insufficient-access'
          },
          `${method} ${path} @ ${accessLevel}`
        )
      }
    }
  })

  it('stays closed without pairing and keeps malformed download ids unknown', () => {
    for (const [method, path] of adminEndpoints) {
      const decision = evaluateLanRequest({
        method,
        path,
        paired: false,
        accessLevel: 'admin'
      })
      if (path === '/api/stop') continue // control class, same pairing gate anyway
      assert.equal(decision.reason, 'pairing-required', `${method} ${path}`)
    }
    assert.equal(classifyLanEndpoint('POST', '/api/downloads/clear-completed/cancel'), null)
    assert.equal(classifyLanEndpoint('POST', '/api/downloads/a b/cancel'), null)
    assert.equal(classifyLanEndpoint('POST', '/api/downloads/dl_1/cancel'), null)
    assert.equal(classifyLanEndpoint('POST', '/api/downloads/dl_x/cancel'), null)
    assert.equal(classifyLanEndpoint('GET', '/api/downloads/dl_1700000000000_ab12cd/cancel'), null)
    assert.equal(
      classifyLanEndpoint('POST', '/api/downloads/dl_1700000000000_ab12cd/canceled'),
      null
    )
  })
})
