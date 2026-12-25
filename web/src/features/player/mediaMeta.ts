import { isRecord } from '@/lib/core/guards'
import { apiPaths } from '@/lib/endpoints'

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

interface InflightEntry {
  promise: Promise<MediaMeta | null>
  controller: AbortController
  timeout: ReturnType<typeof setTimeout>
  waiters: number
}

const cache = new Map<string, { value: MediaMeta; expiresAt: number }>()
const inflight = new Map<string, InflightEntry>()

function cacheKey(target: MediaMetaTarget): string {
  return `${target.source}:${target.id}`
}

export function transcodeMetaUrl(source: TranscodeSource, id: string | number): string {
  return apiPaths.transcodeMeta(source, id)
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

export function isUsefulMediaMeta(meta: MediaMeta): boolean {
  return meta.duration !== null || meta.audioTracks.length > 0 || meta.chapters.length > 0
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
  options: { timeoutMs?: number; signal?: AbortSignal; requireDuration?: boolean } = {},
): Promise<MediaMeta | null> {
  if (options.signal?.aborted) return Promise.resolve(null)
  const key = cacheKey(target)
  const hit = cache.get(key)
  if (
    hit &&
    hit.expiresAt > Date.now() &&
    (!options.requireDuration || hit.value.duration != null)
  ) {
    return Promise.resolve(hit.value)
  }

  let entry = inflight.get(key)
  if (!entry) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const next: InflightEntry = {
      promise: Promise.resolve(null),
      controller,
      timeout,
      waiters: 0,
    }
    next.promise = fetch(transcodeMetaUrl(target.source, target.id), {
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) return null
        const body: unknown = await response.json()
        return normalizeMediaMeta(body)
      })
      .then(meta => {
        if (
          meta &&
          isUsefulMediaMeta(meta) &&
          (!options.requireDuration || meta.duration != null)
        ) {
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
        if (inflight.get(key) === next) inflight.delete(key)
      })
    entry = next
    inflight.set(key, next)
  }

  const activeEntry = entry
  const signal = options.signal
  return new Promise<MediaMeta | null>(resolve => {
    activeEntry.waiters += 1
    let settled = false
    const cancelIfUnused = () => {
      if (activeEntry.waiters > 0) return
      clearTimeout(activeEntry.timeout)
      if (inflight.get(key) === activeEntry) inflight.delete(key)
      activeEntry.controller.abort()
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      activeEntry.waiters -= 1
      cancelIfUnused()
      resolve(null)
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    activeEntry.promise.then(value => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      activeEntry.waiters -= 1
      resolve(value)
    })
  })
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
