import fs from 'node:fs'
import path from 'node:path'

/**
 * Recursively list files under `dir` as relative paths. Follows symlinks:
 * a dirent for a symlink reports isFile() === isDirectory() === false, so
 * symlinks are resolved with statSync. Symlink cycles are broken by tracking
 * visited real paths; broken symlinks are skipped.
 */
export function listFiles(dir: string): string[] {
  try {
    if (!fs.existsSync(dir)) return []

    const walk = (currentDir: string, relativeDir = '', visited: Set<string>): string[] =>
      fs.readdirSync(currentDir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name.startsWith('.')) return []

        const fullPath = path.join(currentDir, entry.name)
        const relativePath = path.join(relativeDir, entry.name)
        if (entry.isDirectory())
          return walk(fullPath, relativePath, new Set(visited).add(fs.realpathSync(fullPath)))
        if (entry.isFile()) return [relativePath]
        if (!entry.isSymbolicLink()) return []

        let stats: fs.Stats
        try {
          stats = fs.statSync(fullPath)
        } catch {
          return [] // broken symlink
        }
        if (stats.isDirectory()) {
          const real = fs.realpathSync(fullPath)
          if (visited.has(real)) return [] // symlink cycle
          return walk(fullPath, relativePath, new Set(visited).add(real))
        }
        return stats.isFile() ? [relativePath] : []
      })

    return walk(dir, '', new Set([fs.realpathSync(dir)])).sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}
