export type TranscodeSource = 'download' | 'library'

export interface MediaAudioTrack {
  index: number
  language: string | null
  title: string | null
  default: boolean
}

export interface MediaChapter {
  start: number
  end: number
  title: string
}

export interface MediaMeta {
  duration: number | null
  audioTracks: MediaAudioTrack[]
  chapters: MediaChapter[]
}

export interface MediaMetaTarget {
  source: TranscodeSource
  id: string
}

const META_TTL_MS = 30 * 60_000
const DEFAULT_TIMEOUT_MS = 15_000

const cache = new Map<string, { value: MediaMeta; expiresAt: number }>()
const inflight = new Map<string, Promise<MediaMeta | null>>()

function cacheKey(target: MediaMetaTarget): string {
  return `${target.source}:${target.id}`
}

export function transcodeMetaUrl(source: TranscodeSource, id: string | number): string {
  return `/api/transcode/${source}/${encodeURIComponent(String(id))}/meta`
}

export function parseTranscodeMetaTarget(source: string | null): MediaMetaTarget | null {
  if (!source) return null
  const match = source.match(
    /^\/api\/transcode\/(download|library)\/([^/]+)\/index\.m3u8(?:[?#]|$)/,
  )
  if (!match) return null
  try {
    return {
      source: match[1] as TranscodeSource,
      id: decodeURIComponent(match[2]),
    }
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeMediaMeta(raw: unknown): MediaMeta {
  if (!isRecord(raw)) return { duration: null, audioTracks: [], chapters: [] }
  const duration =
    typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0
      ? raw.duration
      : null
  const audioTracks: MediaAudioTrack[] = Array.isArray(raw.audioTracks)
    ? raw.audioTracks.flatMap(value => {
        if (!isRecord(value) || typeof value.index !== 'number') return []
        return [
          {
            index: value.index,
            language: typeof value.language === 'string' ? value.language : null,
            title: typeof value.title === 'string' ? value.title : null,
            default: value.default === true,
          },
        ]
      })
    : []
  const chapters: MediaChapter[] = []
  if (Array.isArray(raw.chapters)) {
    for (const [index, value] of raw.chapters.entries()) {
      if (!isRecord(value) || typeof value.startTime !== 'number') continue
      if (!Number.isFinite(value.startTime) || value.startTime < 0) continue
      const start = value.startTime
      const end =
        typeof value.endTime === 'number' &&
        Number.isFinite(value.endTime) &&
        value.endTime >= start
          ? value.endTime
          : start
      const title =
        typeof value.title === 'string' && value.title.trim()
          ? value.title.trim()
          : `Chapter ${index + 1}`
      chapters.push({ start, end, title })
    }
  }
  return { duration, audioTracks, chapters }
}

/** Shared, success-only metadata cache with in-flight request deduplication. */
export function fetchMediaMeta(
  target: MediaMetaTarget,
  options: { timeoutMs?: number } = {},
): Promise<MediaMeta | null> {
  const key = cacheKey(target)
  const hit = cache.get(key)
  if (hit && hit.expiresAt > Date.now()) return Promise.resolve(hit.value)
  const pending = inflight.get(key)
  if (pending) return pending

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const request = fetch(transcodeMetaUrl(target.source, target.id), { signal: controller.signal })
    .then(async response => {
      if (!response.ok) return null
      const body: unknown = await response.json()
      return normalizeMediaMeta(body)
    })
    .then(meta => {
      if (meta) {
        if (cache.size >= 256) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) cache.delete(oldest)
        }
        cache.set(key, { value: meta, expiresAt: Date.now() + META_TTL_MS })
      }
      return meta
    })
    .catch(() => null)
    .finally(() => {
      clearTimeout(timeout)
      inflight.delete(key)
    })
  inflight.set(key, request)
  return request
}

export function peekMediaMeta(target: MediaMetaTarget): MediaMeta | null {
  const hit = cache.get(cacheKey(target))
  if (!hit || hit.expiresAt <= Date.now()) return null
  return hit.value
}

export function clearMediaMetaCache(): void {
  cache.clear()
  inflight.clear()
}
