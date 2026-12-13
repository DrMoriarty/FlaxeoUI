/**
 * Online model sources (Hugging Face, Civitai): the shapes the Models page shows and the
 * pure rules for reading them. The server fetches; images are shown straight from the
 * source (hotlinked), never downloaded.
 */

export type HubSource = 'huggingface' | 'civitai'

export interface HubFileEntry {
  name: string
  size: number
  url: string
  /** Folder under models/ it most likely belongs in */
  category: string
}

export interface HubVersion {
  id: string
  name: string
  baseModel: string
  files: HubFileEntry[]
}

export interface HubItem {
  source: HubSource
  id: string
  name: string
  author: string
  /** Checkpoint, LoRA, GGUF repo… */
  type: string
  image: string
  page: string
  downloads: number
  /** Civitai lists files per version; Hugging Face files load on demand */
  versions: HubVersion[]
  /** Base model a quantized repo was made from (Hugging Face) */
  baseModel?: string
}

export interface FamilyImage {
  repo: string
  page: string
  image: string
}

/**
 * The Hugging Face repo that stands for each model family, as the primary source for
 * family pictures: works without GitHub and when upstream doc pages move or rename.
 * Every repo verified to exist on the Hugging Face API; the doc-page scan
 * (see src/server/routes/hub.ts) is only the fallback for families missing here.
 */
export const FAMILY_REPO: Record<string, string> = {
  /* Stable Diffusion */
  sd15: 'stable-diffusion-v1-5/stable-diffusion-v1-5',
  sdxl: 'stabilityai/stable-diffusion-xl-base-1.0',
  'sd-distilled': 'akleine/sdxs-512',
  sd3: 'stabilityai/stable-diffusion-3.5-large',
  /* FLUX */
  'flux1-dev': 'black-forest-labs/FLUX.1-dev',
  'flux1-schnell': 'black-forest-labs/FLUX.1-schnell',
  'flux-kontext': 'black-forest-labs/FLUX.1-Kontext-dev',
  'flux2-dev': 'black-forest-labs/FLUX.2-dev',
  'flux2-klein': 'black-forest-labs/FLUX.2-klein-4B',
  'flux3-klein': 'black-forest-labs/flux-3-image-klein',
  'flux3-klein-base': 'black-forest-labs/flux-3-image-klein-base',
  /* Qwen */
  'qwen-image': 'Qwen/Qwen-Image',
  'qwen-image-21': 'Qwen/Qwen-Image-2.1',
  'qwen-image-edit': 'Qwen/Qwen-Image-Edit',
  /* Other image */
  'z-image': 'Tongyi-MAI/Z-Image-Turbo',
  'z-image-l2p': 'zhen-nan/L2P',
  chroma: 'lodestones/Chroma',
  'chroma-radiance': 'lodestones/Chroma1-Radiance',
  krea2: 'krea/Krea-2-Raw',
  lens: 'Comfy-Org/Lens',
  ideogram4: 'ideogram-ai/ideogram-4-fp8',
  anima: 'circlestone-labs/Anima',
  minit2i: 'MiniT2I/MiniT2I',
  'moss-image': 'OpenMOSS-Team/MOSS-Image-Base',
  longcat: 'Comfy-Org/LongCat-Image',
  'longcat-edit': 'meituan-longcat/LongCat-Image-Edit-Turbo',
  'ovis-image': 'Comfy-Org/Ovis-Image',
  'ernie-image-turbo': 'Comfy-Org/ERNIE-Image',
  'ernie-image': 'Comfy-Org/ERNIE-Image',
  'boogu-image': 'Comfy-Org/Boogu-Image',
  'boogu-image-edit': 'Comfy-Org/Boogu-Image',
  'mage-flow': 'Comfy-Org/Mage-Flow',
  'mage-flow-edit': 'Comfy-Org/Mage-Flow',
  'hidream-o1': 'Comfy-Org/HiDream-O1-Image',
  'llada-image': 'inclusionAI/LLaDA-Image',
  'ming-image': 'inclusionAI/Ming-Image-0.1-Design',
  'iris-3b': 'speridlabs/iris-3b',
  pid: 'nvidia/PiD',
  /* SEFI ships gated repos under the SeFi-Image org; base family points at its 5B base */
  'sefi-image': 'SeFi-Image/SeFi-Image-5B-Base',
  pixart: 'PixArt-alpha/PixArt-Sigma-XL-2-1024-MS',
  'sensenova-u1': 'sensenova/SenseNova-U1.5-8B-MoT',
  /* Video */
  wan21: 'Comfy-Org/Wan-2.1',
  wan22: 'Comfy-Org/Wan-2.2',
  ltx23: 'Lightricks/LTX-2.3',
  ltx25: 'Lightricks/LTX-2.5',
  'hunyuan-video-15': 'Comfy-Org/Hunyuan-Video-1.5',
  'minimax-h3': 'Comfy-Org/MiniMax-H3',
  'lingbot-video': 'robbyant/lingbot-video-dense-1.3b',
  animatediff: 'guoyww/animatediff'
}

