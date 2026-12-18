/**
 * PiD tensor-name normalization for downloaded safetensors files.
 *
 * The Model Hub's `pid` pack ships a SceneWorks conversion whose tensor keys
 * are stored WITHOUT the `net.` prefix that stable-diffusion.cpp uses to
 * detect the PiD family (`patch_blocks.0...` instead of
 * `net.patch_blocks.0...`), so loading fails with "cannot identify model
 * family". After a download lands, the server rewrites the safetensors
 * header — adding the `net.` prefix to every tensor key. Tensor data is
 * never touched: data_offsets are relative to the data section, so they stay
 * byte-identical while only the header (and therefore its length) changes.
 *
 * Files that already carry the prefix (the nvfp4 variants) and files of any
 * other family (`model.diffusion_model.*`, …) are left alone. A file whose
 * header references data past EOF (truncated download — sd.cpp
 * model_loader.cpp:301) is rejected here too, never rewritten.
 *
 * This module is isomorphic (imported by both tsconfig projects): no fs, no
 * Buffer — bytes come in as Uint8Array, header length parsing uses DataView.
 */

/** Top-level prefixes of every tensor in an unprefixed PiD file (461 tensors
 * in the SceneWorks conversion all fall under one of these). The trailing
 * dot marks a namespace; a tensor stored directly under the bare name
 * (`pit_lq_gate`, `y_pos_embedding`) matches too. */
export const PID_TENSOR_PREFIXES = [
  'patch_blocks.',
  'pixel_blocks.',
  'lq_proj.',
  't_embedder.',
  'y_embedder.',
  's_embedder.',
  'final_layer.',
  'pit_lq_gate.',
  'pixel_embedder.',
  'y_pos_embedding.'
] as const

export const NET_PREFIX = 'net.'

export interface SafetensorsTensor {
  key: string
  dtype: string
  shape: number[]
  /** [start, end] byte offsets relative to the start of the data section. */
  dataOffsets: [number, number]
}

export interface SafetensorsHeader {
  /** `__metadata__` map when the header declares one, else null. */
  metadata: Record<string, string> | null
  tensors: SafetensorsTensor[]
}

export type SafetensorsHeaderParse =
  | { ok: true; header: SafetensorsHeader }
  | { ok: false; reason: string }

/** Read the 8-byte little-endian JSON-header length that opens every
 * safetensors file. Returns null for anything that is not plausibly a
 * safetensors header (e.g. a GGUF magic or a truncated file). */
export function safetensorsHeaderLength(bytes: Uint8Array): number | null {
  if (bytes.length < 8) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const length = view.getBigUint64(0, true)
  // Number is exact below 2^53 — safetensors headers are megabytes at most.
  if (length > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(length)
}

/** Parse and validate the JSON header of a safetensors file.
 * `dataLength` is the size of the data section (file size − 8 − header
 * length); every data_offsets pair must fit inside it, so a truncated
 * download is caught before anything is rewritten. */
export function parseSafetensorsHeader(
  jsonText: string,
  dataLength: number
): SafetensorsHeaderParse {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return { ok: false, reason: 'header is not valid JSON' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'header is not a JSON object' }
  }
  const raw = parsed as Record<string, unknown>

  let metadata: Record<string, string> | null = null
  const tensorEntries = Object.entries(raw).filter(([key]) => key !== '__metadata__')
  if (Object.prototype.hasOwnProperty.call(raw, '__metadata__')) {
    const value = raw['__metadata__']
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, reason: '__metadata__ is not an object' }
    }
    metadata = {}
    for (const [metaKey, metaValue] of Object.entries(value as Record<string, unknown>)) {
      if (typeof metaValue !== 'string')
        return { ok: false, reason: '__metadata__ value is not a string' }
      metadata[metaKey] = metaValue
    }
  }

  const tensors: SafetensorsTensor[] = []
  for (const [key, value] of tensorEntries) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, reason: `tensor "${key}" is not an object` }
    }
    const entry = value as Record<string, unknown>
    if (typeof entry.dtype !== 'string') {
      return { ok: false, reason: `tensor "${key}" has no dtype` }
    }
    if (
      !Array.isArray(entry.shape) ||
      entry.shape.some((dim) => typeof dim !== 'number' || !Number.isInteger(dim) || dim < 0)
    ) {
      // An empty shape is a valid scalar tensor (e.g. lq_proj gate log_alpha).
      return { ok: false, reason: `tensor "${key}" has an invalid shape` }
    }
    const offsets = entry.data_offsets
    if (
      !Array.isArray(offsets) ||
      offsets.length !== 2 ||
      offsets.some((o) => typeof o !== 'number' || !Number.isInteger(o) || o < 0)
    ) {
      return { ok: false, reason: `tensor "${key}" has invalid data_offsets` }
    }
    const [start, end] = offsets as [number, number]
    if (start > end || end > dataLength) {
      return {
        ok: false,
        reason: `tensor "${key}" data_offsets [${start}, ${end}] exceed the data section (${dataLength} bytes) — truncated file`
      }
    }
    tensors.push({
      key,
      dtype: entry.dtype,
      shape: entry.shape as number[],
      dataOffsets: [start, end]
    })
  }

  return { ok: true, header: { metadata, tensors } }
}

