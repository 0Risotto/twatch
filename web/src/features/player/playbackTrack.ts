import type {
  DownloadSnapshot,
  LibraryEntry,
  MediaDescriptor,
  QueueFile,
  SubtitleTrack,
} from '@/types/api'

export interface PlaybackQueueDetail {
  index: number
  code: string | null
  title: string
  subtitle: string
  description: string | null
  thumbnail: string | null
}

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
  queueDetails: PlaybackQueueDetail[]
  fileIndex: number
  download: DownloadSnapshot | null
  library: LibraryEntry | null
  libraryQueue: LibraryEntry[]
}

/** Start HLS directly at the saved resume position so resume needs one transcode. */
export function initialHlsResumeOffset(track: PlaybackTrack | null): number {
  if (!track || track.media.playback !== 'hls') return 0
  const resume = track.resumePosition
  return typeof resume === 'number' && Number.isFinite(resume) && resume > 0.05 ? resume : 0
}

/** Stable key used to remember playback/subtitle/HLS choices per series or file. */
export function trackPreferenceKey(track: PlaybackTrack | null): string {
  if (!track) return ''
  const link = track.library?.catalogLink
  if (link && (link.mediaType === 'series' || link.mediaType === 'anime')) {
    return `catalog:${link.pluginId}:${link.itemId}`
  }
  if (track.source === 'download') return track.torrentName
  return `library:${track.library?.id ?? track.key}`
}

function episodeCode(season?: number | null, episode?: number | null): string | null {
  if (season == null || episode == null) return null
  return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
}

function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, '')
}

function queueDetailForFile(file: QueueFile): PlaybackQueueDetail {
  const base = file.name.split(/[\\/]/).pop() ?? file.name
  const stem = stripExtension(base)
  const sxe = stem.match(/(?:^|[\s._-])s(\d{1,2})[\s._-]*e(\d{1,3})(?=$|[\s._-])/i)
  const nx = sxe ? null : stem.match(/(?:^|[\s._-])(\d{1,2})x(\d{1,3})(?=$|[\s._-])/i)
  const match = sxe ?? nx
  if (!match) {
    return {
      index: file.index,
      code: null,
      title: base,
      subtitle: base,
      description: null,
      thumbnail: null,
    }
  }
  const code = episodeCode(Number(match[1]), Number(match[2]))
  const before = stem
    .slice(0, match.index ?? 0)
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    index: file.index,
    code,
    title: before || base,
    subtitle: base,
    description: null,
    thumbnail: null,
  }
}

function queueDetailForLibrary(entry: LibraryEntry, index: number): PlaybackQueueDetail {
  const link = entry.catalogLink
  return {
    index,
    code: episodeCode(link?.season, link?.episode),
    title: link?.episodeTitle ?? entry.name,
    subtitle: entry.name,
    description: link?.episodeDescription ?? null,
    thumbnail: link?.episodeThumbnail ?? null,
  }
}

function episodeLabel(entry: LibraryEntry): string {
  const link = entry.catalogLink
  if (!link) return entry.name
  const code = episodeCode(link.season, link.episode)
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
    queueDetails: download.queue.map(queueDetailForFile),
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
  const queue = queueEntries.map((item, index) => ({
    index,
    name: episodeLabel(item),
    size: item.size,
  }))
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
    queue,
    queueDetails: queueEntries.map(queueDetailForLibrary),
    fileIndex: queueIndex,
    download: null,
    library: entry,
    libraryQueue: queueEntries,
  }
}
