import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { api } from '@/lib/api'

import { downloadTrack } from './playbackTrack'
import { useMediaPlayer } from './useMediaPlayer'

import { withMedia } from '@/test/fixtures'

vi.mock('@/lib/api', () => ({
  api: {
    saveProgress: vi.fn(),
  },
}))

function makeDownload(overrides: Partial<DownloadSnapshot> = {}): DownloadSnapshot {
  return withMedia({
    id: 1,
    torrentId: 7,
    torrentName: 'Test Torrent',
    label: 'movie.mp4',
    fileNames: ['movie.mp4'],
    url: 'magnet:test',
    progress: 0.5,
    speed: 0,
    uploadSpeed: 0,
    peers: 1,
    totalSize: 100,
    downloaded: 50,
    etaSeconds: null,
    isStreaming: true,
    state: 'streaming',
    streamPath: '/api/stream/7/0',
    subtitles: [],
    error: null,
    fileIndex: 0,
    queue: [],
    resumePosition: null,
    ...overrides,
  })
}

function videoElement(duration = 100): HTMLVideoElement {
  const media = document.createElement('video')
  let currentTime = 0
  Object.defineProperty(media, 'duration', { configurable: true, writable: true, value: duration })
  Object.defineProperty(media, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: value => {
      currentTime = value
    },
  })
  return media
}

