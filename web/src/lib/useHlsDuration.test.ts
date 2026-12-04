import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useHlsDuration } from './useHlsDuration'

afterEach(() => {
  vi.unstubAllGlobals()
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
})
