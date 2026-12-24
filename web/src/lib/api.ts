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
} from '@/types/api'
import type { LibraryGroupsResponse } from '@/types/library'
import type { PartyInvite, PartyLocalState, PartyRoomSnapshot } from '@/types/party'
import type { TunnelStatus } from '@/types/tunnel'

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
  bootstrap: () => request<BootstrapSnapshot>('/api/bootstrap'),
  health: () => request<{ ok: boolean; version: string }>('/api/health'),

  preview: (url: string) => post<SessionSnapshot>('/api/session/preview', { url }),
  closeSession: () => post<{ ok: boolean }>('/api/session/close'),
  selectFiles: (indices: number[], selected: boolean) =>
    post<SessionSnapshot>('/api/session/files/select', { indices, selected }),
  watchFile: (index: number) => post<DownloadSnapshot>('/api/session/files/watch', { index }),
  prewarmFile: (index: number) => post<DownloadSnapshot>('/api/session/files/prewarm', { index }),
  downloadFiles: (indices: number[]) =>
    post<DownloadSnapshot[]>('/api/session/files/download', { indices }),
  renameFile: (index: number, name: string) =>
    patch<SessionSnapshot>('/api/session/files/rename', { index, name }),
  deleteFiles: (indices: number[]) =>
    del<{ deleted: number; failed: string[] }>('/api/session/files', { indices }),

  downloads: () => request<DownloadSnapshot[]>('/api/downloads'),
  pauseDownload: (id: number) => post<{ ok: boolean }>(`/api/downloads/${id}/pause`),
  resumeDownload: (id: number, options?: { background?: boolean }) =>
    post<{ ok: boolean }>(
      options?.background
        ? `/api/downloads/${id}/resume?background=true`
        : `/api/downloads/${id}/resume`,
    ),
  heartbeatDownload: (id: number) => post<{ ok: boolean }>(`/api/downloads/${id}/heartbeat`),
  releaseDownloadStream: (id: number, options?: { keepalive?: boolean }) =>
    request<{ ok: boolean }>(`/api/downloads/${id}/release`, {
      method: 'POST',
      keepalive: options?.keepalive,
    }),
  leaseTranscode: (source: 'download' | 'library', id: string | number, clientId: string) =>
    post<{ ok: boolean }>(`/api/transcode/${source}/${encodeURIComponent(String(id))}/lease`, {
      clientId,
    }),
  releaseTranscode: (
    source: 'download' | 'library',
    id: string | number,
    clientId: string,
    options?: { keepalive?: boolean },
  ) =>
    request<{ ok: boolean }>(`/api/transcode/${source}/${encodeURIComponent(String(id))}/release`, {
      method: 'POST',
      body: JSON.stringify({ clientId }),
      keepalive: options?.keepalive,
    }),
  setDownloadSeeding: (id: number, enabled: boolean) =>
    post<{ ok: boolean }>(`/api/downloads/${id}/seeding`, { enabled }),
  removeDownload: (id: number, options?: { deleteFiles?: boolean }) =>
    del<{ ok: boolean }>(
      options?.deleteFiles ? `/api/downloads/${id}?deleteFiles=true` : `/api/downloads/${id}`,
    ),

  library: () => request<LibraryEntry[]>('/api/library'),
  libraryGroups: () => request<LibraryGroupsResponse>('/api/library/groups'),
  rescanLibrary: () => post<LibraryEntry[]>('/api/library/rescan'),
  refreshLibraryThumbnails: () => post<{ ok: boolean }>('/api/library/thumbnails/refresh'),

  importBook: (url: string) => post<LibraryEntry>('/api/books/import', { url }),

  plugins: () => request<PluginSummary[]>('/api/plugins'),
  rescanPlugins: () => post<PluginSummary[]>('/api/plugins/rescan'),
  setPluginEnabled: (id: string, enabled: boolean) =>
    patch<PluginSummary>(`/api/plugins/${encodeURIComponent(id)}`, { enabled }),
  removePlugin: (id: string) => del<{ ok: boolean }>(`/api/plugins/${encodeURIComponent(id)}`),
  getPluginSettings: (id: string) =>
    request<PluginSettingsView>(`/api/plugins/${encodeURIComponent(id)}/settings`),
  putPluginSettings: (id: string, values: Record<string, unknown>) =>
    put<PluginSettingsView>(`/api/plugins/${encodeURIComponent(id)}/settings`, { values }),
  previewPluginRepository: (url: string) =>
    post<RepositoryPreview>('/api/plugins/repository/preview', { url }),
  installPlugins: (url: string, pluginIds: string[]) =>
    post<RepositoryInstallResult>('/api/plugins/repository/install', { url, pluginIds }),
  catalogRows: () => request<CatalogRow[]>('/api/catalog/rows'),
  catalogLocal: (types: MediaType[] = []) => {
    const params = new URLSearchParams()
    if (types.length) params.set('types', types.join(','))
    return request<CatalogItem[]>(`/api/catalog/local?${params.toString()}`)
  },
  catalogRow: (pluginId: string, catalogId: string, page = 0, query?: string) => {
    const params = new URLSearchParams({ pluginId, catalogId, page: String(page) })
    if (query) params.set('query', query)
    return request<CatalogItemPage>(`/api/catalog/row?${params.toString()}`)
  },
  catalogSearch: (q: string, types: MediaType[] = [], page = 0) => {
    const params = new URLSearchParams({ q, page: String(page) })
    if (types.length) params.set('types', types.join(','))
    return request<CatalogSearchResponse>(`/api/catalog/search?${params.toString()}`)
  },
  catalogItem: (pluginId: string, type: MediaType, id: string) => {
    const params = new URLSearchParams({ pluginId, type, id })
    return request<CatalogItem>(`/api/catalog/item?${params.toString()}`)
  },
  catalogReleases: (pluginId: string, type: MediaType, id: string, episodeId?: string) => {
    const params = new URLSearchParams({ pluginId, type, id })
    if (episodeId) params.set('episodeId', episodeId)
    return request<CatalogReleasePage>(`/api/catalog/releases?${params.toString()}`)
  },
  recordCatalogOrigin: (body: {
    url: string
    filename: string
    item: CatalogItem
    episodeId?: string | null
  }) => post<{ ok: boolean }>('/api/catalog/origin', body),

  continueWatching: () => request<ContinueWatchingItem[]>('/api/continue-watching'),

  embeddedSubtitles: (source: 'download' | 'library', id: string | number) =>
    request<EmbeddedSubtitle[]>(
      `/api/embedded-subtitles/${source}/${encodeURIComponent(String(id))}`,
    ),
  deleteLibraryFile: (id: string) => del<DeleteReport>(`/api/library/${encodeURIComponent(id)}`),
  deleteLibraryFiles: (ids: string[]) => post<DeleteReport>('/api/library/delete', { ids }),

  history: () => request<HistoryEntry[]>('/api/history'),
  renameHistory: (url: string, name: string) =>
    patch<{ ok: boolean }>('/api/history', { url, name }),
  deleteHistory: (url: string) => del<{ ok: boolean }>('/api/history', { url }),
  deleteHistoryEntries: (urls: string[]) => post<DeleteReport>('/api/history/delete', { urls }),
  clearHistory: () => post<DeleteReport>('/api/history/clear'),
  openHistory: (url: string) => post<SessionSnapshot>('/api/history/open', { url }),
  saveProgress: (
    url: string,
    file: string,
    position: number,
    duration: number,
    sessionStartedAt = 0,
  ) =>
    put<{ ok: boolean }>('/api/history/progress', {
      url,
      file,
      position,
      duration,
      ...(sessionStartedAt > 0 ? { sessionStartedAt } : {}),
    }),
  resetProgress: (target: { source: 'history' | 'library'; url?: string; libraryId?: string }) =>
    post<{ ok: boolean }>('/api/progress/reset', target),
  setHistoryWatched: (url: string, watched: boolean) =>
    post<{ ok: boolean }>('/api/history/watched', { url, watched }),

  covers: (items: Array<{ title: string; kind?: string }>) =>
    post<CoverInfo[]>('/api/covers', { items }),

  themes: () => request<ThemeSpec[]>('/api/themes'),
  config: () => request<ConfigView>('/api/config'),
  patchConfig: (body: {
    theme?: string
    seedAfterCompletion?: boolean
    uploadLimitKib?: number
    streamBufferMib?: number
    seedRatioLimit?: number
    watchPartyEnabled?: boolean
    publicPartyLinksEnabled?: boolean
    publicBaseUrl?: string
  }) => patch<ConfigView>('/api/config', body),

  createParty: (body: { clientId: string; name: string }) =>
    post<PartyRoomSnapshot>('/api/party/create', body),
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
  }) => post<PartyRoomSnapshot>('/api/party/attach', body),
  createPartyInvite: (body: { code: string; clientId: string }) =>
    post<PartyInvite>('/api/party/invite', body),
  joinParty: (body: { inviteUrl: string; clientId: string; name: string }) =>
    post<{ role: string; code: string; room: PartyRoomSnapshot; remoteUrl: string | null }>(
      '/api/party/join',
      body,
    ),
  leaveParty: (body: { code?: string; clientId: string }) =>
    post<{ ok: boolean }>('/api/party/leave', body),
  partyState: () => request<PartyLocalState>('/api/party/state'),
  rescanPartyLocal: () => post<PartyLocalState>('/api/party/rescan-local'),

  openFolder: (target: 'downloads' | 'config' | 'plugins' | 'tunnels' | 'session') =>
    post<{ ok: boolean }>('/api/system/open-folder', { target }),

  tunnelStatus: () => request<TunnelStatus>('/api/tunnel/status'),
  startTunnel: (body: { adapter: string; fields: Record<string, string> }) =>
    post<TunnelStatus>('/api/tunnel/start', body),
  stopTunnel: () => post<TunnelStatus>('/api/tunnel/stop'),
}
