import fs from 'node:fs'
import path from 'node:path'

const LORA_EXTENSION = /\.(gguf|safetensors|pt)$/i

export function normalizeLoraName(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(LORA_EXTENSION, '')
}

/**
 * Recursively list LoRA files under `root` as relative paths. Follows symlinks:
 * a dirent for a symlink reports isFile() === isDirectory() === false, so
 * symlinks are resolved with statSync. Symlink cycles are broken by tracking
 * visited real paths; broken symlinks are skipped.
 */
export function listLoraFiles(root: string): string[] {
  const walk = (directory: string, relativeDirectory = '', visited: Set<string>): string[] =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const fullPath = path.join(directory, entry.name)
      const relative = path.join(relativeDirectory, entry.name)
      if (entry.isDirectory())
        return walk(fullPath, relative, new Set(visited).add(fs.realpathSync(fullPath)))
      if (entry.isFile()) return LORA_EXTENSION.test(entry.name) ? [relative] : []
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
        return walk(fullPath, relative, new Set(visited).add(real))
      }
      return stats.isFile() && LORA_EXTENSION.test(entry.name) ? [relative] : []
    })

  return walk(root, '', new Set([fs.realpathSync(root)])).sort((a, b) => a.localeCompare(b))
}

export function loraLookupNames(files: string[]): Set<string> {
  const names = new Set<string>()
  for (const file of files) {
    const relative = normalizeLoraName(file)
    names.add(relative)
    names.add(relative.split('/').pop() || relative)
  }
  return names
}
