import type { AppContext } from './types'
import { listFiles, modelDirectory } from './utils'
import { extensionsForCategory, filterByExtensions } from '../shared/modelFileExtensions'

/** Avoid re-walking 16+ model trees on every poll; invalidate after downloads/convert. */
const MODELS_CACHE_TTL_MS = 8000

let modelsCache: { at: number; payload: Record<string, string[]> } | null = null

export function invalidateModelsCache(): void {
  modelsCache = null
}

export function buildModelsPayload(ctx: AppContext): Record<string, string[]> {
  const modelDir = (subdir: string) => modelDirectory(ctx, subdir)
  const files = (category: string, subdir: string) =>
    filterByExtensions(listFiles(modelDir(subdir)), extensionsForCategory(category))
  return {
    diffusion: files('diffusion', 'diffusion'),
    uncondDiffusion: files('uncondDiffusion', 'uncond_diffusion'),
    loras: files('loras', 'loras'),
    vae: files('vae', 'vae'),
    audioVae: files('audioVae', 'audio_vae'),
    llm: files('llm', 'llm'),
    llmVision: files('llmVision', 'llm_vision'),
    tokenizers: files('tokenizers', 'tokenizers'),
    t5xxl: files('t5xxl', 't5xxl'),
    embeddingsConnectors: files('embeddingsConnectors', 'embeddings_connectors'),
    clip: files('clip', 'clip'),
    clipG: files('clipG', 'clip'),
    clipVision: files('clipVision', 'clip_vision'),
    controlnet: files('controlnet', 'controlnet'),
    photomaker: files('photomaker', 'photomaker'),
    ipAdapter: files('ipAdapter', 'ip_adapter'),
    pulid: files('pulid', 'pulid'),
    upscale: files('upscale', 'upscale'),
    hiresUpscalers: files('hiresUpscalers', 'hires_upscalers'),
    taesd: files('taesd', 'taesd'),
    embeddings: files('embeddings', 'embeddings'),
    adetailer: files('adetailer', 'adetailer'),
    animatediff: files('animatediff', 'animatediff')
  }
}

export function getModelsPayload(ctx: AppContext, forceRefresh = false): Record<string, string[]> {
  if (!forceRefresh && modelsCache && Date.now() - modelsCache.at < MODELS_CACHE_TTL_MS) {
    return modelsCache.payload
  }
  const payload = buildModelsPayload(ctx)
  modelsCache = { at: Date.now(), payload }
  return payload
}
