import { useEffect, useState } from 'react'

import { fetchMediaMeta, type MediaMetaTarget, transcodeMetaUrl } from '@/features/player/mediaMeta'

import type { PlaybackTrack } from './playbackTrack'

export interface MediaChapter {
  start: number
  end: number
  title: string
}

export function mediaMetaTarget(track: PlaybackTrack | null): MediaMetaTarget | null {
  if (!track) return null
  if (track.source === 'download' && track.download) {
    if (!track.download.streamPath) return null
    return { source: 'download', id: String(track.download.id) }
  }
  if (track.source === 'library' && track.library) {
    return { source: 'library', id: track.library.id }
  }
  return null
}

export function mediaMetaUrl(track: PlaybackTrack | null): string | null {
  const target = mediaMetaTarget(track)
  return target ? transcodeMetaUrl(target.source, target.id) : null
}

export function useMediaChapters(track: PlaybackTrack | null): MediaChapter[] {
  const target = mediaMetaTarget(track)
  const targetKey = target ? `${target.source}:${target.id}` : ''
  const [chapters, setChapters] = useState<MediaChapter[]>([])

  useEffect(() => {
    setChapters([])
    if (!target) return
    let active = true
    void fetchMediaMeta(target).then(meta => {
      if (active && meta) setChapters(meta.chapters)
    })
    return () => {
      active = false
    }
    // target is derived from targetKey; avoid refetching on HLS start offsets.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey])

  return chapters
}
