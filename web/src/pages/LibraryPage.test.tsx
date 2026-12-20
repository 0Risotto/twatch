import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { LibraryPage } from './LibraryPage'

import { mediaForFiles, withMedia } from '@/test/fixtures'

vi.mock('@/lib/api', () => ({
  api: {
    library: vi.fn(),
    rescanLibrary: vi.fn(),
    deleteLibraryFile: vi.fn(),
    deleteLibraryFiles: vi.fn(),
    pauseDownload: vi.fn(),
    resumeDownload: vi.fn(),
    removeDownload: vi.fn(),
  },
}))

const entries: LibraryEntry[] = [
  {
    id: 'cache-6d6f766965',
    name: 'Movie.mkv',
    relativePath: 'Movies/Movie.mkv',
    root: 'downloads',
    size: 2_147_483_648,
    modifiedMs: Date.now() - 60_000,
    streamPath: '/api/library/cache-6d6f766965/stream',
    resumePosition: null,
    catalogLink: null,
    media: mediaForFiles(
      { kind: 'library', value: 'cache-6d6f766965' },
      'Movie.mkv',
      'Movie.mkv',
      2_147_483_648,
      '/api/library/cache-6d6f766965/stream',
    ),
  },
  {
    id: 'downloads-73686f77',
    name: 'Show.mp4',
    relativePath: 'Show/Show.mp4',
    root: 'downloads',
    size: 1024,
    modifiedMs: null,
    streamPath: '/api/library/downloads-73686f77/stream',
    resumePosition: null,
    catalogLink: null,
    media: mediaForFiles(
      { kind: 'library', value: 'downloads-73686f77' },
      'Show.mp4',
      'Show.mp4',
      1024,
      '/api/library/downloads-73686f77/stream',
    ),
  },
]

function PlayerRoute() {
  const location = useLocation()
  return <div>Player route {location.search}</div>
}

function chooseOption(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/library']}>
        <PlaybackProvider>
          <Routes>
            <Route path="/library" element={<LibraryPage />} />
            <Route path="/player" element={<PlayerRoute />} />
          </Routes>
        </PlaybackProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ downloads: [] })
})

