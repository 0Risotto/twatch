import { useCallback, useEffect, useRef, useState } from 'react'

import type { RefObject } from 'react'

import { api } from '@/lib/api'
import { formatTime } from '@/lib/format'
import { readPlaybackPreferences, writePlaybackPreferences } from '@/lib/playerPreferences'

import { useAppStore } from '@/store/app'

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

interface PlayerOptions {
  artworkUrl?: string | null
  duration?: number | null
  onEnded?: () => void
  onNext?: () => void
  onPrev?: () => void
}

function readBuffered(media: HTMLMediaElement) {
  const ranges = []
  for (let index = 0; index < media.buffered.length; index += 1) {
    ranges.push({ start: media.buffered.start(index), end: media.buffered.end(index) })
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
  const { artworkUrl, duration: advertisedDuration, onEnded, onNext, onPrev } = options
  const addToast = useAppStore(state => state.addToast)
  const [state, setState] = useState<MediaPlayerState>(initialState)
  const [diagnostics, setDiagnostics] = useState<PlaybackDiagnostics>(initialDiagnostics)
  const [clock] = useState(() => new PlayerClock())
  const lastSaved = useRef(0)
  const lastTrack = useRef<string | null>(null)
  const resumeApplied = useRef(false)
  const startedAt = useRef(0)
  const hasPlayed = useRef(false)
  const firstFrameRecorded = useRef(false)
  const seekStartedAt = useRef<number | null>(null)
  const onEndedRef = useRef(onEnded)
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
  const preferenceKey = trackPreferenceKey(track)

  const saveProgress = useCallback(
    (force = false) => {
      const media = mediaRef.current
      if (!media || !url || !label) return
      const { currentTime } = media
      const duration = Math.max(
        Number.isFinite(media.duration) ? media.duration : 0,
        advertisedDuration ?? 0,
      )
      if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(currentTime)) return
      if (currentTime <= 0) return
      const now = Date.now()
      if (!force && now - lastSaved.current < 5_000) return
      lastSaved.current = now
      void api.saveProgress(url, label, currentTime, duration).catch(() => {
        // Progress is best-effort; a later tick will retry.
      })
    },
    [advertisedDuration, label, mediaRef, url],
  )

  useEffect(() => {
    const media = mediaRef.current
    if (!media) return

    const totalDuration = () =>
      Math.max(Number.isFinite(media.duration) ? media.duration : 0, advertisedDuration ?? 0)

    const sync = () => {
      clock.setTime(media.currentTime)
      clock.setBuffered(readBuffered(media))
      setState(previous =>
        updateIfChanged(previous, {
          paused: media.paused,
          duration: totalDuration() || previous.duration,
          volume: media.volume,
          muted: media.muted,
          rate: media.playbackRate,
          waiting: media.readyState >= 3 ? false : previous.waiting,
        }),
      )
    }

    const onPlay = () => {
      sync()
      setState(previous => updateIfChanged(previous, { waiting: false, paused: false }))
    }
    const onPause = () => {
      sync()
      saveProgress(true)
    }
    const onTimeUpdate = () => {
      clock.setTime(media.currentTime)
      if ('mediaSession' in navigator && Number.isFinite(media.duration) && media.duration > 0) {
        try {
          const total = Math.max(media.duration, advertisedDuration ?? 0)
          navigator.mediaSession.setPositionState({
            duration: total,
            position: Math.min(media.currentTime, total),
            playbackRate: media.playbackRate,
          })
        } catch {
          // Some browsers reject position state without full metadata.
        }
      }
    }
    const onProgress = () => clock.setBuffered(readBuffered(media))
    const onWaiting = () => {
      setState(previous => updateIfChanged(previous, { waiting: true }))
      if (hasPlayed.current && !media.ended) {
        setDiagnostics(previous => ({ ...previous, rebufferCount: previous.rebufferCount + 1 }))
      }
    }
    const onPlaying = () => {
      setState(previous => updateIfChanged(previous, { waiting: false, paused: false }))
      hasPlayed.current = true
      if (!firstFrameRecorded.current) {
        firstFrameRecorded.current = true
        const latency = Math.max(0, performance.now() - startedAt.current)
        setDiagnostics(previous => ({ ...previous, timeToFirstFrameMs: Math.round(latency) }))
      }
    }
    const onSeeked = () => {
      const started = seekStartedAt.current
      if (started == null) return
      seekStartedAt.current = null
      const latency = Math.max(0, performance.now() - started)
      setDiagnostics(previous => ({ ...previous, lastSeekLatencyMs: Math.round(latency) }))
    }
    const applyResume = () => {
      if (resumeApplied.current) return
      if (!resumePosition || resumePosition <= 5) return
      if (!Number.isFinite(media.duration) || media.duration <= 0) return
      resumeApplied.current = true
      if (resumePosition >= media.duration - 5) return
      if (Math.abs(media.currentTime - resumePosition) < 2) return
      media.currentTime = resumePosition
      clock.setTime(resumePosition)
      setState(previous => updateIfChanged(previous, { resumed: true }))
      addToast('info', `Resuming at ${formatTime(resumePosition)}`)
    }
    const onCanPlay = () => {
      applyResume()
      sync()
      setState(previous =>
        updateIfChanged(previous, { waiting: false, error: false, errorDetails: null }),
      )
    }
    const onVolume = () => {
      setState(previous => updateIfChanged(previous, { volume: media.volume, muted: media.muted }))
      writePlaybackPreferences(preferenceKey, { volume: media.volume, muted: media.muted })
    }
    const onRate = () => {
      setState(previous => updateIfChanged(previous, { rate: media.playbackRate }))
      writePlaybackPreferences(preferenceKey, { rate: media.playbackRate })
    }
    const onError = () => {
      const details = mediaErrorDetails(media)
      setState(previous =>
        updateIfChanged(previous, { error: true, errorDetails: details, waiting: false }),
      )
    }
    const onLoaded = () => {
      sync()
      applyResume()
    }
    const onEnded = () => {
      sync()
      saveProgress(true)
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
    media.addEventListener('durationchange', sync)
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

    sync()
    if (media.readyState >= 1) applyResume()

    return () => {
      saveProgress(true)
      media.removeEventListener('play', onPlay)
      media.removeEventListener('pause', onPause)
      media.removeEventListener('timeupdate', onTimeUpdate)
      media.removeEventListener('loadedmetadata', onLoaded)
      media.removeEventListener('loadeddata', onLoaded)
      media.removeEventListener('durationchange', sync)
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
    addToast,
    advertisedDuration,
    clock,
    mediaRef,
    preferenceKey,
    resumePosition,
    saveProgress,
    streamPath,
    track?.key,
  ])

  // Autoplay can start before the event listeners attach, and background tabs
  // can throttle media events. Keep the play/buffering overlays honest.
  useEffect(() => {
    const media = mediaRef.current
    if (!media) return
    const timer = window.setInterval(() => {
      if (media.readyState < 1) return
      const paused = media.paused
      const waiting = media.readyState >= 3 ? false : undefined
      setState(previous => {
        const nextPaused = previous.paused === paused ? previous.paused : paused
        const nextWaiting =
          waiting === undefined || previous.waiting === waiting ? previous.waiting : waiting
        if (nextPaused === previous.paused && nextWaiting === previous.waiting) return previous
        return { ...previous, paused: nextPaused, waiting: nextWaiting }
      })
    }, 500)
    return () => window.clearInterval(timer)
  }, [mediaRef, streamPath, track?.key])

  // Reset per-stream UI state when the stream changes.
  useEffect(() => {
    const key = `${track?.key ?? ''}:${streamPath ?? ''}`
    if (lastTrack.current === key) return
    lastTrack.current = key
    lastSaved.current = 0
    resumeApplied.current = false
    startedAt.current = performance.now()
    hasPlayed.current = false
    firstFrameRecorded.current = false
    seekStartedAt.current = null
    setDiagnostics(initialDiagnostics)
    clock.reset()
    const saved = readPlaybackPreferences(preferenceKey)
    const media = mediaRef.current
    if (media) {
      if (typeof saved.volume === 'number') media.volume = Math.max(0, Math.min(1, saved.volume))
      if (typeof saved.muted === 'boolean') media.muted = saved.muted
      if (typeof saved.rate === 'number') {
        media.playbackRate = Math.max(0.25, Math.min(4, saved.rate))
      }
    }
    setState({
      ...initialState,
      paused: media?.paused ?? true,
      duration: advertisedDuration ?? 0,
      volume: typeof saved.volume === 'number' ? saved.volume : state.volume,
      muted: typeof saved.muted === 'boolean' ? saved.muted : state.muted,
      rate: typeof saved.rate === 'number' ? saved.rate : 1,
    })
    // Intentionally do not depend on volume; this must only run per stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advertisedDuration, clock, mediaRef, preferenceKey, streamPath, track?.key])

  useEffect(() => {
    if (!advertisedDuration || advertisedDuration <= 0) return
    setState(previous => ({
      ...previous,
      duration: Math.max(previous.duration, advertisedDuration),
    }))
  }, [advertisedDuration])

  // Persist every five seconds while playing.
  useEffect(() => {
    if (state.paused) return
    const timer = window.setInterval(() => saveProgress(), 5_000)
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
    navigator.mediaSession.metadata = new MediaMetadata({
      title: label,
      artist: torrentName,
      album: 'twatch',
      artwork: artworkUrl ? [{ src: artworkUrl, sizes: '512x512' }] : [],
    })
    const seekTo = (time: number) => {
      if (!media) return
      media.currentTime = Math.max(0, time)
      clock.setTime(media.currentTime)
    }
    const skip = (delta: number) => {
      if (media) seekTo(media.currentTime + delta)
    }
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      ['play', () => void media?.play()],
      ['pause', () => media?.pause()],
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
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null)
        } catch {
          // Ignore unsupported actions.
        }
      }
    }
  }, [artworkUrl, clock, label, mediaRef, onNext, onPrev, torrentName])

  const play = useCallback(() => {
    void mediaRef.current?.play().catch(error => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        setState(previous => updateIfChanged(previous, { paused: true, waiting: false }))
        return
      }
      const details = error instanceof Error ? error.message : String(error)
      setState(previous =>
        updateIfChanged(previous, { error: true, errorDetails: details, waiting: false }),
      )
    })
  }, [mediaRef])

  const pause = useCallback(() => mediaRef.current?.pause(), [mediaRef])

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
      const duration = Math.max(
        Number.isFinite(media.duration) ? media.duration : 0,
        advertisedDuration ?? 0,
      )
      seekStartedAt.current = performance.now()
      media.currentTime = Math.max(0, duration ? Math.min(time, duration) : time)
      clock.setTime(media.currentTime)
    },
    [advertisedDuration, clock, mediaRef],
  )

  const skip = useCallback(
    (delta: number) => {
      const media = mediaRef.current
      if (!media) return
      seek(media.currentTime + delta)
    },
    [mediaRef, seek],
  )

  const setVolume = useCallback(
    (volume: number) => {
      const media = mediaRef.current
      if (!media) return
      const next = Math.max(0, Math.min(1, volume))
      media.volume = next
      media.muted = next === 0
    },
    [mediaRef],
  )

  const toggleMute = useCallback(() => {
    const media = mediaRef.current
    if (media) media.muted = !media.muted
  }, [mediaRef])

  const setRate = useCallback(
    (rate: number) => {
      const media = mediaRef.current
      if (!media) return
      media.playbackRate = Math.max(0.25, Math.min(4, rate))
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
      if (resumeAt > 1) {
        try {
          media.currentTime = resumeAt
          clock.setTime(resumeAt)
        } catch {
          // Metadata may still be unavailable; start from the beginning.
        }
      }
      void media.play().catch(() => {
        // The autoplay policy may require a direct click; the controls stay visible.
      })
    }
    media.addEventListener('loadedmetadata', resume, { once: true })
    media.load()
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

  return {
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
    toggleFullscreen,
    togglePiP,
    retry,
    saveProgress,
  }
}
