import type {
  DownloadSnapshot,
  LibraryEntry,
  MediaDescriptor,
  QueueFile,
  SubtitleTrack,
} from '@/types/api'

export interface PlaybackTrack {
  source: 'download' | 'library'
  key: string
  media: MediaDescriptor
  title: string
  subtitle: string
  historyUrl: string
  streamPath: string | null
  directStreamPath: string | null
  size: number
  resumePosition: number | null
  torrentId: number | null
  torrentName: string
  subtitles: SubtitleTrack[]
  queue: QueueFile[]
  fileIndex: number
  download: DownloadSnapshot | null
  library: LibraryEntry | null
  libraryQueue: LibraryEntry[]
}

function episodeLabel(entry: LibraryEntry): string {
  const link = entry.catalogLink
  if (!link) return entry.name
  const code =
    link.season != null && link.episode != null
      ? `S${String(link.season).padStart(2, '0')}E${String(link.episode).padStart(2, '0')}`
      : null
  const title = link.episodeTitle ?? entry.name
  return code ? `${code} · ${title}` : title
}

function librarySiblings(entry: LibraryEntry, entries?: LibraryEntry[]): LibraryEntry[] {
  const link = entry.catalogLink
  if (!link || (link.mediaType !== 'series' && link.mediaType !== 'anime') || !entries?.length) {
    return [entry]
  }
  const group = entries.filter(candidate => {
    const other = candidate.catalogLink
    return (
      other?.pluginId === link.pluginId &&
      other.itemId === link.itemId &&
      other.mediaType === link.mediaType
    )
  })
  if (group.length === 0) return [entry]
  if (!group.some(candidate => candidate.id === entry.id)) group.push(entry)
  group.sort((left, right) => {
    const leftLink = left.catalogLink
    const rightLink = right.catalogLink
    return (
      (leftLink?.season ?? 0) - (rightLink?.season ?? 0) ||
      (leftLink?.episode ?? 0) - (rightLink?.episode ?? 0) ||
      left.name.localeCompare(right.name)
    )
  })
  return group
}

export function downloadTrack(download: DownloadSnapshot): PlaybackTrack {
  return {
    source: 'download',
    key: `download:${download.id}`,
    media: download.media,
    title: download.label,
    subtitle: download.torrentName,
    historyUrl: download.url,
    streamPath: download.media.streamPath,
    directStreamPath: download.streamPath,
    size: download.totalSize,
    resumePosition: download.resumePosition,
    torrentId: download.torrentId,
    torrentName: download.torrentName,
    subtitles: download.subtitles,
    queue: download.queue,
    fileIndex: download.fileIndex,
    download,
    library: null,
    libraryQueue: [],
  }
}

export function libraryTrack(entry: LibraryEntry, entries?: LibraryEntry[]): PlaybackTrack {
  const queueEntries = librarySiblings(entry, entries)
  const queueIndex = Math.max(
    0,
    queueEntries.findIndex(item => item.id === entry.id),
  )
  return {
    source: 'library',
    key: `library:${entry.id}`,
    media: entry.media,
    title: entry.name,
    subtitle: entry.catalogLink?.title ?? 'Local library',
    historyUrl: `library:${entry.id}`,
    streamPath: entry.media.streamPath,
    directStreamPath: entry.streamPath,
    size: entry.size,
    resumePosition: entry.resumePosition ?? null,
    torrentId: null,
    torrentName: entry.catalogLink?.title ?? entry.relativePath,
    subtitles: [],
    queue: queueEntries.map((item, index) => ({
      index,
      name: episodeLabel(item),
      size: item.size,
    })),
    fileIndex: queueIndex,
    download: null,
    library: entry,
    libraryQueue: queueEntries,
  }
}
