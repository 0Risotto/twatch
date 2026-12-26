import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockHls = vi.hoisted(() => {
  type MockAudioTrack = {
    id: number
    name: string
    lang?: string
    default: boolean
    channels?: string
  }

  class MockHls {
    static Events = {
      ERROR: 'error',
      MANIFEST_PARSED: 'manifestParsed',
      AUDIO_TRACKS_UPDATED: 'audioTracksUpdated',
      AUDIO_TRACK_SWITCHED: 'audioTrackSwitched',
      LEVEL_SWITCHED: 'levelSwitched',
    }

    static ErrorTypes = {
      MEDIA_ERROR: 'mediaError',
      NETWORK_ERROR: 'networkError',
    }

    static isSupported = () => true
    static instances: MockHls[] = []

    audioTracks: MockAudioTrack[] = []
    audioTrack = 0
    levels: Array<{ height?: number; width?: number; bitrate?: number }> = []
    private _currentLevel = -1
    private _manualLevel = -1
    config: Record<string, unknown> | undefined
    callOrder: string[] = []
    handlers = new Map<string, Set<(event: string, data?: unknown) => void>>()
    loadSource = vi.fn(() => {
      this.callOrder.push('loadSource')
    })
    attachMedia = vi.fn(() => {
      this.callOrder.push('attachMedia')
    })
    destroy = vi.fn()

    constructor(config?: Record<string, unknown>) {
      this.config = config
      MockHls.instances.push(this)
    }

    get currentLevel() {
      return this._currentLevel
    }

    set currentLevel(value: number) {
      this._currentLevel = value
      this._manualLevel = value
    }

    get manualLevel() {
      return this._manualLevel
    }

    simulateAutoLevel(level: number) {
      this._currentLevel = level
    }

    on(event: string, handler: (event: string, data?: unknown) => void) {
      const handlers = this.handlers.get(event) ?? new Set()
      handlers.add(handler)
      this.handlers.set(event, handlers)
    }

    off(event: string, handler: (event: string, data?: unknown) => void) {
      this.handlers.get(event)?.delete(handler)
    }

    emit(event: string, data?: unknown) {
      for (const handler of this.handlers.get(event) ?? []) handler(event, data)
    }
  }

  return { instances: MockHls.instances, MockHls }
})

vi.mock('hls.js', () => ({ default: mockHls.MockHls }))

import { type HlsAudioController, useHlsPlayback } from './useHlsPlayback'

function videoRef() {
  const media = document.createElement('video')
  media.load = vi.fn()
  return { current: media as HTMLMediaElement | null }
}

async function firstInstance() {
  return waitFor(() => {
    const instance = mockHls.instances[0]
    expect(instance).toBeDefined()
    return instance
  })
}

