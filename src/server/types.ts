import type { ChildProcess } from 'child_process'
import type { EventEmitter } from 'events'
import type { Server } from 'http'
import type { ModelDirectoryKey } from '../shared/storage'
import type { GraphRunState } from '../shared/workflowGraph'
import type { BackendPathSource } from '../shared/backendPaths'

export type JsonObject = Record<string, unknown>

export type ProgressPhase =
  | 'starting'
  | 'loading_encoder'
  | 'loading_diffusion'
  | 'loading_vae'
  | 'conditioning'
  | 'sampling'
  | 'decoding'
  | 'saving'

export interface ProgressInfo {
  current: number
  total: number
  itPerSec: number
  label: string
  startedAt: number
  updatedAt: number
  /** Coarse pipeline phase for UI status chip */
  phase?: ProgressPhase
  phaseLabel?: string
  stageCurrent?: number
  stageTotal?: number
  stageLabel?: string
  /** Team member who started the running job (desktop name or LAN device name) */
  owner?: string
  /** 0-based index of the image being generated inside a multi-image batch */
  batchIndex?: number
  /** Number of images in the running batch (1 for single-image jobs) */
  batchTotal?: number
}

export interface BackendConfig {
  activeVersion: string
  installedVersions: string[]
  customBinaryExists: boolean
  [key: string]: unknown
}

export interface Paths {
  root: string
  backendDir: string
  customDir: string
  releasesDir: string
  modelsDir: string
  modelDirs: Record<ModelDirectoryKey, string>
  outputDir: string
  tempDir: string
  configFile: string
  /**
   * Path of the persisted LAN session file (next to flaxeo-state.json),
   * null when the parent process did not configure session persistence.
   */
  lanSessionsFile: string | null
  /** Where the active backend folder comes from: env override or the config. */
  backendPathSource: BackendPathSource
  /** Absolute backend dir from FLAXEO_BACKEND_PATH, null when the env var is unset/invalid. */
  envBackendDir: string | null
}

export interface NetworkStatus {
  local: { enabled: true; url: string }
  lan: { enabled: boolean; url: string | null }
}

export interface DownloadTask {
  id: string
  label: string
  targetPath: string
  url: string
  status: 'downloading' | 'completed' | 'failed' | 'cancelled'
  receivedBytes: number
  totalBytes: number | null
  startedAt: number
  updatedAt: number
  error?: string
  cancel?: () => void
}

export interface RuntimeState {
  backendConfig: BackendConfig
  serverLogs: string[]
  logBus: EventEmitter
  sdProcess: ChildProcess | null
  cliProcess: ChildProcess | null
  cliCancelRequested: boolean
  server: Server | null
  networkStatus: NetworkStatus
  downloads: Record<string, DownloadTask>
  progress: ProgressInfo | null
  progressBus: EventEmitter
  previewImageBuffer: Buffer | null
  previewTempFile: string | null
  /** Weak ETag for /api/preview-image 304 responses */
  previewEtag: string | null
  convertOutputPath: string | null
  lanWebReady: boolean
  /** Owner of the running CLI job, for busy messages and the shared queue */
  activeOwner: string | null
  /** Running / last workflow graph run (per-node status for the canvas) */
  workflowRun: GraphRunState | null
}

export interface AppContext {
  args: string[]
  host: string
  port: number
  paths: Paths
  state: RuntimeState
  getActiveBackendPath: () => string
  saveBackendConfig: () => void
}
