/** Canonical React Query keys and prefix roots used for invalidation. */
export const queryKeys = {
  plugins: ['plugins'] as const,
  tunnelStatus: ['tunnel-status'] as const,

  catalogRows: ['catalog-rows'] as const,
  catalogRowRoot: ['catalog-row'] as const,
  catalogRow: (pluginId: string, catalogId: string) =>
    ['catalog-row', pluginId, catalogId] as const,
  catalogSearchRoot: ['catalog-search'] as const,
  catalogSearch: (query: string, type: string) => ['catalog-search', query, type] as const,
  catalogItemRoot: ['catalog-item'] as const,
  catalogItem: (pluginId?: string, type?: string, id?: string) =>
    ['catalog-item', pluginId, type, id] as const,
  catalogReleasesRoot: ['catalog-releases'] as const,
  catalogReleases: (pluginId?: string, type?: string, id?: string, episodeId?: string | null) =>
    ['catalog-releases', pluginId, type, id, episodeId] as const,

  watchlist: ['watchlist'] as const,

  library: ['library'] as const,
  libraryGroups: ['library-groups'] as const,
  history: ['history'] as const,
  continueWatching: ['continue-watching'] as const,
} as const
