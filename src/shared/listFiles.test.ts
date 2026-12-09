import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { listFiles } from '../shared/listFiles.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flaxeo-listfiles-'))
const models = path.join(root, 'models')
fs.mkdirSync(path.join(models, 'sub'), { recursive: true })
fs.writeFileSync(path.join(models, 'real.gguf'), '')
fs.writeFileSync(path.join(models, 'sub', 'inner.gguf'), '')

// Symlinks need privileges on some Windows setups — probe once and skip if unavailable.
let canSymlink = true
try {
  fs.symlinkSync('real.gguf', path.join(models, 'probe.gguf'), 'file')
  fs.unlinkSync(path.join(models, 'probe.gguf'))
} catch {
  canSymlink = false
}
if (canSymlink) {
  fs.symlinkSync('real.gguf', path.join(models, 'linked.gguf'), 'file')
  fs.symlinkSync('sub', path.join(models, 'linked-dir'), 'dir')
  fs.symlinkSync(models, path.join(models, 'loop'), 'dir') // cycle back to models/
  fs.symlinkSync('missing.gguf', path.join(models, 'broken.gguf'), 'file')
}

after(() => fs.rmSync(root, { recursive: true, force: true }))

describe('listFiles symlink handling', () => {
  it('includes real files recursively', { skip: !canSymlink }, () => {
    const files = listFiles(models).map((file) => file.replace(/\\/g, '/'))
    assert.deepEqual(files, ['linked-dir/inner.gguf', 'linked.gguf', 'real.gguf', 'sub/inner.gguf'])
  })

  it('ignores symlink cycles instead of hanging', { skip: !canSymlink }, () => {
    const files = listFiles(models).map((file) => file.replace(/\\/g, '/'))
    assert.equal(
      files.some((file) => file.startsWith('loop/')),
      false
    )
    assert.equal(files.length, 4)
  })

  it('skips broken symlinks', { skip: !canSymlink }, () => {
    const files = listFiles(models).map((file) => file.replace(/\\/g, '/'))
    assert.equal(files.includes('broken.gguf'), false)
  })

  it('returns empty list for a missing directory', () => {
    assert.deepEqual(listFiles(path.join(root, 'nope')), [])
  })
})
