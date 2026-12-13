/**
 * Golden CLI arg vectors for multi-mode fixtures (no GPU / no filesystem model resolution).
 * Locks the pure arg builders used by image / inpaint / video / upscale routes.
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  addGenerationArgs,
  addHardwareArgs,
  addOptionalArgs,
  pushArg,
  pushNumericArg,
  resolveInpaintStrength,
  resolveVideoOutputFormat,
  videoOutputFilename
} from './sdArgHelpers.ts'
import { collectOutputFilenames } from './outputFilenames.ts'

function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  return idx >= 0 ? args[idx + 1] : undefined
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag)
}

describe('golden: text2image core args', () => {
  it('matches stable snapshot for standard t2i body', () => {
    const args: string[] = []
    const body = {
      prompt: 'a red fox',
      negative_prompt: 'blur',
      steps: 8,
      cfg_scale: 1,
      width: 1024,
      height: 1024,
      seed: 123,
      samplingMethod: 'euler',
      scheduler: 'discrete',
      cacheMode: 'easycache',
      cacheOption: 'threshold=0.2',
      diffusionFa: true,
      streamLayers: true,
      maxVram: -1,
      threads: 8
    }

    addGenerationArgs(args, body, '/tmp/out/gen.png', {
      width: 1024,
      height: 1024,
      cfg: 7,
      multiple: 64
    })
    addOptionalArgs(args, body)
    addHardwareArgs(args, body, String(body.prompt))

    assert.equal(flagValue(args, '-p'), 'a red fox')
    assert.equal(flagValue(args, '-n'), 'blur')
    assert.equal(flagValue(args, '--steps'), '8')
    assert.equal(flagValue(args, '--cfg-scale'), '1')
    assert.equal(flagValue(args, '-W'), '1024')
    assert.equal(flagValue(args, '-H'), '1024')
    assert.equal(flagValue(args, '-s'), '123')
    assert.equal(flagValue(args, '-o'), '/tmp/out/gen.png')
    assert.equal(flagValue(args, '--sampling-method'), 'euler')
    assert.equal(flagValue(args, '--scheduler'), 'discrete')
    assert.equal(flagValue(args, '--cache-mode'), 'easycache')
    assert.equal(flagValue(args, '--cache-option'), 'threshold=0.2')
    assert.ok(hasFlag(args, '--diffusion-fa'))
    assert.ok(hasFlag(args, '--stream-layers'))
    assert.equal(flagValue(args, '--max-vram'), '-1')
    assert.equal(flagValue(args, '--threads'), '8')
  })
})

describe('golden: inpaint args', () => {
  it('includes strength and core generation flags', () => {
    const args: string[] = []
    const body = {
      prompt: 'fix wall',
      steps: 20,
      cfg_scale: 7,
      width: 768,
      height: 512,
      seed: 7,
      strength: 0.65,
      diffusionFa: true,
      offloadToCpu: true
    }

    args.push('-i', '/tmp/init.png')
    args.push('--mask', '/tmp/mask.png')
    args.push('--strength', String(resolveInpaintStrength(body)))
    addGenerationArgs(args, body, '/tmp/out/inpaint.png', {
      width: 1024,
      height: 1024,
      cfg: 7,
      multiple: 64
    })
    addOptionalArgs(args, body)
    addHardwareArgs(args, body, String(body.prompt))

    assert.equal(flagValue(args, '-i'), '/tmp/init.png')
    assert.equal(flagValue(args, '--mask'), '/tmp/mask.png')
    assert.equal(flagValue(args, '--strength'), '0.65')
    assert.equal(flagValue(args, '-W'), '768')
    assert.equal(flagValue(args, '-H'), '512')
    assert.ok(hasFlag(args, '--diffusion-fa'))
    assert.ok(hasFlag(args, '--offload-to-cpu'))
  })

  it('falls back to img2imgStrength then CLI default 0.75', () => {
    assert.equal(resolveInpaintStrength({ img2imgStrength: 0.4 }), 0.4)
    assert.equal(resolveInpaintStrength({ strength: '0.9', img2imgStrength: 0.2 }), 0.9)
    assert.equal(resolveInpaintStrength({}), 0.75)
    assert.equal(resolveInpaintStrength({ strength: 1.5 }), 1)
    assert.equal(resolveInpaintStrength({ strength: -1 }), 0)
  })
})

describe('golden: AnimateDiff video args', () => {
  it('uses motion-module without flow-shift', () => {
    const args: string[] = ['-M', 'vid_gen', '-m', '/models/diffusion/sd15.safetensors']
    const body = {
      motionModulePath: '/models/animatediff/mm_sd15_v3.safetensors',
      video_frames: 16,
      fps: 8,
      cfg_scale: 8,
      width: 512,
      height: 512,
      steps: 20,
      prompt: 'a red apple',
      samplingMethod: 'euler',
      scheduler: 'discrete'
    }
    args.push('--motion-module', String(body.motionModulePath))
    addGenerationArgs(args, body, '/tmp/out.mp4', {
      width: 512,
      height: 512,
      cfg: 8,
      multiple: 64
    })
    args.push('--video-frames', String(body.video_frames))
    args.push('--fps', String(body.fps))
    // AnimateDiff path must not force flow-shift
    assert.equal(args.includes('--flow-shift'), false)
    assert.equal(flagValue(args, '--motion-module'), '/models/animatediff/mm_sd15_v3.safetensors')
    assert.equal(flagValue(args, '--video-frames'), '16')
    assert.equal(flagValue(args, '--fps'), '8')
    assert.equal(flagValue(args, '--cfg-scale'), '8')
  })
})

describe('golden: video args', () => {
  it('builds vid_gen shape with frames, fps, flow-shift, high-noise', () => {
    const args: string[] = ['-M', 'vid_gen']
    const body = {
      prompt: 'camera pan over mountains',
      steps: 20,
      cfg_scale: 6,
      width: 832,
      height: 480,
      seed: 99,
      video_frames: 33,
      fps: 24,
      flow_shift: 3,
      highNoiseSteps: 10,
      highNoiseCfg: 3.5,
      highNoiseSampler: 'euler',
      moeBoundary: 0.875,
      vaceStrength: 1,
      diffusionFa: true
    }

    args.push('-i', '/tmp/start.png')
    args.push('--end-img', '/tmp/end.png')
    args.push('--control-video', '/tmp/frames')
    addGenerationArgs(args, body, '/tmp/out/video.mp4', {
      width: 832,
      height: 480,
      cfg: 6,
      multiple: 16
    })
    args.push('--video-frames', String(body.video_frames))
    args.push('--fps', String(body.fps))
    args.push('--flow-shift', String(body.flow_shift))
    pushNumericArg(args, '--vace-strength', body.vaceStrength, (v) => v > 0)
    pushNumericArg(args, '--moe-boundary', body.moeBoundary, (v) => v !== 0)
    pushArg(args, '--high-noise-cfg-scale', body.highNoiseCfg)
    pushArg(args, '--high-noise-steps', body.highNoiseSteps)
    pushArg(args, '--high-noise-sampling-method', body.highNoiseSampler)
    addOptionalArgs(args, body)
    addHardwareArgs(args, body, String(body.prompt))

    assert.equal(args[0], '-M')
    assert.equal(args[1], 'vid_gen')
    assert.equal(flagValue(args, '-i'), '/tmp/start.png')
    assert.equal(flagValue(args, '--end-img'), '/tmp/end.png')
    assert.equal(flagValue(args, '--control-video'), '/tmp/frames')
    assert.equal(flagValue(args, '--video-frames'), '33')
    assert.equal(flagValue(args, '--fps'), '24')
    assert.equal(flagValue(args, '--flow-shift'), '3')
    assert.equal(flagValue(args, '--high-noise-steps'), '10')
    assert.equal(flagValue(args, '--high-noise-cfg-scale'), '3.5')
    assert.equal(flagValue(args, '--high-noise-sampling-method'), 'euler')
    assert.equal(flagValue(args, '--moe-boundary'), '0.875')
    assert.equal(flagValue(args, '--vace-strength'), '1')
    assert.equal(flagValue(args, '-W'), '832')
    assert.equal(flagValue(args, '-H'), '480')
  })
})

describe('golden: video output format', () => {
  /** Mirror of runVideoJob's filename → addGenerationArgs `-o` path. */
  function videoArgs(body: Record<string, unknown>): string[] {
    const format = resolveVideoOutputFormat(body)
    const filename = videoOutputFilename('video', 123, format)
    const args: string[] = ['-M', 'vid_gen']
    addGenerationArgs(args, body, `/tmp/out/${filename}`, {
      width: 832,
      height: 480,
      cfg: 6,
      multiple: 16
    })
    return args
  }

  it('avi format produces a .avi -o path (native sd-cli output)', () => {
    const args = videoArgs({
      prompt: 'a fish',
      videoFormat: 'avi',
      videoFrames: 33,
      fps: 24
    })
    assert.equal(flagValue(args, '-o'), '/tmp/out/video_123.avi')
  })

  it('webm format produces a .webm -o path', () => {
    const args = videoArgs({
      prompt: 'a fish',
      videoFormat: 'webm',
      videoFrames: 33,
      fps: 24
    })
    assert.equal(flagValue(args, '-o'), '/tmp/out/video_123.webm')
  })

  it('webp format produces an animated .webp -o path', () => {
    const args = videoArgs({
      prompt: 'a fish',
      videoFormat: 'webp',
      videoFrames: 33,
      fps: 24
    })
    assert.equal(flagValue(args, '-o'), '/tmp/out/video_123.webp')
  })

  it('missing, unknown or sd-cli-unsupported values stay on the mp4 default', () => {
    assert.equal(resolveVideoOutputFormat({}), 'mp4')
    assert.equal(resolveVideoOutputFormat({ videoFormat: '' }), 'mp4')
    assert.equal(resolveVideoOutputFormat({ videoFormat: 42 }), 'mp4')
    // sd-cli cannot write gif: given `-o x.gif` it silently saves `x.gif.avi`
    assert.equal(resolveVideoOutputFormat({ videoFormat: 'gif' }), 'mp4')
    assert.equal(resolveVideoOutputFormat({ video_format: 'gif' }), 'mp4')
    assert.equal(resolveVideoOutputFormat({ videoFormat: ' GIF ' }), 'mp4')
    const args = videoArgs({ prompt: 'a fish', videoFormat: 'gif' })
    assert.equal(flagValue(args, '-o'), '/tmp/out/video_123.mp4')
  })
})

