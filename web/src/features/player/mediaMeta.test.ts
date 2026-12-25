import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearMediaMetaCache,
  fetchMediaMeta,
  normalizeMediaMeta,
  parseTranscodeMetaTarget,
  peekMediaMeta,
} from './mediaMeta'

beforeEach(() => {
  clearMediaMetaCache()
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearMediaMetaCache()
})

describe('mediaMeta', () => {
  it('parses transcode meta URLs with client/start query params', () => {
    expect(parseTranscodeMetaTarget('/api/transcode/library/abc%201/index.m3u8?start=12')).toEqual({
      source: 'library',
      id: 'abc 1',
    })
    expect(parseTranscodeMetaTarget('/api/stream/1/0')).toBeNull()
  })

  it('normalizes duration, audio tracks, and chapter metadata', () => {
    expect(
      normalizeMediaMeta({
        duration: 120,
        audioTracks: [{ index: 0, language: 'eng', title: null, default: true }, { index: 'bad' }],
        chapters: [
          { startTime: 0, endTime: 30, title: 'Intro' },
          { startTime: 30, endTime: 60, title: null },
          { startTime: 'bad' },
        ],
      }),
    ).toEqual({
      duration: 120,
      audioTracks: [{ index: 0, language: 'eng', title: null, default: true }],
      chapters: [
        { start: 0, end: 30, title: 'Intro' },
        { start: 30, end: 60, title: 'Chapter 2' },
      ],
    })
  })

  it('deduplicates concurrent requests and caches successful metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ duration: 42, audioTracks: [], chapters: [] }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const [first, second] = await Promise.all([
      fetchMediaMeta({ source: 'download', id: '1' }),
      fetchMediaMeta({ source: 'download', id: '1' }),
    ])
    expect(first?.duration).toBe(42)
    expect(second?.duration).toBe(42)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(peekMediaMeta({ source: 'download', id: '1' })?.duration).toBe(42)

    await fetchMediaMeta({ source: 'download', id: '1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not cache failures so the next consumer can retry', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: 15, audioTracks: [], chapters: [] }),
      })
    vi.stubGlobal('fetch', fetchMock)

    expect(await fetchMediaMeta({ source: 'download', id: '9' })).toBeNull()
    expect((await fetchMediaMeta({ source: 'download', id: '9' }))?.duration).toBe(15)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not cache empty metadata so a later call can retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: null, audioTracks: [], chapters: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: 88, audioTracks: [], chapters: [] }),
      })
    vi.stubGlobal('fetch', fetchMock)

    expect(await fetchMediaMeta({ source: 'library', id: 'movie' })).toEqual({
      duration: null,
      audioTracks: [],
      chapters: [],
    })
    expect(peekMediaMeta({ source: 'library', id: 'movie' })).toBeNull()

    expect((await fetchMediaMeta({ source: 'library', id: 'movie' }))?.duration).toBe(88)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(peekMediaMeta({ source: 'library', id: 'movie' })?.duration).toBe(88)
  })

  it('caches metadata that only includes chapters', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ chapters: [{ startTime: 0, endTime: 30, title: 'Intro' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)

    expect((await fetchMediaMeta({ source: 'library', id: 'chapters' }))?.chapters).toHaveLength(1)
    expect(peekMediaMeta({ source: 'library', id: 'chapters' })?.chapters).toHaveLength(1)
    await fetchMediaMeta({ source: 'library', id: 'chapters' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not let a cached partial probe block a duration lookup', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: null, audioTracks: [{ index: 0 }], chapters: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: 90, audioTracks: [{ index: 0 }], chapters: [] }),
      })
    vi.stubGlobal('fetch', fetchMock)

    expect((await fetchMediaMeta({ source: 'library', id: 'partial' }))?.duration).toBeNull()
    expect(peekMediaMeta({ source: 'library', id: 'partial' })?.duration).toBeNull()
    expect(
      (await fetchMediaMeta({ source: 'library', id: 'partial' }, { requireDuration: true }))
        ?.duration,
    ).toBe(90)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps a shared request alive when only one consumer aborts', async () => {
    const resolvers: Array<(response: unknown) => void> = []
    const fetchMock = vi.fn(
      () =>
        new Promise(resolve => {
          resolvers.push(resolve)
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const aborted = fetchMediaMeta(
      { source: 'download', id: 'shared' },
      { signal: controller.signal },
    )
    const active = fetchMediaMeta({ source: 'download', id: 'shared' })

    controller.abort()
    expect(await aborted).toBeNull()
    expect(resolvers).toHaveLength(1)
    resolvers[0]?.({ ok: true, json: async () => ({ duration: 33 }) })
    expect((await active)?.duration).toBe(33)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('aborts the underlying request when its last consumer cancels', async () => {
    const signals: AbortSignal[] = []
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal
      if (signal) signals.push(signal)
      return new Promise<Response>(() => {})
    })
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const pending = fetchMediaMeta(
      { source: 'download', id: 'cancel' },
      { signal: controller.signal },
    )

    expect(signals[0]?.aborted).toBe(false)
    controller.abort()
    expect(await pending).toBeNull()
    expect(signals[0]?.aborted).toBe(true)
  })
})