/** Does this key look like a PiD tensor without the `net.` prefix? */
export function isUnprefixedPidTensorKey(key: string): boolean {
  return (PID_TENSOR_PREFIXES as readonly string[]).some(
    (prefix) => key.startsWith(prefix) || key === prefix.slice(0, -1)
  )
}

export type PidTensorPlan =
  | { action: 'rename'; tensors: SafetensorsTensor[]; renamed: number }
  | { action: 'skip'; reason: 'not-pid' | 'already-prefixed' }

/** Decide what to do with a parsed header: rename PiD tensor keys to the
 * `net.`-prefixed form, or leave the file alone.
 *
 * Rules:
 * - every key must already be `net.`-prefixed (nvfp4 variants) → skip;
 * - every key must be an unprefixed PiD key (SceneWorks conversion) → rename;
 * - any foreign key (`model.diffusion_model.*`, …) or a mix of prefixed and
 *   unprefixed keys → skip — the file is not a clean unprefixed PiD file. */
export function planPidTensorRename(header: SafetensorsHeader): PidTensorPlan {
  const tensors = header.tensors
  if (tensors.length === 0) return { action: 'skip', reason: 'not-pid' }
  const prefixed = tensors.filter((tensor) => tensor.key.startsWith(NET_PREFIX)).length
  const unprefixedPid = tensors.filter((tensor) => isUnprefixedPidTensorKey(tensor.key)).length
  if (prefixed > 0) return { action: 'skip', reason: 'already-prefixed' }
  if (unprefixedPid < tensors.length) return { action: 'skip', reason: 'not-pid' }
  return {
    action: 'rename',
    tensors: tensors.map((tensor) => ({ ...tensor, key: `${NET_PREFIX}${tensor.key}` })),
    renamed: tensors.length
  }
}

/** Serialize a header back to safetensors JSON: `__metadata__` first (when
 * present), then the tensors in the given order. The data section is copied
 * byte-for-byte by the caller, so data_offsets stay as-is — they are
 * relative to the data section, and only the header length changes. */
export function serializeSafetensorsHeader(header: SafetensorsHeader): string {
  const out: Record<string, unknown> = {}
  if (header.metadata) out['__metadata__'] = header.metadata
  for (const tensor of header.tensors) {
    out[tensor.key] = {
      dtype: tensor.dtype,
      shape: tensor.shape,
      data_offsets: [tensor.dataOffsets[0], tensor.dataOffsets[1]]
    }
  }
  return JSON.stringify(out)
}

/** One-call header transform used by the server after a download: parse the
 * JSON header, decide, and produce the rewritten JSON when the file is an
 * unprefixed PiD file. `dataLength` guards against truncated downloads. */
export type PidSafetensorsHeaderResult =
  | { action: 'rename'; json: string; renamed: number }
  | { action: 'skip'; reason: 'not-pid' | 'already-prefixed' }
  | { action: 'invalid'; reason: string }

export function buildPidNormalizedSafetensorsHeader(
  jsonText: string,
  dataLength: number
): PidSafetensorsHeaderResult {
  const parsed = parseSafetensorsHeader(jsonText, dataLength)
  if (!parsed.ok) return { action: 'invalid', reason: parsed.reason }
  const plan = planPidTensorRename(parsed.header)
  if (plan.action === 'skip') return { action: 'skip', reason: plan.reason }
  return {
    action: 'rename',
    renamed: plan.renamed,
    json: serializeSafetensorsHeader({ metadata: parsed.header.metadata, tensors: plan.tensors })
  }
}
