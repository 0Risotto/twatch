import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { mediaForFiles, withMedia } from '@/test/fixtures'

import { DownloadsPage } from './DownloadsPage'

vi.mock('@/lib/api', () => ({
  api: {
    deleteDownloads: vi.fn(),
    setDownloadSeeding: vi.fn(),
    library: vi.fn(),
    libraryGroups: vi.fn(),
    resumeDownload: vi.fn(),
    pauseDownload: vi.fn(),
  },
}))

function download(overrides: Partial<DownloadSnapshot>): DownloadSnapshot {
  return withMedia({
    id: 1,
    torrentId: 7,
    torrentName: 'Test Torrent',
    label: 'Movie.mp4',
    fileNames: ['Movie.mp4'],
    url: 'magnet:test',
    progress: 0.5,
    speed: 100,
    uploadSpeed: 0,
    peers: 2,
    totalSize: 1024,
    downloaded: 512,
    etaSeconds: 5,
    isStreaming: false,
    state: 'downloading',
    streamPath: null,
    subtitles: [],
    error: null,
    fileIndex: 0,
    queue: [],
    resumePosition: null,
    ...overrides,
  })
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
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.mocked(api.deleteDownloads).mockImplementation(async ids => ({
    deleted: ids.length,
    failed: [],
  }))
  vi.mocked(api.setDownloadSeeding).mockResolvedValue({ ok: true })
  vi.mocked(api.resumeDownload).mockResolvedValue({ ok: true })
  vi.mocked(api.pauseDownload).mockResolvedValue({ ok: true })
  vi.mocked(api.libraryGroups).mockResolvedValue({
    groups: [],
    filesCount: 0,
    totalSize: 0,
    thumbnailVersion: 1,
  })
  useAppStore.setState({
    downloads: [
      download({
        id: 1,
        label: 'Small.mp4',
        fileNames: ['Small.mp4'],
        state: 'completed',
        totalSize: 100,
      }),
      download({
        id: 2,
        label: 'Large.mp4',
        fileNames: ['Large.mp4'],
        state: 'completed',
        totalSize: 900,
      }),
      download({
        id: 3,
        label: 'Failed.mp4',
        fileNames: ['Failed.mp4'],
        state: 'failed',
        totalSize: 400,
      }),
    ],
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ downloads: [] })
})

