import { MemoryRouter } from 'react-router-dom'

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionSnapshot } from '@/types/api'

import { api } from '@/lib/api'

import { PreviewDialog } from './PreviewDialog'

vi.mock('@/lib/api', () => ({
  api: {
    preview: vi.fn(),
    watchFile: vi.fn(),
    covers: vi.fn(),
  },
}))

function file(index: number, name: string, size = 10) {
  return {
    index,
    name,
    size,
    selected: false,
    watched: false,
    downloaded: false,
    downloading: false,
    complete: false,
  }
}

const session: SessionSnapshot = {
  url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
  name: 'Demo Torrent',
  files: [
    file(0, 'Extras/Interview.mkv'),
    file(2, 'Season 1/Episode.02.mkv'),
    file(3, 'cover.jpg'),
  ],
  selectedCount: 0,
  selectedSize: 0,
  totalSize: 30,
  downloadRoot: null,
}

function renderDialog(target: { url: string; fileIndex?: number; filename?: string }) {
  return render(
    <MemoryRouter>
      <PreviewDialog target={target} onClose={vi.fn()} onOpen={vi.fn()} />
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PreviewDialog release hints', () => {
  it('pins and highlights a file selected by index', async () => {
    vi.mocked(api.preview).mockResolvedValue(session)
    vi.mocked(api.covers).mockResolvedValue([])
    renderDialog({ url: session.url, fileIndex: 2 })

    expect(await screen.findByText('Season 1/Episode.02.mkv')).toBeInTheDocument()
    expect(screen.getByText('Suggested')).toBeInTheDocument()
    expect(screen.getByText('Suggested file')).toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show all 3 files in torrent' }))
    const list = await screen.findByRole('list')
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3))
    const items = within(list).getAllByRole('listitem')
    expect(within(items[0]).getByText('Season 1/Episode.02.mkv')).toBeInTheDocument()
    expect(within(items[0]).getByText('Suggested')).toBeInTheDocument()
    expect(items[0]).toHaveAttribute('data-suggested', 'true')
  })

  it('falls back to a filename hint when the index is missing', async () => {
    vi.mocked(api.preview).mockResolvedValue(session)
    vi.mocked(api.covers).mockResolvedValue([])
    renderDialog({ url: session.url, fileIndex: 99, filename: 'episode.02.mkv' })

    expect(await screen.findByText('Season 1/Episode.02.mkv')).toBeInTheDocument()
    expect(screen.getByText('Suggested')).toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('notes when the hinted file is not present', async () => {
    vi.mocked(api.preview).mockResolvedValue(session)
    vi.mocked(api.covers).mockResolvedValue([])
    renderDialog({ url: session.url, filename: 'missing.mkv' })

    expect(
      await screen.findByText('The suggested file was not found in this torrent.'),
    ).toBeInTheDocument()
  })
})
