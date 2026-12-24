import { describe, expect, it } from 'vitest'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'
import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import { downloadTrack, libraryTrack } from './playbackTrack'
import { downloadHeading, findDownloadLibraryMatch, playerHeading } from './playerTitle'

import { withMedia } from '@/test/fixtures'

function download(label: string, torrentName = label): DownloadSnapshot {
  return withMedia({
    id: 1,
    torrentId: 1,
    torrentName,
    label,
    fileNames: [label],
    url: 'magnet:test',
    progress: 1,
    speed: 0,
    uploadSpeed: 0,
    peers: 0,
    totalSize: 100,
    downloaded: 100,
    etaSeconds: null,
    isStreaming: true,
    state: 'completed',
    streamPath: `/api/library/${encodeURIComponent(label)}/stream`,
    subtitles: [],
    error: null,
    fileIndex: 0,
    queue: [],
    resumePosition: null,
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
    streamPath: `/api/library/${id}/stream`,
    resumePosition: null,
    catalogLink,
    media: withMedia(download(name)).media,
  }
}

describe('playerHeading', () => {
  it('uses catalog movie metadata without release tags', () => {
    const entry = library('movie', 'Die.Hard.1988.1080p.BluRay.x264-YIFY.mp4', {
      pluginId: 'demo',
      itemId: 'die-hard',
      mediaType: 'movie',
      title: 'Die Hard',
      year: 1988,
      episodeId: null,
      season: null,
      episode: null,
      episodeTitle: null,
      episodeDescription: null,
      episodeThumbnail: null,
    })
    expect(playerHeading(libraryTrack(entry))).toEqual({ title: 'Die Hard', subtitle: null })
  })

  it('uses the show name and episode metadata for series', () => {
    const entry = library('episode', 'Dexter.Resurrection.S01E02.1080p.x265-ELiTE.mkv', {
      pluginId: 'demo',
      itemId: 'dexter',
      mediaType: 'series',
      title: 'Dexter: Resurrection',
      year: 2025,
      episodeId: 'ep-2',
      season: 1,
      episode: 2,
      episodeTitle: 'A Beating Heart',
      episodeDescription: null,
      episodeThumbnail: null,
    })
    expect(playerHeading(libraryTrack(entry))).toEqual({
      title: 'Dexter: Resurrection',
      subtitle: 'S01E02 · A Beating Heart',
    })
  })

  it('cleans unlinked movie and episode filenames', () => {
    expect(
      playerHeading(
        downloadTrack(download('How.to.Rob.a.Bank.2026.1080p.WEBRip.AAC5.1.10bits.x265-Rapta.mkv')),
      ),
    ).toEqual({ title: 'How to Rob a Bank', subtitle: null })
    expect(
      playerHeading(downloadTrack(download('Dexter.Resurrection.S01E02.1080p.x265-ELiTE.mkv'))),
    ).toEqual({ title: 'Dexter Resurrection', subtitle: 'S01E02' })
    expect(
      playerHeading(downloadTrack(download('Show.Name.S01E02.The.Title.1080p.WEB-DL.mkv'))),
    ).toEqual({ title: 'Show Name', subtitle: 'S01E02 · The Title' })
  })

  it('keeps title words that look like tags and strips real release suffixes', () => {
    expect(playerHeading(downloadTrack(download('E2E.Multi.Audio.mkv')))).toEqual({
      title: 'E2E Multi Audio',
      subtitle: null,
    })
    expect(
      playerHeading(downloadTrack(download('Mad.Max.Fury.Road.2015.1080p.BluRay.x264.mkv'))),
    ).toEqual({ title: 'Mad Max Fury Road', subtitle: null })
    expect(playerHeading(downloadTrack(download("Charlotte's.Web.2006.WEB-DL.1080p.mkv")))).toEqual(
      { title: "Charlotte's Web", subtitle: null },
    )
    expect(playerHeading(downloadTrack(download('The.Cam.2018.1080p.WEB-DL.mkv')))).toEqual({
      title: 'The Cam',
      subtitle: null,
    })
    expect(playerHeading(downloadTrack(download('Movie.Name.WEB-DL.1080p.mkv')))).toEqual({
      title: 'Movie Name',
      subtitle: null,
    })
  })

  it('falls back to a clean torrent title for episode-only filenames', () => {
    expect(
      playerHeading(downloadTrack(download('S01E03.mkv', 'Great.Show.S01.1080p.WEB-DL'))),
    ).toEqual({ title: 'Great Show', subtitle: 'S01E03' })
  })

  it('prefers matching library group metadata for active streams', () => {
    const entry = library('stream', 'Show.S01E02.mkv')
    const group = {
      id: 'stream',
      title: 'Catalog Show',
      year: 2025,
      kind: 'series',
      linked: true,
      genres: [],
      description: null,
      poster: null,
      backdrop: null,
      totalSize: 100,
      updatedMs: null,
      thumbnailVersion: 1,
      watched: false,
      hasHistory: false,
      lastActivityMs: null,
      files: [],
    } satisfies LibraryGroupView
    const file = {
      ...entry,
      displayTitle: 'S01E02',
      parsedYear: null,
      season: 1,
      episode: 2,
      source: 'stream',
      status: 'streaming',
      progress: 0.2,
      downloadId: 1,
      historyUrl: null,
      watched: false,
      lastActivityMs: null,
      historyProgress: null,
      duration: null,
    } satisfies LibraryFileView
    expect(playerHeading(downloadTrack(download('Show.S01E02.mkv')), { group, file })).toEqual({
      title: 'Catalog Show',
      subtitle: 'S01E02',
    })
  })
})
describe('downloadHeading', () => {
  it('prefers download catalog metadata and cleans raw filenames otherwise', () => {
    const linked = withMedia({
      ...download('Dexter.Resurrection.S01E02.1080p.x265-ELiTE.mkv'),
      id: 9,
      catalogLink: {
        pluginId: 'demo',
        itemId: 'dexter',
        mediaType: 'series',
        title: 'Dexter: Resurrection',
        year: 2025,
        episodeId: 'ep-2',
        season: 1,
        episode: 2,
        episodeTitle: 'Camera Shy',
        episodeDescription: null,
        episodeThumbnail: null,
      },
      poster: 'https://example.test/poster.jpg',
    })
    expect(downloadHeading(linked)).toEqual({
      title: 'Dexter: Resurrection',
      subtitle: 'S01E02 · Camera Shy',
    })
    expect(downloadHeading(download('How.to.Rob.a.Bank.2026.1080p.WEBRip.mkv'))).toEqual({
      title: 'How to Rob a Bank',
      subtitle: null,
    })
  })

  it('matches downloads to library groups for poster metadata', () => {
    const item = download('Die.Hard.1988.1080p.BrRip.x264.bitloks.YIFY.mp4')
    const group = {
      id: 'g',
      title: 'Die Hard',
      year: 1988,
      kind: 'movie',
      linked: true,
      genres: [],
      description: null,
      poster: 'https://example.test/poster.jpg',
      backdrop: null,
      totalSize: 100,
      updatedMs: null,
      thumbnailVersion: 1,
      watched: false,
      hasHistory: false,
      lastActivityMs: null,
      files: [
        {
          id: 'f',
          name: item.label,
          relativePath: item.label,
          root: 'downloads',
          size: item.totalSize,
          modifiedMs: null,
          streamPath: '/api/library/f/stream',
          resumePosition: null,
          catalogLink: null,
          media: item.media,
          displayTitle: 'Die Hard',
          parsedYear: 1988,
          season: null,
          episode: null,
          source: 'local',
          status: 'ready',
          progress: 1,
          downloadId: 1,
          historyUrl: null,
          watched: false,
          lastActivityMs: null,
          historyProgress: null,
          duration: null,
        },
      ],
    } satisfies LibraryGroupView
    expect(findDownloadLibraryMatch(item, [group])?.group.title).toBe('Die Hard')
  })
})
