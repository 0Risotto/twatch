import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { RefObject } from 'react'

import { api } from '@/lib/api'

import {
  applyPreservePitch,
  applyRate,
  applyTransientRate,
  clampRate,
  clearTransientRate,
  DEFAULT_PLAYBACK_RATE,
  isTransientRate,
} from '@/features/player/playbackRate'
import {
  readPlaybackDefaults,
  readPlaybackPreferences,
  writePlaybackDefaults,
  writePlaybackPreferences,
} from '@/features/player/playerPreferences'

import type { PlaybackTrack } from './playbackTrack'
import { trackPreferenceKey } from './playbackTrack'
import { PlayerClock } from './playerClock'

export type { BufferedRange } from './playerClock'

export interface MediaPlayerState {
  paused: boolean
  duration: number
  volume: number
  muted: boolean
  rate: number
  waiting: boolean
  error: boolean
  errorDetails: string | null
  pip: boolean
  fullscreen: boolean
  resumed: boolean
}

export interface PlaybackDiagnostics {
  timeToFirstFrameMs: number | null
  rebufferCount: number
  lastSeekLatencyMs: number | null
}

const initialDiagnostics: PlaybackDiagnostics = {
  timeToFirstFrameMs: null,
  rebufferCount: 0,
  lastSeekLatencyMs: null,
}

const initialState: MediaPlayerState = {
  paused: true,
  duration: 0,
  volume: 1,
  muted: false,
  rate: 1,
  waiting: false,
  error: false,
  errorDetails: null,
  pip: false,
  fullscreen: false,
  resumed: false,
}

function mediaErrorDetails(media: HTMLMediaElement): string {
  const error = media.error
  if (!error) return 'Media element reported an error without details'
  const labels: Record<number, string> = {
    1: 'MEDIA_ERR_ABORTED',
    2: 'MEDIA_ERR_NETWORK',
    3: 'MEDIA_ERR_DECODE',
    4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
  }
  const label = labels[error.code] ?? 'UNKNOWN_MEDIA_ERROR'
  return `MediaError ${error.code} (${label})${error.message ? `: ${error.message}` : ''}`
}

function playErrorName(error: unknown): string {
  if (!error || typeof error !== 'object' || !('name' in error)) return ''
  return String((error as { name?: unknown }).name ?? '')
}

interface PlayerOptions {
  artworkUrl?: string | null
  duration?: number | null
  timeOffset?: number
  onEnded?: () => void
  onNext?: () => void
  onPrev?: () => void
  onSeek?: (time: number) => void
}

