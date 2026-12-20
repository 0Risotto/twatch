import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionSnapshot } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { AddTorrentDialog } from './AddTorrentDialog'

vi.mock('@/lib/api', () => ({
  api: {
    preview: vi.fn(),
    watchFile: vi.fn(),
    covers: vi.fn(),
  },
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderDialog() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<div>Home route</div>} />
        <Route path="/search" element={<LocationProbe />} />
        <Route path="/player" element={<LocationProbe />} />
      </Routes>
      <AddTorrentDialog />
    </MemoryRouter>,
  )
}

const session: SessionSnapshot = {
  url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
  name: 'Demo Torrent',
  files: [
    {
      index: 0,
      name: 'Demo.Movie.mkv',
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
  downloadRoot: '/downloads/twatch',
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useUiStore.setState({ addTorrentOpen: false })
  useAppStore.setState({ session: null, toasts: [] })
})

describe('AddTorrentDialog', () => {
  it('routes plain titles to catalog search', async () => {
    useUiStore.setState({ addTorrentOpen: true })
    renderDialog()

    const input = await screen.findByLabelText('Magnet link, .torrent URL, or title')
    fireEvent.change(input, { target: { value: 'Dune' } })
    fireEvent.submit(input.closest('form')!)

    expect(await screen.findByTestId('location')).toHaveTextContent('/search?q=Dune')
    expect(useUiStore.getState().addTorrentOpen).toBe(false)
  })

  it('opens the existing preview flow for a magnet link', async () => {
    vi.mocked(api.preview).mockResolvedValue(session)
    vi.mocked(api.covers).mockResolvedValue([])
    useUiStore.setState({ addTorrentOpen: true })
    renderDialog()

    const input = await screen.findByLabelText('Magnet link, .torrent URL, or title')
    fireEvent.change(input, { target: { value: session.url } })
    fireEvent.submit(input.closest('form')!)

    await waitFor(() => expect(api.preview).toHaveBeenCalledWith(session.url))
    expect(await screen.findByText('Demo.Movie.mkv')).toBeInTheDocument()
    expect(useUiStore.getState().addTorrentOpen).toBe(false)
  })
})
