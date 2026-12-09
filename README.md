![Flaxeo Image](docs/readme-header.png)

# Flaxeo Image

![Build Status](https://github.com/fabricio3g/FlaxeoUI/workflows/Build%20and%20Release/badge.svg)

**Local. Fast. Beautiful.** A desktop studio for **[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)**

![Flaxeo Image Screenshot](screenshot/screenshot.png)

## Features

- **Text2Image**, **Edit** (inpaint / multi-ref Kontext & Qwen Edit / img2img), **Video** (T2V, I2V, FLF2V)
- **Job queue** — generate while busy; reorder, pause, cancel
- **Recipes** — full-settings templates (surfaces, frames, objects, moods); import/export `.flaxeo-recipe.json`
- **Help** — offline guide including surfaces, frames, and batch/queue workflows
- **Gallery** with PNG parameter reuse, upscale, and generation history
- **Model Hub** starter packs (SDXL, FLUX, Z-Image, Wan, LTX, Qwen, …)
- Dual backend: **sd-cli** (default) or **sd-server**
- Hardware helpers: flash attention, VAE tiling, Low VRAM profile, cache presets
- Quantize / convert models to GGUF from the UI

## Disclaimer

- Installers may be flagged as untrusted until they are code-signed.
- The server binds to localhost by default. Secure LAN sharing is an explicit, authenticated HTTPS option in Settings.
- Developed primarily on Windows; Linux builds (AppImage / deb) are produced in CI.

## Prerequisites

- **Node.js** 22.12+ (required by Electron 41)
- A **stable-diffusion.cpp** build (`sd-cli` + `sd-server`) — download from the app Settings, or place binaries under `backend/custom/`

Tested against recent `master-*` release tags of stable-diffusion.cpp (see Settings → Backend).

## Getting started

1. Run the app (`npm run dev` or a release install).
2. Complete the **setup wizard**: install a backend → download a starter pack (GPU-recommended).
3. On finish, use **Generate sample** or follow the in-app checklist: Backend · Models · First image.
4. Optional: enable **Low VRAM** in setup if you are on a smaller GPU.

Skipped the wizard? A quiet **Getting started** strip stays until the first successful image (dismissible).

## Install & run

```bash
git clone https://github.com/fabricio3g/FlaxeoUI.git
cd FlaxeoUI
npm install
npm run dev
```

### Production preview

```bash
npm start
```

### Local network access

The desktop API listens only on `127.0.0.1` by default. In **Settings → Network**, enable local network sharing, choose a private Wi-Fi or Ethernet address, select a permission profile, and pair another device with the displayed QR code.

**Secure HTTPS** is recommended. Export and install the Flaxeo local CA certificate on the client device before opening the shared address, then verify the certificate fingerprint shown in Settings. Never bypass a browser certificate warning. **Quick HTTP** is an unencrypted, generation-only option for trusted home networks; it expires after 15 minutes and is disabled after restart.

LAN sharing binds only to the selected RFC1918 address, never every network interface. Permission profiles separately grant generation, read-only gallery, or safe runtime and log controls. Backend installation, storage, downloads, certificates, and security settings always remain desktop-only. Disabling sharing immediately closes the listener and revokes paired sessions.

For HTTPS, transfer only the exported public `.crt` file. Never transfer the private key from Flaxeo's application-data directory. Settings lists paired browsers with their IP address and last activity, and supports individual or global revocation.

### API server only (no Electron)

```bash
node ./server.js
```

### Using an already-installed engine and models

Point Flaxeo at an existing stable-diffusion.cpp build instead of letting the app download one:

- Copy or symlink **both** `sd-cli` and `sd-server` into `<FLAXEO_DATA_PATH>/backend/custom/` (the default backend location), **or**
- set `FLAXEO_BACKEND_PATH=/absolute/path` to a folder that already contains them (absolute paths only; read at startup, so restart after changing it).

Models are read from `<FLAXEO_DATA_PATH>/models/<category>/` (`diffusion`, `vae`, `clip`, `loras`, …), or redirect the root with `FLAXEO_STORAGE_PATHS='{"modelsRootDir": "/absolute/path"}'` (JSON, absolute paths only). `FLAXEO_DATA_PATH` selects the data root (fallback: resources dir, then cwd; on the Linux AppImage set it to a stable writable path outside the mount).

Verify after start: `GET /api/remote/status` reports `activeBackendValid: true` and `GET /api/models` lists your files. Backend and storage settings cannot be changed from a LAN browser session — they are desktop-only. Details: [Using an already-installed engine and models](docs/user-guide/existing-engine-and-models.md).

### Build

```bash
npm run build:win    # Windows
npm run build:linux  # Linux AppImage / deb
```

## Development

| Command                    | Purpose                                                   |
| -------------------------- | --------------------------------------------------------- |
| `npm run dev`              | Hot-reload Electron + Vue                                 |
| `npm run typecheck`        | TypeScript (main + renderer)                              |
| `npm test`                 | Unit tests (CLI args, errors, LoRA tokens, cache presets) |
| `npm run lint` / `lint:ci` | ESLint (CI fails on errors)                               |

Release smoke checklist: [docs/SMOKE.md](docs/SMOKE.md).

## Architecture

- **Frontend:** Vue 3, TypeScript, Tailwind CSS, Pinia
- **App shell:** Electron (electron-vite)
- **API:** Express managing `sd-cli` / `sd-server` subprocesses
- **Inference:** [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)

```
UI workspaces → Express routes → sd.ts arg builders → sd-cli / sd-server
```

## Credits

UI for **[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)** by **[@leejet](https://github.com/leejet)**.

## License

[MIT License](LICENSE)
