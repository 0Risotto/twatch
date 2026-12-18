import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CatalogItem } from '@/types/api'

import { api } from '@/lib/api'

import { SearchPage } from './SearchPage'

vi.mock('@/lib/api', () => ({
  api: {
    plugins: vi.fn(),
    catalogSearch: vi.fn(),
    catalogItem: vi.fn(),
    catalogReleases: vi.fn(),
    covers: vi.fn(),
    preview: vi.fn(),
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

function renderPage(entry = '/search?q=demo') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/search" element={<SearchPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('SearchPage', () => {
  it('runs a catalog search from the URL query and shows results', async () => {
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.catalogSearch).mockResolvedValue({ items: [item], failures: [] })
    renderPage()

    expect(await screen.findByLabelText('Search catalog')).toHaveValue('demo')
    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    await waitFor(() => expect(api.catalogSearch).toHaveBeenCalledWith('demo', [], 0))
  })

  it('prompts for a query when empty', async () => {
    vi.mocked(api.plugins).mockResolvedValue([])
    renderPage('/search')

    expect(
      await screen.findByText('Search installed plugins and your local library.'),
    ).toBeInTheDocument()
    expect(api.catalogSearch).not.toHaveBeenCalled()
  })
})
