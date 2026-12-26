import type {
  BootstrapSnapshot,
  CatalogItem,
  CatalogItemPage,
  CatalogReleasePage,
  CatalogRow,
  CatalogSearchResponse,
  ConfigView,
  ContinueWatchingItem,
  CoverInfo,
  DeleteReport,
  DownloadSnapshot,
  EmbeddedSubtitle,
  HistoryEntry,
  LibraryEntry,
  MediaType,
  PluginSettingsView,
  PluginSummary,
  RepositoryInstallResult,
  RepositoryPreview,
  SessionSnapshot,
  ThemeSpec,
  WatchlistEntry,
} from '@/types/api'
import type { LibraryGroupsResponse } from '@/types/library'
import type { PartyInvite, PartyLocalState, PartyRoomSnapshot } from '@/types/party'
import type { TunnelStatus } from '@/types/tunnel'

import { apiPaths } from '@/lib/endpoints'

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  })
  if (!response.ok) {
    let message = response.statusText
    try {
      const body = (await response.json()) as { error?: { message?: string } }
      message = body.error?.message ?? message
    } catch {
      // Non-JSON error body.
    }
    throw new ApiError(message || `Request failed (${response.status})`, response.status)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) })
}

function put<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'PUT', body: JSON.stringify(body) })
}

function del<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: 'DELETE',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

