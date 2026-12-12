// Wrapper for `npm test`. Some distro-packaged Node builds (unlike the official
// builds from nodejs.org) are compiled WITHOUT TypeScript support, so
// `node --experimental-strip-types` aborts every test file at load with
// ERR_NO_TYPESCRIPT and the suite reports 0/N failing for no code reason.
// Probe type-stripping up front so a green/red verdict is never ambiguous.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const probeDir = mkdtempSync(path.join(tmpdir(), 'flaxeo-ts-probe-'))
const probeFile = path.join(probeDir, 'probe.ts')
writeFileSync(probeFile, 'const ok: number = 1\n')
const probe = spawnSync(process.execPath, ['--experimental-strip-types', probeFile], {
  encoding: 'utf8',
  stdio: ['ignore', 'ignore', 'pipe']
})
rmSync(probeDir, { recursive: true, force: true })

if (probe.status !== 0 && (probe.stderr || '').includes('ERR_NO_TYPESCRIPT')) {
  console.error(
    [
      'npm test: this Node.js build cannot run TypeScript tests.',
      '',
      `  ${process.execPath} (v${process.versions.node}) was compiled without`,
      '  TypeScript support, so `--experimental-strip-types` fails with',
      '  ERR_NO_TYPESCRIPT and every test file aborts at load.',
      '',
      '  This Node needs no project fix — install a build that bundles the',
      '  TypeScript (amaro) support instead. Official builds from nodejs.org',
      '  have it, as do nvm / fnm / volta installs. Linux distro packages',
      '  (Debian, Ubuntu, Fedora, ...) may not.'
    ].join('\n')
  )
  process.exit(1)
}

const files = process.argv.slice(2)
if (files.length === 0) {
  console.error('npm test: no test files passed to scripts/run-tests.mjs')
  process.exit(1)
}

const run = spawnSync(process.execPath, ['--experimental-strip-types', '--test', ...files], {
  stdio: 'inherit'
})
process.exit(run.status ?? 1)
