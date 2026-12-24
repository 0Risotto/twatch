import type { DownloadSnapshot, MediaDescriptor, MediaKind, PlaybackMode } from '@/types/api'

const VIDEO = [
  'mp4',
  'm4v',
  'mkv',
  'webm',
  'avi',
  'mov',
  'wmv',
  'flv',
  'mpg',
  'mpeg',
  'm2ts',
  'ts',
  'vob',
  'ogv',
  'rmvb',
]
const AUDIO = [
  'mp3',
  'flac',
  'wav',
  'aac',
  'm4a',
  'mka',
  'ogg',
  'oga',
  'opus',
  'wma',
  'aiff',
  'alac',
  'ape',
]
const BOOK = ['epub', 'pdf', 'mobi', 'azw', 'azw3', 'fb2', 'djvu', 'cbz', 'cbr', 'cb7']
const IMAGE = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic', 'tiff', 'tif']
const DIRECT_VIDEO = ['mp4', 'm4v', 'webm', 'ogv']
const DIRECT_AUDIO = ['mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'oga', 'opus']

function extension(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? ''
}

export function mediaForFiles(
  id: MediaDescriptor['id'],
  title: string,
  filename: string,
  size: number,
  streamPath: string | null,
): MediaDescriptor {
  const ext = extension(filename)
  const kind: MediaKind = VIDEO.includes(ext)
    ? 'video'
    : AUDIO.includes(ext)
      ? 'audio'
      : BOOK.includes(ext)
        ? 'book'
        : IMAGE.includes(ext)
          ? 'image'
          : 'other'
  const playback: PlaybackMode =
    (kind === 'video' && !DIRECT_VIDEO.includes(ext)) ||
    (kind === 'audio' && !DIRECT_AUDIO.includes(ext))
      ? 'hls'
      : 'direct'
  const resolvedStreamPath =
    streamPath && playback === 'hls'
      ? id.kind === 'download'
        ? `/api/transcode/download/${id.value}/index.m3u8`
        : `/api/transcode/library/${encodeURIComponent(id.value)}/index.m3u8`
      : streamPath
  return { id, title, filename, kind, playback, streamPath: resolvedStreamPath, size }
}

type DownloadFixtureInput = Omit<
  DownloadSnapshot,
  'media' | 'uploaded' | 'ratio' | 'seeding' | 'origin' | 'complete' | 'catalogLink' | 'poster'
> &
  Partial<
    Pick<
      DownloadSnapshot,
      'uploaded' | 'ratio' | 'seeding' | 'origin' | 'complete' | 'catalogLink' | 'poster'
    >
  >

export function withMedia(download: DownloadFixtureInput): DownloadSnapshot {
  const filename = download.fileNames[0] ?? download.label
  return {
    uploaded: 0,
    ratio: 0,
    seeding: false,
    origin: 'torrent',
    catalogLink: null,
    poster: null,
    ...download,
    complete: download.complete ?? download.state === 'completed',
    media: mediaForFiles(
      { kind: 'download', value: download.id },
      download.label,
      filename,
      download.totalSize,
      download.streamPath,
    ),
  }
}
