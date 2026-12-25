import { useEffect, useRef, useState } from 'react'

import { apiPaths } from '@/lib/endpoints'

import { fetchMediaMeta, isUsefulMediaMeta, type MediaMetaTarget } from './mediaMeta'
import type { PlaybackTrack } from './playbackTrack'
import { nativeAudioTracksSupported } from './useNativeAudioTracks'

export interface DirectAudioTrack {
  index: number
  language: string | null
  title: string | null
  default: boolean
}

interface ProbeResult {
  tracks: DirectAudioTrack[]
  useHls: boolean
}

interface ProbeState extends ProbeResult {
  pending: boolean
  key: string
}

const EMPTY: ProbeResult = { tracks: [], useHls: false }
const PROBE_TIMEOUT_MS = 10_000

/**
 * Chrome/Chromium do not expose multiple audio tracks for native MP4 playback.
 * Safari does.  When the native API is unavailable, multi-audio MP4 files use
 * the HLS path so the existing audio selector can switch tracks.
 */
const NATIVE_AUDIO_TRACKS = nativeAudioTracksSupported()

const results = new Map<string, ProbeResult>()
const inflight = new Map<string, Promise<ProbeResult>>()

function needsProbe(track: PlaybackTrack | null): boolean {
  if (!track || !track.streamPath) return false
  if (track.media.kind !== 'video' || track.media.playback !== 'direct') return false
  const extension = track.media.filename.split('.').pop()?.toLowerCase()
  return extension === 'mp4' || extension === 'm4v'
}

function metaTarget(track: PlaybackTrack): MediaMetaTarget | null {
  if (track.source === 'download' && track.download) {
    return { source: 'download', id: String(track.download.id) }
  }
  if (track.source === 'library' && track.library) {
    return { source: 'library', id: track.library.id }
  }
  return null
}

export function hlsUrlFor(
  track: PlaybackTrack,
  clientId?: string,
  startSeconds = 0,
  subtitleStream: number | null = null,
): string | null {
  if (!track.streamPath) return null
  const base =
    track.source === 'download' && track.download
      ? apiPaths.transcodePlaylist('download', track.download.id)
      : track.source === 'library' && track.library
        ? apiPaths.transcodePlaylist('library', track.library.id)
        : null
  if (!base) return null
  const params = new URLSearchParams()
  if (clientId) params.set('clientId', clientId)
  if (Number.isFinite(startSeconds) && startSeconds > 0.05) {
    params.set('start', startSeconds.toFixed(3))
  }
  if (subtitleStream != null && Number.isInteger(subtitleStream) && subtitleStream >= 0) {
    params.set('subtitleStream', String(subtitleStream))
  }
  const query = params.toString()
  return query ? `${base}?${query}` : base
}

async function probe(track: PlaybackTrack): Promise<ProbeResult | null> {
  const target = metaTarget(track)
  if (!target) return EMPTY
  const meta = await fetchMediaMeta(target, { timeoutMs: PROBE_TIMEOUT_MS })
  if (!meta || !isUsefulMediaMeta(meta)) return null
  const tracks: DirectAudioTrack[] = meta.audioTracks
  return { tracks, useHls: tracks.length > 1 && !NATIVE_AUDIO_TRACKS }
}

function signature(track: PlaybackTrack): string {
  return [
    track.source,
    track.source === 'library' ? track.library?.id : track.torrentName,
    track.fileIndex,
    track.media.filename,
    track.size,
  ].join(':')
}

function loadProbe(track: PlaybackTrack): Promise<ProbeResult> {
  const key = signature(track)
  const cached = results.get(key)
  if (cached) return Promise.resolve(cached)
  const pending = inflight.get(key)
  if (pending) return pending

  const request = probe(track)
    .then(result => {
      if (result) results.set(key, result)
      return result ?? EMPTY
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, request)
  return request
}

/**
 * Probe direct MP4 files for multiple audio tracks.  The player waits for this
 * short probe before starting direct playback so a multi-audio file does not
 * start natively and then restart through HLS.  Failures and timeouts fall back
 * to normal direct playback.
 */
export function useDirectAudioProbe(track: PlaybackTrack | null): ProbeState {
  const eligible = needsProbe(track)
  const key = track ? signature(track) : ''
  const trackRef = useRef(track)
  trackRef.current = track
  const cached = eligible ? results.get(key) : undefined
  const [state, setState] = useState<ProbeState>(() =>
    cached
      ? { pending: false, key, ...cached }
      : { pending: eligible, key, tracks: [], useHls: false },
  )

  useEffect(() => {
    if (!eligible) {
      setState({ pending: false, key, ...EMPTY })
      return
    }
    const current = trackRef.current
    if (!current) return
    const cached = results.get(key)
    if (cached) {
      setState({ pending: false, key, ...cached })
      return
    }

    let cancelled = false
    setState({ pending: true, key, ...EMPTY })
    void loadProbe(current).then(result => {
      if (!cancelled) setState({ pending: false, key, ...result })
    })
    return () => {
      cancelled = true
    }
  }, [eligible, key])

  if (!eligible || state.key !== key) {
    return { pending: eligible, key, tracks: [], useHls: false }
  }
  return state
}
