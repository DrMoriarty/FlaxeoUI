/**
 * Collecting the files a finished sd-cli call actually left behind.
 *
 * Lives in shared (not in src/server) so the matching rules are unit-testable
 * with plain `node --test`, like the other filesystem helpers here.
 */

import fs from 'node:fs'
import path from 'node:path'

function isFile(full: string): boolean {
  try {
    return fs.statSync(full).isFile()
  } catch {
    return false
  }
}

/** Files in `dir` whose name continues `base` with a container/sequence suffix. */
function findSuffixedFiles(dir: string, base: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((name) => {
      if (name === base) return false
      if (!name.startsWith(base)) return false
      // sd-cli appends ".avi"/".webm"/…; legacy batches add "_1"/"_2" —
      // require one of those separators so unrelated files don't match.
      const rest = name.slice(base.length)
      return rest.startsWith('.') || rest.startsWith('_')
    })
    .filter((name) => isFile(path.join(dir, name)))
    .sort()
}

/**
 * Collect batch outputs for modern sd-cli (master-769+).
 * With `-b N` and `-o dir/name_%03d.png`, files are name_000.png, name_001.png, …
 * Without %d, a single file at outputPath — or, when sd-cli appended its own
 * container extension (`-o video.gif` → `video.gif.avi`), any file that starts
 * with the requested name plus a suffix separator (tolerant search). Legacy
 * `_1`,`_2`… siblings of the same extension are also picked up.
 */
export function collectOutputFilenames(outputPath: string, batchCount: number): string[] {
  const dir = path.dirname(outputPath)
  const base = path.basename(outputPath)

  if (base.includes('%')) {
    if (!fs.existsSync(dir)) return []
    const patternSource = base
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/%0(\d+)d/g, '\\d{$1}')
      .replace(/%d/g, '\\d+')
    const re = new RegExp(`^${patternSource}$`)
    const found: { idx: number; name: string }[] = []

    for (const name of fs.readdirSync(dir)) {
      if (!re.test(name)) continue
      const full = path.join(dir, name)
      if (!isFile(full)) continue
      const nums = name.match(/\d+/g)
      const idx = nums ? parseInt(nums[nums.length - 1], 10) : 0
      found.push({ idx: Number.isFinite(idx) ? idx : 0, name })
    }
    found.sort((a, b) => a.idx - b.idx)
    return found.map((f) => f.name)
  }

  const names: string[] = []
  if (isFile(outputPath)) names.push(base)
  const ext = path.extname(base)
  const stem = path.basename(base, ext)
  for (let i = 1; i < Math.max(batchCount, 1); i++) {
    const sibling = `${stem}_${i}${ext}`
    if (isFile(path.join(dir, sibling))) names.push(sibling)
  }
  if (!names.length) names.push(...findSuffixedFiles(dir, base))
  return names
}