/* --------------------------- Hugging Face search --------------------------- */

/** Raw repo entry in a Hugging Face /api/models response. */
export interface HfSearchModel {
  id: string
  downloads?: number
  likes?: number
  tags?: string[]
  pipeline_tag?: string
}

/**
 * Repos sd.cpp can actually load: GGUF or diffusers-style single-file weights, and a
 * pipeline that makes images or video (no pipeline_tag means the repo doesn't say).
 */
export function isCompatibleRepo(model: HfSearchModel): boolean {
  const tags = model.tags || []
  if (!tags.includes('gguf') && !tags.includes('diffusion-single-file')) return false
  return !model.pipeline_tag || /image|video/.test(model.pipeline_tag)
}

export interface HubSearchStats {
  /** Repos the Hugging Face search returned */
  found: number
  /** Of those, how many the compatibility filters dropped */
  filteredOut: number
}

/** Counts a Hugging Face search response: everything found, and how much got filtered. */
export function hubSearchStats(models: HfSearchModel[]): HubSearchStats {
  const { found, filtered } = splitHfSearch(models)
  return { found, filteredOut: filtered.length }
}

export interface HubSearchSplit {
  /** Repos the Hugging Face search returned */
  found: number
  /** Compatible repos, best (most downloads) first */
  items: HfSearchModel[]
  /** Repos the compatibility filters dropped, in the same order */
  filtered: HfSearchModel[]
}

/**
 * Splits a raw Hugging Face search response into what sd.cpp can load and what the
 * compatibility filters dropped — both deduplicated and sorted by downloads.
 */
export function splitHfSearch(models: HfSearchModel[]): HubSearchSplit {
  const seen = new Set<string>()
  const unique = models.filter((m) => m?.id && !seen.has(m.id) && seen.add(m.id))
  const byDownloads = (a: HfSearchModel, b: HfSearchModel): number =>
    (b.downloads || 0) - (a.downloads || 0)
  return {
    found: unique.length,
    items: unique.filter(isCompatibleRepo).sort(byDownloads),
    filtered: unique.filter((m) => !isCompatibleRepo(m)).sort(byDownloads)
  }
}

/** Files sd.cpp can load. */
export const MODEL_FILE = /\.(safetensors|gguf|ckpt|pth|pt|bin)$/i

/** Civitai model types and where their files go. */
export const CIVITAI_TYPES: Array<{ id: string; label: string; category: string }> = [
  { id: 'Checkpoint', label: 'Checkpoints', category: 'diffusion' },
  { id: 'LORA', label: 'LoRAs', category: 'loras' },
  { id: 'LoCon', label: 'LyCORIS', category: 'loras' },
  { id: 'TextualInversion', label: 'Embeddings', category: 'embeddings' },
  { id: 'VAE', label: 'VAEs', category: 'vae' },
  { id: 'Controlnet', label: 'ControlNet', category: 'controlnet' },
  { id: 'Upscaler', label: 'Upscalers', category: 'upscale' },
  { id: 'MotionModule', label: 'Motion modules', category: 'animatediff' }
]

