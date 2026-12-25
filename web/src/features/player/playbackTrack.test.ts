import { describe, expect, it } from 'vitest'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'

import { withMedia } from '@/test/fixtures'

import {
  downloadTrack,
  initialHlsResumeOffset,
  libraryTrack,
  trackPreferenceKey,
} from './playbackTrack'

function download(
  overrides: Partial<DownloadSnapshot> = {},
  filename = 'Show.S01E02.mkv',
): DownloadSnapshot {
  return withMedia({
    id: 7,
    torrentId: 70,
    torrentName: 'Show Torrent',
    label: 'Show.S01E02.mkv',
    fileNames: [filename],
    url: 'magnet:show',
    progress: 1,
    speed: 0,
    uploadSpeed: 0,
    peers: 1,
    totalSize: 1000,
    downloaded: 1000,
    etaSeconds: null,
    isStreaming: true,
    state: 'completed',
    streamPath: '/api/stream/70/0',
    subtitles: [],
    error: null,
    fileIndex: 0,
    queue: [],
    resumePosition: null,
    ...overrides,
  })
}

function library(
  id: string,
  name: string,
  catalogLink: LibraryEntry['catalogLink'] = null,
): LibraryEntry {
  return {
    id,
    name,
    relativePath: name,
    root: 'downloads',
    size: 100,
    modifiedMs: null,
    streamPath: `/api/stream/lib/${id}`,
    resumePosition: null,
    catalogLink,
    media: withMedia(download({ id: 1 }, name)).media,
  }
}

function catalogLink(
  overrides: Partial<NonNullable<LibraryEntry['catalogLink']>> = {},
): NonNullable<LibraryEntry['catalogLink']> {
  return {
    pluginId: 'demo',
    itemId: 'show',
    mediaType: 'series',
    title: 'Show',
    year: 2024,
    episodeId: null,
    season: 1,
    episode: 1,
    episodeTitle: null,
    episodeDescription: null,
    episodeThumbnail: null,
    ...overrides,
  }
}

describe('playbackTrack', () => {
  it('starts HLS only at a valid saved resume position', () => {
    expect(initialHlsResumeOffset(null)).toBe(0)
    expect(initialHlsResumeOffset(downloadTrack(download({ resumePosition: 42 })))).toBe(42)
    expect(initialHlsResumeOffset(downloadTrack(download({ resumePosition: 0.02 })))).toBe(0)
    expect(initialHlsResumeOffset(downloadTrack(download({ resumePosition: null })))).toBe(0)

    const direct = download({ streamPath: '/api/stream/70/0?direct=1' }, 'episode.mp4')
    expect(initialHlsResumeOffset(downloadTrack({ ...direct, resumePosition: 12 }))).toBe(0)
  })

  it('derives stable preference keys for downloads and linked library items', () => {
    expect(trackPreferenceKey(null)).toBe('')
    expect(trackPreferenceKey(downloadTrack(download()))).toBe('Show Torrent')
    expect(trackPreferenceKey(libraryTrack(library('movie-1', 'Movie.mp4')))).toBe(
      'library:movie-1',
    )
    expect(
      trackPreferenceKey(
        libraryTrack(library('movie-2', 'Movie.mp4', catalogLink({ mediaType: 'movie' }))),
      ),
    ).toBe('library:movie-2')
    expect(
      trackPreferenceKey(libraryTrack(library('ep-1', 'Show.S01E01.mkv', catalogLink()))),
    ).toBe('catalog:demo:show')
    expect(
      trackPreferenceKey(
        libraryTrack(library('ep-2', 'Show.S01E02.mkv', catalogLink({ mediaType: 'anime' }))),
      ),
    ).toBe('catalog:demo:show')
  })

  it('builds download tracks with queue episode details', () => {
    const snapshot = download({
      queue: [
        { index: 0, name: 'Show.S01E02.1080p.mkv', size: 500 },
        { index: 1, name: 'Special.1x03.mkv', size: 500 },
        { index: 2, name: 'Extras.mkv', size: 500 },
      ],
    })
    const track = downloadTrack(snapshot)

    expect(track).toMatchObject({
      source: 'download',
      key: 'download:7',
      title: snapshot.label,
      subtitle: snapshot.torrentName,
      torrentId: 70,
      torrentName: 'Show Torrent',
      fileIndex: 0,
    })
    expect(track.queueDetails.map(detail => detail.code)).toEqual(['S01E02', 'S01E03', null])
    expect(track.queueDetails[0]).toMatchObject({
      title: 'Show',
      subtitle: 'Show.S01E02.1080p.mkv',
    })
    expect(track.queueDetails[2]).toMatchObject({ title: 'Extras.mkv', subtitle: 'Extras.mkv' })
  })

  it('builds ordered series siblings and labels for library entries', () => {
    const first = library(
      'ep-1',
      'Show.S01E01.mkv',
      catalogLink({ season: 1, episode: 1, episodeTitle: 'Pilot' }),
    )
    const second = library(
      'ep-2',
      'Show.S01E02.mkv',
      catalogLink({ season: 1, episode: 2, episodeTitle: 'Second' }),
    )
    const unrelated = library('other', 'Other.mp4', catalogLink({ itemId: 'other' }))
    const movie = library('movie', 'Movie.mp4', catalogLink({ mediaType: 'movie' }))

    const track = libraryTrack(second, [second, unrelated, first, movie])

    expect(track.queue).toEqual([
      { index: 0, name: 'S01E01 · Pilot', size: 100 },
      { index: 1, name: 'S01E02 · Second', size: 100 },
    ])
    expect(track.libraryQueue.map(item => item.id)).toEqual(['ep-1', 'ep-2'])
    expect(track.queueDetails.map(detail => detail.code)).toEqual(['S01E01', 'S01E02'])
    expect(track.fileIndex).toBe(1)
    expect(track.title).toBe(second.name)
    expect(track.subtitle).toBe('Show')
    expect(track.historyUrl).toBe('library:ep-2')
  })

  it('uses the entry alone when no sibling metadata matches', () => {
    const entry = library('ep-1', 'Show.S01E01.mkv', catalogLink())
    const track = libraryTrack(entry)
    expect(track.queue).toHaveLength(1)
    expect(track.fileIndex).toBe(0)
    expect(track.libraryQueue).toEqual([entry])
  })
})
