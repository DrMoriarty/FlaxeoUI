# AGENTS.md

Flaxeo Image — local AI image studio for [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp). Vue 3 + TypeScript + Tailwind 4 + Pinia renderer, Electron (electron-vite) shell, Express API that manages `sd-cli`/`sd-server` subprocesses.

## Commands

```bash
npm run dev          # hot-reload Electron + Vue (builds first, see below)
npm test             # unit tests (node:test, no vitest/jest)
npm run typecheck    # tsc node + vue-tsc web — run BEFORE test/lint when validating
npm run lint         # eslint; CI uses `npm run lint:ci` (--max-warnings 0)
npm start            # production preview of a previous build
node ./server.js     # API server only, no Electron (requires prior build)
```

CI order (`.github/workflows/build.yml`): `npm ci` → `typecheck` → `lint:ci` → `test` → build. Match it when validating changes.

- Node **22.12+** is required (Electron 41) — and the Node build must ship **TypeScript support** (official nodejs.org builds and nvm/fnm/volta installs bundle it; some Linux distro packages compile without it). Tests run on plain `node --experimental-strip-types --test` — no test framework, no ts-node; keep tests importable as raw TS. `npm test` goes through `run-tests.mjs`, which probes type-stripping first and fails fast with an explanatory message (`ERR_NO_TYPESCRIPT`) if the Node build lacks it.
- Tests live **only in `src/shared/*.test.ts`** (colocated, matched by the `src/shared/*.test.ts` glob). There is no test runner for `src/main`, `src/server`, or renderer code.
- `postinstall` runs `electron-builder install-app-deps` — use `npm`, not pnpm/yarn.

## Build pipeline & generated artifacts

`npm run dev` / `build` do more than electron-vite:

1. `electron-vite build` → `out/` (gitignored)
2. `node generate-renderer-manifest.mjs out/renderer` → writes `renderer-snapshot.json` (integrity manifest over renderer assets; verified at runtime by `src/shared/rendererSnapshot.ts`)
3. `node build-server.js` → esbuild-bundles `src/server/index.ts` to `out/server/index.js` (external: `electron`, `sharp`; bundles `sd-cli-help.txt`/`sd-server-help.txt` as text)

- Never hand-edit anything under `out/`, `dist/`, or `build-structure/` — all generated.
- `npm run build:win` / `build:linux` run `create-folder-structure.js` first (pre-step), which scaffolds `build-structure/{models,backend,temp}` with `.gitkeep` files and the ~20 canonical `models/*` subdirs (diffusion, vae, clip, loras, tokenizers, …). The canonical subdir list lives in `create-folder-structure.js`; keep it in sync when adding a model type.
- `models/`, `backend/`, `output/`, `temp/`, `library/`, `lan-security/` are runtime data dirs: gitignored except `.gitkeep` scaffolding, and eslint-ignored. Backend binaries go under `backend/custom/`. `lan-security/` (generated LAN CA + leaf certificates from `src/server/lanCertificate.ts`) is ignored entirely — it contains private keys (`flaxeo-local-ca.key.pem`), never scaffolding.

## Architecture

```
UI workspaces → Express routes → sd.ts arg builders → sd-cli / sd-server
```

- `src/main/index.ts` — Electron entry: BrowserWindow, IPC, forks the Express server child process.
- `src/server/` — Express API (runs both inside Electron and standalone via `server.js`). Routes in `src/server/routes/`: `generation`, `backend`, `hub`, `library`, `media`, `network`, `workflows`, `core`.
- `src/server/sd.ts` — the argument builders for `sd-cli`/`sd-server`; most `src/shared/*` modules exist to test these arg builders and their helpers.
- `src/shared/` — isomorphic logic imported by **both** node and web tsconfig projects. Changing a shared file affects both typechecks.
- `src/renderer/src/` — Vue 3 app (`@` alias → `src/renderer/src`). Views in `views/` (Create, Models, Workflows, Settings, …), Pinia stores in `stores/`, offline help content in `help/`.
- Dual backend: `sd-cli` (default) or `sd-server`; option catalogs parsed from `sd-cli-help.txt` / `sd-server-help.txt` at the repo root (captured CLI help text — update when targeting a new stable-diffusion.cpp release).

## TypeScript project split

- `tsconfig.node.json`: `src/main`, `src/preload`, `src/server`, `src/shared`.
- `tsconfig.web.json`: `src/renderer` + `src/shared`.
- **`*.test.ts` files are excluded from both typechecks** — `tsc` alone will not catch type errors in tests; the runtime `npm test` will.
- Imports use `.ts` extensions (`allowImportingTsExtensions`) — mirror that style in shared code.
- Renderer-only globals `__APP_VERSION__` / `__BUILD_DATE__` are defined in `electron.vite.config.ts`.

## Conventions

- Prettier (enforced): no semicolons, single quotes, `printWidth: 100`, no trailing commas, **LF endings** (matters on Windows dev machines).
- Release versioning: bump `package.json` version + add a CHANGELOG.md entry; tagging `v*` triggers the release workflow. Tag names containing `-` publish as GitHub pre-releases.
- Release gating is a manual smoke run of `docs/SMOKE.md` (onboarding, generation spine, queue, server-mode fallback, help/recipes).

## Docs worth reading

- `README.md` — features, install, LAN-sharing security model
- `docs/SMOKE.md` — release smoke checklist
- `docs/user-guide/` — offline help content (shipped in-app; keep user-facing copy here consistent with UI)
- `docs/schemas/recipe.schema.json` — `.flaxeo-recipe.json` format
