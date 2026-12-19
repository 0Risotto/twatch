import { useCallback, useEffect, useRef, useState } from 'react'

import type Hls from 'hls.js'
import type { RefObject } from 'react'

import { readHlsPreferences, writeHlsPreferences } from './playerPreferences'

export interface HlsAudioTrack {
  id: number
  name: string
  lang: string
  default: boolean
  channels?: string
}

export interface HlsQualityLevel {
  id: number
  label: string
  height: number | null
  bitrate: number
}

export interface HlsAudioController {
  tracks: HlsAudioTrack[]
  selected: number | null
  select: (id: number) => void
  qualities?: HlsQualityLevel[]
  selectedQuality?: number | null
  selectQuality?: (id: number | null) => void
}

interface HlsPlaybackOptions {
  onAudioController?: (controller: HlsAudioController | null) => void
  preferenceKey?: string
}

/**
 * Attach an HLS source to a media element when the browser cannot play it
 * natively.  Non-HLS sources are left to the element's `src` attribute.
 */
export function useHlsPlayback(
  source: string | null,
  mediaRef: RefObject<HTMLMediaElement | null>,
  options: HlsPlaybackOptions = {},
) {
  const [hlsError, setHlsError] = useState(false)
  const [hlsErrorDetails, setHlsErrorDetails] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const isHls = Boolean(source && /\.m3u8(?:[?#]|$)/i.test(source))
  const hlsRef = useRef<Hls | null>(null)
  const audioCallbackRef = useRef(options.onAudioController)
  audioCallbackRef.current = options.onAudioController
  const preferenceKeyRef = useRef(options.preferenceKey)
  preferenceKeyRef.current = options.preferenceKey

  const selectAudio = useCallback((id: number) => {
    const hls = hlsRef.current
    if (!hls) return
    hls.audioTrack = id
    const track = (hls.audioTracks ?? []).find(item => item.id === id)
    writeHlsPreferences(preferenceKeyRef.current, {
      audioName: track?.name,
      audioLang: track?.lang,
    })
  }, [])

  const selectQuality = useCallback((id: number | null) => {
    const hls = hlsRef.current
    if (!hls) return
    hls.currentLevel = id === null ? -1 : id
    const level = id === null ? null : hls.levels?.[id]
    writeHlsPreferences(preferenceKeyRef.current, { qualityHeight: level?.height ?? null })
  }, [])

  const publishAudio = useCallback(() => {
    const hls = hlsRef.current
    if (!hls) {
      audioCallbackRef.current?.(null)
      return
    }
    const tracks = (hls.audioTracks ?? []).map(track => ({
      id: track.id,
      name: track.name || track.lang || `Audio ${track.id + 1}`,
      lang: track.lang ?? '',
      default: Boolean(track.default),
      channels: track.channels,
    }))
    const qualities: HlsQualityLevel[] = (hls.levels ?? []).map((level, index) => {
      const height = typeof level.height === 'number' && level.height > 0 ? level.height : null
      const bitrate = typeof level.bitrate === 'number' ? level.bitrate : 0
      const label = height
        ? `${height}p`
        : bitrate > 0
          ? `${Math.round(bitrate / 1_000)} kbps`
          : `Quality ${index + 1}`
      return { id: index, label, height, bitrate }
    })
    if (tracks.length < 2 && qualities.length < 2) {
      audioCallbackRef.current?.(null)
      return
    }
    const selected = hls.audioTrack >= 0 ? hls.audioTrack : null
    const selectedQuality = hls.currentLevel >= 0 ? hls.currentLevel : null
    audioCallbackRef.current?.({
      tracks,
      selected,
      select: selectAudio,
      qualities,
      selectedQuality,
      selectQuality,
    })
  }, [selectAudio, selectQuality])

  useEffect(() => {
    setHlsError(false)
    setHlsErrorDetails(null)
    if (!isHls || !source) return
    const media = mediaRef.current
    if (!media) return

    let cancelled = false
    let cleanup: (() => void) | null = null
    const fail = (details: string) => {
      setHlsErrorDetails(details)
      setHlsError(true)
    }

    const setup = async () => {
      const { default: HlsRuntime } = await import('hls.js')
      if (cancelled) return

      if (!HlsRuntime.isSupported()) {
        if (media.canPlayType('application/vnd.apple.mpegurl')) {
          audioCallbackRef.current?.(null)
          media.src = source
          cleanup = () => {
            media.removeAttribute('src')
            media.load()
          }
          return
        }
        fail('HLS playback failed')
        return
      }

      const hls = new HlsRuntime({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 30,
        maxBufferSize: 45 * 1024 * 1024,
        maxMaxBufferLength: 120,
        capLevelToPlayerSize: true,
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 90_000,
            maxLoadTimeMs: 120_000,
            timeoutRetry: {
              maxNumRetry: 2,
              retryDelayMs: 500,
              maxRetryDelayMs: 4_000,
              backoff: 'linear',
            },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1_000,
              maxRetryDelayMs: 8_000,
              backoff: 'linear',
            },
          },
        },
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 60_000,
            maxLoadTimeMs: 90_000,
            timeoutRetry: {
              maxNumRetry: 2,
              retryDelayMs: 500,
              maxRetryDelayMs: 4_000,
              backoff: 'linear',
            },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1_000,
              maxRetryDelayMs: 8_000,
              backoff: 'linear',
            },
          },
        },
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 60_000,
            maxLoadTimeMs: 180_000,
            timeoutRetry: {
              maxNumRetry: 4,
              retryDelayMs: 500,
              maxRetryDelayMs: 4_000,
              backoff: 'linear',
            },
            errorRetry: {
              maxNumRetry: 6,
              retryDelayMs: 1_000,
              maxRetryDelayMs: 8_000,
              backoff: 'linear',
            },
          },
        },
      })
      hlsRef.current = hls
      hls.loadSource(source)
      hls.attachMedia(media)
      let lastMediaRecovery = 0
      const onError = (
        _event: string,
        data: {
          fatal?: boolean
          type?: string
          details?: string
          reason?: string
          url?: string
          response?: { code?: number }
        },
      ) => {
        if (!data.fatal) return
        if (data.type === HlsRuntime.ErrorTypes.MEDIA_ERROR) {
          const now = Date.now()
          if (now - lastMediaRecovery > 5_000) {
            lastMediaRecovery = now
            hls.recoverMediaError()
            return
          }
        }
        const details = [
          data.type,
          data.details,
          data.reason,
          data.response?.code ? `HTTP ${data.response.code}` : null,
          data.url,
        ]
          .filter(Boolean)
          .join(' · ')
        fail(details || 'HLS playback failed')
      }
      let appliedAudioPreference = false
      let appliedQualityPreference = false
      const applyPreferences = () => {
        const saved = readHlsPreferences(preferenceKeyRef.current)
        if (!saved) return
        if (
          !appliedAudioPreference &&
          (saved.audioName !== undefined || saved.audioLang !== undefined)
        ) {
          const tracks = hls.audioTracks ?? []
          const match =
            tracks.find(track => saved.audioName && track.name === saved.audioName) ??
            tracks.find(track => saved.audioLang && track.lang === saved.audioLang)
          if (match) {
            appliedAudioPreference = true
            hls.audioTrack = match.id
          } else if (tracks.length > 0) {
            appliedAudioPreference = true
          }
        }
        if (
          !appliedQualityPreference &&
          Object.prototype.hasOwnProperty.call(saved, 'qualityHeight')
        ) {
          if (saved.qualityHeight === null) {
            hls.currentLevel = -1
            appliedQualityPreference = true
          } else {
            const levels = hls.levels ?? []
            const index = levels.findIndex(level => level.height === saved.qualityHeight)
            if (index >= 0) {
              appliedQualityPreference = true
              hls.currentLevel = index
            } else if (levels.length > 0) {
              appliedQualityPreference = true
            }
          }
        }
      }
      const onAudio = () => {
        applyPreferences()
        publishAudio()
      }
      hls.on(HlsRuntime.Events.ERROR, onError)
      hls.on(HlsRuntime.Events.MANIFEST_PARSED, onAudio)
      hls.on(HlsRuntime.Events.AUDIO_TRACKS_UPDATED, onAudio)
      hls.on(HlsRuntime.Events.AUDIO_TRACK_SWITCHED, onAudio)
      hls.on(HlsRuntime.Events.LEVEL_SWITCHED, onAudio)
      cleanup = () => {
        hls.off(HlsRuntime.Events.ERROR, onError)
        hls.off(HlsRuntime.Events.MANIFEST_PARSED, onAudio)
        hls.off(HlsRuntime.Events.AUDIO_TRACKS_UPDATED, onAudio)
        hls.off(HlsRuntime.Events.AUDIO_TRACK_SWITCHED, onAudio)
        hls.off(HlsRuntime.Events.LEVEL_SWITCHED, onAudio)
        hlsRef.current = null
        audioCallbackRef.current?.(null)
        hls.destroy()
        media.removeAttribute('src')
        media.load()
      }
    }

    void setup().catch(error => {
      if (cancelled) return
      fail(error instanceof Error ? error.message : 'HLS playback failed')
    })

    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [attempt, isHls, mediaRef, publishAudio, source])

  const retry = useCallback(() => setAttempt(value => value + 1), [])

  return { attempt, hlsError, hlsErrorDetails, isHls, retry }
}