export function civitaiCategory(type: string): string {
  return (
    CIVITAI_TYPES.find((t) => t.id.toLowerCase() === type.toLowerCase())?.category || 'diffusion'
  )
}

/** Best guess of the models/ folder for a file in a Hugging Face repo. */
export function guessCategory(path: string): string {
  const name = path.toLowerCase()
  if (/lora/.test(name)) return 'loras'
  if (/(^|[/_.-])(vae|ae)([/_.-]|$)|taesd|tae_/.test(name))
    return /taesd|tae_/.test(name) ? 'taesd' : 'vae'
  if (/umt5|t5xxl|t5-xxl|t5_xxl/.test(name)) return 't5xxl'
  if (/clip_g|clip-g/.test(name)) return 'clip'
  if (/clip_l|clip-l|clip_vision|clip-vision/.test(name))
    return /vision/.test(name) ? 'clip_vision' : 'clip'
  if (/mmproj/.test(name)) return 'llm_vision'
  if (/qwen|gemma|llama|mistral|glm|text_encoder|text-encoder|llm/.test(name)) return 'llm'
  if (/controlnet|control_/.test(name)) return 'controlnet'
  if (/esrgan|upscal|4x|2x_/.test(name)) return 'upscale'
  return 'diffusion'
}

/** Quantization in a file name (Q4_K_M, Q8_0, fp8, bf16…), for sorting and labels. */
export function quantOf(name: string): string {
  const m =
    /(?:^|[-_.])(i?q\d(?:_[0-9a-z]+)*|f16|fp16|bf16|f32|fp8(?:_[a-z0-9]+)?|nf4)(?=[-_.]|$)/i.exec(
      name
    )
  return m ? m[1].toUpperCase() : ''
}

/** HF repos that repackage or quantize; an official repo makes a better picture. */
const REPACKAGERS =
  /^(leejet|city96|quantstack|unsloth|second-state|comfy-org|comfyanonymous|bullerwins|gguf-org|calcuis|mradermacher|bartowski)\//i
const NOT_A_MODEL = /text_encoders?|clip|t5|vae|lora|controlnet|upscal/i

/**
 * The Hugging Face repo that best stands for a family, from the links in its sd.cpp doc:
 * the one whose name shares the most words with the family, official over repackaged.
 */
export function pickFamilyRepo(familyName: string, familyId: string, links: string[]): string {
  const words = `${familyName} ${familyId}`
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .filter((w) => w.length > 1)
  const repos = [
    ...new Set(
      links
        .map((l) => /huggingface\.co\/([\w.-]+\/[\w.-]+)/.exec(l)?.[1])
        .filter((r): r is string => !!r && !/^(datasets|spaces|docs|blog)\//.test(r))
    )
  ]
  let best = ''
  let bestScore = -Infinity
  repos.forEach((repo, index) => {
    const name = repo.toLowerCase()
    let score = words.filter((w) => name.includes(w)).length * 3 - index * 0.1
    if (REPACKAGERS.test(repo) || /gguf|quant/i.test(repo)) score -= 4
    if (NOT_A_MODEL.test(repo.split('/')[1])) score -= 6
    if (score > bestScore) {
      best = repo
      bestScore = score
    }
  })
  return best
}

/** First real picture in a model card (skips badges and logos). */
export function readmeImage(readme: string, repo: string): string {
  const candidates = [
    ...readme.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)|<img[^>]+src=["']([^"']+)["']/gi)
  ].map((m) => m[1] || m[2])
  for (const raw of candidates) {
    if (/shields\.io|badge|logo|icon|\.svg(\?|$)|github\.com\/[^/]+\/[^/]+\/actions/i.test(raw))
      continue
    if (/^https?:\/\//i.test(raw)) return raw.replace(/^http:/, 'https:')
    const clean = raw.replace(/^\.?\//, '')
    if (clean.startsWith('data:')) continue
    return `https://huggingface.co/${repo}/resolve/main/${clean}`
  }
  return ''
}

/** Hugging Face's own preview card for a repo (always exists, even for gated repos). */
export function hfSocialThumbnail(repo: string): string {
  return `https://cdn-thumbnails.huggingface.co/social-thumbnails/models/${repo}.png`
}

export function isRepoId(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[\w.-]{1,96}\/[\w.-]{1,96}$/.test(value) && !value.includes('..')
  )
}

