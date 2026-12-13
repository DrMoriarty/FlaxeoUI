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
