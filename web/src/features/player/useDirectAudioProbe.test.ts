import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { withMedia } from '@/test/fixtures'

import { downloadTrack } from './playbackTrack'
import { hlsUrlFor, useDirectAudioProbe } from './useDirectAudioProbe'

vi.mock('@/features/player/useNativeAudioTracks', () => ({
  nativeAudioTracksSupported: () => false,
}))

function stream(id: number): DownloadSnapshot {
  return withMedia({
    id,
    torrentId: 7,
    torrentName: 'Test Torrent',
    label: 'movie.mp4',
    fileNames: ['movie.mp4'],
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
    streamPath: `/api/stream/7/${id}`,
    subtitles: [],
    error: null,
    fileIndex: id,
    queue: [],
    resumePosition: null,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useDirectAudioProbe', () => {
  it('falls back to HLS when a direct MP4 has multiple audio tracks', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        duration: 15,
        audioTracks: [
          { index: 0, language: 'eng', title: null, default: true },
          { index: 1, language: 'jpn', title: null, default: false },
        ],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const track = downloadTrack(stream(101))

    const { result } = renderHook(() => useDirectAudioProbe(track))
    expect(result.current.pending).toBe(true)

    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.useHls).toBe(true)
    expect(hlsUrlFor(track)).toBe('/api/transcode/download/101/index.m3u8')
    expect(hlsUrlFor(track, 'client-1')).toBe(
      '/api/transcode/download/101/index.m3u8?clientId=client-1',
    )
    expect(hlsUrlFor(track, 'client-1', 42.5)).toBe(
      '/api/transcode/download/101/index.m3u8?clientId=client-1&start=42.500',
    )
    expect(hlsUrlFor(track, 'client-1', 42.5, 2)).toBe(
      '/api/transcode/download/101/index.m3u8?clientId=client-1&start=42.500&subtitleStream=2',
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/transcode/download/101/meta',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('does not cache transient probe failures', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          duration: 15,
          audioTracks: [
            { index: 0, language: 'eng', title: null, default: true },
            { index: 1, language: 'jpn', title: null, default: false },
          ],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)
    const track = downloadTrack(stream(105))

    const first = renderHook(() => useDirectAudioProbe(track))
    await waitFor(() => expect(first.result.current.pending).toBe(false))
    expect(first.result.current.useHls).toBe(false)
    first.unmount()

    const second = renderHook(() => useDirectAudioProbe(track))
    await waitFor(() => expect(second.result.current.pending).toBe(false))
    expect(second.result.current.useHls).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not cache an empty metadata probe so a later mount can retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: null, audioTracks: [], chapters: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          duration: 15,
          audioTracks: [
            { index: 0, language: 'eng', title: null, default: true },
            { index: 1, language: 'jpn', title: null, default: false },
          ],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)
    const track = downloadTrack(stream(106))

    const first = renderHook(() => useDirectAudioProbe(track))
    await waitFor(() => expect(first.result.current.pending).toBe(false))
    expect(first.result.current.useHls).toBe(false)
    first.unmount()

    const second = renderHook(() => useDirectAudioProbe(track))
    await waitFor(() => expect(second.result.current.pending).toBe(false))
    expect(second.result.current.useHls).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not fabricate an HLS URL before the stream is ready', () => {
    const pending = {
      ...stream(104),
      media: { ...stream(104).media, streamPath: null },
    }
    const track = downloadTrack(pending)
    expect(hlsUrlFor(track, 'client-1')).toBeNull()
  })

  it('keeps single-audio MP4 files on direct playback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          duration: 15,
          audioTracks: [{ index: 0, language: 'eng', title: null, default: true }],
        }),
      }),
    )
    const track = downloadTrack(stream(102))

    const { result } = renderHook(() => useDirectAudioProbe(track))
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.useHls).toBe(false)
  })
})
