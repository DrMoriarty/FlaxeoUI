/**
 * Regression: the upscaler selection (Options → Output, `upscaleModel`) must never
 * ride along on generate/img2img payloads — it belongs only to the dedicated Upscale
 * run (`/api/upscale`, which posts `upscaleModel` directly). Attaching it silently
 * made every img2img edit load (and fail on) the upscale model.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildGenerationPayload, type GenerationConfig } from './generationPayload.ts'
import { DEFAULT_MACHINE, DEFAULT_RUN, DEFAULT_SETUP } from './modelSetup.ts'

function config(overrides: Partial<GenerationConfig> = {}): GenerationConfig {
  return { ...DEFAULT_SETUP, ...DEFAULT_MACHINE, ...DEFAULT_RUN, ...overrides }
}

describe('generationPayload: upscaler stays off generate runs', () => {
  it('never carries upscaleModel, even when the setup has one selected', () => {
    const payload = buildGenerationPayload(
      config({ upscaleModel: 'models/upscale/4x-UltraSharp.pth' }),
      { prompt: 'a red fox' }
    )
    assert.equal('upscaleModel' in payload, false)
  })

  it('img2img (initImagePath) payloads do not grow an upscaleModel either', () => {
    const payload = buildGenerationPayload(
      config({ upscaleModel: 'models/upscale/4x-UltraSharp.pth', initImagePath: '/tmp/src.png' }),
      { prompt: 'edit the fox' }
    )
    assert.equal('upscaleModel' in payload, false)
  })

  it('still forwards neighbouring output options (taesd) unchanged', () => {
    const payload = buildGenerationPayload(config({ taesdModel: 'models/taesd/taesd' }), {
      prompt: 'a red fox'
    })
    assert.equal(payload.taesdModel, 'models/taesd/taesd')
  })
})

describe('generationPayload: hires target and DGL program fields', () => {
  it('carries hiresWidth/hiresHeight only when hires is on and sizes are set', () => {
    const payload = buildGenerationPayload(
      config({ hiresEnabled: true, hiresWidth: 2048, hiresHeight: 1536 }),
      { prompt: 'a red fox' }
    )
    assert.equal(payload.hiresWidth, 2048)
    assert.equal(payload.hiresHeight, 1536)
    const off = buildGenerationPayload(config({ hiresEnabled: false, hiresWidth: 2048 }), {
      prompt: 'a red fox'
    })
    assert.equal(off.hiresWidth, undefined)
    assert.equal(off.hiresHeight, undefined)
  })

  it('carries the DGL options only when set', () => {
    const payload = buildGenerationPayload(
      config({
        dglScript: 'story.dgl',
        dglArgs: 'STEPS=8',
        dglRunOnce: false,
        dglAutoDl: true,
        dglDownloadThreads: 16
      }),
      { prompt: 'a red fox' }
    )
    assert.equal(payload.dglScript, 'story.dgl')
    assert.equal(payload.dglArgs, 'STEPS=8')
    assert.equal(payload.dglRunOnce, false)
    assert.equal(payload.dglAutoDl, true)
    assert.equal(payload.dglDownloadThreads, 16)
    assert.equal(payload.dglInputs, undefined)
    const plain = buildGenerationPayload(config(), { prompt: 'a red fox' })
    assert.equal(plain.dglScript, undefined)
    assert.equal(plain.dglRunOnce, undefined)
  })
})
