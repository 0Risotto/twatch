import { useCallback, useRef, useSyncExternalStore } from 'react'

import type { DownloadSnapshot, MediaDescriptor, QueueFile, SubtitleTrack } from '@/types/api'

import { useAppStore } from '@/store/app'

function sameMedia(left: MediaDescriptor, right: MediaDescriptor): boolean {
  return (
    left.id.kind === right.id.kind &&
    left.id.value === right.id.value &&
    left.title === right.title &&
    left.filename === right.filename &&
    left.kind === right.kind &&
    left.playback === right.playback &&
    left.streamPath === right.streamPath &&
    left.size === right.size
  )
}

function sameSubtitles(left: SubtitleTrack[], right: SubtitleTrack[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every(
    (track, index) => track.index === right[index]?.index && track.name === right[index]?.name,
  )
}

function sameQueue(left: QueueFile[], right: QueueFile[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every(
    (file, index) =>
      file.index === right[index]?.index &&
      file.name === right[index]?.name &&
      file.size === right[index]?.size,
  )
}

function sameStrings(left: string[], right: string[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

/**
 * Compare the playback-relevant fields of two download snapshots while
 * ignoring high-frequency transfer metrics (progress, speed, peers, ETA) and
 * live resume-point updates. The initial resume position is already present
 * when a stream is opened, and later progress saves must not restart the
 * player effect that owns listeners and resume application.
 */
export function samePlaybackDownload(
  left: DownloadSnapshot | null,
  right: DownloadSnapshot | null,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return (
    left.id === right.id &&
    left.torrentId === right.torrentId &&
    left.torrentName === right.torrentName &&
    left.label === right.label &&
    sameStrings(left.fileNames, right.fileNames) &&
    left.url === right.url &&
    sameMedia(left.media, right.media) &&
    left.totalSize === right.totalSize &&
    left.isStreaming === right.isStreaming &&
    left.state === right.state &&
    left.streamPath === right.streamPath &&
    sameSubtitles(left.subtitles, right.subtitles) &&
    left.error === right.error &&
    left.fileIndex === right.fileIndex &&
    sameQueue(left.queue, right.queue)
  )
}

/** Subscribe to one download without rerendering on transfer-stat ticks. */
export function useStableDownload(id: number | null): DownloadSnapshot | null {
  const cache = useRef<{ id: number | null; value: DownloadSnapshot | null }>({
    id: null,
    value: null,
  })
  const getSnapshot = useCallback(() => {
    const next =
      id === null ? null : (useAppStore.getState().downloads.find(item => item.id === id) ?? null)
    if (cache.current.id === id && samePlaybackDownload(cache.current.value, next)) {
      return cache.current.value
    }
    cache.current = { id, value: next }
    return next
  }, [id])
  return useSyncExternalStore(useAppStore.subscribe, getSnapshot, getSnapshot)
}
