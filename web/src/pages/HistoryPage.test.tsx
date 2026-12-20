import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { HistoryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { HistoryPage } from './HistoryPage'

vi.mock('@/lib/api', () => ({
  api: {
    history: vi.fn(),
    openHistory: vi.fn(),
    watchFile: vi.fn(),
    renameHistory: vi.fn(),
    deleteHistory: vi.fn(),
    deleteHistoryEntries: vi.fn(),
    clearHistory: vi.fn(),
    saveProgress: vi.fn(),
    resetProgress: vi.fn(),
    setHistoryWatched: vi.fn(),
  },
}))

function makeEntries(): HistoryEntry[] {
  return [
    {
      url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000001',
      customName: null,
      torrentName: 'Show Torrent',
      addedAt: 1_700_000_000,
      watched: true,
      watchedFiles: ['Show.S01E01.mkv'],
      downloaded: false,
      downloadedFiles: [],
      progress: {
        'Show.S01E02.mkv': { position: 300, duration: 600, updatedAt: 1_700_000_100 },
      },
    },
    {
      url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000002',
      customName: 'Saved Movie',
      torrentName: 'Movie Torrent',
      addedAt: 1_650_000_000,
      watched: false,
      watchedFiles: [],
      downloaded: true,
      downloadedFiles: ['Movie.mkv'],
      progress: {
        'Movie.mkv': { position: 95, duration: 100, updatedAt: 1_700_000_050 },
      },
    },
    {
      url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000003',
      customName: null,
      torrentName: 'Old Torrent',
      addedAt: 1_600_000_000,
      watched: true,
      watchedFiles: [],
      downloaded: false,
      downloadedFiles: [],
      progress: {},
    },
  ]
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/torrent" element={<div>Torrent route</div>} />
          <Route path="/player" element={<div>Player route</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function chooseOption(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

let entries: HistoryEntry[] = []

beforeEach(() => {
  entries = makeEntries()
  vi.mocked(api.history).mockImplementation(async () => entries)
  vi.mocked(api.deleteHistory).mockImplementation(async url => {
    entries = entries.filter(entry => entry.url !== url)
    return { ok: true }
  })
  vi.mocked(api.deleteHistoryEntries).mockImplementation(async urls => {
    entries = entries.filter(entry => !urls.includes(entry.url))
    return { deleted: urls.length, failed: [] }
  })
  vi.mocked(api.clearHistory).mockImplementation(async () => {
    const deleted = entries.length
    entries = []
    return { deleted, failed: [] }
  })
  vi.mocked(api.resetProgress).mockImplementation(async target => {
    entries = entries.map(entry => (entry.url === target.url ? { ...entry, progress: {} } : entry))
    return { ok: true }
  })
  vi.mocked(api.setHistoryWatched).mockImplementation(async (url, watched) => {
    entries = entries.map(entry =>
      entry.url === url
        ? { ...entry, watched, watchedFiles: watched ? entry.watchedFiles : [] }
        : entry,
    )
    return { ok: true }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ session: null })
})

describe('HistoryPage', () => {
  it('filters, searches, and sorts history entries', async () => {
    renderPage()
    expect(await screen.findByText('Show Torrent')).toBeInTheDocument()
    expect(screen.getByText('Saved Movie')).toBeInTheDocument()
    expect(screen.getByText('Old Torrent')).toBeInTheDocument()
    expect(screen.getByText(/In progress · 50%/)).toBeInTheDocument()
    expect(screen.getAllByText('Finished').length).toBeGreaterThan(0)

    chooseOption('Filter by status', 'In progress')
    await waitFor(() => expect(screen.queryByText('Saved Movie')).not.toBeInTheDocument())
    expect(screen.getByText('Show Torrent')).toBeInTheDocument()
    expect(screen.queryByText('Old Torrent')).not.toBeInTheDocument()

    chooseOption('Filter by status', 'Finished')
    await waitFor(() => expect(screen.getByText('Saved Movie')).toBeInTheDocument())
    expect(screen.queryByText('Show Torrent')).not.toBeInTheDocument()

    chooseOption('Filter by status', 'All entries')
    fireEvent.change(screen.getByLabelText('Filter history'), {
      target: { value: 'S01E02' },
    })
    await waitFor(() => expect(screen.queryByText('Old Torrent')).not.toBeInTheDocument())
    expect(screen.getByText('Show Torrent')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter history'), { target: { value: '' } })
    chooseOption('Sort history', 'Name A–Z')
    await waitFor(() => {
      const articles = screen.getAllByRole('article')
      expect(articles[0].textContent).toContain('Old Torrent')
      expect(articles[2].textContent).toContain('Show Torrent')
    })
  })

  it('selects and removes multiple history entries', async () => {
    renderPage()
    await screen.findByText('Show Torrent')
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }))
    expect(screen.getByText('3 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Remove 3/ }))

    expect(
      await screen.findByRole('heading', { name: 'Remove 3 entries from history?' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove entries' }))

    await waitFor(() => expect(api.deleteHistoryEntries).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.deleteHistoryEntries).mock.calls[0][0]).toHaveLength(3)
    expect(await screen.findByText('No history')).toBeInTheDocument()
  })

  it('removes a single entry and clears all history', async () => {
    renderPage()
    await screen.findByText('Show Torrent')
    fireEvent.click(screen.getAllByRole('button', { name: 'More history actions' })[0])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete history entry' }))
    expect(await screen.findByRole('heading', { name: 'Remove from history?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove entry' }))
    await waitFor(() => expect(api.deleteHistory).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Remove from history?' }),
      ).not.toBeInTheDocument(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Clear all history?' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear history' }))
    await waitFor(() => expect(api.clearHistory).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('No history')).toBeInTheDocument()
  })

  it('resets progress and toggles watched state from a history row', async () => {
    renderPage()
    await screen.findByText('Show Torrent')
    expect(screen.getByText(/In progress · 50%/)).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'More history actions' })[0])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset progress' }))
    await waitFor(() =>
      expect(api.resetProgress).toHaveBeenCalledWith({
        source: 'history',
        url: entries[0].url,
      }),
    )
    await waitFor(() => expect(screen.queryByText(/In progress · 50%/)).not.toBeInTheDocument())

    const markSaved = screen
      .getAllByRole('article')
      .find(article => article.textContent?.includes('Saved Movie'))
    expect(markSaved).toBeTruthy()
    fireEvent.click(within(markSaved!).getByRole('button', { name: 'More history actions' }))
    fireEvent.click(within(markSaved!).getByRole('menuitem', { name: 'Mark watched' }))
    await waitFor(() => expect(api.setHistoryWatched).toHaveBeenCalledWith(entries[1].url, true))
    await waitFor(() =>
      expect(
        within(markSaved!).getByRole('button', { name: 'More history actions' }),
      ).toBeInTheDocument(),
    )
    fireEvent.click(within(markSaved!).getByRole('button', { name: 'More history actions' }))
    expect(within(markSaved!).getByRole('menuitem', { name: 'Mark unwatched' })).toBeInTheDocument()
  })

  it('resumes the latest in-progress file', async () => {
    vi.mocked(api.openHistory).mockResolvedValue({
      url: entries[0].url,
      name: 'Show Torrent',
      files: [
        {
          index: 2,
          name: 'Show.S01E02.mkv',
          size: 1024,
          selected: false,
          watched: false,
          downloaded: false,
          downloading: false,
          complete: false,
        },
      ],
      selectedCount: 0,
      selectedSize: 0,
      totalSize: 1024,
      downloadRoot: null,
    })
    vi.mocked(api.watchFile).mockResolvedValue({ id: 9 } as never)
    renderPage()
    await screen.findByText('Show Torrent')
    fireEvent.click(screen.getAllByRole('button', { name: 'Resume' })[0])
    await waitFor(() => expect(api.openHistory).toHaveBeenCalledWith(entries[0].url))
    await waitFor(() => expect(api.watchFile).toHaveBeenCalledWith(2))
    expect(await screen.findByText('Player route')).toBeInTheDocument()
  })
})
