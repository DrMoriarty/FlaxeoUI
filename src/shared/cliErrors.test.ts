import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatHumanizedError, humanizeCliError } from './cliErrors.ts'
import { videoMotionRequiredMessage } from './videoPreflight.ts'

describe('humanizeCliError', () => {
  it('maps missing model', () => {
    const result = humanizeCliError({ error: 'MODEL_REQUIRED', message: 'No model selected' })
    assert.equal(result.title, 'No model selected')
    assert.match(result.detail, /diffusion model/i)
  })

  it('maps OOM', () => {
    const result = humanizeCliError('CUDA out of memory while allocating buffer')
    assert.equal(result.title, 'Out of memory')
    assert.match(result.hint || '', /Low VRAM/i)
  })

  it('maps a primary model file that was not found at launch', () => {
    const result = humanizeCliError(
      'MODEL_SYMLINK_OUTSIDE: Model file "wan/t2v.gguf" was not found under /home/u/models/diffusion. ' +
        'The file may be missing or renamed (Linux is case-sensitive).'
    )
    assert.equal(result.title, 'Model file not reachable')
    assert.match(result.detail, /missing|renamed/i)
    assert.doesNotMatch(result.detail || '', /symlink/i)
    assert.match(result.hint || '', /re-select/i)
  })

  it('maps missing VAE', () => {
    const result = humanizeCliError('failed to load vae from models/vae/ae.sft')
    assert.equal(result.title, 'VAE missing or failed')
  })

  it('maps the FFmpeg video preflight rejection', () => {
    const result = humanizeCliError(
      'FFMPEG_REQUIRED: FFmpeg is required for mp4 video output — install it (e.g. `sudo apt install ffmpeg`)'
    )
    assert.equal(result.title, 'FFmpeg is required')
    assert.match(result.detail, /FFmpeg is required for mp4 video output/)
    assert.match(result.hint || '', /no GPU time/i)
  })

  it('maps cancel', () => {
    const result = humanizeCliError('Cancelled by SIGTERM')
    assert.equal(result.title, 'Cancelled')
  })

  it('maps a bare GGML_ASSERT abort as a backend crash, not a cancel', () => {
    const result = humanizeCliError(
      [
        'CLI exited on SIGABRT (code null) — the backend crashed',
        'ggml_backend_sched: GGML_ASSERT(txt->ne[1] + img->ne[1] == pe->ne[3]) failed',
        'z_image.hpp:867'
      ].join('\n')
    )
    assert.equal(result.title, 'Backend crashed')
    assert.match(result.detail, /GGML_ASSERT\(txt->ne\[1\] \+ img->ne\[1\] == pe->ne\[3\]\)/)
    assert.match(result.detail, /z_image\.hpp:867/)
    assert.match(result.hint || '', /bug report/i)
  })

  it('maps an assert without a file location still as a crash', () => {
    const result = humanizeCliError('GGML_ASSERT(some_invariant) failed')
    assert.equal(result.title, 'Backend crashed')
    assert.match(result.detail, /some_invariant/)
  })

  it('classifies an OOM assert ahead of the crash branch', () => {
    const result = humanizeCliError(
      'GGML_ASSERT(ggml_can_multiply_tensor(dst, a, b)) failed: buffer size = 2.7 GB alloc'
    )
    assert.equal(result.title, 'Out of memory')
  })

  it('names a rejected flag', () => {
    const result = humanizeCliError(
      'CLI exited with code 1\nerror: unknown argument: --chroma-enable-t5-mask'
    )
    assert.equal(result.title, 'Backend rejected an option')
    assert.match(result.detail, /--chroma-enable-t5-mask/)
  })

  it('classifies a bare usage dump', () => {
    const result = humanizeCliError(
      'CLI exited with code 1\nusage: sd-cli [arguments]\n  -M, --mode [MODE]  run mode\n  --diffusion-model  path'
    )
    assert.equal(result.title, 'Backend rejected an option')
  })

  it('still classifies OOM ahead of the new branches', () => {
    const result = humanizeCliError(
      'error: CUDA out of memory while allocating buffer\nusage: sd-cli [arguments]\n  -M, --mode [MODE]'
    )
    assert.equal(result.title, 'Out of memory')
  })

  it('formats with hint', () => {
    const text = formatHumanizedError(humanizeCliError('MODEL_REQUIRED'))
    assert.match(text, /No model selected/)
    assert.match(text, /Model Hub|Models/i)
  })

  it('maps concurrent generation busy', () => {
    const result = humanizeCliError('GENERATION_BUSY: Another generation is already running')
    assert.equal(result.title, 'Already generating')
    assert.match(result.hint || '', /cancel/i)
  })

  it('maps OOM from CLI exit tail', () => {
    const result = humanizeCliError(
      'CLI exited with code 1\nloading model...\nCUDA out of memory while allocating buffer'
    )
    assert.equal(result.title, 'Out of memory')
  })

  it('maps a safetensors header pointing past the file as a corrupted model', () => {
    // Truncated download: header lists 365 tensors, data_offsets run past EOF
    // (file is 2.6 GB instead of 4.2 GB) — sd-cli dies at model_loader.cpp:301.
    const result = humanizeCliError(
      "CLI exited with code 1\nload_tensors: data offsets out of bounds for tensor 'model.diffusion_model.output_blocks.10.0.out_layers.3.weight'"
    )
    assert.equal(result.title, 'Corrupted model file')
    assert.match(result.detail, /safetensors header/i)
    assert.match(
      result.detail,
      /model\.diffusion_model\.output_blocks\.10\.0\.out_layers\.3\.weight/
    )
    assert.match(result.hint || '', /download/i)
  })

  it('keeps the corrupted-file branch ahead of OOM and the fallback', () => {
    // The raw text contains "out of bounds" — must not drift into the OOM
    // classifier, and never into the generic "Generation failed" fallback.
    const result = humanizeCliError(
      "error: data offsets out of bounds for tensor 'blocks.0.weight'\nGGML_ASSERT: failed to allocate buffer"
    )
    assert.equal(result.title, 'Corrupted model file')
  })

  it('maps write EPIPE as backend death (often LoRA/OOM)', () => {
    const result = humanizeCliError('Error: write EPIPE')
    assert.equal(result.title, 'Backend process died')
    assert.match(result.hint || '', /LoRA/i)
  })

  it('maps explicit LoRA failure text', () => {
    const result = humanizeCliError('failed to load lora anima.safetensors')
    assert.equal(result.title, 'LoRA load failed')
  })

  it('maps a no-op upscale (model failed to load, image written unchanged)', () => {
    const result = humanizeCliError(
      'UPSCALE_MODEL_FAILED: Upscale model failed to load — the output is identical to the input. ' +
        'The model may use an unsupported architecture (sd.cpp supports ESRGAN-format models). ' +
        '(load_upscale_model: unable to load model from models/upscale/4x-UltraSharpV2.pth)'
    )
    assert.equal(result.title, 'Upscale model failed to load')
    assert.match(result.detail, /unchanged/i)
    assert.match(result.hint || '', /ESRGAN/i)
  })

  it('maps a raw untagged load failure in the generate/img2img path', () => {
    // No UPSCALE_MODEL_FAILED tag here (generate path does no log snooping):
    // the file exists, sd.cpp just failed to load it — must not become
    // "Upscale model missing".
    const result = humanizeCliError(
      'load_upscale_model: unable to load model from models/upscale/4x-DAT2.pth'
    )
    assert.equal(result.title, 'Upscale model failed to load')
    assert.match(result.detail, /could not load/i)
    assert.match(result.hint || '', /ESRGAN/i)
  })

  it('keeps the genuinely absent upscale model as "missing"', () => {
    const result = humanizeCliError(
      'UPSCALE_MODEL_REQUIRED: Place an ESRGAN or MoSR model in models/upscale.'
    )
    assert.equal(result.title, 'Upscale model missing')
  })

  it('keeps the no-op upscale case ahead of the generic missing-model text', () => {
    // The raw log line mentions models/upscale — it must not become "Upscale model missing"
    const result = humanizeCliError(
      'UPSCALE_MODEL_FAILED: load_upscale_model: unable to load model from models/upscale/bad.pth'
    )
    assert.equal(result.title, 'Upscale model failed to load')
  })
})

