import { MemoryRouter } from 'react-router-dom'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { DownloadsPage } from './DownloadsPage'

import { mediaForFiles, withMedia } from '@/test/fixtures'

vi.mock('@/lib/api', () => ({
  api: {
    removeDownload: vi.fn(),
    setDownloadSeeding: vi.fn(),
    library: vi.fn(),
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
  return render(
    <MemoryRouter initialEntries={['/downloads']}>
      <DownloadsPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.mocked(api.removeDownload).mockResolvedValue({ ok: true })
  vi.mocked(api.setDownloadSeeding).mockResolvedValue({ ok: true })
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

  it('selects and removes completed records without deleting files', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Remove 2/ }))

    await waitFor(() => expect(api.removeDownload).toHaveBeenCalledWith(1))
    expect(api.removeDownload).toHaveBeenCalledWith(2)
    await waitFor(() => expect(screen.queryByText('Small.mp4')).not.toBeInTheDocument())
    expect(screen.queryByText('Large.mp4')).not.toBeInTheDocument()
  })

  it('clears failed records from the tab button', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: /Failed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear failed' }))
    await waitFor(() => expect(api.removeDownload).toHaveBeenCalledWith(3))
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
    await waitFor(() => expect(screen.getAllByText(/mp4/).length).toBeGreaterThan(0))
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
    expect(await screen.findByText('Seeding.mp4')).toBeInTheDocument()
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
    expect(api.removeDownload).not.toHaveBeenCalled()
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