describe('golden: collectOutputFilenames (tolerant output search)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flaxeo-outputs-'))

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  function touch(name: string): string {
    fs.writeFileSync(path.join(tmpRoot, name), 'x')
    return name
  }

  it('returns the exact output file when it exists', () => {
    touch('video_1.mp4')
    assert.deepEqual(collectOutputFilenames(path.join(tmpRoot, 'video_1.mp4'), 1), ['video_1.mp4'])
  })

  it('falls back to the sd-cli-appended container suffix: video_1.gif → video_1.gif.avi', () => {
    touch('video_1.gif.avi')
    assert.deepEqual(collectOutputFilenames(path.join(tmpRoot, 'video_1.gif'), 1), [
      'video_1.gif.avi'
    ])
  })

  it('prefers the exact file over suffixed siblings and skips directories', () => {
    touch('video_2.gif.avi')
    touch('video_2.gif')
    assert.deepEqual(collectOutputFilenames(path.join(tmpRoot, 'video_2.gif'), 1), ['video_2.gif'])
    const nested = path.join(tmpRoot, 'video_3.webm')
    fs.mkdirSync(nested)
    touch('video_3.webm.avi')
    assert.deepEqual(collectOutputFilenames(nested, 1), ['video_3.webm.avi'])
    fs.rmSync(nested, { recursive: true, force: true })
  })

  it('does not match unrelated files without a suffix separator', () => {
    touch('video_not_match.gif.avi')
    assert.deepEqual(collectOutputFilenames(path.join(tmpRoot, 'video_missing.gif'), 1), [])
  })

  it('still collects legacy _1,_2 siblings for multi-file batches', () => {
    touch('video_4.png')
    touch('video_4_1.png')
    touch('video_4_2.png')
    assert.deepEqual(collectOutputFilenames(path.join(tmpRoot, 'video_4.png'), 3), [
      'video_4.png',
      'video_4_1.png',
      'video_4_2.png'
    ])
  })
})

