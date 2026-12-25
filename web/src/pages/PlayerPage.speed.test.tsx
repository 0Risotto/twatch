import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { PlayerPage } from './PlayerPage'

import { mediaForFiles, withMedia } from '@/test/fixtures'

const mockHls = vi.hoisted(() => {
  const state = {
    instances: [] as MockHls[],
    resetRateOnAttach: false,
  }
  class MockHls {
    static Events = {
      ERROR: 'error',
      MANIFEST_PARSED: 'manifestParsed',
      AUDIO_TRACKS_UPDATED: 'audioTracksUpdated',
      AUDIO_TRACK_SWITCHED: 'audioTrackSwitched',
      LEVEL_SWITCHED: 'levelSwitched',
    }

    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' }
    static isSupported = () => true
    static instances = state.instances

    loadSource = vi.fn()
    attachMedia = vi.fn((media: HTMLMediaElement) => {
      if (state.resetRateOnAttach) {
        const reset = Number.isFinite(media.defaultPlaybackRate) ? media.defaultPlaybackRate : 1
        if (media.playbackRate !== reset) {
          media.playbackRate = reset
          media.dispatchEvent(new Event('ratechange'))
        }
      }
    })
    destroy = vi.fn()
    audioTracks = []
    levels = []
    audioTrack = -1
    currentLevel = -1
    manualLevel = -1
    on = vi.fn()
    off = vi.fn()

    constructor() {
      MockHls.instances.push(this)
    }
  }
  return Object.assign(state, { MockHls })
})

vi.mock('hls.js', () => ({ default: mockHls.MockHls }))

const base: Omit<DownloadSnapshot, 'media'> = {
  id: 1,
  torrentId: 7,
  torrentName: 'Test Torrent',
  label: 'movie.mp4',
  fileNames: ['movie.mp4'],
  url: 'magnet:test',
  progress: 0.5,
  speed: 0,
  uploadSpeed: 0,
  peers: 2,
  totalSize: 2048,
  downloaded: 1024,
  uploaded: 0,
  ratio: 0,
  seeding: false,
  etaSeconds: 1,
  isStreaming: false,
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

const matrix: LibraryEntry = {
  id: 'matrix-4k',
  name: 'The.Matrix.1999.2160p.mkv',
  relativePath: 'Movies/The.Matrix.1999.2160p.mkv',
  root: 'downloads',
  size: 6_500_000_000,
  modifiedMs: 1,
  streamPath: '/api/library/matrix-4k/stream',
  resumePosition: 0,
  catalogLink: null,
  media: mediaForFiles(
    { kind: 'library', value: 'matrix-4k' },
    'The.Matrix.1999.2160p.mkv',
    'The.Matrix.1999.2160p.mkv',
    6_500_000_000,
    '/api/library/matrix-4k/stream',
  ),
}

function metaFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/meta')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ duration: 100, audioTracks: [], chapters: [] }),
      } as Response
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response
  })
}

function renderDownload(download: Omit<DownloadSnapshot, 'media'>) {
  const item = withMedia(download)
  useAppStore.setState({ downloads: [item] })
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
  mockHls.resetRateOnAttach = false
  mockHls.instances.length = 0
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('PlaybackProvider speed preservation', () => {
  it('keeps playback rate and paused state across direct→HLS fallback', async () => {
    vi.spyOn(api, 'saveProgress').mockResolvedValue({ ok: true } as never)
    vi.spyOn(api, 'leaseTranscode').mockResolvedValue({ ok: true } as never)
    vi.spyOn(api, 'releaseTranscode').mockResolvedValue({ ok: true } as never)
    vi.spyOn(api, 'heartbeatDownload').mockResolvedValue({ ok: true } as never)
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve())
    vi.stubGlobal('fetch', metaFetch())

    const { container } = renderDownload({ ...base, label: 'movie.mp4', fileNames: ['movie.mp4'] })
    const initial = container.querySelector('video') as HTMLVideoElement
    expect(initial.getAttribute('src')).toBe('/api/stream/7/0')

    fireEvent.keyDown(window, { key: ']' })
    fireEvent.keyDown(window, { key: ']' })
    await waitFor(() => expect(initial.playbackRate).toBe(1.5))

    fireEvent.error(initial)
    await waitFor(() => {
      const next = container.querySelector('video')
      expect(next).not.toBeNull()
      expect(next).not.toBe(initial)
    })
    const next = container.querySelector('video') as HTMLVideoElement
    await waitFor(() => expect(next.playbackRate).toBe(1.5))
    fireEvent(next, new Event('loadeddata'))
    fireEvent(next, new Event('canplay'))
    expect(playSpy).not.toHaveBeenCalled()
  })

  it('does not let HLS attachMedia reset the saved playback rate', async () => {
    mockHls.resetRateOnAttach = true
    window.localStorage.setItem(
      'twatch.playback-preferences',
      JSON.stringify({ 'library:matrix-4k': { rate: 1.5 } }),
    )
    vi.spyOn(api, 'library').mockResolvedValue([matrix])
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([])
    vi.spyOn(api, 'leaseTranscode').mockResolvedValue({ ok: true } as never)
    vi.spyOn(api, 'releaseTranscode').mockResolvedValue({ ok: true } as never)
    vi.spyOn(api, 'saveProgress').mockResolvedValue({ ok: true } as never)
    vi.stubGlobal('fetch', metaFetch())

    const { container } = render(
      <MemoryRouter initialEntries={['/player?library=matrix-4k']}>
        <QueryClientProvider client={new QueryClient()}>
          <PlaybackProvider>
            <PlayerPage />
          </PlaybackProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    await waitFor(() => expect(mockHls.instances[0]?.attachMedia).toHaveBeenCalled())
    const video = container.querySelector('video') as HTMLVideoElement
    await waitFor(() => expect(video.playbackRate).toBe(1.5))
    const savedRate = (
      JSON.parse(window.localStorage.getItem('twatch.playback-preferences') ?? '{}') as Record<
        string,
        { rate?: number }
      >
    )['library:matrix-4k']?.rate
    expect(savedRate).toBe(1.5)
  })
})
