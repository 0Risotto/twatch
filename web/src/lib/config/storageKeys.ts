/**
 * Canonical browser storage keys. Never rename existing values without a
 * migration/fallback; public/theme-boot.js mirrors theme and mode for first paint.
 */
export const STORAGE_KEYS = {
  theme: 'twatch.theme',
  mode: 'twatch.mode',
  motion: 'twatch.motion',
  updateCheck: 'twatch.update-check',
  coverCache: 'twatch.cover-cache-v1',
  playbackPreferences: 'twatch.playback-preferences',
  playbackDefaults: 'twatch.playback-defaults',
  hlsPreferences: 'twatch.hls-preferences',
  hlsDefaults: 'twatch.hls-defaults',
  activeDownload: 'twatch.active-download',
  playerAutoFullscreen: 'twatch.player-auto-fullscreen',
  clientId: 'twatch.client-id',
  playerDiagnostics: 'twatch.player-diagnostics',
  subtitlePreferences: 'twatch.subtitle-preferences',
  subtitleDefaults: 'twatch.subtitle-defaults',
  miniPlayerPosition: 'twatch.miniplayer-position:v2',
  catalogRecentSearches: 'twatch.catalog-recent-searches',
  catalogRecentFilters: 'twatch.catalog-recent-filters',
  readerOpenBooks: 'twatch.reader.open-books',
  partyName: 'twatch.party-name',
  partyClientId: 'twatch.party-client-id',
  pendingStream: 'twatch.pendingStream',
} as const

export function updateDismissedKey(version: string): string {
  return `twatch.update-dismissed:${version}`
}

export function readerBookKey(bookId: string): string {
  return `twatch.reader.${bookId}`
}

export function externalSubtitleKey(key: string): string {
  return `twatch.external-subtitle:${key}`
}
