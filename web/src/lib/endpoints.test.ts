import { describe, expect, it } from 'vitest'

import { apiPaths } from './endpoints'

describe('apiPaths', () => {
  it('builds encode-safe transcode and subtitle URLs', () => {
    expect(apiPaths.transcodePlaylist('library', 'matrix 4k')).toBe(
      '/api/transcode/library/matrix%204k/index.m3u8',
    )
    expect(apiPaths.transcodeMeta('download', 7)).toBe('/api/transcode/download/7/meta')
    expect(apiPaths.subtitles(7, 3)).toBe('/api/subtitles/7/3')
    expect(apiPaths.subtitles(7, 3, true)).toBe('/api/subtitles/7/3?format=raw')
  })

  it('preserves optional query strings for downloads and thumbnails', () => {
    expect(apiPaths.downloadResume(9)).toBe('/api/downloads/9/resume')
    expect(apiPaths.downloadResume(9, true)).toBe('/api/downloads/9/resume?background=true')
    expect(apiPaths.libraryThumbnail('a b', '12-3')).toBe('/api/library/a%20b/thumbnail?v=12-3')
    expect(apiPaths.partyWs('room 1', 'client/2')).toBe(
      '/api/party/ws?code=room%201&clientId=client%2F2',
    )
  })
})
