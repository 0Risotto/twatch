import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LibraryEntry } from '@/types/api'
import type { LibraryGroupsResponse } from '@/types/library'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { LibraryPage } from './LibraryPage'

import { mediaForFiles, withMedia } from '@/test/fixtures'

vi.mock('@/lib/api', () => ({
  api: {
    library: vi.fn(),
    libraryGroups: vi.fn(),
    rescanLibrary: vi.fn(),
    deleteLibraryFile: vi.fn(),
    deleteLibraryFiles: vi.fn(),
    refreshLibraryThumbnails: vi.fn(),
    pauseDownload: vi.fn(),
    resumeDownload: vi.fn(),
    removeDownload: vi.fn(),
  },
}))

const entries: LibraryEntry[] = [
  {
    id: 'downloads-6d6f766965',
    name: 'Movie.mkv',
    relativePath: 'Movies/Movie.mkv',
    root: 'downloads',
    size: 2_147_483_648,
    modifiedMs: Date.now() - 60_000,
    streamPath: '/api/library/downloads-6d6f766965/stream',
    resumePosition: null,
    catalogLink: null,
    media: mediaForFiles(
      { kind: 'library', value: 'downloads-6d6f766965' },
      'Movie.mkv',
      'Movie.mkv',
      2_147_483_648,
      '/api/library/downloads-6d6f766965/stream',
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

function responseFor(
  items: Array<{ entry: LibraryEntry; title?: string; linked?: boolean; kind?: string }>,
): LibraryGroupsResponse {
  const groups = items.map(({ entry, title, linked, kind }) => ({
    id: entry.id,
    title: title ?? entry.name.replace(/\.[^.]+$/, '').replace(/[._-]+/g, ' '),
    year: null,
    kind: kind ?? (entry.media.kind === 'book' ? 'book' : 'movie'),
    linked: linked ?? Boolean(entry.catalogLink),
    genres: [],
    description: null,
    poster: null,
    backdrop: null,
    totalSize: entry.size,
    updatedMs: entry.modifiedMs,
    thumbnailVersion: 1,
    files: [
      {
        ...entry,
        displayTitle: title ?? entry.name.replace(/\.[^.]+$/, '').replace(/[._-]+/g, ' '),
        parsedYear: null,
        season: null,
        episode: null,
      },
    ],
  }))
  return {
    groups,
    filesCount: items.length,
    totalSize: items.reduce((sum, item) => sum + item.entry.size, 0),
    thumbnailVersion: 1,
  }
}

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
  it('groups local files under clean titles and filters by title', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue(
      responseFor([{ entry: entries[0] }, { entry: entries[1] }]),
    )
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Movie' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Show' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter local library'), {
      target: { value: 'show' },
    })
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Movie' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('heading', { name: 'Show' })).toBeInTheDocument()
  })

  it('nests multiple files inside a group', async () => {
    const episodeOne = { ...entries[0], id: 'downloads-ep-1', name: 'Show.S01E01.mkv' }
    const episodeTwo = { ...entries[0], id: 'downloads-ep-2', name: 'Show.S01E02.mkv' }
    vi.mocked(api.libraryGroups).mockResolvedValue({
      groups: [
        {
          ...responseFor([{ entry: entries[0], title: 'Show', kind: 'series' }]).groups[0],
          id: 'folder:Show',
          title: 'Show',
          kind: 'series',
          totalSize: episodeOne.size + episodeTwo.size,
          files: [
            { ...episodeOne, displayTitle: 'S01E01', parsedYear: null, season: 1, episode: 1 },
            { ...episodeTwo, displayTitle: 'S01E02', parsedYear: null, season: 1, episode: 2 },
          ],
        },
      ],
      filesCount: 2,
      totalSize: episodeOne.size + episodeTwo.size,
      thumbnailVersion: 1,
    })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Show' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '2 files' }))
    expect(await screen.findByText('S01E01')).toBeInTheDocument()
    expect(screen.getByText('S01E02')).toBeInTheDocument()
  })

  it('shows books with an open action', async () => {
    const book: LibraryEntry = {
      id: 'downloads-book',
      name: 'Book.epub',
      relativePath: 'Books/Book.epub',
      root: 'downloads',
      size: 1024,
      modifiedMs: null,
      streamPath: '/api/library/downloads-book/stream',
      resumePosition: null,
      catalogLink: null,
      media: mediaForFiles(
        { kind: 'library', value: 'downloads-book' },
        'Book.epub',
        'Book.epub',
        1024,
        '/api/library/downloads-book/stream',
      ),
    }
    vi.mocked(api.libraryGroups).mockResolvedValue(
      responseFor([{ entry: book, title: 'Book', kind: 'book' }]),
    )
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Book' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument()
  })

  it('opens the global player for a library entry', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue(
      responseFor([{ entry: entries[0] }, { entry: entries[1] }]),
    )
    renderPage()

    const buttons = await screen.findAllByRole('button', { name: 'Play' })
    fireEvent.click(buttons[0])
    expect(await screen.findByText(/Player route/)).toBeInTheDocument()
    expect(screen.getByText(/library=downloads-6d6f766965/)).toBeInTheDocument()
  })

  it('deletes a library file after confirmation', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue(responseFor([{ entry: entries[0] }]))
    vi.mocked(api.deleteLibraryFile).mockResolvedValue({ deleted: 1, failed: [] })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Movie' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Movie.mkv' }))
    expect(await screen.findByRole('heading', { name: 'Delete this file?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete file' }))

    await waitFor(() => expect(api.deleteLibraryFile).toHaveBeenCalledWith(entries[0].id))
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Movie' })).not.toBeInTheDocument(),
    )
  })

  it('shows linked catalog context for a matched group', async () => {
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
    vi.mocked(api.libraryGroups).mockResolvedValue(
      responseFor([{ entry: linked, title: 'Demo Show', linked: true, kind: 'series' }]),
    )
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Demo Show' })).toBeInTheDocument()
    expect(screen.getByText('Linked')).toBeInTheDocument()
  })

  it('deletes selected files in bulk', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue(
      responseFor([{ entry: entries[0] }, { entry: entries[1] }]),
    )
    vi.mocked(api.deleteLibraryFiles).mockResolvedValue({ deleted: 2, failed: [] })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Movie' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Delete 2/ }))
    expect(await screen.findByRole('heading', { name: 'Delete 2 files?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete files' }))

    await waitFor(() =>
      expect(api.deleteLibraryFiles).toHaveBeenCalledWith(
        expect.arrayContaining([entries[0].id, entries[1].id]),
      ),
    )
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Movie' })).not.toBeInTheDocument(),
    )
    expect(screen.queryByText('Show')).not.toBeInTheDocument()
  })

  it('filters linked and unmatched groups', async () => {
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
    vi.mocked(api.libraryGroups).mockResolvedValue(
      responseFor([
        { entry: linked, title: 'Demo Show', linked: true, kind: 'series' },
        { entry: entries[1], title: 'Show', linked: false },
      ]),
    )
    renderPage()

    await screen.findByRole('heading', { name: 'Demo Show' })
    chooseOption('Catalog link filter', 'Linked to catalog')
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Show' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('heading', { name: 'Demo Show' })).toBeInTheDocument()

    chooseOption('Catalog link filter', 'Unmatched')
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Demo Show' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('heading', { name: 'Show' })).toBeInTheDocument()
  })

  it('rescans and updates the list', async () => {
    vi.mocked(api.libraryGroups)
      .mockResolvedValueOnce({ groups: [], filesCount: 0, totalSize: 0, thumbnailVersion: 1 })
      .mockResolvedValue(responseFor([{ entry: entries[0] }]))
    vi.mocked(api.rescanLibrary).mockResolvedValue([entries[0]])
    renderPage()

    expect(await screen.findByText('No local media')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /rescan/i }))
    expect(await screen.findByRole('heading', { name: 'Movie' })).toBeInTheDocument()
    expect(api.rescanLibrary).toHaveBeenCalled()
  })

  it('refreshes cached thumbnails', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue(responseFor([{ entry: entries[0] }]))
    vi.mocked(api.refreshLibraryThumbnails).mockResolvedValue({ ok: true })
    renderPage()

    await screen.findByRole('heading', { name: 'Movie' })
    fireEvent.click(screen.getByRole('button', { name: /Refresh thumbnails/i }))
    await waitFor(() => expect(api.refreshLibraryThumbnails).toHaveBeenCalled())
  })

  it('shows active transfers with pause and removal controls', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue(responseFor([{ entry: entries[0] }]))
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
