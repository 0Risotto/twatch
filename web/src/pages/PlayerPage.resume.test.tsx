import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DownloadSnapshot } from '@/types/api'

import { useAppStore } from '@/store/app'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { withMedia } from '@/test/fixtures'

import { PlayerPage } from './PlayerPage'

vi.mock('@/features/player/useDirectAudioProbe', () => ({
  hlsUrlFor: () => null,
  useDirectAudioProbe: () => ({ pending: false, key: '', tracks: [], useHls: false }),
}))

const paused = withMedia({
  id: 9,
  torrentId: 7,
  torrentName: 'Test Torrent',
  label: 'restored.mp4',
  fileNames: ['restored.mp4'],
  url: 'magnet:test',
  progress: 0.56,
  speed: 0,
  uploadSpeed: 0,
  peers: 0,
  totalSize: 2048,
  downloaded: 1146,
  etaSeconds: null,
  isStreaming: true,
  state: 'paused',
  streamPath: null,
  subtitles: [],
  error: null,
  fileIndex: 0,
  queue: [],
  resumePosition: null,
})

const streaming: DownloadSnapshot = withMedia({
  ...paused,
  state: 'streaming',
  streamPath: '/api/stream/7/0',
})

function response(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('PlaybackProvider stream recovery', () => {
  it('resumes a restored paused download and attaches its stream', async () => {
    const startedAt = Date.now()
    let resumedAt = 0
    let downloadRequests = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/downloads') {
        downloadRequests += 1
        return response(downloadRequests === 1 ? [paused] : [streaming])
      }
      if (url === '/api/downloads/9/resume') {
        resumedAt = Date.now()
        return response({ ok: true })
      }
      if (url === '/api/library/groups') {
        return response({ groups: [], filesCount: 0, totalSize: 0, thumbnailVersion: 1 })
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    useAppStore.setState({
      downloads: [paused],
    })

    const { container } = render(
      <MemoryRouter initialEntries={['/player?download=9']}>
        <QueryClientProvider client={new QueryClient()}>
          <PlaybackProvider>
            <PlayerPage />
          </PlaybackProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    expect(container.textContent).toContain('Preparing movie')
    expect(container.textContent).toContain('Waiting for peers')
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull(), {
      timeout: 5_000,
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/downloads/9/resume', expect.anything())
    expect(resumedAt - startedAt).toBeLessThan(500)
  })
})
