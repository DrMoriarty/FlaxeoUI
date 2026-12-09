import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extensionsForCategory, filterByExtensions } from './modelFileExtensions.ts'

describe('model file extension filtering', () => {
  it('drops repository clutter for loras, keeps gguf/safetensors/pt', () => {
    const files = [
      'LICENSE',
      'README.md',
      'art/model.png',
      'weights/lora.gguf',
      'hero.SAFETENSORS',
      'old.pt'
    ]
    assert.deepEqual(filterByExtensions(files, extensionsForCategory('loras')), [
      'weights/lora.gguf',
      'hero.SAFETENSORS',
      'old.pt'
    ])
  })

  it('keeps only json for tokenizers', () => {
    const files = ['tokenizer.json', 'vocab.txt', 'merges.model', 'README']
    assert.deepEqual(filterByExtensions(files, extensionsForCategory('tokenizers')), [
      'tokenizer.json'
    ])
  })

  it('keeps safetensors/gguf and hides extensionless files for clip', () => {
    const files = ['clip.safetensors', 'clip.gguf', 'LICENSE', 'notes']
    assert.deepEqual(filterByExtensions(files, extensionsForCategory('clip')), [
      'clip.safetensors',
      'clip.gguf'
    ])
  })

  it('shares the clip allow-list with clipG', () => {
    assert.deepEqual(extensionsForCategory('clipG'), extensionsForCategory('clip'))
  })

  it('admit nothing for unknown categories', () => {
    assert.deepEqual(filterByExtensions(['a.safetensors'], extensionsForCategory('unknown')), [])
  })
})
