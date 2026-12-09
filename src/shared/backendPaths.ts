import path from 'node:path'

/**
 * Where the sd.cpp binaries come from.
 *
 * Normally the server resolves the active backend folder from its config
 * (`<dataPath>/backend/custom` or `backend/releases/<version>`). The
 * `FLAXEO_BACKEND_PATH` environment variable overrides that with an arbitrary
 * directory that already holds `sd-cli` and `sd-server` (absolute path).
 */
export const FLAXEO_BACKEND_PATH_ENV = 'FLAXEO_BACKEND_PATH'

export type BackendPathSource = 'env' | 'config'

/**
 * The directory the environment variable points at, or null when it is unset
 * or not an absolute path (relative values are ignored, mirroring
 * FLAXEO_STORAGE_PATHS).
 */
export function envBackendDir(envValue: string | undefined | null): string | null {
  return typeof envValue === 'string' && path.isAbsolute(envValue) ? envValue : null
}

/** File name of a backend binary for `platform` (`.exe` suffix on Windows). */
export function backendBinaryName(name: 'sd-cli' | 'sd-server', platform: string): string {
  return platform === 'win32' ? `${name}.exe` : name
}

/** Paths of both backend binaries inside `dir`, as the server would spawn them. */
export function backendBinaryPaths(dir: string, platform: string): { cli: string; server: string } {
  return {
    cli: path.join(dir, backendBinaryName('sd-cli', platform)),
    server: path.join(dir, backendBinaryName('sd-server', platform))
  }
}

/**
 * True when `dir` holds both binaries (`sd-cli` and `sd-server`, with or
 * without the Windows `.exe` suffix — a folder of the other OS's binaries
 * still counts here and is reported separately via the platform mismatch).
 * `exists` is injected so the check stays pure and testable; the server
 * passes `fs.existsSync`.
 */
export function backendDirHasBinaries(dir: string, exists: (filePath: string) => boolean): boolean {
  const hasCli = exists(path.join(dir, 'sd-cli')) || exists(path.join(dir, 'sd-cli.exe'))
  const hasServer = exists(path.join(dir, 'sd-server')) || exists(path.join(dir, 'sd-server.exe'))
  return hasCli && hasServer
}
