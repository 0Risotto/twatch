import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { api } from '@/lib/api'

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

const mockState = vi.hoisted(() => {
  const instances: Array<{
    options: Record<string, unknown>
    timeOffset: number
    destroyed: boolean
    resize: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
    setCurrentTime: ReturnType<typeof vi.fn>
    styleOverride: ReturnType<typeof vi.fn>
    disableStyleOverride: ReturnType<typeof vi.fn>
  }> = []

  class MockJassub extends EventTarget {
    options: Record<string, unknown>
    timeOffset = 0
    _onDemandRender = true
    destroyed = false
    resize = vi.fn()
    destroy = vi.fn(() => {
      this.destroyed = true
    })
    setCurrentTime = vi.fn()
    styleOverride = vi.fn()
    disableStyleOverride = vi.fn()

    constructor(options: Record<string, unknown>) {
      super()
      this.options = options
      this.timeOffset = Number(options.timeOffset ?? 0)
      instances.push(this)
    }
  }

  return { instances, MockJassub }
})

vi.mock('jassub', () => ({ default: mockState.MockJassub }))
vi.mock('jassub/dist/jassub-worker.js?url', () => ({ default: '/assets/jassub-worker.js' }))
vi.mock('jassub/dist/jassub-worker.wasm?url', () => ({ default: '/assets/jassub-worker.wasm' }))
vi.mock('jassub/dist/jassub-worker.wasm.js?url', () => ({
  default: '/assets/jassub-worker.wasm.js',
}))
vi.mock('jassub/dist/jassub-worker-modern.wasm?url', () => ({
  default: '/assets/jassub-worker-modern.wasm',
}))
vi.mock('jassub/dist/default.woff2?url', () => ({ default: '/assets/default.woff2' }))

import { withMedia } from '@/test/fixtures'

import { downloadTrack } from './playbackTrack'
import { subtitleFontPixels, useSubtitleTracks } from './useSubtitleTracks'

const download: DownloadSnapshot = withMedia({
  id: 1,
  torrentId: 7,
  torrentName: 'Test Torrent',
  label: 'episode.ass',
  fileNames: ['episode.ass'],
  url: 'magnet:test',
  progress: 1,
  speed: 0,
  uploadSpeed: 0,
  peers: 0,
  totalSize: 100,
  downloaded: 100,
  etaSeconds: null,
  isStreaming: true,
  state: 'streaming',
  streamPath: '/api/stream/7/0',
  subtitles: [{ index: 2, name: 'episode.en.ass' }],
  error: null,
  fileIndex: 0,
  queue: [],
  resumePosition: null,
})

function refs() {
  const media = document.createElement('video')
  Object.defineProperty(media, 'textTracks', { value: [] })
  return {
    media,
    mediaRef: { current: media as HTMLMediaElement | null },
    containerRef: { current: document.createElement('div') },
    canvasRef: { current: document.createElement('canvas') },
  }
}

