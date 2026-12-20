import { useEffect, useRef, useState } from 'react'

import { nativeAudioTracksSupported } from '@/lib/useNativeAudioTracks'

import type { PlaybackTrack } from './playbackTrack'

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

function metaUrl(track: PlaybackTrack): string | null {
  if (track.source === 'download' && track.download) {
    return `/api/transcode/download/${track.download.id}/meta`
  }
  if (track.source === 'library' && track.library) {
    return `/api/transcode/library/${encodeURIComponent(track.library.id)}/meta`
  }
  return null
}

export function hlsUrlFor(
  track: PlaybackTrack,
  clientId?: string,
  startSeconds = 0,
): string | null {
  if (!track.streamPath) return null
  const base =
    track.source === 'download' && track.download
      ? `/api/transcode/download/${track.download.id}/index.m3u8`
      : track.source === 'library' && track.library
        ? `/api/transcode/library/${encodeURIComponent(track.library.id)}/index.m3u8`
        : null
  if (!base) return null
  const params = new URLSearchParams()
  if (clientId) params.set('clientId', clientId)
  if (Number.isFinite(startSeconds) && startSeconds > 0.05) {
    params.set('start', startSeconds.toFixed(3))
  }
  const query = params.toString()
  return query ? `${base}?${query}` : base
}

async function probe(track: PlaybackTrack): Promise<ProbeResult | null> {
  const url = metaUrl(track)
  if (!url) return EMPTY

  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) return null
    const body = (await response.json()) as { audioTracks?: unknown }
    if (!Array.isArray(body.audioTracks)) return null
    const tracks: DirectAudioTrack[] = body.audioTracks.flatMap(value => {
      if (!value || typeof value !== 'object') return []
      const candidate = value as Record<string, unknown>
      if (typeof candidate.index !== 'number') return []
      return [
        {
          index: candidate.index,
          language: typeof candidate.language === 'string' ? candidate.language : null,
          title: typeof candidate.title === 'string' ? candidate.title : null,
          default: candidate.default === true,
        },
      ]
    })
    return { tracks, useHls: tracks.length > 1 && !NATIVE_AUDIO_TRACKS }
  } catch {
    return null
  } finally {
    window.clearTimeout(timeout)
  }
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
