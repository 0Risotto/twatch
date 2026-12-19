import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

const secondItem: CatalogItem = {
  ...item,
  id: 'older-movie',
  pluginId: 'other.catalog',
  title: 'Older Movie',
  year: 2020,
  genres: ['Action'],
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
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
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

  it('loads the next page and appends deduplicated results', async () => {
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.catalogSearch)
      .mockResolvedValueOnce({
        items: [item],
        failures: [],
        nextPage: 1,
        pluginStatuses: [],
      })
      .mockResolvedValueOnce({
        items: [item, secondItem],
        failures: [],
        nextPage: null,
        pluginStatuses: [],
      })
    renderPage()

    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('Older Movie')).toBeInTheDocument()
    await waitFor(() => expect(api.catalogSearch).toHaveBeenCalledWith('demo', [], 1))
    expect(screen.getAllByText('Demo Movie')).toHaveLength(1)
  })

  it('filters by source, year, genre and shows per-plugin status', async () => {
    vi.mocked(api.plugins).mockResolvedValue([
      {
        id: 'demo.catalog',
        name: 'Demo catalog',
        version: '1.0.0',
        description: 'Synthetic catalog',
        types: ['movie'],
        resources: ['search'],
        catalogs: [],
        releaseSources: [],
        permissions: [],
        settings: [],
        enabled: true,
        error: null,
      },
      {
        id: 'broken.catalog',
        name: 'Broken plugin',
        version: '1.0.0',
        description: 'Synthetic failing plugin',
        types: ['movie'],
        resources: ['search'],
        catalogs: [],
        releaseSources: [],
        permissions: [],
        settings: [],
        enabled: true,
        error: null,
      },
    ])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item, secondItem],
      failures: [{ pluginId: 'broken.catalog', message: 'Provider timed out' }],
      nextPage: null,
      pluginStatuses: [
        {
          pluginId: 'demo.catalog',
          ok: true,
          durationMs: 120,
          itemCount: 1,
          timedOut: false,
          message: null,
        },
        {
          pluginId: 'broken.catalog',
          ok: false,
          durationMs: 8000,
          itemCount: 0,
          timedOut: true,
          message: 'Provider timed out',
        },
      ],
    })
    renderPage()

    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    expect(screen.getByText('Older Movie')).toBeInTheDocument()
    expect(screen.getByText(/Demo catalog · 120 ms/)).toBeInTheDocument()
    expect(screen.getByText(/Broken plugin · timed out/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by source'), {
      target: { value: 'demo.catalog' },
    })
    expect(screen.queryByText('Older Movie')).not.toBeInTheDocument()
    expect(screen.getByText('Demo Movie')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by year'), { target: { value: '2020' } })
    expect(screen.getByText(/No matching results/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by source'), { target: { value: 'all' } })
    expect(screen.getByText('Older Movie')).toBeInTheDocument()
    expect(screen.queryByText('Demo Movie')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by year'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Sort results'), { target: { value: 'newest' } })
    const titles = screen
      .getAllByRole('button')
      .filter(button => /Demo Movie|Older Movie/.test(button.textContent ?? ''))
      .map(button => (button.textContent?.includes('Older Movie') ? 'Older Movie' : 'Demo Movie'))
    expect(titles).toEqual(['Demo Movie', 'Older Movie'])
  })

  it('remembers recent searches across an empty query', async () => {
    window.localStorage.clear()
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    renderPage('/search')
    const input = await screen.findByLabelText('Search catalog')
    fireEvent.change(input, { target: { value: 'demo' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    expect(window.localStorage.getItem('twatch.catalog-recent-searches')).toContain('demo')

    fireEvent.change(input, { target: { value: '' } })
    expect(await screen.findByRole('button', { name: 'demo' })).toBeInTheDocument()
  })
})