describe('missing backend binary', () => {
  it('says the backend is missing instead of blaming model files', () => {
    const human = humanizeCliError(
      'spawn C:\\data\\backend\\custom\\sd-cli.exe ENOENT\n[CLI-GEN] Args: --diffusion-model x.gguf'
    )
    assert.equal(human.title, 'Backend not installed')
    assert.equal(
      humanizeCliError('spawn /opt/flaxeo/backend/sd-cli ENOENT').title,
      'Backend not installed'
    )
    assert.equal(
      humanizeCliError('error: model file x.gguf: No such file').title,
      'Model file not found'
    )
  })
})

describe('classification from error lines, not the log header', () => {
  // Regression: the error tail used to include the spawn header block, whose
  // "Command: /home/.../sd-cli" line tripped the "Backend not ready" catch-all
  // on the bare word sd-cli — hiding the real failure.
  const incidentRaw = [
    'CLI exited with code 1',
    '[E] generate failed: this model requires a video or dedicated DGL workflow',
    '================================================================================',
    '[12:00:01] [CLI-VIDEO] Command: /home/u/FlaxeoUI/backend/custom/sd-cli',
    '[12:00:01] [CLI-VIDEO] Args: -m wan2.1_t2v.gguf -M t2v -W 832 -H 480 --video-frames 81',
    '[12:00:01] [CLI-VIDEO] Working directory: /home/u/FlaxeoUI/backend/custom',
    '[12:00:05] [CLI-VIDEO] EXIT: 1'
  ].join('\n')

  it('does not report Backend not ready for the video-mode incident', () => {
    const result = humanizeCliError(incidentRaw)
    assert.notEqual(result.title, 'Backend not ready')
    assert.notEqual(result.title, 'Backend not installed')
    assert.equal(result.title, 'Video mode needs a motion module')
    assert.match(result.detail, /motion module/)
  })

  it('does not fire from a bare header naming the sd-cli path', () => {
    const result = humanizeCliError(
      '[12:00:01] [CLI-GEN] Command: /home/u/FlaxeoUI/backend/custom/sd-cli'
    )
    assert.notEqual(result.title, 'Backend not ready')
  })

  it('still reports Backend not ready for a genuine missing-binary error', () => {
    const result = humanizeCliError(
      'error: backend binary is missing or invalid for the active backend: sd-cli'
    )
    assert.equal(result.title, 'Backend not ready')
    assert.match(result.hint || '', /Settings → Backend/)
  })

  it('still reports Backend not ready without an error-line prefix', () => {
    const result = humanizeCliError('sd-cli binary not found in the active backend folder')
    assert.equal(result.title, 'Backend not ready')
  })

  it('classifies the incident from the [E] line, not the header', () => {
    const result = humanizeCliError(incidentRaw)
    assert.equal(result.title, 'Video mode needs a motion module')
  })
})

