import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { downloadTrack } from './playbackTrack'
import { useMediaChapters } from './useMediaChapters'

import { withMedia } from '@/test/fixtures'

const download: DownloadSnapshot = withMedia({
  id: 4,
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
  streamPath: '/api/stream/7/0',
  subtitles: [],
  error: null,
  fileIndex: 0,
  queue: [],
  resumePosition: null,
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useMediaChapters', () => {
  it('loads normalized chapters from transcode metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        chapters: [
          { startTime: 0, endTime: 30, title: 'Intro' },
          { startTime: 30, endTime: 60, title: null },
          { startTime: 'bad', endTime: 90, title: 'Ignored' },
        ],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useMediaChapters(downloadTrack(download)))
    await waitFor(() => expect(result.current).toHaveLength(2))
    expect(result.current[0]).toEqual({ start: 0, end: 30, title: 'Intro' })
    expect(result.current[1].title).toBe('Chapter 2')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/transcode/download/4/meta',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })
})