describe('golden: adetailer post-gen args', () => {
  it('appends --ad-model and extra-ad-args when enabled', async () => {
    const { addAdetailerArgs } = await import('./sdArgHelpers.ts')
    const args: string[] = ['-M', 'img_gen']
    addAdetailerArgs(args, {
      adetailerEnabled: true,
      adetailerModelPath: '/models/adetailer/face_yolov8n.safetensors',
      adetailerPrompt: '[PROMPT], detailed face',
      adetailerConfidence: 0.3,
      adetailerDenoisingStrength: 0.4,
      adetailerInpaintWidth: 512,
      adetailerInpaintHeight: 512
    })
    assert.ok(args.includes('--ad-model'))
    assert.equal(args[args.indexOf('--ad-model') + 1], '/models/adetailer/face_yolov8n.safetensors')
    assert.ok(args.includes('--ad-prompt'))
    assert.ok(args.includes('--extra-ad-args'))
  })
})

describe('golden: upscale args', () => {
  it('builds -M upscale with model and hardware', () => {
    const args: string[] = [
      '-M',
      'upscale',
      '-i',
      '/tmp/src.png',
      '-o',
      '/tmp/out/upscale.png',
      '--upscale-model',
      '/models/upscale/4x.esrgon.pth'
    ]
    const body = {
      upscaleRepeats: 2,
      upscaleTileSize: 512,
      offloadToCpu: true,
      diffusionFa: true,
      streamLayers: true,
      maxVram: -1,
      threads: 4
    }

    const repeats = parseInt(String(body.upscaleRepeats), 10)
    if (Number.isFinite(repeats) && repeats > 1) args.push('--upscale-repeats', String(repeats))
    const tileSize = parseInt(String(body.upscaleTileSize), 10)
    if (Number.isFinite(tileSize) && tileSize > 0)
      args.push('--upscale-tile-size', String(tileSize))
    addHardwareArgs(args, body)

    assert.equal(args[0], '-M')
    assert.equal(args[1], 'upscale')
    assert.equal(flagValue(args, '--upscale-model'), '/models/upscale/4x.esrgon.pth')
    assert.equal(flagValue(args, '--upscale-repeats'), '2')
    assert.equal(flagValue(args, '--upscale-tile-size'), '512')
    assert.ok(hasFlag(args, '--offload-to-cpu'))
    assert.ok(hasFlag(args, '--stream-layers'))
    assert.equal(flagValue(args, '--max-vram'), '-1')
  })
})

describe('golden: hardware Low VRAM profile flags', () => {
  it('emits offload + stream + max-vram auto', () => {
    const args: string[] = []
    addHardwareArgs(args, {
      offloadToCpu: true,
      streamLayers: true,
      maxVram: -1,
      diffusionFa: true
    })
    assert.ok(hasFlag(args, '--offload-to-cpu'))
    assert.ok(hasFlag(args, '--stream-layers'))
    assert.equal(flagValue(args, '--max-vram'), '-1')
    assert.ok(hasFlag(args, '--diffusion-fa'))
  })

  it('keeps diffusion-fa when prompt has lora tokens (Vulkan / Anima)', () => {
    const args: string[] = []
    addHardwareArgs(args, { diffusionFa: true }, 'portrait <lora:style:0.8>')
    assert.equal(hasFlag(args, '--diffusion-fa'), true)
  })
})
