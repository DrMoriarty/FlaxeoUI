import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  extensionsForCategory,
  extensionsForDirectoryKey,
  filterByExtensions
} from './modelFileExtensions.ts'
import { MODEL_DIRECTORY_KEYS } from './storage.ts'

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

  it('keeps gguf esrgan upscalers for upscale and hiresUpscalers', () => {
    const files = ['2x-ESRGAN.gguf', 'README.md', 'notes.txt', 'upscale.safetensors']
    assert.deepEqual(filterByExtensions(files, extensionsForCategory('upscale')), [
      '2x-ESRGAN.gguf',
      'upscale.safetensors'
    ])
    assert.deepEqual(filterByExtensions(files, extensionsForCategory('hiresUpscalers')), [
      '2x-ESRGAN.gguf',
      'upscale.safetensors'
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

  it('resolves every snake_case model directory key to a non-empty allow-list', () => {
    for (const key of MODEL_DIRECTORY_KEYS) {
      const extensions = extensionsForDirectoryKey(key)
      assert.ok(extensions.length > 0, `no extension allow-list for directory key "${key}"`)
      // snake_case keys must land on the camelCase entries of MODEL_EXTENSIONS
      assert.deepEqual(
        extensions,
        extensionsForCategory(key.replace(/_([a-z])/g, (_, c) => c.toUpperCase()))
      )
    }
  })

  it('keeps only gguf for llm_vision via the directory key mapping', () => {
    assert.deepEqual(extensionsForDirectoryKey('llm_vision'), extensionsForCategory('llmVision'))
  })

  it('keeps gguf and safetensors for llm, drops repository clutter', () => {
    const files = [
      'gemma-2-2b-it-Q4_K_M.gguf',
      'gemma-2-2b-it_elm_bf16.safetensors',
      'LICENSE',
      'README.md',
      'notes'
    ]
    assert.deepEqual(filterByExtensions(files, extensionsForCategory('llm')), [
      'gemma-2-2b-it-Q4_K_M.gguf',
      'gemma-2-2b-it_elm_bf16.safetensors'
    ])
  })

  it('keeps only safetensors for embeddings_connectors via the directory key mapping', () => {
    assert.deepEqual(
      extensionsForDirectoryKey('embeddings_connectors'),
      extensionsForCategory('embeddingsConnectors')
    )
  })
})
