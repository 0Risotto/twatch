import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CatalogItem, PluginSummary, WatchlistEntry } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { CatalogItemDialog } from './CatalogItemDialog'

vi.mock('@/lib/api', () => ({
  api: {
    catalogItem: vi.fn(),
    catalogReleases: vi.fn(),
    watchlist: vi.fn(),
    addToWatchlist: vi.fn(),
    removeFromWatchlist: vi.fn(),
  },
}))

const item: CatalogItem = {
  id: 'demo-movie',
  pluginId: 'demo.catalog',
  type: 'movie',
  title: 'Demo Movie',
  originalTitle: null,
  year: 2026,
  description: 'A synthetic movie.',
  genres: [],
  externalIds: {},
  artwork: { poster: null, background: null, logo: null },
  episodes: [],
  tracks: [],
  authors: [],
  artists: [],
  album: null,
  isbn: null,
  metadata: {},
}

const plugin: PluginSummary = {
  id: 'demo.catalog',
  name: 'Demo catalog',
  version: '1.0.0',
  description: 'Synthetic catalog',
  types: ['movie'],
  resources: ['meta', 'releases'],
  catalogs: [],
  releaseSources: ['torrent'],
  permissions: [],
  settings: [],
  enabled: true,
  error: null,
}

const entry: WatchlistEntry = { item, addedAtMs: 1_700_000_000_000 }

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CatalogItemDialog item={item} plugins={[plugin]} onClose={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.mocked(api.catalogItem).mockResolvedValue(item)
  vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [] })
  vi.mocked(api.watchlist).mockResolvedValue([])
  vi.mocked(api.addToWatchlist).mockResolvedValue(entry)
  vi.mocked(api.removeFromWatchlist).mockResolvedValue({ ok: true })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ toasts: [] })
})

describe('CatalogItemDialog watchlist toggle', () => {
  it('adds the active catalog item to the watchlist', async () => {
    vi.mocked(api.watchlist).mockResolvedValueOnce([]).mockResolvedValueOnce([entry])
    renderDialog()

    const button = await screen.findByRole('button', { name: /Add to watchlist/ })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)

    await waitFor(() => expect(api.addToWatchlist).toHaveBeenCalledWith(item))
    expect(await screen.findByRole('button', { name: /In watchlist/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('removes an already saved item from the watchlist', async () => {
    vi.mocked(api.watchlist).mockResolvedValue([entry])
    renderDialog()

    fireEvent.click(await screen.findByRole('button', { name: /In watchlist/ }))

    await waitFor(() =>
      expect(api.removeFromWatchlist).toHaveBeenCalledWith({
        pluginId: 'demo.catalog',
        type: 'movie',
        id: 'demo-movie',
      }),
    )
  })
})
