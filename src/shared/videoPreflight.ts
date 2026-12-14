/**
 * Video-model preflight: Create's video mode (-M vid_gen) only runs native
 * video models (Wan/LTX/Hunyuan…) or an SD 1.5 checkpoint with an AnimateDiff
 * motion module (--motion-module). Every other diffusion family fails inside
 * sd-cli's weight loading, a minute or more in, with "requires a video or
 * dedicated DGL workflow" — all GPU time wasted. The server therefore rejects
 * those jobs *before* spawning sd-cli. This module holds the testable
 * decision logic on top of the model-family metadata the Model Hub already
 * resolves (src/shared/modelFamilies.ts); an unresolvable file name falls
 * back to sd-cli's own runtime error, classified by cliErrors.ts.
 */

import type { ModelFamily } from './modelFamilies.ts'

export const VIDEO_MOTION_REQUIRED_ERROR = 'VIDEO_MOTION_REQUIRED'

export function videoMotionRequiredMessage(): string {
  return (
    'Video mode needs a motion module: only native video models (Wan/LTX/Hunyuan) or an ' +
    "SD 1.5 checkpoint with an AnimateDiff motion module run in Create's video mode. " +
    'Pick a motion module in Video → settings, or switch to a native video model.'
  )
}

/**
 * Why a video job cannot run as submitted ('' when it can). Judged only when
 * the family is resolvable: an image-only family (SD 1.x / 2.x and friends)
 * needs an AnimateDiff motion module; native video families and unresolvable
 * names run as before.
 */
export function videoMotionIssue(
  family: ModelFamily | undefined,
  hasMotionModule: boolean
): string {
  if (!family || family.kind !== 'image' || hasMotionModule) return ''
  return videoMotionRequiredMessage()
}
