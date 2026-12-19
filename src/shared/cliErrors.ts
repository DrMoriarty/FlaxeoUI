/**
 * Map raw sd-cli / server errors into short, user-facing messages.
 */

import { ffmpegRequiredMessage } from './ffmpegPreflight.ts'
import { videoMotionRequiredMessage } from './videoPreflight.ts'

export interface HumanizedError {
  title: string
  detail: string
  /** Hint for logs / next action */
  hint?: string
}

export function humanizeCliError(raw: unknown): HumanizedError {
  const text = normalizeErrorText(raw)

  // Ahead of the ENOENT branch, which would otherwise swallow "unknown argument: --x"
  const rejectedFlag = text.match(
    /(?:unknown|unrecognized|invalid|unsupported)\s+(?:argument|option|flag)[:\s]+(--?[\w-]+)/i
  )
  if (rejectedFlag) {
    return {
      title: 'Backend rejected an option',
      detail: `The active sd-cli does not support ${rejectedFlag[1]}.`,
      hint: 'Install a newer stable-diffusion.cpp release from Settings → Installation, or turn that option off.'
    }
  }

  // The sd-cli binary itself is missing — ahead of the generic ENOENT "model not found"
  if (/spawn\s+\S*sd-(cli|server)(\.exe)?\s+ENOENT/i.test(text)) {
    return {
      title: 'Backend not installed',
      detail: 'stable-diffusion.cpp (sd-cli) was not found in the active backend folder.',
      hint: 'Open Settings → Installation and install a release, or place sd-cli in backend/custom.'
    }
  }

  // sd.cpp rejects Create's video mode (-M vid_gen) when the loaded model is
  // neither a native video model (Wan/LTX/Hunyuan) nor an SD 1.5 checkpoint
  // with an AnimateDiff motion module (--motion-module; sd-cli help:
  // "enables video generation on --video-frames > 1"). Classified from the
  // error line (per the log-tail rework): the phrase only ever appears in the
  // [E]/error line, never in the spawn header.
  if (/requires a video(?:[- ]model)? or dedicated DGL workflow/i.test(text)) {
    return {
      title: 'Video mode needs a motion module',
      detail:
        "sd.cpp can't generate video with this model: only native video models (Wan/LTX/Hunyuan) or an SD 1.5 checkpoint with an AnimateDiff motion module run in Create's video mode.",
      hint: 'Pick an AnimateDiff motion module (models/animatediff, e.g. mm_sd15_v3) in the Video workspace settings, or switch to a native video model — see Help → AnimateDiff.'
    }
  }

  // Video-model preflight (src/server/routes/generation.ts): the server rejects
  // video jobs whose diffusion family is a resolvable image-only model (SD 1.x /
  // 2.x and friends) before spawning sd-cli, when no AnimateDiff motion module
  // is attached — the preflight twin of the "requires a video …" classifier
  // above, which still handles the unresolvable-name runtime case.
  if (/VIDEO_MOTION_REQUIRED/i.test(text)) {
    return {
      title: 'Video mode needs a motion module',
      detail: videoMotionRequiredMessage(),
      hint: 'Pick an AnimateDiff motion module (models/animatediff, e.g. mm_sd15_v3) in the Video workspace settings, or switch to a native video model — see Help → AnimateDiff.'
    }
  }

  // Video preflight (src/server/ffmpeg.ts): the server rejects video jobs
  // before any GPU work when FFmpeg is missing in its environment.
  if (/FFMPEG_REQUIRED|FFmpeg is required/i.test(text)) {
    return {
      title: 'FFmpeg is required',
      detail: ffmpegRequiredMessage(),
      hint: 'After installing, retry the video job — no GPU time was spent.'
    }
  }

  if (/GENERATION_BUSY|already running|CLI busy/i.test(text)) {
    return {
      title: 'Already generating',
      detail: 'Another CLI job is running (generate, edit, video, upscale, or convert).',
      hint: 'Wait for it to finish, or cancel from the progress control.'
    }
  }

  // (?<!UPSCALE_) keeps the upscale-specific UPSCALE_MODEL_REQUIRED branch
  // below from being swallowed by the generic diffusion-model check.
  if (/(?<!UPSCALE_)MODEL_REQUIRED|No model selected|diffusionModel/i.test(text)) {
    return {
      title: 'No model selected',
      detail: 'Choose a diffusion model or checkpoint in the model panel.',
      hint: 'Open Config → Models, or pick a Model Hub pack.'
    }
  }

  // sd-cli exits 0 even when --upscale-model cannot load: it logs a warning,
  // writes the input image unchanged and reports success. The server detects
  // that no-op (log sniff + identical dimensions) and tags it UPSCALE_MODEL_FAILED.
  if (/UPSCALE_MODEL_FAILED|upscale model failed to load|identical to the input/i.test(text)) {
    return {
      title: 'Upscale model failed to load',
      detail: 'sd.cpp could not load this upscale model and wrote the input image unchanged.',
      hint: 'Use an ESRGAN-format model (.pth or .gguf) under models/upscale — unsupported architectures (e.g. DAT) are skipped silently.'
    }
  }

  // The generate/img2img path has no log snooping (unlike runUpscaleJob), so the
  // raw sd-cli warning "load_upscale_model: unable to load model from
  // models/upscale/<file>" arrives untagged and must NOT fall through to
  // "Upscale model missing" below: the file exists on disk, sd.cpp simply
  // failed to load it (e.g. an unsupported architecture like DAT).
  if (
    /(?:unable|could\s*n[o']t|cannot|failed)\s+to\s+load[^\n]*models[/\\]upscale|models[/\\]upscale[^\n]*(?:unable|could\s*n[o']t|cannot|failed)\s+to\s+load|unsupported[^\n]*upscale|upscale[^\n]*unsupported[^\n]*(?:architecture|arch)/i.test(
      text
    )
  ) {
    return {
      title: 'Upscale model failed to load',
      detail: 'The selected upscale model file exists but sd.cpp could not load it.',
      hint: 'Use an ESRGAN-format model (.pth or .gguf) under models/upscale — unsupported architectures (e.g. DAT) fail at load time.'
    }
  }

  if (/UPSCALE_MODEL_REQUIRED|upscale model required|models[/\\]upscale/i.test(text)) {
    return {
      title: 'Upscale model missing',
      detail: 'Place an ESRGAN model in models/upscale and select it.',
      hint: 'Gallery → Upscale → choose a model.'
    }
  }

  if (
    /ADETAILER_MODEL_REQUIRED|adetailer (detector|model) required|models[/\\]adetailer/i.test(text)
  ) {
    return {
      title: 'ADetailer detector missing',
      detail: 'Place a converted YOLOv8 .safetensors detector in models/adetailer and select it.',
      hint: 'See Help → ADetailer for conversion steps (face_yolov8n.pt → .safetensors).'
    }
  }

  // sd-cli (model_loader.cpp:301): the safetensors header declares
  // data_offsets past the end of the file — a truncated/incomplete download.
  // Must sit above the OOM branch: the word "out" in the raw text could drift
  // into the broad out-of-memory / allocation patterns.
  const badOffsets = text.match(/data offsets out of bounds for tensor '?([^'\n]+)'?/i)
  if (badOffsets) {
    return {
      title: 'Corrupted model file',
      detail: `The safetensors header references data beyond the end of the file (tensor "${badOffsets[1]}") — the model file is damaged.`,
      hint: 'Delete the model file and download it again from the Model Hub — the previous download was cut short.'
    }
  }

  if (/out of memory|CUDA out of memory|failed to allocate|GGML_ASSERT.*alloc|oom/i.test(text)) {
    return {
      title: 'Out of memory',
      detail: 'The model or resolution needs more VRAM/RAM than is available.',
      hint: 'Try Config → Hardware → Apply Low VRAM profile, lower resolution, or a smaller quant.'
    }
  }

  // Bare ggml abort (any expression, no "alloc") — sd.cpp abort()s with SIGABRT
  // and the child dies with code === null. Sits below the OOM branch (an assert
  // mentioning alloc is an out-of-memory case) and above the broad
  // Cancelled/SIGTERM branch: an unexpected signal death must not read as
  // "Cancelled".
  if (/GGML_ASSERT.*failed/.test(text)) {
    const expression = text.match(/GGML_ASSERT\s*\(([^)\n]+)\)\s*failed/)?.[1]
    const location = text.match(/([\w./\\-]+\.(?:hpp|cpp|c|h|cc|cu):\d+)/)?.[1]
    const where = expression ? `GGML_ASSERT(${expression}) failed` : 'internal assertion'
    const at = location ? ` (${location})` : ''
    return {
      title: 'Backend crashed',
      detail: `sd.cpp aborted on ${where}${at}.`,
      hint: 'This is a stable-diffusion.cpp bug for the current input combination — copy the full log (Help → Logs) into a bug report against stable-diffusion.cpp.'
    }
  }

  if (/vae.*(not found|missing|failed to load)|failed to load.*vae/i.test(text)) {
    return {
      title: 'VAE missing or failed',
      detail: 'This model needs a VAE file that was not found or could not load.',
      hint: 'Set VAE in Config → Models, or download the AE from the Model Hub pack.'
    }
  }

  if (/t5xxl|clip_l|clip_g|llm.*(not found|missing)|failed to load.*(clip|t5|llm)/i.test(text)) {
    return {
      title: 'Text encoder missing',
      detail: 'A required CLIP, T5, or LLM file is missing for this split model setup.',
      hint: 'Use Model Hub or Config → Models (split mode) to attach the encoders.'
    }
  }

  // Primary weights dropped by path resolution (missing or renamed — see
  // resolveStoredPath; symlinks themselves are followed and allowed).
  if (/MODEL_SYMLINK_OUTSIDE|symlink.*outside the models/i.test(text)) {
    return {
      title: 'Model file not reachable',
      detail:
        'The selected model file is missing or was renamed — it no longer exists under the models folder.',
      hint: 'Refresh the models list and re-select the file, or re-add it if it was moved.'
    }
  }

  if (
    /No such file|ENOENT|not found|cannot find/i.test(text) &&
    /model|gguf|safetensors/i.test(text)
  ) {
    return {
      title: 'Model file not found',
      detail: 'A selected model path no longer exists on disk.',
      hint: 'Refresh models and re-select files under the models/ folders.'
    }
  }

  if (/Cancelled|SIGTERM|killed/i.test(text)) {
    return {
      title: 'Cancelled',
      detail: 'Generation was stopped before completion.'
    }
  }

  // An arg-parse failure prints the whole usage block and no error line. Sits below the
  // specific classifiers (a mid-run crash can echo usage too) but above "backend not
  // ready", which matches on the word sd-cli and would otherwise swallow it.
  if (/usage:/i.test(text) && /-M, --mode|--diffusion-model/.test(text)) {
    return {
      title: 'Backend rejected an option',
      detail: 'sd-cli exited with its usage message, which means it did not accept a flag.',
      hint: 'Install a newer stable-diffusion.cpp release from Settings → Installation, then retry. Open Logs for the rejected argument.'
    }
  }

  // The spawn header of every run names the sd-cli path ("[label] Command:
  // .../sd-cli"), so the bare word "sd-cli" in the raw text must not mean the
  // binary is missing. Classification is driven by actual error lines
  // ("error: ...", sd.cpp's "[E] ..."); only when there are no error lines do
  // we fall back to a line that names the sd-cli/backend binary AND its
  // missing/invalid context on the same line.
  const errorText = extractErrorLines(text).join('\n')
  if (
    /sd-cli|backend binary|not found.*cli|active backend/i.test(errorText) ||
    /(?:sd-cli|backend binary)[^\n]*(?:missing|invalid|not found|ENOENT)|(?:missing|invalid|not found|ENOENT)[^\n]*(?:sd-cli|backend binary)/i.test(
      text
    )
  ) {
    return {
      title: 'Backend not ready',
      detail: 'The sd-cli binary is missing or invalid for the active backend.',
      hint: 'Open Settings → Backend and install or select a release.'
    }
  }

  // Child process died mid-run; often LoRA load / OOM. EPIPE is a Node pipe symptom.
  if (/EPIPE|write EPIPE|broken pipe/i.test(text)) {
    return {
      title: 'Backend process died',
      detail:
        'sd-cli closed while generating (often while loading a LoRA or running out of memory).',
      hint: 'Check LoRA matches the base model, try LoRA apply mode “Immediately” or “Auto”, move the file into models/loras, or enable Low VRAM. Open Logs for the last sd-cli lines.'
    }
  }

  if (/lora|LoRA/i.test(text) && /fail|error|not found|missing|crash|assert/i.test(text)) {
    return {
      title: 'LoRA load failed',
      detail: 'A LoRA could not be applied to the current model.',
      hint: 'Use a LoRA trained for this checkpoint family, ensure the file is under models/loras, and try apply mode Auto/Immediately if At runtime crashes.'
    }
  }

  // Strip huge stack dumps / JSON wrappers for display
  const short = text
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(' ')
    .slice(0, 280)

  return {
    title: 'Generation failed',
    detail: short || 'An unknown error occurred.',
    hint: 'Open the log panel for the full sd-cli output.'
  }
}

export function formatHumanizedError(error: HumanizedError): string {
  return error.hint
    ? `${error.title}: ${error.detail} ${error.hint}`
    : `${error.title}: ${error.detail}`
}

/** Lines that actually report an error: "error: ..." and sd.cpp's "[E] ...". */
function extractErrorLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\s*error:|^\[E\]\s/i.test(line))
}

function normalizeErrorText(raw: unknown): string {
  if (raw == null) return ''
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return [parsed.message, parsed.error, parsed.detail].filter(Boolean).join(' ')
      }
    } catch {
      // plain string
    }
    return raw
  }
  if (raw instanceof Error) return raw.message
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    return [obj.message, obj.error, obj.detail].filter(Boolean).join(' ') || JSON.stringify(raw)
  }
  return String(raw)
}
