import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CatalogItem, WatchlistEntry } from '@/types/api'

import { api } from '@/lib/api'

import { WatchlistPage } from './WatchlistPage'

vi.mock('@/lib/api', () => ({
  api: {
    plugins: vi.fn(),
    watchlist: vi.fn(),
    removeFromWatchlist: vi.fn(),
    catalogItem: vi.fn(),
    catalogReleases: vi.fn(),
    addToWatchlist: vi.fn(),
  },
}))

const item: CatalogItem = {
  id: 'demo-show',
  pluginId: 'demo.catalog',
  type: 'series',
  title: 'Demo Show',
  originalTitle: null,
  year: 2026,
  description: 'A synthetic series.',
  genres: ['Drama'],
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

const entry: WatchlistEntry = { item, addedAtMs: 1_700_000_000_000 }

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/watchlist']}>
        <Routes>
          <Route path="/watchlist" element={<WatchlistPage />} />
          <Route path="/search" element={<div>Search route</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.mocked(api.plugins).mockResolvedValue([])
  vi.mocked(api.removeFromWatchlist).mockResolvedValue({ ok: true })
  vi.mocked(api.catalogItem).mockResolvedValue(item)
  vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [] })
  vi.mocked(api.addToWatchlist).mockResolvedValue(entry)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('WatchlistPage', () => {
  it('shows an empty state that links to catalog search', async () => {
    vi.mocked(api.watchlist).mockResolvedValue([])
    renderPage()

    expect(await screen.findByText('Your watchlist is empty')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Find something to watch/ }))
    expect(await screen.findByText('Search route')).toBeInTheDocument()
  })

  it('renders saved items and removes one from the watchlist', async () => {
    vi.mocked(api.watchlist).mockResolvedValueOnce([entry]).mockResolvedValueOnce([])
    renderPage()

    expect(await screen.findByText('Demo Show')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Demo Show' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Demo Show from watchlist' }))

    await waitFor(() =>
      expect(api.removeFromWatchlist).toHaveBeenCalledWith({
        pluginId: 'demo.catalog',
        type: 'series',
        id: 'demo-show',
      }),
    )
    expect(await screen.findByText('Your watchlist is empty')).toBeInTheDocument()
  })

  it('opens the catalog item dialog from a saved item', async () => {
    vi.mocked(api.watchlist).mockResolvedValue([entry])
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Open Demo Show' }))
    expect(await screen.findByRole('button', { name: /In watchlist/ })).toBeInTheDocument()
    expect(
      await screen.findByText('This plugin did not return any releases for this item.'),
    ).toBeInTheDocument()
  })
})
