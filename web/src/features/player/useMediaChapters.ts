import { useEffect, useState } from 'react'

import type { PlaybackTrack } from './playbackTrack'

export interface MediaChapter {
  start: number
  end: number
  title: string
}

export function mediaMetaUrl(track: PlaybackTrack | null): string | null {
  if (!track) return null
  if (track.source === 'download' && track.download) {
    if (!track.download.streamPath) return null
    return `/api/transcode/download/${track.download.id}/meta`
  }
  if (track.source === 'library' && track.library) {
    return `/api/transcode/library/${encodeURIComponent(track.library.id)}/meta`
  }
  return null
}

interface MetaChapter {
  startTime?: unknown
  endTime?: unknown
  title?: unknown
}

interface MetaResponse {
  chapters?: unknown
}

export function useMediaChapters(track: PlaybackTrack | null): MediaChapter[] {
  const key = track?.key ?? ''
  const streamPath = track?.streamPath ?? null
  const url = mediaMetaUrl(track)
  const [chapters, setChapters] = useState<MediaChapter[]>([])

  useEffect(() => {
    setChapters([])
    if (!url) return
    const controller = new AbortController()
    void fetch(url, { signal: controller.signal })
      .then(async response => (response.ok ? ((await response.json()) as MetaResponse) : null))
      .then(body => {
        if (controller.signal.aborted || !body || !Array.isArray(body.chapters)) return
        const next: MediaChapter[] = []
        for (const [index, raw] of (body.chapters as MetaChapter[]).entries()) {
          if (
            typeof raw.startTime !== 'number' ||
            !Number.isFinite(raw.startTime) ||
            raw.startTime < 0
          ) {
            continue
          }
          const start = raw.startTime
          const end =
            typeof raw.endTime === 'number' && Number.isFinite(raw.endTime) && raw.endTime >= start
              ? raw.endTime
              : start
          const title =
            typeof raw.title === 'string' && raw.title.trim()
              ? raw.title.trim()
              : `Chapter ${index + 1}`
          next.push({ start, end, title })
        }
        setChapters(next)
      })
      .catch(() => {
        // Chapters are optional metadata.
      })
    return () => controller.abort()
  }, [key, streamPath, url])

  return chapters
}
