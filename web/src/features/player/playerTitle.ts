import type { DownloadSnapshot } from '@/types/api'
import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import type { PlaybackTrack } from './playbackTrack'

export interface PlayerHeading {
  title: string
  subtitle: string | null
}

export interface PlayerLibraryMatch {
  group: LibraryGroupView
  file: LibraryFileView
}

const RELEASE_TAG =
  /^(?:480p|576p|720p|1080p|1440p|2160p|4320p|4k|8k|uhd|hdr|hdr10\+?|dv|dolby|vision|bluray|blu-ray|brrip|bdrip|bdremux|webrip|web-dl|webdl|hdtv|dvdrip|dvdscr|hdrip|hdcam|x264|x265|h264|h265|hevc|avc|xvid|divx|10bit|8bit|aac\d*(?:\.\d)?|ac3|eac3|ddp\d*(?:\.\d)?|dd\d*(?:\.\d)?|dts(?:-hd)?|truehd|atmos|flac|mp3|remux|proper|repack|yify|yts|rarbg)$/i

const SMALL_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'but',
  'by',
  'for',
  'from',
  'in',
  'into',
  'nor',
  'of',
  'on',
  'or',
  'over',
  'per',
  'the',
  'to',
  'via',
  'vs',
  'with',
])

interface ParsedName {
  title: string
  code: string | null
  episodeTitle: string | null
}

function isReleaseAt(tokens: string[], index: number): boolean {
  const token = tokens[index]
  if (RELEASE_TAG.test(token)) return true
  const lower = token.toLowerCase()
  const next = tokens[index + 1]?.toLowerCase()
  return (lower === 'web' && next === 'dl') || (lower === 'blu' && next === 'ray')
}

function findReleaseIndex(tokens: string[], start: number): number {
  for (let index = start; index < tokens.length; index += 1) {
    if (isReleaseAt(tokens, index)) return index
  }
  return -1
}

function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, '')
}

function baseName(name: string): string {
  return name.split(/[\\/]/).pop() ?? name
}

function cleanSitePrefix(value: string): string {
  return value.replace(/^www\.[^ ]+.*?\s+-\s+/i, '').trim()
}

function humanize(tokens: string[]): string {
  return tokens
    .map((token, index) => {
      if (!/^[a-z]+$/.test(token)) return token
      if (index > 0 && SMALL_WORDS.has(token)) return token
      return token.charAt(0).toUpperCase() + token.slice(1)
    })
    .join(' ')
}

export function episodeCode(season?: number | null, episode?: number | null): string | null {
  if (season == null || episode == null) return null
  if (season === 0) return `Special ${episode}`
  return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
}

function parseName(rawName: string): ParsedName {
  const stem = stripExtension(baseName(cleanSitePrefix(rawName)))
  const tokens = stem
    .replace(/[._\-[\](){}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
  if (tokens.length === 0) return { title: rawName, code: null, episodeTitle: null }

  let codeIndex = -1
  let code: string | null = null
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index].toLowerCase()
    const sxe = /^s(\d{1,2})e(\d{1,3})$/i.exec(token)
    const nx = sxe ? null : /^(\d{1,2})x(\d{1,3})$/i.exec(token)
    const match = sxe ?? nx
    if (!match) continue
    codeIndex = index
    code = episodeCode(Number(match[1]), Number(match[2]))
    break
  }

  let yearIndex = -1
  const maxYear = new Date().getFullYear() + 1
  for (let index = tokens.length - 1; index >= 1; index -= 1) {
    const token = tokens[index]
    if (!/^(19|20)\d{2}$/.test(token)) continue
    const year = Number(token)
    if (year >= 1900 && year <= maxYear) {
      yearIndex = index
      break
    }
  }

  let seasonTagIndex = tokens.length
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (/^s\d{1,2}$/i.test(token) || /^season\s*\d{1,2}$/i.test(token)) {
      seasonTagIndex = index
      break
    }
    if (token.toLowerCase() === 'season' && /^\d{1,2}$/.test(tokens[index + 1] ?? '')) {
      seasonTagIndex = index
      break
    }
  }

  const releaseIndex = findReleaseIndex(tokens, 1)
  const boundary = Math.min(
    codeIndex >= 0 ? codeIndex : tokens.length,
    yearIndex >= 0 ? yearIndex : tokens.length,
    seasonTagIndex,
  )
  const titleEnd =
    boundary < tokens.length ? boundary : releaseIndex >= 0 ? releaseIndex : tokens.length
  const title = humanize(tokens.slice(0, titleEnd))

  if (codeIndex < 0) return { title, code: null, episodeTitle: null }
  const releaseAfterCode = findReleaseIndex(tokens, codeIndex + 1)
  const afterEnd = Math.min(
    releaseAfterCode >= 0 ? releaseAfterCode : tokens.length,
    yearIndex > codeIndex ? yearIndex : tokens.length,
  )
  const episodeTokens = tokens.slice(codeIndex + 1, Math.max(codeIndex + 1, afterEnd))
  return {
    title,
    code,
    episodeTitle: episodeTokens.length > 0 ? humanize(episodeTokens) : null,
  }
}