afterEach(() => {
  mockHls.instances.length = 0
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('useHlsPlayback audio tracks', () => {
  it('exposes and switches HLS audio renditions', async () => {
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, {
        onAudioController,
      }),
    )

    const instance = await firstInstance()
    expect(instance).toBeDefined()
    expect(instance.loadSource).toHaveBeenCalledWith('/api/transcode/download/1/index.m3u8')

    instance.audioTracks = [
      { id: 0, name: 'English', lang: 'eng', default: true },
      { id: 1, name: 'Japanese', lang: 'jpn', default: false },
    ]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))

    await waitFor(() => expect(onAudioController).toHaveBeenCalled())
    let controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
    expect(controller?.tracks.map(track => track.name)).toEqual(['English', 'Japanese'])
    expect(controller?.selected).toBe(0)

    act(() => controller?.select(1))
    expect(instance.audioTrack).toBe(1)

    act(() => instance.emit(mockHls.MockHls.Events.AUDIO_TRACK_SWITCHED))
    await waitFor(() => {
      controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
      expect(controller?.selected).toBe(1)
    })
  })

  it('does not expose a controller for a single audio rendition and no quality options', async () => {
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, {
        onAudioController,
      }),
    )

    const instance = await firstInstance()
    instance.audioTracks = [{ id: 0, name: 'English', lang: 'eng', default: true }]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))

    await waitFor(() => expect(onAudioController).toHaveBeenCalledWith(null))
  })

  it('exposes quality levels and switches between auto and manual', async () => {
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, {
        onAudioController,
      }),
    )

    const instance = await firstInstance()
    instance.levels = [
      { height: 720, bitrate: 2_000_000 },
      { height: 1080, bitrate: 5_000_000 },
    ]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))

    await waitFor(() => expect(onAudioController).toHaveBeenCalled())
    let controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
    expect(controller?.qualities?.map(level => level.label)).toEqual(['720p', '1080p'])
    expect(controller?.selectedQuality).toBeNull()

    act(() => controller?.selectQuality?.(1))
    expect(instance.currentLevel).toBe(1)
    act(() => instance.emit(mockHls.MockHls.Events.LEVEL_SWITCHED))
    await waitFor(() => {
      controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
      expect(controller?.selectedQuality).toBe(1)
    })

    act(() => controller?.selectQuality?.(null))
    expect(instance.currentLevel).toBe(-1)
  })

  it('surfaces detailed information for fatal HLS errors', async () => {
    const mediaRef = videoRef()
    const { result } = renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef),
    )
    const instance = await firstInstance()
    act(() =>
      instance.emit(mockHls.MockHls.Events.ERROR, {
        fatal: true,
        type: 'networkError',
        details: 'manifestLoadError',
        reason: 'offline',
      }),
    )
    await waitFor(() => expect(result.current.hlsError).toBe(true))
    expect(result.current.hlsErrorDetails).toContain('manifestLoadError')
    expect(result.current.hlsErrorDetails).toContain('offline')
  })

  it('restores and persists HLS audio and quality preferences', async () => {
    window.localStorage.setItem(
      'twatch.hls-preferences',
      JSON.stringify({ Show: { audioName: 'Japanese', qualityHeight: 1080 } }),
    )
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, {
        onAudioController,
        preferenceKey: 'Show',
      }),
    )

    const instance = await firstInstance()
    instance.audioTracks = [
      { id: 0, name: 'English', lang: 'eng', default: true },
      { id: 1, name: 'Japanese', lang: 'jpn', default: false },
    ]
    instance.levels = [
      { height: 720, bitrate: 2_000_000 },
      { height: 1080, bitrate: 5_000_000 },
    ]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))

    expect(instance.audioTrack).toBe(1)
    expect(instance.currentLevel).toBe(1)
    await waitFor(() => expect(onAudioController).toHaveBeenCalled())
    const controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
    expect(controller?.selected).toBe(1)
    expect(controller?.selectedQuality).toBe(1)

    act(() => controller?.selectQuality?.(0))
    const saved = JSON.parse(window.localStorage.getItem('twatch.hls-preferences') ?? '{}')
    expect(saved.Show.qualityHeight).toBe(720)
  })

  it('applies global HLS defaults to new titles while per-title choices win', async () => {
    window.localStorage.setItem(
      'twatch.hls-defaults',
      JSON.stringify({
        audioName: 'Japanese',
        audioLang: 'jpn',
        qualityHeight: 1080,
        qualityBitrate: 5_000_000,
      }),
    )
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, {
        onAudioController,
        preferenceKey: 'Brand New Show',
      }),
    )
    const instance = await firstInstance()
    instance.audioTracks = [
      { id: 0, name: 'English', lang: 'eng', default: true },
      { id: 1, name: 'Japanese', lang: 'jpn', default: false },
    ]
    instance.levels = [
      { height: 720, bitrate: 2_000_000 },
      { height: 1080, bitrate: 5_000_000 },
    ]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))
    expect(instance.audioTrack).toBe(1)
    expect(instance.currentLevel).toBe(1)

    const controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
    act(() => controller?.selectQuality?.(0))
    expect(JSON.parse(window.localStorage.getItem('twatch.hls-defaults') ?? '{}')).toMatchObject({
      qualityHeight: 720,
      qualityBitrate: 2_000_000,
    })
    act(() => controller?.select?.(0))
    expect(JSON.parse(window.localStorage.getItem('twatch.hls-defaults') ?? '{}')).toMatchObject({
      audioName: 'English',
      audioLang: 'eng',
    })
  })

  it('respects per-title Auto quality over a fixed global default', async () => {
    window.localStorage.setItem(
      'twatch.hls-defaults',
      JSON.stringify({ qualityHeight: 1080, qualityBitrate: 5_000_000 }),
    )
    window.localStorage.setItem(
      'twatch.hls-preferences',
      JSON.stringify({ Show: { qualityHeight: null, qualityBitrate: null } }),
    )
    const mediaRef = videoRef()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, {
        preferenceKey: 'Show',
      }),
    )
    const instance = await firstInstance()
    instance.levels = [
      { height: 720, bitrate: 2_000_000 },
      { height: 1080, bitrate: 5_000_000 },
    ]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))
    expect(instance.currentLevel).toBe(-1)
  })

  it('uses local-transcode friendly hls.js config and attaches before loading', async () => {
    const mediaRef = videoRef()
    renderHook(() => useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef))
    const instance = await firstInstance()
    expect(instance.callOrder).toEqual(['attachMedia', 'loadSource'])
    expect(instance.config).toMatchObject({
      enableWorker: true,
      lowLatencyMode: false,
      startFragPrefetch: true,
      testBandwidth: false,
      startPosition: 0,
      liveSyncDurationCount: 1_000_000_000,
      maxBufferLength: 30,
      maxBufferSize: 60 * 1000 * 1000,
      maxMaxBufferLength: 60,
    })
    // EVENT playlists grow while ffmpeg runs ahead; finite live latency
    // settings cause hls.js to jump forward over unwatched content.
    expect(instance.config?.liveMaxLatencyDurationCount).toBeUndefined()
    const manifest = (
      instance.config?.manifestLoadPolicy as { default: { maxTimeToFirstByteMs: number } }
    ).default
    expect(manifest.maxTimeToFirstByteMs).toBeGreaterThan(45_000)
  })

  it('keeps Auto selected during adaptive level switches', async () => {
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, { onAudioController }),
    )
    const instance = await firstInstance()
    instance.levels = [
      { height: 720, bitrate: 2_000_000 },
      { height: 1080, bitrate: 5_000_000 },
    ]
    act(() => instance.emit(mockHls.MockHls.Events.MANIFEST_PARSED))
    await waitFor(() => expect(onAudioController).toHaveBeenCalled())
    let controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
    expect(controller?.selectedQuality).toBeNull()

    act(() => {
      instance.simulateAutoLevel(1)
      instance.emit(mockHls.MockHls.Events.LEVEL_SWITCHED)
    })
    controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
    expect(controller?.selectedQuality).toBeNull()

    act(() => controller?.selectQuality?.(1))
    act(() => instance.emit(mockHls.MockHls.Events.LEVEL_SWITCHED))
    await waitFor(() => {
      controller = onAudioController.mock.calls.at(-1)?.[0] as HlsAudioController | null
      expect(controller?.selectedQuality).toBe(1)
    })
  })

  it('destroys the Hls instance and clears the controller on fatal error', async () => {
    const mediaRef = videoRef()
    const onAudioController = vi.fn()
    const { result } = renderHook(() =>
      useHlsPlayback('/api/transcode/download/1/index.m3u8', mediaRef, { onAudioController }),
    )
    const instance = await firstInstance()
    act(() =>
      instance.emit(mockHls.MockHls.Events.ERROR, {
        fatal: true,
        type: 'networkError',
        details: 'manifestLoadError',
      }),
    )
    await waitFor(() => expect(result.current.hlsError).toBe(true))
    expect(instance.destroy).toHaveBeenCalledTimes(1)
    expect(onAudioController).toHaveBeenLastCalledWith(null)
  })
})
