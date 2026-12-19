import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CoverInfo } from '@/types/api'

import { api } from './api'
import { useCover } from './covers'

const cover: CoverInfo = {
  query: 'Cached Cover Title',
  title: 'Cached Cover Title',
  url: 'https://example.test/cover.jpg',
  provider: 'demo',
  year: 2025,
  kind: 'movie',
}

afterEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('useCover cache', () => {
  it('reuses a resolved cover without another lookup', async () => {
    const lookup = vi.spyOn(api, 'covers').mockResolvedValue([cover])
    const first = renderHook(() => useCover('Cached Cover Title', 'movie'))
    await waitFor(() => expect(first.result.current?.url).toBe(cover.url))
    expect(lookup).toHaveBeenCalledTimes(1)
    first.unmount()

    const second = renderHook(() => useCover('Cached Cover Title', 'movie'))
    expect(second.result.current?.url).toBe(cover.url)
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('does not permanently cache transient lookup failures', async () => {
    const lookup = vi
      .spyOn(api, 'covers')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([
        {
          ...cover,
          query: 'Retry Cover Title',
          title: 'Retry Cover Title',
        },
      ])
    const first = renderHook(() => useCover('Retry Cover Title', 'movie'))
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 120))
    first.unmount()

    const second = renderHook(() => useCover('Retry Cover Title', 'movie'))
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(second.result.current?.url).toBe(cover.url))
  })
})