describe('LibraryPage', () => {
  it('lists local files and filters by title', async () => {
    vi.mocked(api.library).mockResolvedValue(entries)
    renderPage()

    expect(await screen.findByText('Movie.mkv')).toBeInTheDocument()
    expect(screen.getByText('Show.mp4')).toBeInTheDocument()
    expect(document.querySelector('img[src*="/api/library/"]')).not.toBeNull()

    fireEvent.change(screen.getByLabelText('Filter local library'), {
      target: { value: 'show' },
    })
    await waitFor(() => expect(screen.queryByText('Movie.mkv')).not.toBeInTheDocument())
    expect(screen.getByText('Show.mp4')).toBeInTheDocument()
  })

  it('shows books with an open action', async () => {
    const book: LibraryEntry = {
      id: 'cache-book',
      name: 'Book.epub',
      relativePath: 'Books/Book.epub',
      root: 'downloads',
      size: 1024,
      modifiedMs: null,
      streamPath: '/api/library/cache-book/stream',
      resumePosition: null,
      catalogLink: null,
      media: mediaForFiles(
        { kind: 'library', value: 'cache-book' },
        'Book.epub',
        'Book.epub',
        1024,
        '/api/library/cache-book/stream',
      ),
    }
    vi.mocked(api.library).mockResolvedValue([book])
    renderPage()

    expect(await screen.findByText('Book.epub')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument()
  })

  it('opens the global player for a library entry', async () => {
    vi.mocked(api.library).mockResolvedValue(entries)
    renderPage()

    const buttons = await screen.findAllByRole('button', { name: 'Play' })
    fireEvent.click(buttons[0])
    expect(await screen.findByText(/Player route/)).toBeInTheDocument()
    expect(screen.getByText(/library=cache-6d6f766965/)).toBeInTheDocument()
  })

  it('deletes a library file after confirmation', async () => {
    vi.mocked(api.library).mockResolvedValue(entries)
    vi.mocked(api.deleteLibraryFile).mockResolvedValue({ deleted: 1, failed: [] })
    renderPage()

    expect(await screen.findByText('Movie.mkv')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Movie.mkv' }))
    expect(await screen.findByRole('heading', { name: 'Delete this file?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete file' }))

    await waitFor(() => expect(screen.queryByText('Movie.mkv')).not.toBeInTheDocument())
    expect(api.deleteLibraryFile).toHaveBeenCalledWith('cache-6d6f766965')
  })

  it('shows linked catalog context for a matched file', async () => {
    const linked: LibraryEntry = {
      ...entries[0],
      catalogLink: {
        pluginId: 'demo.catalog',
        itemId: 'demo-show',
        mediaType: 'series',
        title: 'Demo Show',
        year: 2026,
        episodeId: 'ep-2',
        season: 1,
        episode: 2,
        episodeTitle: 'Second Episode',
        episodeDescription: null,
        episodeThumbnail: null,
      },
    }
    vi.mocked(api.library).mockResolvedValue([linked])
    renderPage()

    expect(await screen.findByText('Demo Show (2026)')).toBeInTheDocument()
  })

  it('deletes selected files in bulk', async () => {
    vi.mocked(api.library).mockResolvedValue(entries)
    vi.mocked(api.deleteLibraryFiles).mockResolvedValue({ deleted: 2, failed: [] })
    renderPage()

    expect(await screen.findByText('Movie.mkv')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Delete 2/ }))
    expect(await screen.findByRole('heading', { name: 'Delete 2 files?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete files' }))

    await waitFor(() =>
      expect(api.deleteLibraryFiles).toHaveBeenCalledWith(
        expect.arrayContaining(['cache-6d6f766965', 'downloads-73686f77']),
      ),
    )
    await waitFor(() => expect(screen.queryByText('Movie.mkv')).not.toBeInTheDocument())
    expect(screen.queryByText('Show.mp4')).not.toBeInTheDocument()
  })

  it('filters linked and unmatched files', async () => {
    const linked: LibraryEntry = {
      ...entries[0],
      catalogLink: {
        pluginId: 'demo.catalog',
        itemId: 'demo-show',
        mediaType: 'series',
        title: 'Demo Show',
        year: 2026,
        episodeId: 'ep-2',
        season: 1,
        episode: 2,
        episodeTitle: 'Second Episode',
        episodeDescription: null,
        episodeThumbnail: null,
      },
    }
    vi.mocked(api.library).mockResolvedValue([linked, entries[1]])
    renderPage()

    await screen.findByText('Movie.mkv')
    chooseOption('Catalog link filter', 'Linked to catalog')
    await waitFor(() => expect(screen.queryByText('Show.mp4')).not.toBeInTheDocument())
    expect(screen.getByText('Movie.mkv')).toBeInTheDocument()

    chooseOption('Catalog link filter', 'Unmatched')
    await waitFor(() => expect(screen.queryByText('Movie.mkv')).not.toBeInTheDocument())
    expect(screen.getByText('Show.mp4')).toBeInTheDocument()
  })

  it('rescans and updates the list', async () => {
    vi.mocked(api.library).mockResolvedValue([])
    vi.mocked(api.rescanLibrary).mockResolvedValue([entries[0]])
    renderPage()

    expect(await screen.findByText('No local media')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /rescan/i }))
    expect(await screen.findByText('Movie.mkv')).toBeInTheDocument()
    expect(api.rescanLibrary).toHaveBeenCalled()
  })
  it('shows active transfers with pause and removal controls', async () => {
    vi.mocked(api.library).mockResolvedValue(entries)
    vi.mocked(api.pauseDownload).mockResolvedValue({ ok: true })
    vi.mocked(api.removeDownload).mockResolvedValue({ ok: true })
    useAppStore.setState({
      downloads: [
        withMedia({
          id: 9,
          torrentId: 7,
          torrentName: 'Transfer Torrent',
          label: 'Transfer.mp4',
          fileNames: ['Transfer.mp4'],
          url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000009',
          progress: 0.4,
          speed: 1024,
          uploadSpeed: 0,
          peers: 2,
          totalSize: 1000,
          downloaded: 400,
          etaSeconds: 60,
          isStreaming: false,
          state: 'downloading',
          streamPath: null,
          subtitles: [],
          error: null,
          fileIndex: 0,
          queue: [],
          resumePosition: null,
        }),
      ],
    })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Active transfers' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => expect(api.pauseDownload).toHaveBeenCalledWith(9))

    fireEvent.click(screen.getByRole('button', { name: 'Remove Transfer.mp4 from transfers' }))
    expect(await screen.findByRole('heading', { name: 'Remove transfer?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Keep files' }))
    await waitFor(() => expect(api.removeDownload).toHaveBeenCalledWith(9, undefined))
  })
})
