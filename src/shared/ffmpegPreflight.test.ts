import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertFfmpegAvailable,
  FFMPEG_REQUIRED_ERROR,
  ffmpegProbeUsable,
  ffmpegRequiredMessage,
  type FfmpegProbe
} from './ffmpegPreflight.ts'

const usableProbe: FfmpegProbe = {
  path: '/usr/bin/ffmpeg',
  versionOutput: 'ffmpeg version 7.1.1-0ubuntu0.24.04 Copyright (c) 2000-2024 the FFmpeg developers'
}

const missingProbe: FfmpegProbe = {
  path: '/usr/bin/ffmpeg',
  error: { code: 'ENOENT', message: 'spawn /usr/bin/ffmpeg ENOENT' }
}

describe('ffmpegProbeUsable', () => {
  it('accepts a probe that ran and answered an ffmpeg banner', () => {
    assert.equal(ffmpegProbeUsable(usableProbe), true)
  })

  it('rejects a probe whose executable could not be launched (ENOENT)', () => {
    assert.equal(ffmpegProbeUsable(missingProbe), false)
  })

  it('rejects a probe with no output', () => {
    assert.equal(ffmpegProbeUsable({ path: 'ffmpeg' }), false)
  })

  it('rejects an executable that launched but is not ffmpeg', () => {
    assert.equal(
      ffmpegProbeUsable({ path: 'ffmpeg', versionOutput: 'not the tool you are looking for' }),
      false
    )
  })
})

describe('assertFfmpegAvailable', () => {
  it('does not throw on the success path (ffmpeg found and launchable)', () => {
    assert.doesNotThrow(() => assertFfmpegAvailable(usableProbe))
  })

  it('throws the FFmpeg-required error when the binary is not found — before any args are run', () => {
    let message = ''
    let code = ''
    try {
      assertFfmpegAvailable(missingProbe, 'linux')
    } catch (error) {
      message = (error as Error).message
      code = (error as Error & { code?: string }).code || ''
    }
    assert.match(message, /FFmpeg is required for mp4 video output/)
    assert.match(message, /sudo apt install ffmpeg/)
    assert.equal(code, FFMPEG_REQUIRED_ERROR)
  })

  it('throws the same error when the resolved binary is not ffmpeg', () => {
    assert.throws(
      () => assertFfmpegAvailable({ path: 'ffmpeg', versionOutput: 'garbage' }, 'linux'),
      /FFmpeg is required/
    )
  })

  it('gives a platform-appropriate install hint', () => {
    assert.match(ffmpegRequiredMessage('win32'), /winget/)
    assert.match(ffmpegRequiredMessage('darwin'), /brew/)
    assert.match(ffmpegRequiredMessage('linux'), /sudo apt install ffmpeg/)
  })

  it('defaults the message to the running platform', () => {
    assert.match(ffmpegRequiredMessage(), /FFmpeg is required for mp4 video output/)
  })
})
