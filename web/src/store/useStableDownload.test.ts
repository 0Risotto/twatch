import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { useAppStore } from '@/store/app'

import { useStableDownload } from './useStableDownload'

import { withMedia } from '@/test/fixtures'

function download(overrides: Partial<DownloadSnapshot> = {}): DownloadSnapshot {
  return withMedia({
    id: 1,
    torrentId: 7,
    torrentName: 'Test Torrent',
    label: 'movie.mp4',
    fileNames: ['movie.mp4'],
    url: 'magnet:test',
    progress: 0.5,
    speed: 1024,
    uploadSpeed: 0,
    peers: 2,
    totalSize: 1000,
    downloaded: 500,
    etaSeconds: 1,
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

afterEach(() => {
  cleanup()
  useAppStore.setState({ downloads: [] })
})

describe('useStableDownload', () => {
  it('keeps the same snapshot across transfer-stat ticks and updates on playback changes', () => {
    const initial = download()
    useAppStore.setState({ downloads: [initial] })
    const { result, rerender } = renderHook(() => useStableDownload(1))
    expect(result.current).toBe(initial)

    act(() => {
      useAppStore.setState({
        downloads: [
          download({
            progress: 0.6,
            speed: 2048,
            downloaded: 600,
            peers: 5,
            etaSeconds: 0,
          }),
        ],
      })
    })
    rerender()
    expect(result.current).toBe(initial)
    expect(result.current?.progress).toBe(0.5)

    act(() => {
      useAppStore.setState({ downloads: [download({ resumePosition: 12 })] })
    })
    rerender()
    expect(result.current).toBe(initial)

    const ready = download({ streamPath: '/api/stream/7/1', state: 'completed' })
    act(() => {
      useAppStore.setState({ downloads: [ready] })
    })
    expect(result.current).toBe(ready)
    expect(result.current?.streamPath).toBe('/api/stream/7/1')
  })
})
