import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { mediaForFiles } from '@/test/fixtures'

import { PlayerPage } from './PlayerPage'

const entry: LibraryEntry = {
  id: 'cache-movie',
  name: 'Movie.mkv',
  relativePath: 'Movies/Movie.mkv',
  root: 'downloads',
  size: 2_147_483_648,
  modifiedMs: Date.now() - 60_000,
  streamPath: '/api/library/cache-movie/stream',
  resumePosition: null,
  catalogLink: null,
  media: mediaForFiles(
    { kind: 'library', value: 'cache-movie' },
    'Movie.mkv',
    'Movie.mkv',
    2_147_483_648,
    '/api/library/cache-movie/stream',
  ),
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PlayerPage library playback', () => {
  it('loads a library entry through the global player', async () => {
    const library = vi.spyOn(api, 'library').mockResolvedValue([entry])
    const { container } = render(
      <MemoryRouter initialEntries={['/player?library=cache-movie']}>
        <QueryClientProvider client={new QueryClient()}>
          <PlaybackProvider>
            <PlayerPage />
          </PlaybackProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(library).toHaveBeenCalled()
    expect(container.textContent).toContain('Movie')
    expect(container.textContent).not.toContain('Movie.mkv')
    expect(container.textContent).not.toContain('Local library')
    expect(container.textContent).not.toContain('Stream health')
  })

  it('builds an episode queue from linked local library files', async () => {
    const link = (episodeId: string, season: number, episode: number, episodeTitle: string) => ({
      pluginId: 'demo.catalog',
      itemId: 'demo-show',
      mediaType: 'series' as const,
      title: 'Demo Show',
      year: 2026,
      episodeId,
      season,
      episode,
      episodeTitle,
      episodeDescription: null,
      episodeThumbnail: null,
    })
    const first: LibraryEntry = {
      ...entry,
      id: 'cache-ep1',
      name: 'Episode1.mkv',
      relativePath: 'Show/Episode1.mkv',
      streamPath: '/api/library/cache-ep1/stream',
      catalogLink: link('ep-1', 1, 1, 'First Episode'),
      media: mediaForFiles(
        { kind: 'library', value: 'cache-ep1' },
        'Episode1.mkv',
        'Episode1.mkv',
        1024,
        '/api/library/cache-ep1/stream',
      ),
    }
    const second: LibraryEntry = {
      ...first,
      id: 'cache-ep2',
      name: 'Episode2.mkv',
      relativePath: 'Show/Episode2.mkv',
      streamPath: '/api/library/cache-ep2/stream',
      catalogLink: {
        ...link('ep-2', 1, 2, 'Second Episode'),
        episodeDescription: 'Episode two overview.',
        episodeThumbnail: 'https://example.test/ep2.jpg',
      },
      media: mediaForFiles(
        { kind: 'library', value: 'cache-ep2' },
        'Episode2.mkv',
        'Episode2.mkv',
        1024,
        '/api/library/cache-ep2/stream',
      ),
    }
    vi.spyOn(api, 'library').mockResolvedValue([first, second])
    const { container } = render(
      <MemoryRouter initialEntries={['/player?library=cache-ep1']}>
        <QueryClientProvider client={new QueryClient()}>
          <PlaybackProvider>
            <PlayerPage />
          </PlaybackProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    const playlist = container.querySelector('[aria-label="Playlist"]')
    expect(playlist).not.toBeNull()
    fireEvent.click(playlist!)
    expect(await screen.findByText('Episode two overview.')).toBeInTheDocument()
    expect(container.querySelector('img[src="https://example.test/ep2.jpg"]')).toBeTruthy()
    const secondEpisode = await waitFor(() => {
      const node = [...container.querySelectorAll('button')].find(button =>
        button.textContent?.includes('S01E02 · Second Episode'),
      )
      expect(node).toBeTruthy()
      return node!
    })
    fireEvent.click(secondEpisode)
    await waitFor(() => expect(container.querySelector('h1')?.textContent).toContain('Demo Show'))
    expect(container.textContent).toContain('S01E02 · Second Episode')
  })
})