describe('DownloadsPage', () => {
  it('sorts completed downloads and summarizes total size', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    chooseOption('Sort downloads', 'Largest first')

    await waitFor(() => {
      const cards = [...document.querySelectorAll('[data-download-id]')]
      expect(cards.map(card => card.getAttribute('data-download-id'))).toEqual(['2', '1'])
    })
    expect(screen.getByText('Total size')).toBeInTheDocument()
    expect(screen.getByText('1.4 KB')).toBeInTheDocument()
  })

  it('deletes a completed download with files and refreshes library queries', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue({
      groups: [],
      filesCount: 0,
      totalSize: 0,
      thumbnailVersion: 1,
    })
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    const card = document.querySelector('[data-download-id="1"]') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Remove from activity' }))
    expect(await screen.findByRole('heading', { name: 'Remove download?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete files' }))

    await waitFor(() =>
      expect(api.deleteDownloads).toHaveBeenCalledWith([1], { deleteFiles: true }),
    )
    await waitFor(() => expect(api.libraryGroups).toHaveBeenCalledTimes(2))
  })

  it('opens a matched completed download without waiting for another library lookup', async () => {
    vi.mocked(api.library).mockResolvedValue([])
    vi.mocked(api.libraryGroups).mockResolvedValue({
      groups: [
        {
          id: 'small-group',
          title: 'Small Movie',
          year: 2026,
          kind: 'movie',
          linked: true,
          genres: [],
          description: null,
          poster: null,
          backdrop: null,
          totalSize: 100,
          updatedMs: 1,
          thumbnailVersion: 1,
          watched: false,
          hasHistory: false,
          lastActivityMs: 1,
          files: [
            {
              id: 'small-library-entry',
              name: 'Small.mp4',
              relativePath: 'Small.mp4',
              root: 'downloads',
              size: 100,
              modifiedMs: 1,
              streamPath: '/api/library/small-library-entry/stream',
              resumePosition: 42,
              catalogLink: null,
              media: mediaForFiles(
                { kind: 'library', value: 'small-library-entry' },
                'Small.mp4',
                'Small.mp4',
                100,
                '/api/library/small-library-entry/stream',
              ),
              displayTitle: 'Small Movie',
              parsedYear: 2026,
              season: null,
              episode: null,
              source: 'local',
              status: 'ready',
              progress: 1,
              downloadId: 1,
              historyUrl: null,
              watched: false,
              lastActivityMs: 1,
              historyProgress: null,
              duration: null,
            },
          ],
        },
      ],
      filesCount: 1,
      totalSize: 100,
      thumbnailVersion: 1,
    })
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/downloads']}>
          <Routes>
            <Route path="/downloads" element={<DownloadsPage />} />
            <Route path="/player" element={<div>Player destination</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    await waitFor(() =>
      expect(document.querySelector('[data-download-id="1"] h3')?.textContent).toContain(
        'Small Movie',
      ),
    )
    const card = document.querySelector('[data-download-id="1"]')
    expect(card).not.toBeNull()
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: 'Open local file' }))

    expect(await screen.findByText('Player destination')).toBeInTheDocument()
    expect(api.library).not.toHaveBeenCalled()
  })

  it('selects and removes completed records without deleting files', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Remove 2/ }))

    await waitFor(() =>
      expect(api.deleteDownloads).toHaveBeenCalledWith(expect.arrayContaining([1, 2])),
    )
    await waitFor(() => expect(screen.queryByText('Small.mp4')).not.toBeInTheDocument())
    expect(screen.queryByText('Large.mp4')).not.toBeInTheDocument()
  })

  it('clears failed records from the tab button', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Failed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear failed' }))
    await waitFor(() => expect(api.deleteDownloads).toHaveBeenCalledWith([3]))
    await waitFor(() => expect(screen.queryByText('Failed.mp4')).not.toBeInTheDocument())
  })

  it('filters downloads by title or file name', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    fireEvent.change(screen.getByLabelText('Filter downloads'), { target: { value: 'large' } })

    await waitFor(() => {
      const cards = [...document.querySelectorAll('[data-download-id]')]
      expect(cards.map(card => card.getAttribute('data-download-id'))).toEqual(['2'])
    })
    fireEvent.change(screen.getByLabelText('Filter downloads'), { target: { value: 'missing' } })
    expect(await screen.findByText('No matching downloads')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
    await waitFor(() => expect(screen.getAllByText(/Large/).length).toBeGreaterThan(0))
  })

  it('keeps a restoring seeding entry out of the active tab', async () => {
    useAppStore.setState({
      downloads: [
        download({
          id: 9,
          label: 'Seeding.mp4',
          fileNames: ['Seeding.mp4'],
          state: 'starting',
          seeding: true,
          totalSize: 1024,
        }),
      ],
    })
    renderPage()
    expect(screen.getByRole('tab', { name: /Active 0/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Seeding 1/ }))
    expect(await screen.findByRole('heading', { name: 'Seeding' })).toBeInTheDocument()
  })

  it('distinguishes complete local files from completed torrents', async () => {
    useAppStore.setState({
      downloads: [
        download({
          id: 21,
          label: 'Local.mp4',
          fileNames: ['Local.mp4'],
          state: 'completed',
          progress: 1,
          origin: 'local',
          complete: true,
        }),
        download({
          id: 22,
          label: 'Torrent.mp4',
          fileNames: ['Torrent.mp4'],
          state: 'completed',
          progress: 1,
          origin: 'torrent',
          complete: true,
        }),
      ],
    })
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed 2/ }))
    expect(await screen.findByText('Local file')).toBeInTheDocument()
    expect(screen.getByText('Torrent complete')).toBeInTheDocument()
    expect(screen.getByText('1 local · 1 torrent')).toBeInTheDocument()
  })

  it('stops all seeding without removing the completed records', async () => {
    useAppStore.setState({
      downloads: [
        download({
          id: 11,
          label: 'One.mp4',
          fileNames: ['One.mp4'],
          state: 'completed',
          seeding: true,
          progress: 1,
        }),
        download({
          id: 12,
          label: 'Two.mp4',
          fileNames: ['Two.mp4'],
          state: 'completed',
          seeding: true,
          progress: 1,
        }),
      ],
    })
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Seeding 2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop all' }))
    await waitFor(() => expect(api.setDownloadSeeding).toHaveBeenCalledWith(11, false))
    expect(api.setDownloadSeeding).toHaveBeenCalledWith(12, false)
    expect(api.deleteDownloads).not.toHaveBeenCalled()
  })

  it('starts seeding for a restored completed download without an active torrent handle', async () => {
    useAppStore.setState({
      downloads: [
        download({
          id: 7,
          torrentId: null,
          label: 'Restored.mp4',
          fileNames: ['Restored.mp4'],
          progress: 1,
          downloaded: 1024,
          state: 'completed',
        }),
      ],
    })
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Seed$/ }))
    await waitFor(() => expect(api.setDownloadSeeding).toHaveBeenCalledWith(7, true))
  })

  it('shows catalog title, episode, and poster instead of raw release names', async () => {
    const raw = 'Dexter.Resurrection.S01E02.1080p.x265-ELiTE.mkv'
    useAppStore.setState({
      downloads: [
        download({
          id: 31,
          label: raw,
          fileNames: [raw],
          torrentName: raw,
          state: 'downloading',
          catalogLink: {
            pluginId: 'demo.catalog',
            itemId: 'dexter',
            mediaType: 'series',
            title: 'Dexter: Resurrection',
            year: 2025,
            episodeId: 'ep-2',
            season: 1,
            episode: 2,
            episodeTitle: 'Camera Shy',
            episodeDescription: null,
            episodeThumbnail: null,
          },
          poster: 'https://example.test/dexter-poster.jpg',
        }),
      ],
    })
    const { container } = renderPage()

    expect(await screen.findByText('Dexter: Resurrection')).toBeInTheDocument()
    expect(screen.getByText('S01E02 · Camera Shy')).toBeInTheDocument()
    expect(screen.queryByText(raw)).not.toBeInTheDocument()
    expect(
      container.querySelector('img[src="https://example.test/dexter-poster.jpg"]'),
    ).toBeTruthy()
  })

  it('uses matching library metadata for completed download posters and titles', async () => {
    vi.mocked(api.libraryGroups).mockResolvedValue({
      groups: [
        {
          id: 'die-hard',
          title: 'Die Hard',
          year: 1988,
          kind: 'movie',
          linked: true,
          genres: [],
          description: null,
          poster: 'https://example.test/die-hard-poster.jpg',
          backdrop: null,
          totalSize: 1024,
          updatedMs: 1,
          thumbnailVersion: 1,
          watched: false,
          hasHistory: false,
          lastActivityMs: 1,
          files: [
            {
              id: 'downloads-die-hard',
              name: 'Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4',
              relativePath: 'Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4',
              root: 'downloads',
              size: 1024,
              modifiedMs: 1,
              streamPath: '/api/library/downloads-die-hard/stream',
              resumePosition: null,
              catalogLink: null,
              media: mediaForFiles(
                { kind: 'library', value: 'downloads-die-hard' },
                'Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4',
                'Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4',
                1024,
                '/api/library/downloads-die-hard/stream',
              ),
              displayTitle: 'Die Hard',
              parsedYear: 1988,
              season: null,
              episode: null,
              source: 'local',
              status: 'ready',
              progress: 1,
              downloadId: 32,
              historyUrl: null,
              watched: false,
              lastActivityMs: 1,
              historyProgress: null,
              duration: null,
            },
          ],
        },
      ],
      filesCount: 1,
      totalSize: 1024,
      thumbnailVersion: 1,
    })
    useAppStore.setState({
      downloads: [
        download({
          id: 32,
          label: 'Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4',
          fileNames: ['Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4'],
          torrentName: 'Die Hard (1988) [1080p]',
          state: 'completed',
          progress: 1,
          downloaded: 1024,
        }),
      ],
    })
    const { container } = renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))

    expect(await screen.findByText('Die Hard')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        container.querySelector('img[src="https://example.test/die-hard-poster.jpg"]'),
      ).toBeTruthy(),
    )
  })

  it('resumes paused streams as background downloads and resumes all paused entries', async () => {
    useAppStore.setState({
      downloads: [
        download({
          id: 40,
          label: 'Episode.mp4',
          fileNames: ['Episode.mp4'],
          isStreaming: true,
          state: 'paused',
        }),
        download({
          id: 41,
          label: 'Archive.zip',
          fileNames: ['Archive.zip'],
          isStreaming: false,
          state: 'paused',
        }),
      ],
    })
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: /Resume all \(2\)/ }))
    await waitFor(() => expect(api.resumeDownload).toHaveBeenCalledWith(40, { background: true }))
    expect(api.resumeDownload).toHaveBeenCalledWith(41, undefined)
  })

  it('opens the matching local library file', async () => {
    const entry: LibraryEntry = {
      id: 'downloads-large',
      name: 'Large.mp4',
      relativePath: 'Large.mp4',
      root: 'downloads',
      size: 900,
      modifiedMs: null,
      streamPath: '/api/library/downloads-large/stream',
      resumePosition: null,
      catalogLink: null,
      media: mediaForFiles(
        { kind: 'library', value: 'downloads-large' },
        'Large.mp4',
        'Large.mp4',
        900,
        '/api/library/downloads-large/stream',
      ),
    }
    vi.mocked(api.library).mockResolvedValue([entry])
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    const card = document.querySelector('[data-download-id="2"]') as HTMLElement
    fireEvent.click(card.querySelector('button.btn-secondary')!)
    await waitFor(() => expect(api.library).toHaveBeenCalled())
    expect(screen.getByRole('heading', { name: 'Downloads' })).toBeInTheDocument()
  })
})