function positiveDuration(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function resolveTotalDuration(
  advertisedDuration: number | null | undefined,
  mediaDuration: number | null | undefined,
  offset: number,
  fallbackDuration = 0,
): number {
  const advertised = positiveDuration(advertisedDuration)
  if (advertised != null) return advertised
  const mediaTotal =
    typeof mediaDuration === 'number' && Number.isFinite(mediaDuration) && mediaDuration > 0
      ? mediaDuration + offset
      : 0
  return Math.max(mediaTotal, fallbackDuration)
}

function readBuffered(media: HTMLMediaElement, offset = 0, limit?: number | null) {
  const max = positiveDuration(limit)
  const ranges = []
  for (let index = 0; index < media.buffered.length; index += 1) {
    const start = media.buffered.start(index) + offset
    const end = media.buffered.end(index) + offset
    if (max != null) {
      if (start >= max) continue
      ranges.push({ start, end: Math.min(end, max) })
    } else {
      ranges.push({ start, end })
    }
  }
  return ranges
}

function updateIfChanged(
  previous: MediaPlayerState,
  patch: Partial<MediaPlayerState>,
): MediaPlayerState {
  let changed = false
  for (const key of Object.keys(patch) as Array<keyof MediaPlayerState>) {
    if (previous[key] !== patch[key]) {
      changed = true
      break
    }
  }
  return changed ? { ...previous, ...patch } : previous
}

/**
 * Owns the media element state and persistence for one playback stream.
 *
 * The caller renders the `<video>`/`<audio>` element and passes its ref in;
 * all controls go through the returned actions. High-frequency time and
 * buffered updates live in `clock` so only the seekbar/time readout subscribe.
 */
export function useMediaPlayer(
  track: PlaybackTrack | null,
  mediaRef: RefObject<HTMLMediaElement | null>,
  options: PlayerOptions = {},
) {
  const {
    artworkUrl,
    duration: advertisedDuration,
    timeOffset = 0,
    onEnded,
    onNext,
    onPrev,
    onSeek,
  } = options
  const offset = Number.isFinite(timeOffset) ? timeOffset : 0
  const [state, setState] = useState<MediaPlayerState>(initialState)
  const [diagnostics, setDiagnostics] = useState<PlaybackDiagnostics>(initialDiagnostics)
  const [clock] = useState(() => new PlayerClock())
  const lastSaved = useRef(0)
  const lastSavedPosition = useRef<number | null>(null)
  const positionRef = useRef(0)
  const lastDurationRef = useRef(0)
  const activityAt = useRef(0)
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const trackKey = track?.key ?? ''
  const knownAdvertisedDurations = useRef(new Map<string, number>())
  const advertised = positiveDuration(advertisedDuration)
  if (advertised != null) knownAdvertisedDurations.current.set(trackKey, advertised)
  const knownAdvertisedDuration = knownAdvertisedDurations.current.get(trackKey) ?? null
  const advertisedDurationRef = useRef<number | null>(knownAdvertisedDuration)
  advertisedDurationRef.current = knownAdvertisedDuration
  const resumePositionRef = useRef<number | null>(null)
  const lastPositionState = useRef(0)
  const canonicalRateRef = useRef(DEFAULT_PLAYBACK_RATE)
  const lastPersistedRateRef = useRef<number | null>(null)
  const previewBaseRef = useRef<number | null>(null)
  const lastTrack = useRef<string | null>(null)
  const lastSource = useRef<string | null>(null)
  const resumeApplied = useRef(false)
  const startedAt = useRef(0)
  const hasPlayed = useRef(false)
  const firstFrameRecorded = useRef(false)
  const seekStartedAt = useRef<number | null>(null)
  const seekRecoveryTimer = useRef(0)
  const lastAudibleVolume = useRef(1)
  const canonicalVolumeRef = useRef(1)
  const canonicalMutedRef = useRef(false)
  const onEndedRef = useRef(onEnded)
  const onSeekRef = useRef(onSeek)
  onSeekRef.current = onSeek
  onEndedRef.current = onEnded
  const onNextRef = useRef(onNext)
  onNextRef.current = onNext
  const onPrevRef = useRef(onPrev)
  onPrevRef.current = onPrev

  const streamPath = track?.streamPath ?? null
  const url = track?.historyUrl ?? ''
  const label = track?.title ?? ''
  const torrentName = track?.torrentName ?? ''
  const resumePosition = track?.resumePosition ?? null
  resumePositionRef.current = resumePosition
  const isHlsSource = track?.media.playback === 'hls'
  const preferenceKey = trackPreferenceKey(track)

  const persistProgress = useCallback(
    (media: HTMLMediaElement | null, force = false) => {
      if (!url || !label) return
      const hasMediaTime = Boolean(
        media &&
        Number.isFinite(media.currentTime) &&
        ((media === mediaRef.current && media.isConnected) || media.currentTime > 0.001),
      )
      const currentTime = hasMediaTime && media ? media.currentTime + offset : positionRef.current
      const duration = (() => {
        const known = knownAdvertisedDurations.current.get(trackKey) ?? null
        if (known != null) return known
        let fallback = lastDurationRef.current
        if (hasMediaTime && media && Number.isFinite(media.duration) && media.duration > 0) {
          fallback = Math.max(fallback, media.duration + offset)
        }
        return fallback
      })()
      if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(currentTime)) return
      if (currentTime < 0) return
      const clamped = Math.min(currentTime, duration)
      // A fresh, never-played stream should not overwrite an existing resume point with 0.
      if (clamped === 0 && !hasPlayed.current) return
      if (
        lastSavedPosition.current != null &&
        Math.abs(lastSavedPosition.current - clamped) < 0.005
      ) {
        return
      }
      const now = Date.now()
      if (!force && now - lastSaved.current < 5_000) return
      lastSaved.current = now
      lastSavedPosition.current = clamped
      void api.saveProgress(url, label, clamped, duration, activityAt.current).catch(() => {
        // Progress is best-effort; a later tick will retry.
      })
    },
    [label, mediaRef, offset, trackKey, url],
  )
  const saveProgress = useCallback(
    (force = false) => persistProgress(mediaRef.current, force),
    [mediaRef, persistProgress],
  )

  // Reset per-track UI state only when the actual track changes. HLS offset
  // restarts swap the media source but remain the same playback session.
  useEffect(() => {
    const key = track?.key ?? ''
    if (lastTrack.current === key) return
    lastTrack.current = key
    lastSaved.current = 0
    lastSavedPosition.current = null
    positionRef.current = 0
    lastDurationRef.current = advertisedDurationRef.current ?? 0
    activityAt.current = Date.now()
    resumeApplied.current = false
    startedAt.current = performance.now()
    hasPlayed.current = false
    firstFrameRecorded.current = false
    seekStartedAt.current = null
    setDiagnostics(initialDiagnostics)
    clock.reset()
    const saved = readPlaybackPreferences(preferenceKey)
    const defaults = readPlaybackDefaults()
    const media = mediaRef.current
    const defaultVolume =
      typeof defaults.volume === 'number' && Number.isFinite(defaults.volume)
        ? Math.max(0, Math.min(1, defaults.volume))
        : state.volume
    const nextVolume =
      typeof saved.volume === 'number' && Number.isFinite(saved.volume)
        ? Math.max(0, Math.min(1, saved.volume))
        : defaultVolume
    const nextMuted =
      typeof saved.muted === 'boolean'
        ? saved.muted
        : typeof defaults.muted === 'boolean'
          ? defaults.muted
          : state.muted
    // Remembered rate for the title wins, then the global default, otherwise
    // keep the current session speed instead of snapping unrelated files to 1×.
    const nextRate =
      typeof saved.rate === 'number' && Number.isFinite(saved.rate)
        ? clampRate(saved.rate)
        : typeof defaults.rate === 'number' && Number.isFinite(defaults.rate)
          ? clampRate(defaults.rate)
          : clampRate(canonicalRateRef.current)
    canonicalRateRef.current = nextRate
    lastPersistedRateRef.current = saved.rate !== undefined ? nextRate : null
    previewBaseRef.current = null
    canonicalVolumeRef.current = nextVolume
    canonicalMutedRef.current = nextMuted
    if (media) {
      media.volume = nextVolume
      media.muted = nextMuted
      applyRate(media, nextRate)
    }
    if (nextVolume > 0 && !nextMuted) lastAudibleVolume.current = nextVolume
    setState({
      ...initialState,
      paused: media?.paused ?? true,
      duration: advertisedDurationRef.current ?? 0,
      volume: nextVolume,
      muted: nextMuted,
      rate: nextRate,
    })
    // Intentionally do not depend on volume; this must only run per stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advertisedDuration, clock, mediaRef, preferenceKey, track?.key])

  // Keep the display timeline anchored when a source swap starts at an HLS
  // offset without resetting the resumable playback session.
  useEffect(() => {
    const key = `${track?.key ?? ''}:${streamPath ?? ''}`
    if (lastSource.current === key) return
    lastSource.current = key
    positionRef.current = offset
    clock.setTime(offset)
    clock.setBuffered([])
    seekStartedAt.current = null
    // VideoSurface remounts its element when the source changes (including
    // direct→HLS fallback and HLS seek restarts). Re-apply the canonical speed
    // so the fresh element does not start at 1×.
    const media = mediaRef.current
    if (media) {
      media.volume = canonicalVolumeRef.current
      media.muted = canonicalMutedRef.current
      if (previewBaseRef.current == null && !isTransientRate(media)) {
        applyRate(media, canonicalRateRef.current)
      }
    }
    setState(previous =>
      updateIfChanged(previous, {
        error: false,
        errorDetails: null,
        waiting: false,
        rate: canonicalRateRef.current,
      }),
    )
  }, [clock, mediaRef, offset, streamPath, track?.key])

  useEffect(() => {
    const media = mediaRef.current
    if (!media) return

    const totalDuration = () =>
      resolveTotalDuration(
        advertisedDurationRef.current,
        media.duration,
        offsetRef.current,
        lastDurationRef.current,
      )

    const updatePosition = () => {
      if (media.readyState >= 1 && Number.isFinite(media.currentTime)) {
        const displayTime = media.currentTime + offsetRef.current
        positionRef.current = displayTime
        clock.setTime(displayTime)
      }
      const duration = totalDuration()
      if (duration > 0) lastDurationRef.current = duration
      return duration
    }

    const syncMediaSessionPlaybackState = (value: MediaSessionPlaybackState) => {
      if (!('mediaSession' in navigator)) return
      try {
        navigator.mediaSession.playbackState = value
      } catch {
        // Some engines expose mediaSession without a writable playbackState.
      }
    }

    const syncMediaSessionPosition = (force = false) => {
      if (
        !('mediaSession' in navigator) ||
        typeof navigator.mediaSession.setPositionState !== 'function'
      ) {
        return
      }
      if (media.readyState < 1 || !Number.isFinite(media.duration) || media.duration <= 0) return
      const now = performance.now()
      if (!force && now - lastPositionState.current < 1_000) return
      lastPositionState.current = now
      const total = totalDuration()
      if (!(total > 0)) return
      const position = media.currentTime + offsetRef.current
      try {
        navigator.mediaSession.setPositionState({
          duration: total,
          position: Math.min(Math.max(0, position), total),
          playbackRate: Number.isFinite(media.playbackRate)
            ? clampRate(media.playbackRate)
            : canonicalRateRef.current,
        })
      } catch {
        // Some browsers reject position state without full metadata.
      }
    }

    const ensureCanonicalRate = () => {
      if (previewBaseRef.current != null || isTransientRate(media)) return
      const desired = canonicalRateRef.current
      if (
        Math.abs(media.playbackRate - desired) > 0.0001 ||
        media.defaultPlaybackRate !== desired
      ) {
        applyRate(media, desired)
      } else {
        applyPreservePitch(media, true)
      }
    }

    const sync = () => {
      const duration = updatePosition()
      clock.setBuffered(readBuffered(media, offsetRef.current, duration))
      setState(previous =>
        updateIfChanged(previous, {
          paused: media.paused,
          duration: duration || previous.duration,
          volume: media.volume,
          muted: media.muted,
          rate:
            isTransientRate(media) || previewBaseRef.current != null
              ? previous.rate
              : media.playbackRate,
          waiting: media.readyState >= 3 ? false : previous.waiting,
        }),
      )
    }

    const markActivity = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        activityAt.current = Date.now()
      }
    }

    const onPlay = () => {
      markActivity()
      sync()
      syncMediaSessionPlaybackState('playing')
      syncMediaSessionPosition(false)
      setState(previous =>
        updateIfChanged(previous, {
          waiting: media.readyState >= 3 ? false : true,
          paused: false,
        }),
      )
    }
    const onPause = () => {
      sync()
      persistProgress(media, true)
      syncMediaSessionPlaybackState('paused')
      syncMediaSessionPosition(true)
      setState(previous => updateIfChanged(previous, { waiting: false }))
    }
    const onTimeUpdate = () => {
      const displayTime = media.currentTime + offsetRef.current
      positionRef.current = displayTime
      clock.setTime(displayTime)
      const total = totalDuration()
      if (total > 0) lastDurationRef.current = total
      syncMediaSessionPosition(false)
    }
    const onProgress = () =>
      clock.setBuffered(readBuffered(media, offsetRef.current, totalDuration()))
    const onWaiting = () => {
      if (media.paused || media.readyState >= 3) return
      setState(previous => updateIfChanged(previous, { waiting: true }))
      if (hasPlayed.current && !media.ended) {
        setDiagnostics(previous => ({ ...previous, rebufferCount: previous.rebufferCount + 1 }))
      }
    }
    const onPlaying = () => {
      window.clearTimeout(seekRecoveryTimer.current)
      markActivity()
      sync()
      setState(previous => updateIfChanged(previous, { waiting: false, paused: false }))
      hasPlayed.current = true
      if (!firstFrameRecorded.current) {
        firstFrameRecorded.current = true
        const latency = Math.max(0, performance.now() - startedAt.current)
        setDiagnostics(previous => ({ ...previous, timeToFirstFrameMs: Math.round(latency) }))
      }
    }
    const onSeeked = () => {
      window.clearTimeout(seekRecoveryTimer.current)
      sync()
      syncMediaSessionPosition(true)
      const started = seekStartedAt.current
      if (started == null) return
      seekStartedAt.current = null
      const latency = Math.max(0, performance.now() - started)
      setDiagnostics(previous => ({ ...previous, lastSeekLatencyMs: Math.round(latency) }))
      if (media.readyState >= 3) {
        setState(previous => updateIfChanged(previous, { waiting: false }))
      }
    }
    const applyResume = () => {
      if (resumeApplied.current) return
      const resumePosition = resumePositionRef.current
      if (!resumePosition || resumePosition <= 5) return
      // Wait for the first decoded frame before seeking direct media in a real
      // browser; seeking at loadedmetadata alone can race Chromium's decoder.
      if (!isHlsSource && media.isConnected && media.readyState < 2) return
      const mediaDuration = Number.isFinite(media.duration) ? media.duration : 0
      const total = totalDuration()
      if (total <= 0) return
      if (resumePosition >= total - 5) {
        // HLS event playlists initially report only the generated prefix as duration.
        // Wait for the probed total (or a growing duration) before deciding it is finished.
        if (!isHlsSource || advertisedDurationRef.current != null) resumeApplied.current = true
        return
      }
      if (Math.abs(media.currentTime + offsetRef.current - resumePosition) < 2) {
        resumeApplied.current = true
        return
      }
      if (isHlsSource && Math.abs(offsetRef.current) < 0.01 && onSeekRef.current) {
        resumeApplied.current = true
        positionRef.current = resumePosition
        clock.setTime(resumePosition)
        setState(previous => updateIfChanged(previous, { resumed: true }))
        onSeekRef.current(resumePosition)
        return
      }
      const mediaTarget = resumePosition - offsetRef.current
      if (mediaTarget < 0 || (mediaDuration > 0 && mediaTarget > mediaDuration + 1)) return
      try {
        media.currentTime = mediaTarget
        resumeApplied.current = true
        positionRef.current = resumePosition
        clock.setTime(resumePosition)
        setState(previous => updateIfChanged(previous, { resumed: true }))
      } catch {
        // Metadata/seekable range may still be settling; retry on the next event.
      }
    }
    const onCanPlay = () => {
      ensureCanonicalRate()
      applyResume()
      sync()
      setState(previous =>
        updateIfChanged(previous, { waiting: false, error: false, errorDetails: null }),
      )
    }
    const onDuration = () => {
      sync()
      applyResume()
    }
    const onVolume = () => {
      if (media.volume > 0 && !media.muted) lastAudibleVolume.current = media.volume
      canonicalVolumeRef.current = media.volume
      canonicalMutedRef.current = media.muted
      setState(previous => updateIfChanged(previous, { volume: media.volume, muted: media.muted }))
      writePlaybackPreferences(preferenceKey, { volume: media.volume, muted: media.muted })
    }
    const onRate = () => {
      // Party drift nudges and long-press previews are transient; never let
      // them update the canonical speed or overwrite stored preferences.
      if (isTransientRate(media) || previewBaseRef.current != null) return
      const rate = media.playbackRate
      if (!Number.isFinite(rate) || rate <= 0) {
        applyRate(media, canonicalRateRef.current)
        return
      }
      if (Math.abs(rate - canonicalRateRef.current) > 0.0001) {
        // A source reload/attachMedia reset while the element is not ready is
        // programmatic; restore the canonical rate instead of adopting 1×.
        if (media.readyState < 1) {
          applyRate(media, canonicalRateRef.current)
          return
        }
        canonicalRateRef.current = clampRate(rate)
      }
      setState(previous => updateIfChanged(previous, { rate: canonicalRateRef.current }))
      syncMediaSessionPosition(true)
    }
    const onError = () => {
      sync()
      const details = mediaErrorDetails(media)
      setState(previous =>
        updateIfChanged(previous, { error: true, errorDetails: details, waiting: false }),
      )
    }
    const onLoaded = () => {
      ensureCanonicalRate()
      sync()
      applyResume()
    }
    const onEnded = () => {
      sync()
      persistProgress(media, true)
      syncMediaSessionPlaybackState('none')
      onEndedRef.current?.()
    }
    const onFullscreen = () =>
      setState(previous =>
        updateIfChanged(previous, { fullscreen: Boolean(document.fullscreenElement) }),
      )
    const onEnterPip = () => setState(previous => updateIfChanged(previous, { pip: true }))
    const onLeavePip = () => setState(previous => updateIfChanged(previous, { pip: false }))

    media.addEventListener('play', onPlay)
    media.addEventListener('pause', onPause)
    media.addEventListener('timeupdate', onTimeUpdate)
    media.addEventListener('loadedmetadata', onLoaded)
    media.addEventListener('loadeddata', onLoaded)
    media.addEventListener('durationchange', onDuration)
    media.addEventListener('progress', onProgress)
    media.addEventListener('waiting', onWaiting)
    media.addEventListener('playing', onPlaying)
    media.addEventListener('seeked', onSeeked)
    media.addEventListener('canplay', onCanPlay)
    media.addEventListener('volumechange', onVolume)
    media.addEventListener('ratechange', onRate)
    media.addEventListener('error', onError)
    media.addEventListener('ended', onEnded)
    document.addEventListener('fullscreenchange', onFullscreen)
    media.addEventListener('enterpictureinpicture', onEnterPip)
    media.addEventListener('leavepictureinpicture', onLeavePip)

    ensureCanonicalRate()
    sync()
    syncMediaSessionPlaybackState(media.paused ? 'paused' : 'playing')
    if (media.readyState >= 1) applyResume()

    return () => {
      window.clearTimeout(seekRecoveryTimer.current)
      persistProgress(media, true)
      media.removeEventListener('play', onPlay)
      media.removeEventListener('pause', onPause)
      media.removeEventListener('timeupdate', onTimeUpdate)
      media.removeEventListener('loadedmetadata', onLoaded)
      media.removeEventListener('loadeddata', onLoaded)
      media.removeEventListener('durationchange', onDuration)
      media.removeEventListener('progress', onProgress)
      media.removeEventListener('waiting', onWaiting)
      media.removeEventListener('playing', onPlaying)
      media.removeEventListener('seeked', onSeeked)
      media.removeEventListener('canplay', onCanPlay)
      media.removeEventListener('volumechange', onVolume)
      media.removeEventListener('ratechange', onRate)
      media.removeEventListener('error', onError)
      media.removeEventListener('ended', onEnded)
      document.removeEventListener('fullscreenchange', onFullscreen)
      media.removeEventListener('enterpictureinpicture', onEnterPip)
      media.removeEventListener('leavepictureinpicture', onLeavePip)
    }
  }, [
    clock,
    isHlsSource,
    mediaRef,
    offset,
    persistProgress,
    preferenceKey,
    state.error,
    streamPath,
    track?.key,
  ])

  // Autoplay can start before the event listeners attach, and background tabs
  // can throttle media events. Keep the play/buffering overlays honest.
  useEffect(() => {
    const media = mediaRef.current
    if (!media) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden' || media.readyState < 1) return
      const paused = media.paused
      const waiting = media.readyState >= 3 || paused ? false : undefined
      setState(previous => {
        const nextPaused = previous.paused === paused ? previous.paused : paused
        const nextWaiting =
          waiting === undefined || previous.waiting === waiting ? previous.waiting : waiting
        if (nextPaused === previous.paused && nextWaiting === previous.waiting) return previous
        return { ...previous, paused: nextPaused, waiting: nextWaiting }
      })
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [mediaRef, streamPath, track?.key])

  useEffect(() => {
    const advertised = positiveDuration(advertisedDuration)
    if (advertised == null) return
    lastDurationRef.current = advertised
    setState(previous => updateIfChanged(previous, { duration: advertised }))
  }, [advertisedDuration])

  // Persist periodically while playing; pause/seek/track switches also flush.
  useEffect(() => {
    if (state.paused) return
    const timer = window.setInterval(() => saveProgress(), 10_000)
    return () => window.clearInterval(timer)
  }, [saveProgress, state.paused])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saveProgress(true)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [saveProgress])

  // Media Session metadata and hardware controls.
  useEffect(() => {
    if (!('mediaSession' in navigator) || !label) return
    const media = mediaRef.current
    try {
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: label,
          artist: torrentName,
          album: 'twatch',
          artwork: artworkUrl ? [{ src: artworkUrl, sizes: '512x512' }] : [],
        })
      }
    } catch {
      // Media Session metadata is optional platform integration.
    }
    const seekTo = (time: number) => {
      const target = Math.max(0, time)
      if (onSeekRef.current) {
        onSeekRef.current(target)
        return
      }
      if (!media) return
      const mediaTarget = Math.max(0, target - offset)
      seekStartedAt.current = performance.now()
      try {
        media.currentTime = mediaTarget
      } catch {
        seekStartedAt.current = null
        return
      }
      clock.setTime(mediaTarget + offset)
    }
    const skip = (delta: number) => {
      if (media) seekTo(media.currentTime + offset + delta)
    }
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      [
        'play',
        () => {
          void media?.play().catch(() => {
            // AbortError/NotAllowedError are expected if the user pauses first.
          })
        },
      ],
      [
        'pause',
        () => {
          media?.dispatchEvent(new Event('twatch:userpause'))
          media?.pause()
        },
      ],
      ['seekbackward', details => skip(-(details.seekOffset ?? 10))],
      ['seekforward', details => skip(details.seekOffset ?? 10)],
      [
        'seekto',
        details => {
          if (details.seekTime != null) seekTo(details.seekTime)
        },
      ],
      ['nexttrack', onNext ? () => onNextRef.current?.() : null],
      ['previoustrack', onPrev ? () => onPrevRef.current?.() : null],
    ]
    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler)
      } catch {
        // Older browsers expose a subset of handlers.
      }
    }
    return () => {
      navigator.mediaSession.metadata = null
      try {
        navigator.mediaSession.playbackState = 'none'
      } catch {
        // Ignore engines without writable playbackState.
      }
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null)
        } catch {
          // Ignore unsupported actions.
        }
      }
    }
  }, [artworkUrl, clock, label, mediaRef, offset, onNext, onPrev, torrentName])

  const play = useCallback(() => {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      activityAt.current = Date.now()
    }
    void mediaRef.current?.play().catch(error => {
      const name = playErrorName(error)
      if (name === 'NotAllowedError') {
        setState(previous => updateIfChanged(previous, { paused: true, waiting: false }))
        return
      }
      if (name === 'AbortError') {
        // Play was interrupted by pause(), a source swap, or a seek. Not a failure.
        setState(previous =>
          updateIfChanged(previous, {
            paused: mediaRef.current?.paused ?? previous.paused,
            waiting: false,
            error: false,
            errorDetails: null,
          }),
        )
        return
      }
      const details = error instanceof Error ? error.message : String(error)
      setState(previous =>
        updateIfChanged(previous, { error: true, errorDetails: details, waiting: false }),
      )
    })
  }, [mediaRef])

  const pause = useCallback(() => {
    const media = mediaRef.current
    if (!media) return
    media.dispatchEvent(new Event('twatch:userpause'))
    media.pause()
  }, [mediaRef])

  const toggle = useCallback(() => {
    const media = mediaRef.current
    if (!media) return
    if (media.paused) play()
    else pause()
  }, [mediaRef, pause, play])

  const seek = useCallback(
    (time: number) => {
      const media = mediaRef.current
      if (!media) return
      const wasPlaying = !media.paused && !media.ended
      const duration = resolveTotalDuration(
        advertisedDurationRef.current,
        media.duration,
        offset,
        lastDurationRef.current,
      )
      const target = Math.max(0, duration ? Math.min(time, duration) : time)
      if (!Number.isFinite(target)) return
      const mediaTarget = target - offset
      if (mediaTarget < 0) return
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        activityAt.current = Date.now()
      }
      seekStartedAt.current = performance.now()
      try {
        media.currentTime = Math.min(
          mediaTarget,
          Number.isFinite(media.duration) && media.duration > 0 ? media.duration : mediaTarget,
        )
      } catch {
        seekStartedAt.current = null
        return
      }
      positionRef.current = target
      clock.setTime(media.currentTime + offset)
      if (wasPlaying) {
        const resumed = media.play?.()
        if (resumed && typeof resumed.catch === 'function') {
          void resumed.catch(() => {
            // Some browsers briefly reject play() while a seek settles.
          })
        }
      }
      window.clearTimeout(seekRecoveryTimer.current)
      seekRecoveryTimer.current = window.setTimeout(() => {
        if (media.paused || media.readyState >= 3 || media.ended) return
        try {
          const nudge = Math.min(
            Number.isFinite(media.duration) ? media.duration : media.currentTime + 1,
            media.currentTime + 1,
          )
          media.currentTime = nudge
          clock.setTime(nudge + offset)
        } catch {
          // Best-effort recovery for a stalled piece request.
        }
      }, 2_500)
    },
    [clock, mediaRef, offset],
  )

  const skip = useCallback(
    (delta: number) => {
      const media = mediaRef.current
      if (!media) return
      seek(media.currentTime + offsetRef.current + delta)
    },
    [mediaRef, seek],
  )

  const setVolume = useCallback(
    (volume: number) => {
      const media = mediaRef.current
      if (!media || !Number.isFinite(volume)) return
      const next = Math.max(0, Math.min(1, volume))
      if (next > 0) lastAudibleVolume.current = next
      media.volume = next
      media.muted = next === 0
      writePlaybackDefaults({ volume: next, muted: media.muted })
    },
    [mediaRef],
  )

  const toggleMute = useCallback(() => {
    const media = mediaRef.current
    if (!media) return
    if (media.volume === 0) {
      const restored = lastAudibleVolume.current > 0.01 ? lastAudibleVolume.current : 0.5
      media.volume = restored
      media.muted = false
      lastAudibleVolume.current = restored
    } else {
      media.muted = !media.muted
    }
    writePlaybackDefaults({ volume: media.volume, muted: media.muted })
  }, [mediaRef])

  const previewRate = useCallback(
    (rate: number) => {
      if (!Number.isFinite(rate)) return
      const next = clampRate(rate)
      if (previewBaseRef.current == null) previewBaseRef.current = canonicalRateRef.current
      applyTransientRate(mediaRef.current, next, { durationMs: null })
    },
    [mediaRef],
  )

  const endPreview = useCallback(() => {
    const base = previewBaseRef.current
    if (base == null) return
    previewBaseRef.current = null
    applyRate(mediaRef.current, base)
  }, [mediaRef])

  const applyCanonicalRate = useCallback(
    (rate: number) => {
      if (!Number.isFinite(rate)) return
      const next = clampRate(rate)
      previewBaseRef.current = null
      clearTransientRate(mediaRef.current)
      canonicalRateRef.current = next
      applyRate(mediaRef.current, next)
      setState(previous => updateIfChanged(previous, { rate: next }))
    },
    [mediaRef],
  )

  /** Update the player/room rate without overwriting stored user preferences. */
  const syncRate = useCallback(
    (rate: number) => {
      applyCanonicalRate(rate)
    },
    [applyCanonicalRate],
  )

  const setRate = useCallback(
    (rate: number) => {
      if (!Number.isFinite(rate)) return
      const next = clampRate(rate)
      applyCanonicalRate(next)
      writePlaybackDefaults({ rate: next })
      if (
        preferenceKey &&
        (lastPersistedRateRef.current == null ||
          Math.abs(lastPersistedRateRef.current - next) > 0.0001)
      ) {
        lastPersistedRateRef.current = next
        writePlaybackPreferences(preferenceKey, { rate: next })
      }
    },
    [applyCanonicalRate, preferenceKey],
  )

  // Restore the canonical speed if the player unmounts mid-hold preview.
  useEffect(
    () => () => {
      const base = previewBaseRef.current
      if (base == null) return
      previewBaseRef.current = null
      applyRate(mediaRef.current, base)
    },
    [mediaRef],
  )

  const toggleFullscreen = useCallback((container: HTMLElement | null) => {
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else if (container) {
      void container.requestFullscreen()
    }
  }, [])

  const retry = useCallback(() => {
    const media = mediaRef.current
    if (!media) return
    const resumeAt = clock.getSnapshot().currentTime
    startedAt.current = performance.now()
    firstFrameRecorded.current = false
    setState(previous =>
      updateIfChanged(previous, { error: false, errorDetails: null, waiting: true }),
    )
    const resume = () => {
      applyRate(media, canonicalRateRef.current)
      if (resumeAt > 1) {
        try {
          const mediaTarget = Math.max(0, resumeAt - offsetRef.current)
          media.currentTime = mediaTarget
          clock.setTime(mediaTarget + offsetRef.current)
        } catch {
          // Metadata may still be unavailable; start from the beginning.
        }
      }
      const playing = media.play?.()
      if (playing && typeof playing.catch === 'function') {
        void playing.catch(() => {
          // The autoplay policy may require a direct click; the controls stay visible.
        })
      }
    }
    media.addEventListener('loadedmetadata', resume, { once: true })
    try {
      applyRate(media, canonicalRateRef.current)
    } catch {
      // Ignore detached element state; the loadedmetadata handler re-applies.
    }
    media.load()
    try {
      applyRate(media, canonicalRateRef.current)
    } catch {
      // Ignore detached element state; the loadedmetadata handler re-applies.
    }
  }, [clock, mediaRef])

  const togglePiP = useCallback(async () => {
    const media = mediaRef.current
    if (!media) return
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture()
      } else if (document.pictureInPictureEnabled) {
        await (media as HTMLVideoElement).requestPictureInPicture()
      }
    } catch {
      // PiP can be rejected when metadata is not ready.
    }
  }, [mediaRef])

  return useMemo(
    () => ({
      state,
      diagnostics,
      clock,
      play,
      pause,
      toggle,
      seek,
      skip,
      setVolume,
      toggleMute,
      setRate,
      syncRate,
      previewRate,
      endPreview,
      toggleFullscreen,
      togglePiP,
      retry,
      saveProgress,
    }),
    [
      clock,
      diagnostics,
      endPreview,
      pause,
      play,
      previewRate,
      retry,
      saveProgress,
      seek,
      setRate,
      setVolume,
      skip,
      state,
      syncRate,
      toggle,
      toggleFullscreen,
      toggleMute,
      togglePiP,
    ],
  )
}