describe("AnimateDiff in Create's video mode", () => {
  const sdCppError = '[E] generate failed: this model requires a video or dedicated DGL workflow'

  it('classifies the bare sd.cpp error', () => {
    const result = humanizeCliError(sdCppError)
    assert.equal(result.title, 'Video mode needs a motion module')
    assert.match(result.detail, /AnimateDiff motion module/)
    assert.match(result.detail, /Wan\/LTX\/Hunyuan/)
    assert.match(result.detail, /Create's video mode/)
  })

  it('classifies with surrounding log-tail noise', () => {
    const result = humanizeCliError(
      [
        'CLI exited with code 1',
        '[E] generate failed: this model requires a video or dedicated DGL workflow',
        '================================================================================',
        '[12:00:01] [CLI-VIDEO] Command: /home/u/FlaxeoUI/backend/custom/sd-cli',
        '[12:00:01] [CLI-VIDEO] Args: -m rv_v6_b1.safetensors -M vid_gen -W 512 -H 512 --video-frames 16 --motion-module /home/u/FlaxeoUI/models/animatediff/mm_sd15_v3.safetensors',
        '[12:00:05] [CLI-VIDEO] EXIT: 1'
      ].join('\n')
    )
    assert.equal(result.title, 'Video mode needs a motion module')
    assert.match(result.hint || '', /AnimateDiff motion module/)
    assert.match(result.hint || '', /Video workspace/)
  })

  it('classifies the error: prefixed variant without the [E] tag', () => {
    const result = humanizeCliError(
      'error: generate failed: this model requires a video or dedicated DGL workflow'
    )
    assert.equal(result.title, 'Video mode needs a motion module')
  })

  it('classifies the sd.cpp "video model" wording variant', () => {
    const result = humanizeCliError(
      '[E] generate failed: this model requires a video-model or dedicated DGL workflow'
    )
    assert.equal(result.title, 'Video mode needs a motion module')
  })

  it('classifies the server preflight code for an image-only model without a motion module', () => {
    const result = humanizeCliError(`VIDEO_MOTION_REQUIRED: ${videoMotionRequiredMessage()}`)
    assert.equal(result.title, 'Video mode needs a motion module')
    assert.match(result.detail, /AnimateDiff motion module/)
    assert.match(result.detail, /Wan\/LTX\/Hunyuan/)
    assert.match(result.hint || '', /Video workspace/)
  })

  it('does not fire on unrelated video errors', () => {
    assert.notEqual(
      humanizeCliError('[E] video output requires ffmpeg to write mp4').title,
      'Video mode needs a motion module'
    )
    assert.notEqual(
      humanizeCliError('usage: sd-cli [arguments]\n  -M, --mode [MODE]  run mode').title,
      'Video mode needs a motion module'
    )
  })
})
