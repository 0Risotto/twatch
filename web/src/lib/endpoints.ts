const API = '/api'

function encodeId(id: string | number): string {
  return encodeURIComponent(String(id))
}

/**
 * Canonical REST paths and URL builders shared by the API client and player
 * helpers. Keep generated strings byte-for-byte compatible with the Rust routes.
 */
export const apiPaths = {
  bootstrap: `${API}/bootstrap`,
  health: `${API}/health`,

  sessionPreview: `${API}/session/preview`,
  sessionClose: `${API}/session/close`,
  sessionFilesSelect: `${API}/session/files/select`,
  sessionFilesWatch: `${API}/session/files/watch`,
  sessionFilesPrewarm: `${API}/session/files/prewarm`,
  sessionFilesDownload: `${API}/session/files/download`,
  sessionFilesRename: `${API}/session/files/rename`,
  sessionFiles: `${API}/session/files`,

  downloads: `${API}/downloads`,
  download: (id: number) => `${API}/downloads/${id}`,
  downloadPause: (id: number) => `${API}/downloads/${id}/pause`,
  downloadResume: (id: number, background = false) =>
    `${API}/downloads/${id}/resume${background ? '?background=true' : ''}`,
  downloadHeartbeat: (id: number) => `${API}/downloads/${id}/heartbeat`,
  downloadRelease: (id: number) => `${API}/downloads/${id}/release`,
  downloadSeeding: (id: number) => `${API}/downloads/${id}/seeding`,

  library: `${API}/library`,
  libraryGroups: `${API}/library/groups`,
  libraryRescan: `${API}/library/rescan`,
  libraryThumbnailsRefresh: `${API}/library/thumbnails/refresh`,
  libraryDeleteMany: `${API}/library/delete`,
  libraryEntry: (id: string) => `${API}/library/${encodeURIComponent(id)}`,
  libraryThumbnail: (id: string, version: string | number) =>
    `${API}/library/${encodeURIComponent(id)}/thumbnail?v=${version}`,

  booksImport: `${API}/books/import`,

  plugins: `${API}/plugins`,
  pluginsRescan: `${API}/plugins/rescan`,
  plugin: (id: string) => `${API}/plugins/${encodeURIComponent(id)}`,
  pluginSettings: (id: string) => `${API}/plugins/${encodeURIComponent(id)}/settings`,
  pluginRepositoryPreview: `${API}/plugins/repository/preview`,
  pluginRepositoryInstall: `${API}/plugins/repository/install`,

  catalogRows: `${API}/catalog/rows`,
  catalogLocal: `${API}/catalog/local`,
  catalogRow: `${API}/catalog/row`,
  catalogSearch: `${API}/catalog/search`,
  catalogItem: `${API}/catalog/item`,
  catalogReleases: `${API}/catalog/releases`,
  catalogOrigin: `${API}/catalog/origin`,
  watchlist: `${API}/watchlist`,
  continueWatching: `${API}/continue-watching`,

  embeddedSubtitles: (source: 'download' | 'library', id: string | number) =>
    `${API}/embedded-subtitles/${source}/${encodeId(id)}`,
  subtitles: (torrentId: number, fileIndex: number, raw = false) =>
    `${API}/subtitles/${torrentId}/${fileIndex}${raw ? '?format=raw' : ''}`,

  transcodeLease: (source: 'download' | 'library', id: string | number) =>
    `${API}/transcode/${source}/${encodeId(id)}/lease`,
  transcodeRelease: (source: 'download' | 'library', id: string | number) =>
    `${API}/transcode/${source}/${encodeId(id)}/release`,
  transcodeMeta: (source: 'download' | 'library', id: string | number) =>
    `${API}/transcode/${source}/${encodeId(id)}/meta`,
  transcodePlaylist: (source: 'download' | 'library', id: string | number) =>
    `${API}/transcode/${source}/${encodeId(id)}/index.m3u8`,

  history: `${API}/history`,
  historyDelete: `${API}/history/delete`,
  historyClear: `${API}/history/clear`,
  historyOpen: `${API}/history/open`,
  historyProgress: `${API}/history/progress`,
  historyWatched: `${API}/history/watched`,
  progressReset: `${API}/progress/reset`,

  covers: `${API}/covers`,
  themes: `${API}/themes`,
  config: `${API}/config`,

  partyCreate: `${API}/party/create`,
  partyAttach: `${API}/party/attach`,
  partyInvite: `${API}/party/invite`,
  partyJoin: `${API}/party/join`,
  partyLeave: `${API}/party/leave`,
  partyState: `${API}/party/state`,
  partyRescanLocal: `${API}/party/rescan-local`,

  systemOpenFolder: `${API}/system/open-folder`,
  tunnelStatus: `${API}/tunnel/status`,
  tunnelStart: `${API}/tunnel/start`,
  tunnelStop: `${API}/tunnel/stop`,

  ws: `${API}/ws`,
  partyWs: (code: string, clientId: string) =>
    `${API}/party/ws?code=${encodeURIComponent(code)}&clientId=${encodeURIComponent(clientId)}`,
} as const
