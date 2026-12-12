/**
 * Library on disk (app data):
 *
 *   <root>/library/workflows/<id>.json
 *   <root>/library/style-kits/<id>.json
 *   <root>/library/sessions/<id>.json
 *
 * Every read goes through the shared sanitizers; writes are atomic (temp + rename).
 */
import fs from 'fs'
import path from 'path'
import type { AppContext } from './types'
import { isLibraryId, sanitizeStyleKit, type StyleKit } from '../shared/library'
import { sanitizeGraph, type WorkflowGraph } from '../shared/workflowGraph'
import {
  sanitizeSession,
  summarizeSession,
  type Session,
  type SessionSummary
} from '../shared/sessions'

export type Collection = 'workflows' | 'style-kits' | 'sessions'

type ItemOf<C extends Collection> = C extends 'workflows'
  ? WorkflowGraph
  : C extends 'style-kits'
    ? StyleKit
    : Session

const MAX_LIBRARY_FILE_BYTES = 8 * 1024 * 1024

/**
 * An item file exists on disk but cannot be read (corrupt JSON, oversize, wrong shape).
 * The data is not lost, just unreadable — callers must fail the request instead of
 * overwriting the file with a fresh item.
 */
export class CorruptItemError extends Error {
  readonly status = 409
  constructor(collection: Collection, id: string, options?: ErrorOptions) {
    super(`Saved ${collection} item "${id}" is corrupt and was not modified`, options)
    this.name = 'CorruptItemError'
  }
}

export function isCollection(value: unknown): value is Collection {
  return value === 'workflows' || value === 'style-kits' || value === 'sessions'
}

export function libraryDir(ctx: AppContext): string {
  return path.join(ctx.paths.root, 'library')
}

function collectionDir(ctx: AppContext, collection: Collection): string {
  const dir = path.join(libraryDir(ctx), collection)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function sanitize<C extends Collection>(collection: C, raw: unknown): ItemOf<C> | null {
  if (collection === 'workflows') return sanitizeGraph(raw) as ItemOf<C> | null
  if (collection === 'style-kits') return sanitizeStyleKit(raw) as ItemOf<C> | null
  return sanitizeSession(raw) as ItemOf<C> | null
}

function readJson(file: string): unknown {
  const stat = fs.statSync(file)
  if (!stat.isFile()) throw new Error(`${file} is not a regular file`)
  if (stat.size > MAX_LIBRARY_FILE_BYTES) throw new Error(`${file} is too large to read`)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Keep the unreadable file for inspection, but out of the way of the id. */
function archiveCorrupt(file: string): void {
  if (!fs.existsSync(file)) return
  const corrupt = `${file}.corrupt`
  if (fs.existsSync(corrupt)) return
  try {
    fs.renameSync(file, corrupt)
  } catch {
    /* keep the original in place; the caller still refuses to overwrite */
  }
}

function readItemFile(ctx: AppContext, collection: Collection, id: string): ItemOf<Collection> {
  const file = path.join(collectionDir(ctx, collection), `${id}.json`)
  let raw: unknown
  try {
    raw = readJson(file)
  } catch (error) {
    archiveCorrupt(file)
    throw new CorruptItemError(collection, id, { cause: error })
  }
  const item = sanitize(collection, raw)
  if (!item || item.id !== id) {
    archiveCorrupt(file)
    throw new CorruptItemError(collection, id)
  }
  return item
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value))
  fs.renameSync(tmp, file)
}

export function listItems<C extends Collection>(ctx: AppContext, collection: C): ItemOf<C>[] {
  const dir = collectionDir(ctx, collection)
  const out: ItemOf<C>[] = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      const item = sanitize(collection, readJson(path.join(dir, name)))
      if (item && `${item.id}.json` === name) out.push(item)
    } catch {
      /* skip unreadable or partial files */
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function readItem<C extends Collection>(
  ctx: AppContext,
  collection: C,
  id: string
): ItemOf<C> | null {
  if (!isLibraryId(id)) return null
  const file = path.join(collectionDir(ctx, collection), `${id}.json`)
  /** No file: the item simply does not exist (callers may create it). */
  if (!fs.existsSync(file)) return null
  /** A file we cannot read must never be silently replaced by a fresh item. */
  return readItemFile(ctx, collection, id) as ItemOf<C>
}

export function saveItem<C extends Collection>(
  ctx: AppContext,
  collection: C,
  raw: unknown,
  owner: string
): ItemOf<C> {
  const item = sanitize(collection, raw)
  if (!item) throw new Error('Invalid item')
  const saved = { ...item, updatedAt: Date.now() } as ItemOf<C>
  if (collection !== 'sessions') (saved as { updatedBy?: string }).updatedBy = owner
  writeJsonAtomic(path.join(collectionDir(ctx, collection), `${item.id}.json`), saved)
  return saved
}

export function deleteItem(ctx: AppContext, collection: Collection, id: string): void {
  if (!isLibraryId(id)) throw new Error('Invalid id')
  fs.rmSync(path.join(collectionDir(ctx, collection), `${id}.json`), { force: true })
}

export function listSessionSummaries(ctx: AppContext): SessionSummary[] {
  return listItems(ctx, 'sessions').map(summarizeSession)
}
