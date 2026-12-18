import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPidNormalizedSafetensorsHeader,
  isUnprefixedPidTensorKey,
  parseSafetensorsHeader,
  safetensorsHeaderLength,
  type SafetensorsHeader
} from './pidTensorNames.ts'

function dataViewFromBytes(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function headerLengthBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(8)
  dataViewFromBytes(bytes).setBigUint64(0, BigInt(length), true)
  return bytes
}

function pidHeaderJson(): string {
  // Mirrors the SceneWorks conversion (models/diffusion/pid_flux_2kto4k_v1pt5):
  // 461 tensors, empty metadata, keys without the net. prefix.
  return JSON.stringify({
    'patch_blocks.0.attn.qkv_x.weight': {
      dtype: 'BF16',
      shape: [3072, 3072],
      data_offsets: [0, 18874368]
    },
    'pixel_blocks.3.proj_out.bias': {
      dtype: 'F32',
      shape: [1152],
      data_offsets: [18874368, 18874824]
    },
    'lq_proj.weight': { dtype: 'BF16', shape: [1152, 1152], data_offsets: [18874824, 19136856] },
    't_embedder.0.weight': {
      dtype: 'BF16',
      shape: [1152, 1152],
      data_offsets: [19136856, 26551176]
    },
    'y_embedder.y_proj.fc1.weight': {
      dtype: 'BF16',
      shape: [4096, 2304],
      data_offsets: [26551176, 35445720]
    },
    's_embedder.0.weight': { dtype: 'BF16', shape: [1152], data_offsets: [35445720, 35446176] },
    'final_layer.linear.weight': {
      dtype: 'BF16',
      shape: [3072, 1152],
      data_offsets: [35446176, 42537348]
    },
    pit_lq_gate: { dtype: 'F32', shape: [1152], data_offsets: [42537348, 42537956] },
    'pixel_embedder.out.weight': {
      dtype: 'BF16',
      shape: [1152, 1152],
      data_offsets: [42537956, 45152028]
    },
    y_pos_embedding: { dtype: 'BF16', shape: [1, 3, 6, 7], data_offsets: [45152028, 45152030] }
  })
}

const PID_DATA_LENGTH = 45152030

describe('safetensorsHeaderLength', () => {
  it('reads the 8-byte little-endian header length', () => {
    assert.equal(safetensorsHeaderLength(headerLengthBytes(280)), 280)
    assert.equal(safetensorsHeaderLength(headerLengthBytes(0)), 0)
  })

  it('rejects short and absurd buffers', () => {
    assert.equal(safetensorsHeaderLength(new Uint8Array(4)), null)
    const huge = new Uint8Array(8)
    dataViewFromBytes(huge).setBigUint64(0, 2n ** 64n - 1n, true)
    assert.equal(safetensorsHeaderLength(huge), null)
  })
})

describe('parseSafetensorsHeader', () => {
  it('parses a valid header with metadata and tensors', () => {
    const parsed = parseSafetensorsHeader(
      JSON.stringify({
        __metadata__: { format: 'pt' },
        'lq_proj.weight': { dtype: 'F32', shape: [4], data_offsets: [0, 16] }
      }),
      16
    )
    assert.equal(parsed.ok, true)
    if (parsed.ok) {
      assert.deepEqual(parsed.header.metadata, { format: 'pt' })
      assert.equal(parsed.header.tensors.length, 1)
      assert.deepEqual(parsed.header.tensors[0].dataOffsets, [0, 16])
    }
  })

  it('rejects data_offsets past the data section (truncated download)', () => {
    const parsed = parseSafetensorsHeader(
      JSON.stringify({ 'lq_proj.weight': { dtype: 'F32', shape: [4], data_offsets: [0, 16] } }),
      12
    )
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.match(parsed.reason, /exceed the data section/)
  })

  it('rejects a header that is not JSON', () => {
    assert.equal(parseSafetensorsHeader('{oops', 16).ok, false)
  })
})

