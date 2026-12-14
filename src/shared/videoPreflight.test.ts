import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { familyById, inferFamily } from './modelFamilies.ts'
import {
  VIDEO_MOTION_REQUIRED_ERROR,
  videoMotionIssue,
  videoMotionRequiredMessage
} from './videoPreflight.ts'

describe('video model preflight', () => {
  it('rejects a resolvable image-only family without a motion module', () => {
    assert.equal(inferFamily('v1-5-pruned-emaonly.safetensors')?.id, 'sd15')
    const issue = videoMotionIssue(familyById('sd15'), false)
    assert.match(issue, /Video mode needs a motion module/)
    assert.match(issue, /AnimateDiff motion module/)
    assert.match(issue, /Wan\/LTX\/Hunyuan/)
  })

  it('rejects image-only families inferred from the checkpoint file name', () => {
    const sd15 = inferFamily('dreamshaper_8.safetensors')
    assert.equal(sd15?.kind, 'image')
    assert.match(videoMotionIssue(sd15, false), /motion module/)
    assert.match(videoMotionIssue(familyById('sdxl'), false), /motion module/)
  })

  it('allows an SD 1.5 checkpoint that carries an AnimateDiff motion module', () => {
    assert.equal(videoMotionIssue(familyById('sd15'), true), '')
    assert.equal(videoMotionIssue(inferFamily('v1-5-pruned-emaonly.safetensors'), true), '')
  })

  it('allows native video families outright', () => {
    for (const id of ['wan21', 'wan22', 'ltx23', 'ltx25', 'hunyuan-video-15', 'animatediff']) {
      assert.equal(videoMotionIssue(familyById(id), false), '')
    }
  })

  it('falls back to the runtime error when the family is not resolvable', () => {
    assert.equal(inferFamily('mystery-checkpoint.safetensors'), undefined)
    assert.equal(videoMotionIssue(undefined, false), '')
    assert.equal(videoMotionIssue(undefined, true), '')
  })

  it('keeps a stable error code and message for the classifier', () => {
    assert.equal(VIDEO_MOTION_REQUIRED_ERROR, 'VIDEO_MOTION_REQUIRED')
    assert.match(videoMotionRequiredMessage(), /Video mode needs a motion module/)
    assert.match(videoMotionRequiredMessage(), /motion module in Video/)
  })
})