beforeEach(() => {
  vi.mocked(api.saveProgress).mockResolvedValue({ ok: true })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('useMediaPlayer bug fixes', () => {
  it('retries HLS resume after the reported duration grows', () => {
    const media = videoElement(10)
    const ref = { current: media as HTMLMediaElement | null }
    const download = makeDownload({
      id: 2,
      label: 'show.mkv',
      fileNames: ['show.mkv'],
      streamPath: '/api/stream/7/0',
      resumePosition: 120,
    })
    const track = downloadTrack(download)

    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))
    expect(media.currentTime).toBe(0)

    act(() => {
      Object.defineProperty(media, 'duration', { configurable: true, value: 300 })
      media.dispatchEvent(new Event('durationchange'))
    })

    expect(media.currentTime).toBe(120)
    expect(result.current.state.resumed).toBe(true)
  })

  it('persists progress from the outgoing media element when switching streams', async () => {
    const firstMedia = videoElement(100)
    firstMedia.currentTime = 42
    const ref = { current: firstMedia as HTMLMediaElement | null }
    const first = downloadTrack(makeDownload({ id: 1, url: 'magnet:first', label: 'first.mp4' }))
    const second = downloadTrack(
      makeDownload({
        id: 2,
        url: 'magnet:second',
        label: 'second.mp4',
        fileNames: ['second.mp4'],
      }),
    )
    vi.mocked(api.saveProgress).mockResolvedValue({ ok: true })

    const { rerender } = renderHook(
      ({ track }: { track: ReturnType<typeof downloadTrack> }) => useMediaPlayer(track, ref, {}),
      { initialProps: { track: first } },
    )
    act(() => {
      firstMedia.dispatchEvent(new Event('playing'))
    })

    const secondMedia = videoElement(100)
    ref.current = secondMedia
    rerender({ track: second })

    await waitFor(() =>
      expect(api.saveProgress).toHaveBeenCalledWith(
        'magnet:first',
        'first.mp4',
        42,
        100,
        expect.any(Number),
      ),
    )
  })

  it('does not overwrite HLS progress with offset-only time when the media is detached', async () => {
    const firstMedia = videoElement(600 - 341.17)
    firstMedia.currentTime = 4.08
    const ref = { current: firstMedia as HTMLMediaElement | null }
    const first = downloadTrack(
      makeDownload({
        id: 31,
        url: 'magnet:first-hls',
        label: 'show.mkv',
        fileNames: ['show.mkv'],
        streamPath: '/api/transcode/download/31/index.m3u8?start=341.170',
      }),
    )
    const second = downloadTrack(
      makeDownload({
        id: 32,
        url: 'magnet:second-hls',
        label: 'other.mkv',
        fileNames: ['other.mkv'],
        streamPath: '/api/transcode/download/32/index.m3u8?start=0.000',
      }),
    )
    const { rerender } = renderHook(
      ({ track, offset }: { track: ReturnType<typeof downloadTrack>; offset: number }) =>
        useMediaPlayer(track, ref, { duration: 600, timeOffset: offset }),
      { initialProps: { track: first, offset: 341.17 } },
    )
    act(() => {
      firstMedia.dispatchEvent(new Event('timeupdate'))
    })
    // Simulate the old media element being detached and reset before cleanup.
    firstMedia.currentTime = 0
    const secondMedia = videoElement(600)
    ref.current = secondMedia
    rerender({ track: second, offset: 0 })

    await waitFor(() =>
      expect(api.saveProgress).toHaveBeenCalledWith(
        'magnet:first-hls',
        'show.mkv',
        345.25,
        600,
        expect.any(Number),
      ),
    )
    expect(api.saveProgress).not.toHaveBeenCalledWith(
      'magnet:first-hls',
      'show.mkv',
      341.17,
      600,
      expect.any(Number),
    )
  })

  it('ignores AbortError when pause interrupts an in-flight play request', async () => {
    const media = videoElement(100)
    media.play = vi
      .fn()
      .mockRejectedValue(
        new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'),
      )
    const ref = { current: media as HTMLMediaElement | null }
    const { result } = renderHook(() => useMediaPlayer(null, ref, {}))

    act(() => result.current.play())

    await waitFor(() => expect(result.current.state.paused).toBe(true))
    expect(result.current.state.error).toBe(false)
    expect(result.current.state.errorDetails).toBeNull()
  })

  it('maps media time through an HLS offset for display, seeking, and persistence', async () => {
    const media = videoElement(60)
    media.currentTime = 10
    const ref = { current: media as HTMLMediaElement | null }
    const download = makeDownload({
      id: 21,
      label: 'movie.mkv',
      fileNames: ['movie.mkv'],
      streamPath: '/api/transcode/download/21/index.m3u8?start=120.000',
      resumePosition: null,
    })
    const track = downloadTrack(download)
    const { result } = renderHook(() =>
      useMediaPlayer(track, ref, { duration: 180, timeOffset: 120 }),
    )

    act(() => {
      media.dispatchEvent(new Event('timeupdate'))
      media.dispatchEvent(new Event('playing'))
    })
    expect(result.current.clock.getSnapshot().currentTime).toBe(130)

    act(() => result.current.seek(150))
    expect(media.currentTime).toBe(30)
    expect(result.current.clock.getSnapshot().currentTime).toBe(150)

    act(() => result.current.saveProgress(true))
    await waitFor(() =>
      expect(api.saveProgress).toHaveBeenCalledWith(
        'magnet:test',
        'movie.mkv',
        150,
        180,
        expect.any(Number),
      ),
    )
  })

  it('keeps playing after seeking while playing and stays paused while paused', () => {
    const media = videoElement(100)
    let paused = false
    Object.defineProperty(media, 'paused', { configurable: true, get: () => paused })
    Object.defineProperty(media, 'ended', { configurable: true, value: false })
    const play = vi.fn(async () => {
      paused = false
    })
    media.play = play
    const ref = { current: media as HTMLMediaElement | null }
    const { result } = renderHook(() => useMediaPlayer(null, ref, {}))

    act(() => result.current.seek(25))
    expect(media.currentTime).toBe(25)
    expect(play).toHaveBeenCalled()
    play.mockClear()

    paused = true
    act(() => result.current.seek(50))
    expect(media.currentTime).toBe(50)
    expect(play).not.toHaveBeenCalled()
  })

  it('restores audible volume when unmuting from zero', () => {
    const media = videoElement(100)
    const ref = { current: media as HTMLMediaElement | null }
    const { result } = renderHook(() => useMediaPlayer(null, ref, {}))

    act(() => result.current.setVolume(0))
    expect(media.volume).toBe(0)
    expect(media.muted).toBe(true)

    act(() => result.current.toggleMute())
    expect(media.muted).toBe(false)
    expect(media.volume).toBeGreaterThan(0)
  })
})