function withEpisode(
  title: string,
  code: string | null,
  episodeTitle: string | null,
): PlayerHeading {
  if (!code) return { title, subtitle: null }
  return { title, subtitle: episodeTitle ? `${code} · ${episodeTitle}` : code }
}

type CatalogLink = NonNullable<LibraryFileView['catalogLink']>

function resolveHeading(
  sourceName: string,
  fallbackTitle: string,
  torrentName: string,
  link: CatalogLink | null,
  match?: PlayerLibraryMatch | null,
): PlayerHeading {
  const parsed = parseName(sourceName)

  if (link) {
    const season = link.season ?? match?.file.season ?? null
    const episode = link.episode ?? match?.file.episode ?? null
    const code = episodeCode(season, episode) ?? parsed.code
    const episodeTitle = link.episodeTitle ?? (parsed.code === code ? parsed.episodeTitle : null)
    return withEpisode(link.title, code, episodeTitle)
  }

  if (match) {
    const file = match.file
    if (
      file.season != null ||
      file.episode != null ||
      match.group.kind === 'series' ||
      match.group.kind === 'anime'
    ) {
      const code = episodeCode(file.season, file.episode) ?? parsed.code
      return withEpisode(match.group.title, code, parsed.code === code ? parsed.episodeTitle : null)
    }
    return { title: match.group.title, subtitle: null }
  }

  if (parsed.code) {
    let showTitle = parsed.title
    if (!showTitle) {
      const fromTorrent = parseName(torrentName)
      showTitle = fromTorrent.title || stripExtension(torrentName)
    }
    return withEpisode(showTitle, parsed.code, parsed.episodeTitle)
  }

  const fallback = stripExtension(baseName(fallbackTitle || torrentName))
  return { title: parsed.title || fallback || fallbackTitle || torrentName, subtitle: null }
}

/**
 * Resolve a clean streaming-style heading from catalog metadata when known,
 * otherwise from the filename / torrent name instead of showing raw releases.
 */
export function playerHeading(
  track: PlaybackTrack | null,
  match?: PlayerLibraryMatch | null,
): PlayerHeading {
  if (!track) return { title: '', subtitle: null }
  return resolveHeading(
    track.media.filename || track.title || track.torrentName,
    track.title,
    track.torrentName,
    track.library?.catalogLink ?? match?.file.catalogLink ?? null,
    match,
  )
}

export function downloadHeading(
  download: DownloadSnapshot | null,
  match?: PlayerLibraryMatch | null,
): PlayerHeading {
  if (!download) return { title: '', subtitle: null }
  return resolveHeading(
    download.media.filename || download.fileNames[0] || download.label || download.torrentName,
    download.label || download.torrentName,
    download.torrentName,
    download.catalogLink ?? match?.file.catalogLink ?? null,
    match,
  )
}

export function findDownloadLibraryMatch(
  download: DownloadSnapshot,
  groups: LibraryGroupView[] | undefined,
): PlayerLibraryMatch | null {
  if (!groups?.length) return null
  for (const group of groups) {
    for (const file of group.files) {
      if (file.downloadId === download.id) return { group, file }
      if (file.historyUrl && file.historyUrl === download.url) return { group, file }
    }
  }
  const names = new Set(
    [download.label, ...download.fileNames].map(name => baseName(name).toLowerCase()),
  )
  for (const group of groups) {
    for (const file of group.files) {
      if (!names.has(baseName(file.name).toLowerCase())) continue
      if (download.totalSize > 0 && file.size > 0 && file.size !== download.totalSize) continue
      return { group, file }
    }
  }
  return null
}

export function compactPlayerTitle(heading: PlayerHeading): string {
  if (!heading.subtitle) return heading.title
  const code = heading.subtitle.split(' · ')[0]
  return `${heading.title} · ${code}`
}
/** Clean title for arbitrary names such as Continue Watching history entries. */
export function playerHeadingFromName(rawName: string): PlayerHeading {
  const trimmed = rawName.trim()
  if (!trimmed) return { title: '', subtitle: null }
  const parsed = parseName(trimmed)
  const title = parsed.title || stripExtension(baseName(trimmed)) || trimmed
  if (parsed.code) return withEpisode(title, parsed.code, parsed.episodeTitle)
  return { title, subtitle: null }
}
