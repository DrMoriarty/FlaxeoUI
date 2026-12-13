import { execFile } from 'child_process'
import { promisify } from 'util'
import { assertFfmpegAvailable, type FfmpegProbe } from '../shared/ffmpegPreflight.ts'

const execFileAsync = promisify(execFile)

/** Successful probes are memoized — one `ffmpeg -version` per server lifetime. */
let ffmpegOk = false

async function probeFfmpeg(execPath: string): Promise<FfmpegProbe> {
  try {
    const { stdout, stderr } = await execFileAsync(execPath, ['-version'], {
      timeout: 10_000,
      windowsHide: true
    })
    return { path: execPath, versionOutput: `${stdout}\n${stderr}` }
  } catch (error) {
    // execFile rejects both for spawn-level failures (ENOENT / EACCES) and
    // non-zero exits; the partial stdio travels on the error object.
    const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
    return {
      path: execPath,
      versionOutput: `${err.stdout ?? ''}\n${err.stderr ?? ''}`,
      error: { code: err.code, message: err.message }
    }
  }
}

/**
 * Verify the `ffmpeg` executable is resolvable and launchable in the same
 * environment sd-cli will be spawned from — both inherit this process' env
 * (runCli spawns without a custom env), and sd-cli resolves FFmpeg the same
 * way (media_io.cpp). Throws the shared FFmpeg-required error so a video
 * job is rejected before any GPU work is scheduled.
 */
export async function ensureFfmpegAvailable(): Promise<void> {
  if (ffmpegOk) return
  const probe = await probeFfmpeg('ffmpeg')
  assertFfmpegAvailable(probe)
  ffmpegOk = true
}
