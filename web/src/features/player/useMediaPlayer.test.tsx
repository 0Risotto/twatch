import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { api } from '@/lib/api'

import { applyTransientRate } from '@/features/player/playbackRate'

import { withMedia } from '@/test/fixtures'

import { downloadTrack } from './playbackTrack'
import { useMediaPlayer } from './useMediaPlayer'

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

  it('keeps the advertised duration fixed while HLS media duration grows', async () => {
    const media = videoElement(30)
    const ref = { current: media as HTMLMediaElement | null }
    const download = makeDownload({
      id: 41,
      label: 'show.mkv',
      fileNames: ['show.mkv'],
      streamPath: '/api/transcode/download/41/index.m3u8',
    })
    const track = downloadTrack(download)
    const { result, rerender } = renderHook(
      ({ duration }: { duration: number | null }) => useMediaPlayer(track, ref, { duration }),
      { initialProps: { duration: null as number | null } },
    )

    act(() => {
      media.dispatchEvent(new Event('durationchange'))
    })
    expect(result.current.state.duration).toBe(30)

    rerender({ duration: 600 })
    act(() => {
      Object.defineProperty(media, 'duration', { configurable: true, value: 300 })
      media.dispatchEvent(new Event('durationchange'))
    })
    expect(result.current.state.duration).toBe(600)

    act(() => {
      Object.defineProperty(media, 'duration', { configurable: true, value: 900 })
      media.dispatchEvent(new Event('durationchange'))
    })
    expect(result.current.state.duration).toBe(600)

    media.currentTime = 250
    act(() => {
      media.dispatchEvent(new Event('timeupdate'))
      media.dispatchEvent(new Event('playing'))
      result.current.saveProgress(true)
    })
    await waitFor(() =>
      expect(api.saveProgress).toHaveBeenCalledWith(
        'magnet:test',
        'show.mkv',
        250,
        600,
        expect.any(Number),
      ),
    )
  })

  it('bounds an offset HLS timeline to the advertised duration through resume, seek, and persistence', async () => {
    const media = videoElement(80)
    const ref = { current: media as HTMLMediaElement | null }
    const download = makeDownload({
      id: 42,
      label: 'show.mkv',
      fileNames: ['show.mkv'],
      streamPath: '/api/transcode/download/42/index.m3u8?start=120.000',
      resumePosition: 300,
    })
    const track = downloadTrack(download)
    const { result, rerender } = renderHook(
      ({ duration }: { duration: number | null }) =>
        useMediaPlayer(track, ref, { duration, timeOffset: 120 }),
      { initialProps: { duration: null as number | null } },
    )

    act(() => {
      media.dispatchEvent(new Event('durationchange'))
    })
    expect(result.current.state.duration).toBe(200)
    expect(media.currentTime).toBe(0)

    rerender({ duration: 600 })
    act(() => {
      Object.defineProperty(media, 'duration', { configurable: true, value: 800 })
      media.dispatchEvent(new Event('durationchange'))
    })
    expect(result.current.state.duration).toBe(600)
    expect(media.currentTime).toBe(180)
    expect(result.current.state.resumed).toBe(true)
    expect(result.current.clock.getSnapshot().currentTime).toBe(300)

    act(() => result.current.seek(900))
    expect(result.current.clock.getSnapshot().currentTime).toBe(600)
    expect(media.currentTime).toBe(480)

    act(() => result.current.seek(500))
    expect(media.currentTime).toBe(380)
    expect(result.current.clock.getSnapshot().currentTime).toBe(500)

    act(() => {
      media.dispatchEvent(new Event('timeupdate'))
      media.dispatchEvent(new Event('playing'))
      result.current.saveProgress(true)
    })
    await waitFor(() =>
      expect(api.saveProgress).toHaveBeenCalledWith(
        'magnet:test',
        'show.mkv',
        500,
        600,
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

describe('useMediaPlayer global defaults', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('inherits global playback defaults for a new title and updates them on user actions', () => {
    window.localStorage.setItem(
      'twatch.playback-defaults',
      JSON.stringify({ volume: 0.25, muted: false, rate: 1.5 }),
    )
    const media = videoElement(100)
    const ref = { current: media as HTMLMediaElement | null }
    const initial = downloadTrack(
      makeDownload({ id: 61, torrentName: 'Default Title', fileNames: ['default.mp4'] }),
    )
    const next = downloadTrack(
      makeDownload({
        id: 62,
        torrentName: 'Next Title',
        fileNames: ['next.mp4'],
        label: 'next.mp4',
      }),
    )
    const { result, rerender } = renderHook(
      ({ track }: { track: ReturnType<typeof downloadTrack> }) =>
        useMediaPlayer(track, ref, {}),
      { initialProps: { track: initial } },
    )

    expect(result.current.state.volume).toBeCloseTo(0.25)
    expect(result.current.state.rate).toBe(1.5)

    act(() => {
      result.current.setVolume(0.4)
      result.current.setRate(1.25)
    })
    expect(
      JSON.parse(window.localStorage.getItem('twatch.playback-defaults') ?? '{}'),
    ).toMatchObject({ volume: 0.4, rate: 1.25 })

    rerender({ track: next })
    expect(result.current.state.volume).toBeCloseTo(0.4)
    expect(result.current.state.rate).toBe(1.25)
  })

  it('lets a per-title override beat global defaults', () => {
    window.localStorage.setItem(
      'twatch.playback-defaults',
      JSON.stringify({ volume: 0.25, rate: 1.5 }),
    )
    window.localStorage.setItem(
      'twatch.playback-preferences',
      JSON.stringify({ 'Override Title': { volume: 0.9, rate: 2 } }),
    )
    const media = videoElement(100)
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(
      makeDownload({ id: 63, torrentName: 'Override Title', fileNames: ['override.mp4'] }),
    )
    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))

    expect(result.current.state.volume).toBeCloseTo(0.9)
    expect(result.current.state.rate).toBe(2)
  })
})

describe('useMediaPlayer playback speed integration', () => {
  function readRatePrefs(): Record<string, { rate?: number }> {
    return JSON.parse(window.localStorage.getItem('twatch.playback-preferences') ?? '{}')
  }

  function rateEventMedia(duration = 100): HTMLVideoElement {
    const media = document.createElement('video')
    let currentTime = 0
    let playbackRate = 1
    let defaultPlaybackRate = 1
    Object.defineProperty(media, 'duration', { configurable: true, value: duration })
    Object.defineProperty(media, 'currentTime', {
      configurable: true,
      get: () => currentTime,
      set: value => {
        currentTime = value
      },
    })
    Object.defineProperty(media, 'playbackRate', {
      configurable: true,
      get: () => playbackRate,
      set: value => {
        const previous = playbackRate
        playbackRate = value
        if (previous !== value) media.dispatchEvent(new Event('ratechange'))
      },
    })
    Object.defineProperty(media, 'defaultPlaybackRate', {
      configurable: true,
      get: () => defaultPlaybackRate,
      set: value => {
        defaultPlaybackRate = value
      },
    })
    return media
  }

  afterEach(() => {
    window.localStorage.clear()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'mediaSession')
  })

  it('re-applies the canonical speed when the media element is replaced', () => {
    const ref: { current: HTMLMediaElement | null } = { current: rateEventMedia() }
    const first = downloadTrack(makeDownload({ id: 1, torrentName: 'SpeedTorrent' }))
    const second = downloadTrack(
      makeDownload({
        id: 1,
        torrentName: 'SpeedTorrent',
        streamPath: '/api/stream/7/0?part=2',
      }),
    )
    const { result, rerender } = renderHook(
      ({ track, offset }: { track: ReturnType<typeof downloadTrack>; offset: number }) =>
        useMediaPlayer(track, ref, { timeOffset: offset }),
      { initialProps: { track: first, offset: 0 } },
    )

    act(() => result.current.setRate(1.5))
    const nextMedia = rateEventMedia()
    ref.current = nextMedia
    rerender({ track: second, offset: 120 })

    expect(nextMedia.playbackRate).toBe(1.5)
    expect(nextMedia.defaultPlaybackRate).toBe(1.5)
    expect(result.current.state.rate).toBe(1.5)
  })

  it('keeps the current speed across an unrelated track switch without saved prefs', () => {
    const media = rateEventMedia()
    const ref = { current: media as HTMLMediaElement | null }
    const first = downloadTrack(makeDownload({ id: 1, torrentName: 'TorrentA' }))
    const second = downloadTrack(
      makeDownload({
        id: 2,
        torrentName: 'TorrentB',
        fileNames: ['other.mp4'],
        label: 'other.mp4',
      }),
    )
    const { result, rerender } = renderHook(
      ({ track }: { track: ReturnType<typeof downloadTrack> }) => useMediaPlayer(track, ref, {}),
      { initialProps: { track: first } },
    )

    act(() => result.current.setRate(1.5))
    rerender({ track: second })

    expect(result.current.state.rate).toBe(1.5)
    expect(media.playbackRate).toBe(1.5)
  })

  it('ignores non-finite rates and clamps out-of-range values', () => {
    const media = rateEventMedia()
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'SpeedTorrent' }))
    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))

    act(() => result.current.setRate(Number.NaN))
    expect(media.playbackRate).toBe(1)
    act(() => result.current.setRate(9))
    expect(media.playbackRate).toBe(4)
    act(() => result.current.setRate(0.1))
    expect(media.playbackRate).toBe(0.25)
  })

  it('re-applies the speed after retry calls media.load()', () => {
    const media = rateEventMedia()
    media.play = vi.fn(async () => undefined)
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'SpeedTorrent' }))
    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))
    act(() => result.current.setRate(1.5))
    media.load = vi.fn(() => {
      media.playbackRate = 1
    })

    act(() => result.current.retry())
    expect(media.playbackRate).toBe(1.5)
    act(() => {
      media.dispatchEvent(new Event('loadedmetadata'))
    })
    expect(media.playbackRate).toBe(1.5)
  })

  it('does not persist or display transient drift nudges', () => {
    const media = rateEventMedia()
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'Test Torrent' }))
    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))
    act(() => result.current.setRate(1.5))
    expect(readRatePrefs()['Test Torrent']?.rate).toBe(1.5)

    act(() => {
      applyTransientRate(media, 1.5 * 1.03, { restoreRate: 1.5, durationMs: 1_000 })
    })
    expect(result.current.state.rate).toBe(1.5)
    expect(readRatePrefs()['Test Torrent']?.rate).toBe(1.5)
  })

  it('previews a hold rate without persisting it and restores the base rate', () => {
    const media = rateEventMedia()
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'Test Torrent' }))
    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))
    act(() => result.current.setRate(1.5))

    act(() => result.current.previewRate(2))
    expect(media.playbackRate).toBe(2)
    expect(result.current.state.rate).toBe(1.5)
    expect(readRatePrefs()['Test Torrent']?.rate).toBe(1.5)

    act(() => result.current.endPreview())
    expect(media.playbackRate).toBe(1.5)
  })

  it('sets preservesPitch when the speed changes', () => {
    const media = rateEventMedia()
    const pitch: { value: boolean } = { value: false }
    Object.defineProperty(media, 'preservesPitch', {
      configurable: true,
      get: () => pitch.value,
      set: value => {
        pitch.value = value
      },
    })
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'SpeedTorrent' }))
    const { result } = renderHook(() => useMediaPlayer(track, ref, {}))
    act(() => result.current.setRate(1.5))
    expect(pitch.value).toBe(true)
  })

  it('updates Media Session playbackState and position rate', async () => {
    const setPositionState = vi.fn()
    const setActionHandler = vi.fn()
    const mediaSession = {
      metadata: null as MediaMetadata | null,
      playbackState: 'none' as MediaSessionPlaybackState,
      setPositionState,
      setActionHandler,
    }
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: mediaSession })
    vi.stubGlobal(
      'MediaMetadata',
      class {
        title = ''
        artist = ''
        album = ''
        artwork: unknown[] = []
        constructor(init: Partial<MediaMetadata>) {
          Object.assign(this, init)
        }
      },
    )
    const media = rateEventMedia(100)
    Object.defineProperty(media, 'readyState', { configurable: true, get: () => 2 })
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'SpeedTorrent' }))
    const { result, unmount } = renderHook(() => useMediaPlayer(track, ref, {}))

    act(() => media.dispatchEvent(new Event('timeupdate')))
    expect(setPositionState).toHaveBeenCalledWith(expect.objectContaining({ playbackRate: 1 }))

    setPositionState.mockClear()
    act(() => result.current.setRate(1.5))
    act(() => media.dispatchEvent(new Event('ratechange')))
    expect(setPositionState).toHaveBeenCalledWith(expect.objectContaining({ playbackRate: 1.5 }))

    act(() => media.dispatchEvent(new Event('play')))
    expect(mediaSession.playbackState).toBe('playing')
    act(() => media.dispatchEvent(new Event('pause')))
    expect(mediaSession.playbackState).toBe('paused')
    unmount()
  })

  it('does not tear down media listeners when advertised duration arrives', async () => {
    const media = rateEventMedia()
    const ref = { current: media as HTMLMediaElement | null }
    const track = downloadTrack(makeDownload({ id: 1, torrentName: 'SpeedTorrent' }))
    const removeSpy = vi.spyOn(media, 'removeEventListener')
    const { rerender } = renderHook(
      ({ duration }: { duration: number | null }) => useMediaPlayer(track, ref, { duration }),
      { initialProps: { duration: null as number | null } },
    )
    removeSpy.mockClear()
    rerender({ duration: 100 })
    expect(removeSpy).not.toHaveBeenCalledWith('timeupdate', expect.any(Function))
  })
})
