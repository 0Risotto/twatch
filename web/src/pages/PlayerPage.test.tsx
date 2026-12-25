import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { useAppStore } from '@/store/app'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { PlayerPage } from './PlayerPage'

import { withMedia } from '@/test/fixtures'

vi.mock('@/features/player/useDirectAudioProbe', () => ({
  hlsUrlFor: () => null,
  useDirectAudioProbe: () => ({ pending: false, key: '', tracks: [], useHls: false }),
}))

const base: Omit<DownloadSnapshot, 'media'> = {
  id: 1,
  torrentId: 7,
  torrentName: 'Test Torrent',
  label: 'file',
  fileNames: ['file'],
  url: 'magnet:test',
  progress: 0.5,
  speed: 1024,
  uploadSpeed: 0,
  peers: 2,
  totalSize: 2048,
  downloaded: 1024,
  uploaded: 0,
  ratio: 0,
  seeding: false,
  etaSeconds: 1,
  isStreaming: true,
  state: 'streaming',
  origin: 'torrent',
  complete: false,
  streamPath: '/api/stream/7/0',
  subtitles: [],
  error: null,
  fileIndex: 0,
  queue: [],
  resumePosition: null,
  catalogLink: null,
  poster: null,
}

function renderWith(download: Omit<DownloadSnapshot, 'media'>) {
  const item = withMedia(download)
  useAppStore.setState({
    downloads: [item],
  })
  return render(
    <MemoryRouter initialEntries={[`/player?download=${item.id}`]}>
      <QueryClientProvider client={new QueryClient()}>
        <PlaybackProvider>
          <PlayerPage />
        </PlaybackProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('PlayerPage media modes', () => {
  it('renders video for a movie file', () => {
    const { container } = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    expect(container.querySelector('video')).not.toBeNull()
    const subtitleCanvas = container.querySelector('canvas[aria-hidden="true"]')
    expect(subtitleCanvas?.parentElement).toHaveClass('flex', 'items-center', 'justify-center')
    expect(screen.getByRole('button', { name: 'Back 10 seconds' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Forward 10 seconds' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy stream URL' })).not.toBeInTheDocument()
  })

  it('hides the title header and watch-party rail while idle and reveals them on mouse movement', () => {
    vi.useFakeTimers()
    try {
      const { container } = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
      const video = container.querySelector('video') as HTMLVideoElement
      const title = screen.getByRole('heading', { level: 1 })
      const party = screen.getByRole('button', { name: 'Watch party' })
      expect(title.closest('[aria-hidden="true"]')).toBeNull()
      expect(party.closest('[inert]')).toBeNull()

      act(() => {
        video.dispatchEvent(new Event('play'))
      })
      act(() => {
        vi.advanceTimersByTime(3_000)
      })
      expect(title.closest('[aria-hidden="true"]')).not.toBeNull()
      expect(title.closest('[inert]')).not.toBeNull()
      expect(party.closest('[inert]')).not.toBeNull()

      act(() => {
        window.dispatchEvent(new Event('pointermove'))
      })
      expect(title.closest('[aria-hidden="true"]')).toBeNull()
      expect(title.closest('[inert]')).toBeNull()
      expect(party.closest('[inert]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('routes an MKV through the local transcode player', () => {
    const { container } = renderWith({ ...base, label: 'movie.mkv', fileNames: ['movie.mkv'] })
    expect(container.querySelector('video')).not.toBeNull()
    expect(container.innerHTML).not.toContain('This video needs a native player')
  })

  it('renders an audio element for a direct audio file', () => {
    const { container } = renderWith({ ...base, label: 'track.flac', fileNames: ['track.flac'] })
    expect(container.querySelector('audio')).not.toBeNull()
  })

  it('routes unsupported audio formats through HLS playback', () => {
    const { container } = renderWith({ ...base, label: 'track.mka', fileNames: ['track.mka'] })
    expect(container.querySelector('audio')).toBeNull()
    expect(container.querySelector('video')).not.toBeNull()
  })

  it('attaches in-torrent subtitles to the video element', () => {
    const { container } = renderWith({
      ...base,
      label: 'episode.mp4',
      fileNames: ['episode.mp4'],
      subtitles: [
        { index: 2, name: 'episode.en.srt' },
        { index: 3, name: 'episode.es.srt' },
      ],
    })
    const tracks = [...container.querySelectorAll('track')]
    expect(tracks).toHaveLength(2)
    expect(tracks[0].getAttribute('src')).toBe('/api/subtitles/7/2')
    expect(tracks[0].getAttribute('srclang')).toBe('en')
    expect(tracks[0].getAttribute('label')).toBe('English')
  })

  it('renders an image for an image file', () => {
    const { container } = renderWith({ ...base, label: 'cover.jpg', fileNames: ['cover.jpg'] })
    const image = container.querySelector('img')
    expect(image).not.toBeNull()
    expect(image?.getAttribute('src')).toBe('/api/stream/7/0')
  })

  it('shows the in-player episode playlist for torrent queues', () => {
    const { container } = renderWith({
      ...base,
      label: 'episode-1.mp4',
      fileNames: ['episode-1.mp4'],
      queue: [
        { index: 0, name: 'episode-1.mp4', size: 100 },
        { index: 1, name: 'episode-2.mp4', size: 200 },
      ],
    })

    const playlist = container.querySelector('[aria-label="Playlist"]')
    expect(playlist).not.toBeNull()
    fireEvent.click(playlist!)
    expect(container.textContent).toContain('episode-2.mp4')
  })

  it('keeps external subtitle loading available from the subtitle menu', () => {
    const { container } = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    const subtitles = container.querySelector('[aria-label="Subtitles"]')
    expect(subtitles).not.toBeNull()
    fireEvent.click(subtitles!)
    expect(container.textContent).toContain('Load subtitle file')
  })

  it('does not render the old stream-health sidebar', () => {
    const { container } = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    expect(container.textContent).not.toContain('Stream health')
    expect(container.textContent).not.toContain('Playback queue')
  })

  it('toggles the player shortcuts overlay with question mark', async () => {
    renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })

    fireEvent.keyDown(window, { key: '?' })
    expect(await screen.findByRole('heading', { name: 'Player shortcuts' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Player shortcuts' })).not.toBeInTheDocument(),
    )
  })

  it('toggles the developer diagnostics overlay', async () => {
    renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })

    fireEvent.keyDown(window, { key: 'd' })
    const overlay = await screen.findByRole('status', { name: 'Playback diagnostics' })
    expect(overlay).toBeInTheDocument()
    expect(overlay.textContent).toContain('first frame')
    expect(overlay.textContent).toContain('dropped frames')

    fireEvent.keyDown(window, { key: 'd' })
    await waitFor(() =>
      expect(
        screen.queryByRole('status', { name: 'Playback diagnostics' }),
      ).not.toBeInTheDocument(),
    )
  })

  it('accepts a dragged subtitle file', async () => {
    const { container } = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    const stage = container.querySelector('.player-stage')
    expect(stage).not.toBeNull()
    const content = '1\n00:00:00,000 --> 00:00:02,000\nHello\n'
    const file = new File([content], 'movie.en.srt', { type: 'application/x-subrip' })
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(content) })
    const dataTransfer = { types: ['Files'], files: [file] }

    fireEvent.dragOver(stage!, { dataTransfer })
    expect(await screen.findByText('Drop subtitle file')).toBeInTheDocument()
    fireEvent.drop(stage!, { dataTransfer })

    await waitFor(() =>
      expect(
        Object.keys(window.localStorage).some(
          key =>
            key.startsWith('twatch.external-subtitle:') &&
            window.localStorage.getItem(key)?.includes('movie.en.srt'),
        ),
      ).toBe(true),
    )
    expect(screen.queryByText('Drop subtitle file')).not.toBeInTheDocument()
  })

  it('remembers volume and playback rate for the same torrent', async () => {
    const first = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    const firstVideo = first.container.querySelector('video') as HTMLVideoElement
    act(() => {
      firstVideo.volume = 0.35
      fireEvent(firstVideo, new Event('volumechange'))
    })
    fireEvent.click(screen.getByRole('button', { name: 'Playback settings' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Playback speed' }), {
      target: { value: '1.5' },
    })
    await waitFor(() => expect(firstVideo.playbackRate).toBe(1.5))
    await waitFor(() =>
      expect(window.localStorage.getItem('twatch.playback-preferences')).toContain('Test Torrent'),
    )
    first.unmount()

    const second = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    const nextVideo = second.container.querySelector('video') as HTMLVideoElement
    await waitFor(() => expect(nextVideo.volume).toBeCloseTo(0.35, 2))
    expect(nextVideo.playbackRate).toBe(1.5)
  })

  it('shows a next-up overlay at the end of an episode and lets the user cancel it', async () => {
    const { container } = renderWith({
      ...base,
      label: 'episode-1.mp4',
      fileNames: ['episode-1.mp4'],
      queue: [
        { index: 0, name: 'episode-1.mp4', size: 100 },
        { index: 1, name: 'Show.S01E02.1080p.mp4', size: 200 },
      ],
    })
    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    fireEvent(video!, new Event('ended'))

    expect(await screen.findByText(/Up next/)).toBeInTheDocument()
    expect(screen.getByText('Play now')).toBeInTheDocument()
    expect(screen.getByText('Cancel')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Cancel'))
    await waitFor(() => expect(screen.queryByText(/Up next/)).not.toBeInTheDocument())
  })

  it('switches direct playback to compatibility mode when the video errors', async () => {
    const { container } = renderWith({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    const initialVideo = container.querySelector('video')
    expect(initialVideo?.getAttribute('src')).toBe('/api/stream/7/0')

    fireEvent.error(initialVideo!)

    await waitFor(() => expect(container.querySelector('video')).not.toBe(initialVideo))
  })

  it('shows the open-file fallback for a PDF', () => {
    const { container } = renderWith({ ...base, label: 'book.pdf', fileNames: ['book.pdf'] })
    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('audio')).toBeNull()
    expect(container.innerHTML).toContain('PDF preview is not available')
  })
})
