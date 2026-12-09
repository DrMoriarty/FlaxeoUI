# Using an already-installed engine and models

Flaxeo normally downloads the **stable-diffusion.cpp** engine and starter models itself. If you already have an `sd.cpp` build on disk and models downloaded — or you run the API server standalone (`node ./server.js`) — you can point Flaxeo at them instead of duplicating anything.

## How paths are resolved

- **Data root** — `FLAXEO_DATA_PATH` env var; fallback: `FLAXEO_RESOURCES_PATH`, then the current working directory. Everything lives under it: `backend-config.json`, `backend/custom/`, `backend/releases/`, `models/`, `output/`, `temp/`.
- **In the desktop app** the Electron main process sets these variables itself. When running the **standalone API server**, you set them in your shell before `node ./server.js`.
- **Linux AppImage:** the mounted resources are read-only, so the app defaults to a writable data root inside the Electron user-data dir. For a long-lived setup (especially a standalone server) set `FLAXEO_DATA_PATH` explicitly to a **stable writable path outside the AppImage mount point** — the mount path changes between versions.

## Pointing at your sd.cpp build

The active backend folder must contain **both** `sd-cli` and `sd-server` (`sd-cli.exe` / `sd-server.exe` on Windows). Generation itself spawns `sd-cli` (warm **Server** mode uses `sd-server`), but the backend is only reported valid when both binaries are present.

Two ways to supply it:

### Option A — copy or symlink into `backend/custom/`

Put **both binaries** into `<FLAXEO_DATA_PATH>/backend/custom/`:

```bash
cp /path/to/sd.cpp/build/sd-cli   "$FLAXEO_DATA_PATH/backend/custom/"
cp /path/to/sd.cpp/build/sd-server "$FLAXEO_DATA_PATH/backend/custom/"
```

This is the default backend location (`backend-config.json` → `activeVersion: 'custom'`). Symlinks work too — keep the exact file names `sd-cli` and `sd-server`. Then restart Flaxeo (or re-check the backend in **Settings → Backend**).

### Option B — the `FLAXEO_BACKEND_PATH` environment variable

Point the variable at any folder that already holds the two binaries:

```bash
FLAXEO_BACKEND_PATH=/opt/stable-diffusion.cpp/build node ./server.js
```

- The path must be **absolute** — relative values are silently ignored.
- It **overrides** the config choice (custom / releases) unconditionally.
- It is read **at server startup** — restart Flaxeo after changing it.
- A folder with the other OS's binaries still counts, but is reported as a platform mismatch.

## Pointing at your models

Models are discovered under a **models root** with one **category subfolder** per model type. Default root: `<FLAXEO_DATA_PATH>/models/`.

The canonical category list (`diffusion`, `uncond_diffusion`, `vae`, `audio_vae`, `llm`, `llm_vision`, `tokenizers`, `t5xxl`, `embeddings_connectors`, `clip`, `clip_vision`, `loras`, `controlnet`, `photomaker`, `ip_adapter`, `pulid`, `upscale`, `hires_upscalers`, `taesd`, `embeddings`, `adetailer`, `animatediff`) is created automatically. The ones you will most often need:

| Category | What goes there |
| --- | --- |
| `diffusion` | main checkpoints (GGUF / safetensors) |
| `vae` | VAE files |
| `clip` | text encoders (`clip_vision`, `t5xxl`, `tokenizers` for FLUX/Qwen-style encoders) |
| `loras` | LoRA adapters |
| `controlnet` | ControlNet models |
| `upscale` / `hires_upscalers` | upscalers |
| `embeddings` | textual inversion embeddings |

Files are found **recursively** inside each category folder — every regular file counts (dotfiles are skipped), so you can symlink or nest your collection. After adding files manually, refresh the Models panel so Flaxeo picks them up.

### The `FLAXEO_STORAGE_PATHS` environment variable

`FLAXEO_STORAGE_PATHS` is a JSON object that redirects the storage locations. All values must be **absolute paths** — relative or malformed values are ignored and defaults are used.

Redirect the whole models root:

```bash
export FLAXEO_STORAGE_PATHS='{"modelsRootDir": "/media/storage/sd-models"}'
```

Optionally override individual categories (`modelDirs` keys are the category names above):

```bash
export FLAXEO_STORAGE_PATHS='{"modelsRootDir": "/media/storage/sd-models", "modelDirs": {"loras": "/media/storage/my-loras"}}'
```

`outputDir` and `tempDir` can be redirected the same way. A category without an explicit `modelDirs` entry falls back to `<modelsRootDir>/<category>`.

This variable matters most for the **standalone server**; in the desktop app, storage locations are managed in **Settings → Storage**.

## Verifying it worked

After starting Flaxeo (or `node ./server.js`, which listens on port 3000 by default — `--port` to change):

1. **Engine:** `GET /api/remote/status` → `"activeBackendValid": true`, and `activeBackendPath` shows your folder:
   ```bash
   curl -s http://127.0.0.1:3000/api/remote/status | jq '{activeBackendValid, activeBackendPath}'
   ```
2. **Models:** `GET /api/models` lists your files under the expected categories.
3. Generate a sample image.

**Desktop-only note:** backend and storage settings cannot be changed from a browser connected over LAN — backend installation, storage and downloads always remain desktop-only by design. The environment variables, in any case, are only read at startup on the machine running the server.
