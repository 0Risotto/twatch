import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { mediaForFiles } from '@/test/fixtures'

import { PlayerPage } from './PlayerPage'

const mockHls = vi.hoisted(() => {
  class MockHls {
    static Events = {
      ERROR: 'error',
      MANIFEST_PARSED: 'manifestParsed',
      AUDIO_TRACKS_UPDATED: 'audioTracksUpdated',
      AUDIO_TRACK_SWITCHED: 'audioTrackSwitched',
      LEVEL_SWITCHED: 'levelSwitched',
    }

    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' }
    static isSupported = () => true
    static instances: MockHls[] = []

    loadSource = vi.fn()
    attachMedia = vi.fn()
    destroy = vi.fn()
    audioTracks = []
    levels = []
    audioTrack = -1
    currentLevel = -1
    on = vi.fn()
    off = vi.fn()

    constructor() {
      MockHls.instances.push(this)
    }
  }

  return { instances: MockHls.instances, MockHls }
})

vi.mock('hls.js', () => ({ default: mockHls.MockHls }))

const matrix: LibraryEntry = {
  id: 'matrix-4k',
  name: 'The.Matrix.1999.2160p.mkv',
  relativePath: 'Movies/The.Matrix.1999.2160p.mkv',
  root: 'downloads',
  size: 6_500_000_000,
  modifiedMs: 1,
  streamPath: '/api/library/matrix-4k/stream',
  resumePosition: 90.626,
  catalogLink: null,
  media: mediaForFiles(
    { kind: 'library', value: 'matrix-4k' },
    'The.Matrix.1999.2160p.mkv',
    'The.Matrix.1999.2160p.mkv',
    6_500_000_000,
    '/api/library/matrix-4k/stream',
  ),
}

afterEach(() => {
  cleanup()
  mockHls.instances.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('PlaybackProvider HLS resume', () => {
  it('starts the first HLS transcode directly at the saved resume offset', async () => {
    vi.spyOn(api, 'library').mockResolvedValue([matrix])
    vi.spyOn(api, 'embeddedSubtitles').mockResolvedValue([])
    vi.spyOn(api, 'leaseTranscode').mockResolvedValue({ ok: true })
    vi.spyOn(api, 'releaseTranscode').mockResolvedValue({ ok: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/meta')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ duration: 8178.714, audioTracks: [] }),
          } as Response
        }
        return { ok: false, status: 404, json: async () => ({}) } as Response
      }),
    )

    const { container } = render(
      <MemoryRouter initialEntries={['/player?library=matrix-4k']}>
        <QueryClientProvider client={new QueryClient()}>
          <PlaybackProvider>
            <PlayerPage />
          </PlaybackProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    await waitFor(() => expect(mockHls.instances[0]?.loadSource).toHaveBeenCalled())
    const source = String(mockHls.instances[0].loadSource.mock.calls[0]?.[0])
    expect(source).toContain('/api/transcode/library/matrix-4k/index.m3u8?')
    expect(source).toContain('start=90.626')
    expect(mockHls.instances[0].loadSource).toHaveBeenCalledTimes(1)
  })
})