/* --------------------------- Quantized variants --------------------------- */

const QUANT_TOKEN =
  /([-_.])(i?q\d(?:_[0-9a-z]+)*|f16|fp16|bf16|f32|fp8(?:_[a-z0-9]+)?|nf4)(?=[-_.]|$)/i

/** Bits per weight a quantization roughly stands for (for tiers and sorting). */
export function quantBits(quant: string): number {
  const q = quant.toUpperCase()
  if (/^(F32)$/.test(q)) return 32
  if (/^(F16|FP16|BF16)$/.test(q)) return 16
  if (/^FP8/.test(q)) return 8
  if (q === 'NF4') return 4
  const digit = /Q(\d)/.exec(q)
  return digit ? Number(digit[1]) : 0
}

/** The same file in other quantizations: same folder, same name once the quant is removed. */
export function quantSiblings(path: string, allPaths: string[]): string[] {
  const key = (p: string): string | null =>
    QUANT_TOKEN.test(p) ? p.replace(QUANT_TOKEN, '$1*').toLowerCase() : null
  const own = key(path)
  if (!own) return []
  return allPaths
    .filter((p) => key(p) === own)
    .sort((a, b) => quantBits(quantOf(a)) - quantBits(quantOf(b)) || a.localeCompare(b))
}

export type QuantTier = 'small' | 'balanced' | 'quality'

export const QUANT_TIERS: Array<{ id: QuantTier; label: string; hint: string; maxBits: number }> = [
  { id: 'small', label: 'Small', hint: 'Q3–Q4, for 6–8 GB VRAM', maxBits: 4 },
  { id: 'balanced', label: 'Balanced', hint: 'Q5–Q6, for 10–12 GB VRAM', maxBits: 6 },
  { id: 'quality', label: 'Best quality', hint: 'Q8, for 16 GB VRAM and up', maxBits: 8 }
]

/** The highest-precision variant within a tier (the smallest one if none fits). */
export function pickForTier(paths: string[], tier: QuantTier): string {
  const max = QUANT_TIERS.find((t) => t.id === tier)?.maxBits ?? 8
  const ranked = [...paths].sort((a, b) => quantBits(quantOf(a)) - quantBits(quantOf(b)))
  const fitting = ranked.filter((p) => quantBits(quantOf(p)) <= max)
  // Prefer K-quants (Q4_K_M) over legacy ones (Q4_0) at the same bits
  const top = fitting.length ? quantBits(quantOf(fitting[fitting.length - 1])) : 0
  const best = fitting.filter((p) => quantBits(quantOf(p)) === top)
  return (
    best.find((p) => /_K_M/i.test(p)) ||
    best.find((p) => /_K/i.test(p)) ||
    best[best.length - 1] ||
    ranked[0] ||
    ''
  )
}

/** Repo and path of a Hugging Face resolve URL. */
export function parseHfUrl(url: string): { repo: string; path: string } | null {
  const m = /^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve\/[^/]+\/([^?#]+)/.exec(url)
  return m ? { repo: m[1], path: decodeURIComponent(m[2]) } : null
}
