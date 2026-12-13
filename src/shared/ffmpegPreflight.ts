/**
 * Video-output preflight: sd-cli muxes .mp4 video output through FFmpeg
 * (media_io.cpp) — avi/webm/webp output is written natively and needs no FFmpeg.
 * Without an FFmpeg binary in the environment that spawns sd-cli, an mp4
 * job's whole GPU pipeline runs (often minutes) and only the final save
 * fails with "media I/O failed" — all work lost. The server therefore
 * probes FFmpeg *before* scheduling GPU work for mp4 jobs. This module
 * holds the testable decision logic; `src/server/ffmpeg.ts` performs the
 * actual process probe and calls assertFfmpegAvailable() with its result.
 */

export const FFMPEG_REQUIRED_ERROR = 'FFMPEG_REQUIRED'

export interface FfmpegProbe {
  /** Candidate executable the probe ran (or intended to run). */
  path: string | null
  /** Combined stdout+stderr of `-version` — a real FFmpeg prints "ffmpeg version …". */
  versionOutput?: string
  /** Spawn/launch failure, e.g. ENOENT when the binary is not on PATH. */
  error?: { code?: string; message?: string }
}

export function ffmpegInstallHint(platform: string = process.platform): string {
  if (platform === 'win32') return '`winget install --id Gyan.FFmpeg`'
  if (platform === 'darwin') return '`brew install ffmpeg`'
  return '`sudo apt install ffmpeg`'
}

export function ffmpegRequiredMessage(platform: string = process.platform): string {
  return `FFmpeg is required for mp4 video output — install it (e.g. ${ffmpegInstallHint(platform)})`
}

/**
 * A probe counts as usable only when the process launched without error and
 * its output looks like an FFmpeg `-version` banner — this also rejects
 * PATH shims or broken packages that resolve but cannot answer.
 */
export function ffmpegProbeUsable(probe: FfmpegProbe): boolean {
  if (probe.error) return false
  if (!probe.versionOutput) return false
  return /ffmpeg version/i.test(probe.versionOutput)
}

/** Throws the user-facing FFmpeg-required error when the probe is not usable. */
export function assertFfmpegAvailable(
  probe: FfmpegProbe,
  platform: string = process.platform
): void {
  if (ffmpegProbeUsable(probe)) return
  const error = new Error(ffmpegRequiredMessage(platform)) as Error & { code: string }
  error.code = FFMPEG_REQUIRED_ERROR
  throw error
}
