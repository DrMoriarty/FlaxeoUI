import { strict as assert } from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  backendBinaryName,
  backendBinaryPaths,
  backendDirHasBinaries,
  envBackendDir
} from './backendPaths.ts'

test('envBackendDir: absolute path is taken as the backend dir', () => {
  const absolute = path.join(os.tmpdir(), 'sd-binaries')
  assert.equal(envBackendDir(absolute), absolute)
})

test('envBackendDir: unset, empty or relative values mean no override', () => {
  assert.equal(envBackendDir(undefined), null)
  assert.equal(envBackendDir(null), null)
  assert.equal(envBackendDir(''), null)
  assert.equal(envBackendDir('   '), null)
  assert.equal(envBackendDir('relative/dir'), null)
})

test('backendBinaryName: .exe suffix only on win32', () => {
  assert.equal(backendBinaryName('sd-cli', 'win32'), 'sd-cli.exe')
  assert.equal(backendBinaryName('sd-cli', 'linux'), 'sd-cli')
  assert.equal(backendBinaryName('sd-server', 'darwin'), 'sd-server')
})

test('backendBinaryPaths: both binaries resolved inside the dir', () => {
  const paths = backendBinaryPaths('/opt/sd', 'linux')
  assert.equal(paths.cli, path.join('/opt/sd', 'sd-cli'))
  assert.equal(paths.server, path.join('/opt/sd', 'sd-server'))
})

test('backendDirHasBinaries: valid only when both binaries exist', () => {
  const exists = new Set([path.join('/d', 'sd-cli.exe'), path.join('/d', 'sd-server.exe')])
  const probe = (p: string): boolean => exists.has(p)
  assert.equal(backendDirHasBinaries('/d', probe), true)

  assert.equal(backendDirHasBinaries('/empty', probe), false)
})

test('backendDirHasBinaries: missing one binary means invalid', () => {
  const exists = new Set([path.join('/only-cli', 'sd-cli')])
  const probe = (p: string): boolean => exists.has(p)
  assert.equal(backendDirHasBinaries('/only-cli', probe), false)

  const serverOnly = new Set([path.join('/only-server', 'sd-server')])
  assert.equal(
    backendDirHasBinaries('/only-server', (p) => serverOnly.has(p)),
    false
  )
})

test('backendDirHasBinaries: extension-agnostic, works against a real folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flaxeo-backend-'))
  try {
    assert.equal(backendDirHasBinaries(dir, fs.existsSync), false)
    fs.writeFileSync(path.join(dir, 'sd-cli'), '')
    fs.writeFileSync(path.join(dir, 'sd-server'), '')
    assert.equal(backendDirHasBinaries(dir, fs.existsSync), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
