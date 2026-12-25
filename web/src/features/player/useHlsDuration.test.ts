import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearMediaMetaCache } from './mediaMeta'
import { useHlsDuration } from './useHlsDuration'

beforeEach(() => {
  clearMediaMetaCache()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  clearMediaMetaCache()
})

describe('useHlsDuration', () => {
  it('reads the source duration from the transcode metadata endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ duration: 7227.23 }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useHlsDuration('/api/transcode/download/7/index.m3u8'))

    await waitFor(() => expect(result.current).toBe(7227.23))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/transcode/download/7/meta',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('does not request metadata for direct media', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useHlsDuration('/api/stream/1/0'))

    expect(result.current).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('retries after empty and failed responses, then stops once duration is known', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: null, audioTracks: [], chapters: [] }),
      })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ duration: 120, audioTracks: [], chapters: [] }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useHlsDuration('/api/transcode/download/41/index.m3u8'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.current).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.current).toBe(120)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps a known duration when only playlist query parameters change', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ duration: 120, audioTracks: [], chapters: [] }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result, rerender } = renderHook(
      ({ source }: { source: string }) => useHlsDuration(source),
      {
        initialProps: {
          source: '/api/transcode/download/46/index.m3u8?clientId=abc&start=10.000',
        },
      },
    )
    await waitFor(() => expect(result.current).toBe(120))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    rerender({
      source: '/api/transcode/download/46/index.m3u8?clientId=abc&start=25.000&subtitleStream=2',
    })
    expect(result.current).toBe(120)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('cancels retries on unmount and source change', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ duration: null, audioTracks: [], chapters: [] }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result, rerender, unmount } = renderHook(
      ({ source }: { source: string }) => useHlsDuration(source),
      { initialProps: { source: '/api/transcode/download/42/index.m3u8' } },
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.current).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    rerender({ source: '/api/transcode/download/43/index.m3u8' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.current).toBeNull()

    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('aborts an in-flight metadata request on source change and unmount', () => {
    const signals: AbortSignal[] = []
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal
      if (signal) signals.push(signal)
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { rerender, unmount } = renderHook(
      ({ source }: { source: string }) => useHlsDuration(source),
      { initialProps: { source: '/api/transcode/download/44/index.m3u8' } },
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(signals[0]?.aborted).toBe(false)

    rerender({ source: '/api/transcode/download/45/index.m3u8' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)

    unmount()
    expect(signals[1]?.aborted).toBe(true)
  })
})