export const api = {
  bootstrap: () => request<BootstrapSnapshot>(apiPaths.bootstrap),
  health: () => request<{ ok: boolean; version: string }>(apiPaths.health),

  preview: (url: string) => post<SessionSnapshot>(apiPaths.sessionPreview, { url }),
  closeSession: () => post<{ ok: boolean }>(apiPaths.sessionClose),
  selectFiles: (indices: number[], selected: boolean) =>
    post<SessionSnapshot>(apiPaths.sessionFilesSelect, { indices, selected }),
  watchFile: (index: number) => post<DownloadSnapshot>(apiPaths.sessionFilesWatch, { index }),
  prewarmFile: (index: number) => post<DownloadSnapshot>(apiPaths.sessionFilesPrewarm, { index }),
  downloadFiles: (indices: number[]) =>
    post<DownloadSnapshot[]>(apiPaths.sessionFilesDownload, { indices }),
  renameFile: (index: number, name: string) =>
    patch<SessionSnapshot>(apiPaths.sessionFilesRename, { index, name }),
  deleteFiles: (indices: number[]) =>
    del<{ deleted: number; failed: string[] }>(apiPaths.sessionFiles, { indices }),

  downloads: () => request<DownloadSnapshot[]>(apiPaths.downloads),
  pauseDownload: (id: number) => post<{ ok: boolean }>(apiPaths.downloadPause(id)),
  resumeDownload: (id: number, options?: { background?: boolean }) =>
    post<{ ok: boolean }>(apiPaths.downloadResume(id, options?.background)),
  heartbeatDownload: (id: number) => post<{ ok: boolean }>(apiPaths.downloadHeartbeat(id)),
  releaseDownloadStream: (id: number, options?: { keepalive?: boolean }) =>
    request<{ ok: boolean }>(apiPaths.downloadRelease(id), {
      method: 'POST',
      keepalive: options?.keepalive,
    }),
  leaseTranscode: (source: 'download' | 'library', id: string | number, clientId: string) =>
    post<{ ok: boolean }>(apiPaths.transcodeLease(source, id), {
      clientId,
    }),
  releaseTranscode: (
    source: 'download' | 'library',
    id: string | number,
    clientId: string,
    options?: { keepalive?: boolean },
  ) =>
    request<{ ok: boolean }>(apiPaths.transcodeRelease(source, id), {
      method: 'POST',
      body: JSON.stringify({ clientId }),
      keepalive: options?.keepalive,
    }),
  setDownloadSeeding: (id: number, enabled: boolean) =>
    post<{ ok: boolean }>(apiPaths.downloadSeeding(id), { enabled }),
  removeDownload: (id: number, options?: { deleteFiles?: boolean }) =>
    del<{ ok: boolean }>(
      options?.deleteFiles ? `${apiPaths.download(id)}?deleteFiles=true` : apiPaths.download(id),
    ),

  library: () => request<LibraryEntry[]>(apiPaths.library),
  libraryGroups: () => request<LibraryGroupsResponse>(apiPaths.libraryGroups),
  rescanLibrary: () => post<LibraryEntry[]>(apiPaths.libraryRescan),
  refreshLibraryThumbnails: () => post<{ ok: boolean }>(apiPaths.libraryThumbnailsRefresh),

  importBook: (url: string) => post<LibraryEntry>(apiPaths.booksImport, { url }),

  plugins: () => request<PluginSummary[]>(apiPaths.plugins),
  rescanPlugins: () => post<PluginSummary[]>(apiPaths.pluginsRescan),
  setPluginEnabled: (id: string, enabled: boolean) =>
    patch<PluginSummary>(apiPaths.plugin(id), { enabled }),
  removePlugin: (id: string) => del<{ ok: boolean }>(apiPaths.plugin(id)),
  getPluginSettings: (id: string) => request<PluginSettingsView>(apiPaths.pluginSettings(id)),
  putPluginSettings: (id: string, values: Record<string, unknown>) =>
    put<PluginSettingsView>(apiPaths.pluginSettings(id), { values }),
  previewPluginRepository: (url: string) =>
    post<RepositoryPreview>(apiPaths.pluginRepositoryPreview, { url }),
  installPlugins: (url: string, pluginIds: string[]) =>
    post<RepositoryInstallResult>(apiPaths.pluginRepositoryInstall, { url, pluginIds }),
  catalogRows: () => request<CatalogRow[]>(apiPaths.catalogRows),
  catalogLocal: (types: MediaType[] = []) => {
    const params = new URLSearchParams()
    if (types.length) params.set('types', types.join(','))
    return request<CatalogItem[]>(`${apiPaths.catalogLocal}?${params.toString()}`)
  },
  catalogRow: (pluginId: string, catalogId: string, page = 0, query?: string) => {
    const params = new URLSearchParams({ pluginId, catalogId, page: String(page) })
    if (query) params.set('query', query)
    return request<CatalogItemPage>(`${apiPaths.catalogRow}?${params.toString()}`)
  },
  catalogSearch: (q: string, types: MediaType[] = [], page = 0) => {
    const params = new URLSearchParams({ q, page: String(page) })
    if (types.length) params.set('types', types.join(','))
    return request<CatalogSearchResponse>(`${apiPaths.catalogSearch}?${params.toString()}`)
  },
  catalogItem: (pluginId: string, type: MediaType, id: string) => {
    const params = new URLSearchParams({ pluginId, type, id })
    return request<CatalogItem>(`${apiPaths.catalogItem}?${params.toString()}`)
  },
  catalogReleases: (pluginId: string, type: MediaType, id: string, episodeId?: string) => {
    const params = new URLSearchParams({ pluginId, type, id })
    if (episodeId) params.set('episodeId', episodeId)
    return request<CatalogReleasePage>(`${apiPaths.catalogReleases}?${params.toString()}`)
  },
  recordCatalogOrigin: (body: {
    url: string
    filename: string
    item: CatalogItem
    episodeId?: string | null
  }) => post<{ ok: boolean }>(apiPaths.catalogOrigin, body),

  watchlist: () => request<WatchlistEntry[]>(apiPaths.watchlist),
  addToWatchlist: (item: CatalogItem) => post<WatchlistEntry>(apiPaths.watchlist, { item }),
  removeFromWatchlist: (item: { pluginId: string; type: MediaType; id: string }) =>
    del<{ ok: boolean }>(apiPaths.watchlist, item),

  continueWatching: () => request<ContinueWatchingItem[]>(apiPaths.continueWatching),

  embeddedSubtitles: (source: 'download' | 'library', id: string | number) =>
    request<EmbeddedSubtitle[]>(apiPaths.embeddedSubtitles(source, id)),
  deleteLibraryFile: (id: string) => del<DeleteReport>(apiPaths.libraryEntry(id)),
  deleteLibraryFiles: (ids: string[]) => post<DeleteReport>(apiPaths.libraryDeleteMany, { ids }),

  history: () => request<HistoryEntry[]>(apiPaths.history),
  renameHistory: (url: string, name: string) =>
    patch<{ ok: boolean }>(apiPaths.history, { url, name }),
  deleteHistory: (url: string) => del<{ ok: boolean }>(apiPaths.history, { url }),
  deleteHistoryEntries: (urls: string[]) => post<DeleteReport>(apiPaths.historyDelete, { urls }),
  clearHistory: () => post<DeleteReport>(apiPaths.historyClear),
  openHistory: (url: string) => post<SessionSnapshot>(apiPaths.historyOpen, { url }),
  saveProgress: (
    url: string,
    file: string,
    position: number,
    duration: number,
    sessionStartedAt = 0,
  ) =>
    put<{ ok: boolean }>(apiPaths.historyProgress, {
      url,
      file,
      position,
      duration,
      ...(sessionStartedAt > 0 ? { sessionStartedAt } : {}),
    }),
  resetProgress: (target: { source: 'history' | 'library'; url?: string; libraryId?: string }) =>
    post<{ ok: boolean }>(apiPaths.progressReset, target),
  setHistoryWatched: (url: string, watched: boolean) =>
    post<{ ok: boolean }>(apiPaths.historyWatched, { url, watched }),

  covers: (items: Array<{ title: string; kind?: string }>) =>
    post<CoverInfo[]>(apiPaths.covers, { items }),

  themes: () => request<ThemeSpec[]>(apiPaths.themes),
  config: () => request<ConfigView>(apiPaths.config),
  patchConfig: (body: {
    theme?: string
    seedAfterCompletion?: boolean
    uploadLimitKib?: number
    streamBufferMib?: number
    seedRatioLimit?: number
    watchPartyEnabled?: boolean
    publicPartyLinksEnabled?: boolean
    publicBaseUrl?: string
  }) => patch<ConfigView>(apiPaths.config, body),

  createParty: (body: { clientId: string; name: string }) =>
    post<PartyRoomSnapshot>(apiPaths.partyCreate, body),
  attachPartyMedia: (body: {
    code: string
    clientId: string
    sourceId: string
    title?: string
    subtitle?: string
    filename?: string
    position?: number
    paused?: boolean
    rate?: number
  }) => post<PartyRoomSnapshot>(apiPaths.partyAttach, body),
  createPartyInvite: (body: { code: string; clientId: string }) =>
    post<PartyInvite>(apiPaths.partyInvite, body),
  joinParty: (body: { inviteUrl: string; clientId: string; name: string }) =>
    post<{ role: string; code: string; room: PartyRoomSnapshot; remoteUrl: string | null }>(
      apiPaths.partyJoin,
      body,
    ),
  leaveParty: (body: { code?: string; clientId: string }) =>
    post<{ ok: boolean }>(apiPaths.partyLeave, body),
  partyState: () => request<PartyLocalState>(apiPaths.partyState),
  rescanPartyLocal: () => post<PartyLocalState>(apiPaths.partyRescanLocal),

  openFolder: (target: 'downloads' | 'config' | 'plugins' | 'tunnels' | 'session') =>
    post<{ ok: boolean }>(apiPaths.systemOpenFolder, { target }),

  tunnelStatus: () => request<TunnelStatus>(apiPaths.tunnelStatus),
  startTunnel: (body: { adapter: string; fields: Record<string, string> }) =>
    post<TunnelStatus>(apiPaths.tunnelStart, body),
  stopTunnel: () => post<TunnelStatus>(apiPaths.tunnelStop),
}