describe('isUnprefixedPidTensorKey', () => {
  it('recognizes the prefixes of the real PiD file', () => {
    assert.equal(isUnprefixedPidTensorKey('patch_blocks.0.attn.qkv_x.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('pixel_blocks.3.proj_out.bias'), true)
    assert.equal(isUnprefixedPidTensorKey('lq_proj.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('t_embedder.0.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('y_embedder.y_proj.fc1.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('s_embedder.0.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('final_layer.linear.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('pit_lq_gate'), true)
    assert.equal(isUnprefixedPidTensorKey('pixel_embedder.out.weight'), true)
    assert.equal(isUnprefixedPidTensorKey('y_pos_embedding'), true)
  })

  it('rejects foreign families and the prefixed form', () => {
    assert.equal(isUnprefixedPidTensorKey('model.diffusion_model.input_blocks.0.weight'), false)
    assert.equal(isUnprefixedPidTensorKey('net.patch_blocks.0.attn.qkv_x.weight'), false)
    assert.equal(isUnprefixedPidTensorKey('lq_projection.weight'), false)
  })
})

describe('buildPidNormalizedSafetensorsHeader', () => {
  it('renames an unprefixed PiD header: every key gains net., offsets stay valid', () => {
    const result = buildPidNormalizedSafetensorsHeader(pidHeaderJson(), PID_DATA_LENGTH)
    assert.equal(result.action, 'rename')
    if (result.action !== 'rename') return
    assert.equal(result.renamed, 10)

    const rewritten = JSON.parse(result.json) as Record<
      string,
      { dtype: string; shape: number[]; data_offsets: [number, number] }
    >
    const keys = Object.keys(rewritten)
    assert.equal(keys.length, 10)
    for (const key of keys) assert.ok(key.startsWith('net.'), `key ${key} lacks the net. prefix`)

    // Shape/dtype/offsets are byte-identical to the source header; offsets are
    // relative to the data section, which is copied verbatim — so they remain
    // valid for the new file (data starts right after the longer header).
    const original = JSON.parse(pidHeaderJson()) as Record<
      string,
      { dtype: string; shape: number[]; data_offsets: [number, number] }
    >
    let maxEnd = 0
    for (const [key, entry] of Object.entries(rewritten)) {
      const sourceKey = key.slice('net.'.length)
      assert.ok(sourceKey in original, `unexpected renamed key ${key}`)
      assert.deepEqual(entry, original[sourceKey])
      maxEnd = Math.max(maxEnd, entry.data_offsets[1])
    }
    assert.equal(maxEnd, PID_DATA_LENGTH)
    // Key order is preserved (safetensors readers expect offsets in file order).
    assert.deepEqual(
      keys,
      Object.keys(original).map((key) => `net.${key}`)
    )
    // Sanity: the rewritten header is at least as long, so the file grows and
    // the data section still ends at EOF.
    assert.ok(result.json.length >= pidHeaderJson().length)
  })

  it('keeps __metadata__ in the rewritten header', () => {
    const json = JSON.stringify({
      __metadata__: { format: 'pt' },
      'lq_proj.weight': { dtype: 'F32', shape: [4], data_offsets: [0, 16] }
    })
    const result = buildPidNormalizedSafetensorsHeader(json, 16)
    assert.equal(result.action, 'rename')
    if (result.action !== 'rename') return
    const rewritten = JSON.parse(result.json) as Record<string, unknown>
    assert.deepEqual(rewritten['__metadata__'], { format: 'pt' })
    assert.ok('net.lq_proj.weight' in rewritten)
  })

  it('skips a file that is already net.-prefixed (nvfp4 variants)', () => {
    const result = buildPidNormalizedSafetensorsHeader(
      JSON.stringify({
        'net.patch_blocks.0.attn.qkv_x.weight': {
          dtype: 'BF16',
          shape: [3072, 3072],
          data_offsets: [0, 18874368]
        },
        'net.y_pos_embedding': {
          dtype: 'BF16',
          shape: [1, 3, 6, 7],
          data_offsets: [18874368, 18874370]
        }
      }),
      18874370
    )
    assert.deepEqual(result, { action: 'skip', reason: 'already-prefixed' })
  })

  it('skips another family (model.diffusion_model.*) untouched', () => {
    const result = buildPidNormalizedSafetensorsHeader(
      JSON.stringify({
        'model.diffusion_model.input_blocks.0.0.weight': {
          dtype: 'F16',
          shape: [320, 4, 3, 3],
          data_offsets: [0, 23040]
        },
        'model.diffusion_model.output_blocks.10.2.proj_out.weight': {
          dtype: 'F16',
          shape: [320, 320],
          data_offsets: [23040, 46080]
        }
      }),
      46080
    )
    assert.deepEqual(result, { action: 'skip', reason: 'not-pid' })
  })

  it('never rewrites a truncated file (data_offsets past EOF)', () => {
    const truncated = buildPidNormalizedSafetensorsHeader(pidHeaderJson(), PID_DATA_LENGTH - 1)
    assert.equal(truncated.action, 'invalid')
    if (truncated.action === 'invalid') assert.match(truncated.reason, /truncated/)
    // And a bare offsets-past-EOF file does not produce a rename either.
    const edge = buildPidNormalizedSafetensorsHeader(
      JSON.stringify({ 'lq_proj.weight': { dtype: 'F32', shape: [4], data_offsets: [0, 16] } }),
      15
    )
    assert.notEqual(edge.action, 'rename')
  })

  it('rejects a malformed header instead of renaming', () => {
    assert.equal(buildPidNormalizedSafetensorsHeader('not json', 0).action, 'invalid')
    assert.equal(
      buildPidNormalizedSafetensorsHeader(JSON.stringify({ lq_proj: 7 }), 16).action,
      'invalid'
    )
  })
})

describe('parse → serialize round trip', () => {
  it('preserves the full parsed header content', () => {
    const parsed = parseSafetensorsHeader(pidHeaderJson(), PID_DATA_LENGTH)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    const header: SafetensorsHeader = parsed.header
    assert.equal(header.metadata, null)
    assert.equal(header.tensors.length, 10)
    const json = JSON.parse(pidHeaderJson()) as Record<string, unknown>
    for (const tensor of header.tensors) {
      assert.deepEqual(json[tensor.key], {
        dtype: tensor.dtype,
        shape: tensor.shape,
        data_offsets: tensor.dataOffsets
      })
    }
  })
})
