import fs from 'node:fs'
import path from 'node:path'

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export type PathPolicy = 'sandbox' | 'model'

/**
 * 'sandbox' (default): realpath both the candidate and the roots; the candidate's
 * realpath must land inside a root — any symlink pointing outward is rejected.
 *
 * 'model': for model-file arguments only. The relative path is checked
 * lexically (no `..` escapes), then the candidate is stat'ed (following
 * symlinks); if the target exists with the requested kind, its realpath is
 * returned regardless of where the symlink points — symlinked models on
 * another disk/folder are allowed.
 */
export function resolveStoredPath(
  value: unknown,
  outputDir: string,
  roots: string[],
  kind: 'file' | 'directory' = 'file',
  policy: PathPolicy = 'sandbox'
): string | null {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null

  let raw = value
  try {
    if (/^https?:\/\//i.test(raw)) {
      const url = new URL(raw)
      if (!url.pathname.startsWith('/output/')) return null
      raw = decodeURIComponent(url.pathname.slice('/output/'.length))
    } else if (raw.startsWith('/output/')) {
      raw = decodeURIComponent(raw.slice('/output/'.length))
    } else if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !path.isAbsolute(raw)) {
      return null
    }

    const candidate = path.isAbsolute(raw) ? raw : path.resolve(outputDir, raw)

    if (policy === 'model') {
      const relative = path.relative(path.resolve(outputDir), candidate)
      if (relative.startsWith('..') || path.isAbsolute(relative)) return null
      const stat = fs.statSync(candidate) // follows symlinks; throws when missing
      if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) return null
      return fs.realpathSync.native(candidate)
    }

    const realCandidate = fs.realpathSync.native(candidate)
    const allowed = roots.some((root) => {
      try {
        return isPathInside(fs.realpathSync.native(root), realCandidate)
      } catch {
        return false
      }
    })
    if (!allowed) return null

    const stat = fs.statSync(realCandidate)
    if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) return null
    return realCandidate
  } catch {
    return null
  }
}
