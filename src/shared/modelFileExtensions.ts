/**
 * Per-category allow-lists of model file extensions, used to keep dropdown
 * payloads (built from recursive directory walks that follow symlinks) free of
 * repository clutter like README, LICENSE, *.md and *.png files.
 */
const MODEL_EXTENSIONS: Record<string, readonly string[]> = {
  diffusion: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  uncondDiffusion: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  vae: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  audioVae: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  t5xxl: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  clip: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  clipVision: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  controlnet: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  animatediff: ['safetensors', 'gguf', 'ckpt', 'pth', 'pt', 'bin'],
  loras: ['gguf', 'safetensors', 'pt'],
  adetailer: ['safetensors'],
  tokenizers: ['json'],
  llm: ['gguf', 'safetensors'],
  llmVision: ['gguf', 'safetensors'],
  upscale: ['safetensors', 'gguf', 'pth', 'pt', 'bin'],
  hiresUpscalers: ['safetensors', 'gguf', 'pth', 'pt', 'bin'],
  taesd: ['safetensors', 'pth', 'pt', 'bin'],
  photomaker: ['safetensors', 'pt', 'pth', 'gguf'],
  ipAdapter: ['safetensors', 'pt', 'pth', 'gguf'],
  pulid: ['safetensors', 'pt', 'pth', 'gguf'],
  embeddings: ['safetensors', 'pt', 'pth', 'gguf'],
  embeddingsConnectors: ['safetensors', 'pt', 'pth', 'gguf']
}

/** Extension allow-list for a models payload category; clipG reuses the clip list. */
export function extensionsForCategory(category: string): readonly string[] {
  return MODEL_EXTENSIONS[category === 'clipG' ? 'clip' : category] ?? []
}

/**
 * Extension allow-list for a model directory key (`MODEL_DIRECTORY_KEYS`,
 * snake_case, e.g. `uncond_diffusion`) — the same allow-lists the Options
 * dropdowns use, so the Models page file list matches what the backend can load.
 */
export function extensionsForDirectoryKey(directoryKey: string): readonly string[] {
  return extensionsForCategory(
    directoryKey.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase())
  )
}

/**
 * Keep only files whose extension is in the allow-list (case-insensitive).
 * Files without an extension are dropped.
 */
export function filterByExtensions(files: string[], extensions: readonly string[]): string[] {
  if (extensions.length === 0) return []
  const allowed = new Set(extensions.map((extension) => extension.toLowerCase()))
  return files.filter((file) => {
    const name = file.replace(/\\/g, '/').split('/').pop() || file
    const dot = name.lastIndexOf('.')
    return dot > 0 && allowed.has(name.slice(dot + 1).toLowerCase())
  })
}