describe('useSubtitleTracks ASS rendering', () => {
  it('creates JASSUB for an ASS track and forwards delay changes', async () => {
    mockState.instances.length = 0
    const { media, mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    expect(instance.options.subUrl).toBe('/api/subtitles/7/2?format=raw')
    expect(instance.options.video).toBe(media)
    expect(instance.options.canvas).toBe(canvasRef.current)

    act(() => result.current.adjustDelay(1.5))
    await waitFor(() => expect(instance.timeOffset).toBe(-1.5))
    expect(mockState.instances).toHaveLength(1)
  })

  it('resyncs the ASS clock when playback rate or transport state changes', async () => {
    mockState.instances.length = 0
    const { media, mediaRef, containerRef, canvasRef } = refs()
    Object.defineProperty(media, 'paused', { configurable: true, get: () => false })
    const { unmount } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )
    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    instance.setCurrentTime.mockClear()

    act(() => {
      media.playbackRate = 1.5
      media.dispatchEvent(new Event('ratechange'))
    })
    expect(instance.setCurrentTime).toHaveBeenLastCalledWith(expect.any(Boolean), 0, 1.5)
    instance.setCurrentTime.mockClear()
    act(() => media.dispatchEvent(new Event('seeking')))
    expect(instance.setCurrentTime).toHaveBeenCalled()

    unmount()
    instance.setCurrentTime.mockClear()
    act(() => media.dispatchEvent(new Event('ratechange')))
    expect(instance.setCurrentTime).not.toHaveBeenCalled()
  })

  it('destroys JASSUB when subtitles are turned off', async () => {
    mockState.instances.length = 0
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    act(() => result.current.selectTrack(null))
    await waitFor(() => expect(instance.destroy).toHaveBeenCalled())
  })

  it('merges embedded subtitle tracks from the media file', async () => {
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 3,
        name: 'English',
        url: '/api/embedded-subtitles/download/1/3',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() =>
      expect(result.current.tracks.some(track => track.name === 'English')).toBe(true),
    )
    expect(result.current.nativeTracks.some(track => track.name === 'English')).toBe(true)
    expect(result.current.nativeTracks.find(track => track.name === 'English')?.url).toBe(
      '/api/embedded-subtitles/download/1/3',
    )
  })

  it('exposes bitmap embedded tracks for burn-in without adding native text tracks', async () => {
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 2,
        name: 'English (PGS)',
        language: 'eng',
        title: 'PGS',
        codec: 'hdmv_pgs_subtitle',
        default: true,
        forced: false,
        bitmap: true,
        url: '/api/embedded-subtitles/download/1/2',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    await waitFor(() => expect(result.current.selected).toBe('English (PGS)'))
    expect(result.current.tracks.some(track => track.name === 'English (PGS)')).toBe(true)
    expect(result.current.nativeTracks).toHaveLength(0)
    expect(result.current.selectedBitmapStream).toBe(2)

    act(() => result.current.selectTrack(null))
    expect(result.current.selectedBitmapStream).toBeNull()
  })

  it('prefers a full embedded subtitle over a forced default track', async () => {
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 3,
        name: 'English (Forced)',
        language: 'eng',
        title: 'Forced',
        codec: 'subrip',
        default: true,
        forced: true,
        url: '/api/embedded-subtitles/download/1/3',
      },
      {
        index: 4,
        name: 'English',
        language: 'eng',
        title: null,
        codec: 'subrip',
        default: false,
        forced: false,
        url: '/api/embedded-subtitles/download/1/4',
      },
      {
        index: 5,
        name: 'English 2',
        language: 'eng',
        title: null,
        codec: 'subrip',
        default: false,
        forced: false,
        url: '/api/embedded-subtitles/download/1/5',
      },
      {
        index: 6,
        name: 'English (SDH)',
        language: 'eng',
        title: 'SDH',
        codec: 'subrip',
        default: false,
        forced: false,
        url: '/api/embedded-subtitles/download/1/6',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    await waitFor(() => expect(result.current.tracks).toHaveLength(4))
    await waitFor(() => expect(result.current.selected).toBe('English'))
  })

  it('migrates a saved forced subtitle choice to a full track', async () => {
    window.localStorage.setItem(
      'twatch.subtitle-preferences',
      JSON.stringify({
        'Test Torrent': { name: 'English (Forced)', delay: 0, size: 'md' },
      }),
    )
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 3,
        name: 'English (Forced)',
        language: 'eng',
        title: 'Forced',
        codec: 'subrip',
        default: true,
        forced: true,
        url: '/api/embedded-subtitles/download/1/3',
      },
      {
        index: 4,
        name: 'English',
        language: 'eng',
        title: null,
        codec: 'subrip',
        default: false,
        forced: false,
        url: '/api/embedded-subtitles/download/1/4',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    await waitFor(() => expect(result.current.selected).toBe('English'))
    expect(
      JSON.parse(window.localStorage.getItem('twatch.subtitle-preferences') ?? '{}')['Test Torrent']
        .name,
    ).toBe('English')
  })

  it('loads embedded ASS tracks through raw extraction so JASSUB keeps styling', async () => {
    mockState.instances.length = 0
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 3,
        name: 'English',
        language: 'eng',
        title: null,
        codec: 'ass',
        default: true,
        forced: false,
        url: '/api/embedded-subtitles/download/1/3',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    await waitFor(() => expect(result.current.selected).toBe('English'))
    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    expect(mockState.instances[0].options.subUrl).toBe(
      '/api/embedded-subtitles/download/1/3?format=raw',
    )
  })

  it('waits for a ready stream before loading embedded subtitles', async () => {
    const spy = vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 3,
        name: 'English',
        language: 'eng',
        title: null,
        codec: 'subrip',
        default: false,
        forced: false,
        url: '/api/embedded-subtitles/download/1/3',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const pending = downloadTrack({ ...download, subtitles: [] })
    pending.streamPath = null
    pending.media = { ...pending.media, streamPath: null }
    const { result, rerender } = renderHook(
      ({ track }: { track: typeof pending }) =>
        useSubtitleTracks(track, mediaRef, containerRef, canvasRef, null),
      { initialProps: { track: pending } },
    )

    await waitFor(() => expect(result.current.loadingEmbedded).toBe(true))
    expect(spy).not.toHaveBeenCalled()

    rerender({ track: downloadTrack({ ...download, subtitles: [] }) })

    await waitFor(() => expect(spy).toHaveBeenCalledWith('download', 1))
    await waitFor(() =>
      expect(result.current.tracks.some(track => track.name === 'English')).toBe(true),
    )
    await waitFor(() => expect(result.current.loadingEmbedded).toBe(false))
  })

  it('keeps embedded subtitle tracks loaded when the HLS offset changes', async () => {
    const spy = vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 2,
        name: 'English (English-SRT)',
        language: 'eng',
        title: 'English-SRT',
        codec: 'subrip',
        default: true,
        forced: false,
        url: '/api/embedded-subtitles/library/library-1/2',
      },
    ])
    const baseTrack = downloadTrack({ ...download, subtitles: [] })
    baseTrack.source = 'library'
    baseTrack.torrentId = null
    baseTrack.download = undefined as never
    baseTrack.library = {
      id: 'library-1',
      title: 'The Matrix',
      fileName: 'The.Matrix.mkv',
      media: { ...baseTrack.media, playback: 'hls' },
    } as never
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result, rerender } = renderHook(
      ({ track }: { track: typeof baseTrack }) =>
        useSubtitleTracks(track, mediaRef, containerRef, canvasRef, null, 0),
      { initialProps: { track: baseTrack } },
    )

    await waitFor(() => expect(result.current.selected).toBe('English (English-SRT)'))
    expect(spy).toHaveBeenCalledTimes(1)

    const seeked = {
      ...baseTrack,
      streamPath: '/api/transcode/library/library-1/index.m3u8?clientId=c&start=90.626',
    }
    rerender({ track: seeked })
    await waitFor(() =>
      expect(result.current.tracks.some(track => track.name === 'English (English-SRT)')).toBe(
        true,
      ),
    )
    expect(spy).toHaveBeenCalledTimes(1)
    expect(result.current.selected).toBe('English (English-SRT)')
  })

  it('raises default native cues and preserves authored positions', async () => {
    const media = document.createElement('video')
    const cues = [
      { startTime: 1, endTime: 2, line: 'auto', snapToLines: true },
      { startTime: 1, endTime: 2, line: 10, snapToLines: false },
    ]
    Object.defineProperty(media, 'textTracks', {
      value: [{ mode: 'disabled', cues }],
    })
    const mediaRef = { current: media as HTMLMediaElement | null }
    const containerRef = { current: document.createElement('div') }
    const canvasRef = { current: document.createElement('canvas') }
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    act(() => result.current.adjustDelay(0.5))

    await waitFor(() => expect(cues[0].startTime).toBe(1.5))
    expect(cues[0].line).toBe(86)
    expect((cues[0] as { lineAlign?: string }).lineAlign).toBe('end')
    expect(cues[0].snapToLines).toBe(false)
    expect(cues[1].line).toBe(10)
  })

  it('scales native subtitle text with the stage height', async () => {
    expect(subtitleFontPixels('sm', 1080)).toBe(35)
    expect(subtitleFontPixels('md', 1080)).toBe(48)
    expect(subtitleFontPixels('lg', 1080)).toBe(63)

    const { mediaRef, containerRef, canvasRef } = refs()
    Object.defineProperty(containerRef.current, 'clientHeight', { value: 1080 })
    const { result } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() =>
      expect(containerRef.current.style.getPropertyValue('--subtitle-size')).toBe('48px'),
    )
    expect(mediaRef.current?.style.getPropertyValue('--subtitle-size')).toBe('48px')
    expect(document.querySelector('style[data-twatch-subtitle-cue]')?.textContent).toContain(
      'font-size: 48px',
    )
    act(() => result.current.setSize('lg'))
    await waitFor(() =>
      expect(containerRef.current.style.getPropertyValue('--subtitle-size')).toBe('63px'),
    )
    expect(document.querySelector('style[data-twatch-subtitle-cue]')?.textContent).toContain(
      'font-size: 63px',
    )
  })

  it('applies and remembers subtitle background and outline preferences', async () => {
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() => expect(result.current.tracks).toHaveLength(1))
    act(() => {
      result.current.setBackground('solid')
      result.current.setOutline(false)
    })
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('twatch.subtitle-preferences') ?? '{}')[
        'Test Torrent'
      ]
      expect(saved.background).toBe('solid')
      expect(saved.outline).toBe(false)
    })
    expect(containerRef.current.style.getPropertyValue('--subtitle-bg')).toBe('rgba(0, 0, 0, 0.92)')
    expect(containerRef.current.style.getPropertyValue('--subtitle-shadow')).toBe('none')
  })

  it('applies global subtitle defaults and language preference to new titles', async () => {
    window.localStorage.setItem(
      'twatch.subtitle-defaults',
      JSON.stringify({ size: 'lg', background: 'solid', outline: false, language: 'es' }),
    )
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 2,
        name: 'English',
        language: 'eng',
        title: null,
        codec: 'subrip',
        default: true,
        forced: false,
        url: '/api/embedded-subtitles/download/1/2',
      },
      {
        index: 3,
        name: 'Spanish',
        language: 'spa',
        title: null,
        codec: 'subrip',
        default: false,
        forced: false,
        url: '/api/embedded-subtitles/download/1/3',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    await waitFor(() => expect(result.current.selected).toBe('Spanish'))
    expect(result.current.size).toBe('lg')
    expect(result.current.background).toBe('solid')
    expect(result.current.outline).toBe(false)
  })

  it('updates global subtitle defaults on user changes but keeps delay per-title', async () => {
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([
      {
        index: 2,
        name: 'English',
        language: 'eng',
        title: null,
        codec: 'subrip',
        default: true,
        forced: false,
        url: '/api/embedded-subtitles/download/1/2',
      },
    ])
    const { mediaRef, containerRef, canvasRef } = refs()
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
      ),
    )

    await waitFor(() => expect(result.current.selected).toBe('English'))
    act(() => {
      result.current.selectTrack('English')
      result.current.setSize('lg')
      result.current.setBackground('solid')
      result.current.setOutline(value => !value)
      result.current.adjustDelay(0.5)
    })
    await waitFor(() => {
      const defaults = JSON.parse(
        window.localStorage.getItem('twatch.subtitle-defaults') ?? '{}',
      )
      expect(defaults).toEqual({
        size: 'lg',
        background: 'solid',
        outline: false,
        language: 'en',
      })
    })

    act(() => result.current.selectTrack(null))
    await waitFor(() => {
      const defaults = JSON.parse(
        window.localStorage.getItem('twatch.subtitle-defaults') ?? '{}',
      )
      expect(defaults.language).toBeNull()
    })
  })

  it('shifts native subtitle cues by the HLS media offset', async () => {
    const media = document.createElement('video')
    const cues = [{ startTime: 130, endTime: 140, line: 'auto', snapToLines: true }]
    Object.defineProperty(media, 'textTracks', {
      value: [{ mode: 'disabled', cues }],
    })
    const mediaRef = { current: media as HTMLMediaElement | null }
    const containerRef = { current: document.createElement('div') }
    const canvasRef = { current: document.createElement('canvas') }
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        null,
        120,
      ),
    )

    act(() => result.current.adjustDelay(0.5))

    await waitFor(() => expect(cues[0].startTime).toBe(10.5))
    expect(cues[0].endTime).toBe(20.5)
  })

  it('accounts for the HLS media offset when rendering ASS subtitles', async () => {
    mockState.instances.length = 0
    const media = document.createElement('video')
    media.currentTime = 5
    const ref = {
      media,
      mediaRef: { current: media as HTMLMediaElement | null },
      containerRef: { current: document.createElement('div') },
      canvasRef: { current: document.createElement('canvas') },
    }
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack(download),
        ref.mediaRef,
        ref.containerRef,
        ref.canvasRef,
        null,
        120,
      ),
    )

    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    expect(instance.options.timeOffset).toBe(120)
    expect(instance.timeOffset).toBe(120)

    act(() => result.current.adjustDelay(2))
    await waitFor(() => expect(instance.timeOffset).toBe(118))
    expect(instance.setCurrentTime).toHaveBeenCalledWith(true, 123, 1)
  })

  it('syncs a newly created ASS renderer to the current media clock', async () => {
    mockState.instances.length = 0
    const media = document.createElement('video')
    media.currentTime = 42
    const { mediaRef, containerRef, canvasRef } = refs()
    mediaRef.current = media
    renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null, 10),
    )

    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    expect(instance.timeOffset).toBe(10)
    expect(instance.setCurrentTime).toHaveBeenCalledWith(true, 52, 1)
  })

  it('keeps JASSUB on-demand clock input paused while playing so it cannot drift', async () => {
    mockState.instances.length = 0
    const media = document.createElement('video')
    media.currentTime = 25
    Object.defineProperty(media, 'paused', { value: false, configurable: true })
    const { mediaRef, containerRef, canvasRef } = refs()
    mediaRef.current = media
    const { result } = renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    act(() => result.current.adjustDelay(1))
    await waitFor(() => expect(instance.timeOffset).toBe(-1))
    expect(instance.setCurrentTime).toHaveBeenLastCalledWith(true, 24, 1)
  })

  it('passes external ASS content to JASSUB and exposes a native fallback track', async () => {
    mockState.instances.length = 0
    const { mediaRef, containerRef, canvasRef } = refs()
    const external = {
      name: 'external.en.ass',
      content:
        '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,External line\n',
    }
    const { result } = renderHook(() =>
      useSubtitleTracks(
        downloadTrack({ ...download, subtitles: [] }),
        mediaRef,
        containerRef,
        canvasRef,
        external,
      ),
    )

    expect(result.current.tracks).toHaveLength(1)
    await waitFor(() => expect(result.current.selected).toBe('external.en.ass'))
    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    const instance = mockState.instances[0]
    expect(instance.options.subContent).toBe(external.content)
    expect(instance.options.subUrl).toBeUndefined()
    expect(instance.styleOverride).toHaveBeenCalledWith(
      expect.objectContaining({
        FontSize: 42,
        BorderStyle: 3,
        Outline: 4,
        Bold: -1,
        Italic: 0,
        Underline: 0,
        StrikeOut: 0,
        Shadow: 0,
        PrimaryColour: 0xffffff00,
        OutlineColour: 0x00000061,
        BackColour: 0x00000061,
      }),
    )
    expect(result.current.nativeTracks).toHaveLength(1)
    expect(result.current.nativeTracks[0].url).toContain('data:text/vtt')
    expect(result.current.nativeTracks[0].label).toContain('external')

    act(() => {
      result.current.setBackground('solid')
      result.current.setSize('lg')
    })
    await waitFor(() => {
      const calls = instance.styleOverride.mock.calls
      expect(calls[calls.length - 1]?.[0]).toEqual(
        expect.objectContaining({
          BorderStyle: 3,
          FontSize: 56,
          OutlineColour: 0x00000014,
          BackColour: 0x00000014,
        }),
      )
    })

    act(() => {
      result.current.setBackground('none')
      result.current.setOutline(false)
      result.current.setSize('sm')
    })
    await waitFor(() => {
      const calls = instance.styleOverride.mock.calls
      expect(calls[calls.length - 1]?.[0]).toEqual(
        expect.objectContaining({
          BorderStyle: 1,
          FontSize: 31,
          Outline: 0,
          OutlineColour: 0x00000000,
          BackColour: 0x000000ff,
        }),
      )
    })
  })

  it('leaves ASS canvas sizing and positioning to JASSUB', async () => {
    mockState.instances.length = 0
    const { mediaRef, containerRef, canvasRef } = refs()
    renderHook(() =>
      useSubtitleTracks(downloadTrack(download), mediaRef, containerRef, canvasRef, null),
    )

    await waitFor(() => expect(mockState.instances).toHaveLength(1))
    expect(canvasRef.current.style.width).toBe('')
    expect(canvasRef.current.style.height).toBe('')
    expect(canvasRef.current.style.left).toBe('')
    expect(canvasRef.current.style.top).toBe('')
  })
})
