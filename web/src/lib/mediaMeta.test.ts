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
})
