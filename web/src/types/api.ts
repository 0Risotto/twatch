import type { DownloadSnapshot } from './generated/DownloadSnapshot'
import type { PlaybackCommand } from './generated/PlaybackCommand'
import type { PluginSummary } from './generated/PluginSummary'
import type { PluginUiSlot } from './generated/PluginUiSlot'
import type { SessionSnapshot } from './generated/SessionSnapshot'
import type { ToastLevel } from './generated/ToastLevel'

export type { BootstrapSnapshot } from './generated/BootstrapSnapshot'
export type { CatalogEpisode } from './generated/CatalogEpisode'
export type { CatalogFailure } from './generated/CatalogFailure'
export type { CatalogItem } from './generated/CatalogItem'
export type { CatalogItemPage } from './generated/CatalogItemPage'
export type { CatalogPluginStatus } from './generated/CatalogPluginStatus'
export type { CatalogRelease } from './generated/CatalogRelease'
export type { CatalogReleasePage } from './generated/CatalogReleasePage'
export type { CatalogRow } from './generated/CatalogRow'
export type { CatalogSearchResponse } from './generated/CatalogSearchResponse'
export type { ConfigView } from './generated/ConfigView'
export type { ContinueWatchingItem } from './generated/ContinueWatchingItem'
export type { Cover as CoverInfo } from './generated/Cover'
export type { DeleteReport } from './generated/DeleteReport'
export type { DownloadOrigin } from './generated/DownloadOrigin'
export type { DownloadSnapshot } from './generated/DownloadSnapshot'
export type { DownloadState } from './generated/DownloadState'
export type { FileSnapshot } from './generated/FileSnapshot'
export type { HistoryEntryDto as HistoryEntry } from './generated/HistoryEntryDto'
export type { LibraryEntry } from './generated/LibraryEntry'
export type { LibraryRoot } from './generated/LibraryRoot'
export type { MediaDescriptor } from './generated/MediaDescriptor'
export type { MediaId } from './generated/MediaId'
export type { MediaKind } from './generated/MediaKind'
export type { MediaType } from './generated/MediaType'
export type { PlaybackCommand } from './generated/PlaybackCommand'
export type { PlaybackMedia } from './generated/PlaybackMedia'
export type { PlaybackMode } from './generated/PlaybackMode'
export type { PlaybackProgress } from './generated/PlaybackProgress'
export type { PlaybackQueueItem } from './generated/PlaybackQueueItem'
export type { PlaybackRange } from './generated/PlaybackRange'
export type { PlaybackSnapshot } from './generated/PlaybackSnapshot'
export type { PluginPermission } from './generated/PluginPermission'
export type { PluginResource } from './generated/PluginResource'
export type { PluginSetting } from './generated/PluginSetting'
export type { PluginSettingOption } from './generated/PluginSettingOption'
export type { PluginSettingsView } from './generated/PluginSettingsView'
export type { PluginSummary } from './generated/PluginSummary'
export type { PluginUiSlot } from './generated/PluginUiSlot'
export type { QueueFile } from './generated/QueueFile'
export type { RepositoryFailure } from './generated/RepositoryFailure'
export type { RepositoryInstallResult } from './generated/RepositoryInstallResult'
export type { RepositoryPluginPreview } from './generated/RepositoryPluginPreview'
export type { RepositoryPreview } from './generated/RepositoryPreview'
export type { SessionSnapshot } from './generated/SessionSnapshot'
export type { SubtitleTrack } from './generated/SubtitleTrack'
export type { ThemeMode } from './generated/ThemeMode'
export type { ThemeSpec } from './generated/ThemeSpec'
export type { ToastLevel } from './generated/ToastLevel'
export type { WatchlistEntry } from './generated/WatchlistEntry'

export interface EmbeddedSubtitle {
  index: number
  name: string
  language?: string | null
  title?: string | null
  codec?: string | null
  default?: boolean
  forced?: boolean
  bitmap?: boolean
  url: string
}

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastItem {
  id: number
  level: ToastLevel
  message: string
  action?: ToastAction
}

export type WsFrame =
  | {
      type: 'snapshot'
      revision: number
      session: SessionSnapshot | null
      downloads: DownloadSnapshot[]
    }
  | { type: 'session'; revision: number; session: SessionSnapshot | null }
  | { type: 'downloads'; revision: number; downloads: DownloadSnapshot[] }
  | { type: 'toast'; revision: number; level: ToastLevel; message: string }
  | {
      type: 'playbackCommands'
      clientId: string
      sessionId: string
      commands: PlaybackCommand[]
    }
  | {
      type: 'playbackSeekDecision'
      requestId: string
      allow: boolean
      position: number | null
      reason: string | null
    }
  | { type: 'pluginUi'; revision: number; slots: PluginUiSlot[] }
  | {
      type: 'plugins'
      revision: number
      plugins: PluginSummary[]
      slots: PluginUiSlot[]
    }
  | { type: 'resync'; revision: number }
