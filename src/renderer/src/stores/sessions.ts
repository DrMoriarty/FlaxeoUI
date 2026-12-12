import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { apiDelete, apiGet, apiPost } from '@/services/api'
import { createLibraryId } from '../../../shared/library'
import {
  sessionTitle,
  type Session,
  type SessionRow,
  type SessionSummary
} from '../../../shared/sessions'

const ACTIVE_KEY = 'flaxeo-active-session'

function readActiveId(): string {
  try {
    return localStorage.getItem(ACTIVE_KEY) || ''
  } catch {
    return ''
  }
}

function writeActiveId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_KEY, id)
  } catch {
    /* per-device convenience only */
  }
}

/**
 * Create sessions. The server owns the data (shared with paired devices); rows are
 * written one at a time so two devices generating into one session never clash.
 */
export const useSessionsStore = defineStore('sessions', () => {
  const summaries = ref<SessionSummary[]>([])
  const active = ref<Session | null>(null)
  const loading = ref(false)
  const error = ref('')

  const activeId = computed(() => active.value?.id || '')
  const title = computed(() => (active.value ? sessionTitle(active.value) : ''))

  async function refreshList(): Promise<void> {
    try {
      summaries.value = (await apiGet<{ sessions: SessionSummary[] }>('/api/sessions')).sessions
      error.value = ''
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Sessions unavailable'
    }
  }

  function blank(): Session {
    const now = Date.now()
    return { id: createLibraryId('ses'), title: '', createdAt: now, updatedAt: now, rows: [] }
  }

  /** Open the last session on this device, else the newest, else a new empty one. */
  async function init(): Promise<void> {
    loading.value = true
    await refreshList()
    const wanted = readActiveId()
    const id = summaries.value.find((s) => s.id === wanted)?.id || summaries.value[0]?.id
    if (id) await open(id)
    else start()
    loading.value = false
  }

  async function open(id: string): Promise<void> {
    try {
      active.value = (await apiGet<{ session: Session }>(`/api/sessions/${id}`)).session
      writeActiveId(id)
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Could not open the session'
    }
  }

  /** A new session exists locally until its first row is saved. */
  function start(): void {
    active.value = blank()
    writeActiveId(active.value.id)
  }

  /**
   * Add or update a row locally and on the server. `sessionId` targets the session the row
   * belongs to: a job finishing later must land there, not in whatever session is open now.
   * An empty/missing id keeps the old behavior (the currently active session).
   */
  async function saveRow(row: SessionRow, sessionId?: string): Promise<void> {
    if (!active.value) start()
    const session = active.value as Session
    const targetId = sessionId || session.id
    if (targetId === session.id) {
      const index = session.rows.findIndex((r) => r.id === row.id)
      if (index >= 0) session.rows[index] = row
      else session.rows.push(row)
      session.updatedAt = Date.now()
    }
    try {
      await apiPost(`/api/sessions/${targetId}/rows`, { row })
      if (!summaries.value.some((s) => s.id === targetId) || row.status !== 'running') {
        void refreshList()
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Could not save to the session'
    }
  }

  async function removeRow(rowId: string): Promise<void> {
    const session = active.value
    if (!session) return
    session.rows = session.rows.filter((row) => row.id !== rowId)
    try {
      await apiDelete(`/api/sessions/${session.id}/rows/${rowId}`)
    } catch {
      /* a never-saved row is fine to drop locally */
    }
    void refreshList()
  }

  /**
   * Rename a session by id — never through the active session: a failed open must not
   * retarget the rename. The local title changes only after the server confirms.
   */
  async function rename(id: string, name: string): Promise<void> {
    const title = name.trim().slice(0, 120)
    if (!title) throw new Error('Enter a session name')
    const session = (await apiPost<{ session: Session }>(`/api/sessions/${id}`, { title })).session
    if (active.value?.id === id) active.value.title = session.title
    await refreshList()
  }

  async function remove(id: string): Promise<void> {
    await apiDelete(`/api/sessions/${id}`)
    await refreshList()
    if (active.value?.id === id) {
      if (summaries.value[0]) await open(summaries.value[0].id)
      else start()
    }
  }

  return {
    summaries,
    active,
    activeId,
    title,
    loading,
    error,
    init,
    open,
    start,
    saveRow,
    removeRow,
    rename,
    remove,
    refreshList
  }
})
