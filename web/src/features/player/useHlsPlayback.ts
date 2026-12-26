import { useCallback, useEffect, useRef, useState } from 'react'

import type Hls from 'hls.js'
import type { RefObject } from 'react'

import { errorMessage } from '@/lib/errors'

import {
  readHlsDefaults,
  readHlsPreferences,
  writeHlsDefaults,
  writeHlsPreferences,
} from './playerPreferences'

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

const LANGUAGE_ALIASES: Record<string, string> = {
  eng: 'en',
  spa: 'es',
  fre: 'fr',
  fra: 'fr',
  ger: 'de',
  deu: 'de',
  ita: 'it',
  por: 'pt',
  jpn: 'ja',
  kor: 'ko',
  chi: 'zh',
  zho: 'zh',
  rus: 'ru',
  ara: 'ar',
  hin: 'hi',
  tur: 'tr',
  pol: 'pl',
  dut: 'nl',
  nld: 'nl',
  swe: 'sv',
  nor: 'no',
  dan: 'da',
  fin: 'fi',
  cze: 'cs',
  ces: 'cs',
  hun: 'hu',
  rum: 'ro',
  ron: 'ro',
  gre: 'el',
  ell: 'el',
  heb: 'he',
  tha: 'th',
  vie: 'vi',
  ind: 'id',
  ukr: 'uk',
}

function normalizedLanguage(value: string | undefined): string {
  const code = String(value ?? '')
    .trim()
    .toLowerCase()
  return LANGUAGE_ALIASES[code] ?? code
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
  const preferenceKey = options.preferenceKey
  const applyPreferencesRef = useRef<(() => void) | null>(null)
  const publishSignatureRef = useRef('')

  const selectAudio = useCallback((id: number) => {
    const hls = hlsRef.current
    if (!hls) return
    const tracks = hls.audioTracks ?? []
    const index = tracks.findIndex(item => item.id === id)
    const track = index >= 0 ? tracks[index] : undefined
    if (!track) return
    hls.audioTrack = id
    publishSignatureRef.current = ''
    const audioName = track.name || track.lang || `Audio ${index + 1}`
    const audioLang = track.lang ?? ''
    writeHlsPreferences(preferenceKeyRef.current, { audioName, audioLang })
    writeHlsDefaults({ audioName, audioLang })
  }, [])

  const selectQuality = useCallback((id: number | null) => {
    const hls = hlsRef.current
    if (!hls) return
    if (id !== null && !hls.levels?.[id]) return
    hls.currentLevel = id === null ? -1 : id
    publishSignatureRef.current = ''
    const level = id === null ? null : hls.levels?.[id]
    const patch = {
      qualityHeight: level?.height ?? null,
      qualityBitrate: level?.bitrate ?? null,
    }
    writeHlsPreferences(preferenceKeyRef.current, patch)
    writeHlsDefaults(patch)
  }, [])

  const publishAudio = useCallback(() => {
    const hls = hlsRef.current
    if (!hls) {
      publishSignatureRef.current = ''
      audioCallbackRef.current?.(null)
      return
    }
    const tracks = (hls.audioTracks ?? []).map((track, index) => ({
      id: track.id,
      name: track.name || track.lang || `Audio ${index + 1}`,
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
      if (publishSignatureRef.current !== 'null') {
        publishSignatureRef.current = 'null'
        audioCallbackRef.current?.(null)
      }
      return
    }
    const selected = hls.audioTrack >= 0 ? hls.audioTrack : null
    const manual = typeof hls.manualLevel === 'number' ? hls.manualLevel : hls.currentLevel
    const selectedQuality = manual >= 0 ? manual : null
    const signature = JSON.stringify({
      tracks,
      selected,
      qualities,
      selectedQuality,
    })
    if (signature === publishSignatureRef.current) return
    publishSignatureRef.current = signature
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
    if (!isHls || !source) {
      publishSignatureRef.current = ''
      return
    }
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
        startFragPrefetch: true,
        // The local transcode exposes a single variant; bandwidth probing only
        // adds a startup round trip.
        testBandwidth: false,
        // Each transcode session starts at playlist time 0 (seek offsets are
        // handled by the server's `start=` parameter), so never use hls.js's
        // live-edge start heuristic.
        startPosition: 0,
        backBufferLength: 30,
        maxBufferLength: 30,
        maxBufferSize: 60 * 1000 * 1000,
        maxMaxBufferLength: 60,
        capLevelToPlayerSize: true,
        // EVENT playlists remain "live" to hls.js until ENDLIST and local
        // ffmpeg can run far ahead of playback. Keep hls.js's default infinite
        // liveMaxLatencyDurationCount and make the live sync target clamp to
        // playlist start; a finite max latency makes synchronizeToLiveEdge
        // jump forward over content once the transcoder gets that far ahead.
        liveSyncDurationCount: 1_000_000_000,
        manifestLoadPolicy: {
          default: {
            // Must outlast the server's 45 s transcode startup timeout.
            maxTimeToFirstByteMs: 55_000,
            maxLoadTimeMs: 60_000,
            timeoutRetry: {
              maxNumRetry: 2,
              retryDelayMs: 200,
              maxRetryDelayMs: 1_000,
              backoff: 'linear',
            },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 300,
              maxRetryDelayMs: 2_000,
              backoff: 'linear',
            },
          },
        },
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 15_000,
            maxLoadTimeMs: 25_000,
            timeoutRetry: {
              maxNumRetry: 2,
              retryDelayMs: 200,
              maxRetryDelayMs: 1_000,
              backoff: 'linear',
            },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 300,
              maxRetryDelayMs: 2_000,
              backoff: 'linear',
            },
          },
        },
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 20_000,
            maxLoadTimeMs: 40_000,
            timeoutRetry: {
              maxNumRetry: 3,
              retryDelayMs: 200,
              maxRetryDelayMs: 1_000,
              backoff: 'linear',
            },
            errorRetry: {
              maxNumRetry: 4,
              retryDelayMs: 300,
              maxRetryDelayMs: 2_000,
              backoff: 'linear',
            },
          },
        },
      })
      hlsRef.current = hls
      publishSignatureRef.current = ''
      let destroyed = false
      let cleanupHandlers: (() => void) | null = null
      const teardown = () => {
        if (destroyed) return
        destroyed = true
        cleanupHandlers?.()
        if (hlsRef.current === hls) hlsRef.current = null
        publishSignatureRef.current = ''
        audioCallbackRef.current?.(null)
        try {
          hls.destroy()
        } catch {
          // Ignore teardown failures after a fatal error.
        }
      }
      cleanup = teardown
      try {
        hls.attachMedia(media)
        hls.loadSource(source)
      } catch (error) {
        teardown()
        throw error
      }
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
        teardown()
      }
      let appliedAudioPreference = false
      let appliedQualityPreference = false
      let appliedPreferenceKey = preferenceKeyRef.current
      const applyPreferences = () => {
        const currentKey = preferenceKeyRef.current
        if (currentKey !== appliedPreferenceKey) {
          appliedPreferenceKey = currentKey
          appliedAudioPreference = false
          appliedQualityPreference = false
        }
        const saved = readHlsPreferences(currentKey) ?? {}
        const defaults = readHlsDefaults()
        const savedHasAudio = saved.audioName !== undefined || saved.audioLang !== undefined
        const audioName = savedHasAudio ? saved.audioName : defaults.audioName
        const audioLang = savedHasAudio ? saved.audioLang : defaults.audioLang
        if (!appliedAudioPreference && (audioName !== undefined || audioLang !== undefined)) {
          const tracks = hls.audioTracks ?? []
          const wantedLang = normalizedLanguage(audioLang)
          const match =
            tracks.find(track => audioName && track.name === audioName) ??
            tracks.find(
              track =>
                wantedLang &&
                normalizedLanguage(track.lang) !== '' &&
                normalizedLanguage(track.lang) === wantedLang,
            )
          if (match) {
            appliedAudioPreference = true
            hls.audioTrack = match.id
          }
        }
        const savedHasQuality = Object.prototype.hasOwnProperty.call(saved, 'qualityHeight')
        const qualityHeight = savedHasQuality ? saved.qualityHeight : defaults.qualityHeight
        const qualityBitrate = savedHasQuality ? saved.qualityBitrate : defaults.qualityBitrate
        if (
          !appliedQualityPreference &&
          (qualityHeight !== undefined || qualityBitrate !== undefined)
        ) {
          const levels = hls.levels ?? []
          const auto =
            qualityHeight === null && (qualityBitrate === null || qualityBitrate === undefined)
          if (auto) {
            hls.currentLevel = -1
            appliedQualityPreference = true
          } else {
            let index = -1
            if (qualityBitrate != null) {
              index = levels.findIndex(
                level =>
                  (level.height ?? null) === (qualityHeight ?? null) &&
                  level.bitrate === qualityBitrate,
              )
            }
            if (index < 0 && qualityHeight != null) {
              index = levels.findIndex(level => level.height === qualityHeight)
            }
            if (index >= 0) {
              appliedQualityPreference = true
              hls.currentLevel = index
            }
          }
        }
      }
      applyPreferencesRef.current = applyPreferences
      const onAudio = () => {
        applyPreferences()
        publishAudio()
      }
      hls.on(HlsRuntime.Events.ERROR, onError)
      hls.on(HlsRuntime.Events.MANIFEST_PARSED, onAudio)
      hls.on(HlsRuntime.Events.AUDIO_TRACKS_UPDATED, onAudio)
      hls.on(HlsRuntime.Events.AUDIO_TRACK_SWITCHED, onAudio)
      hls.on(HlsRuntime.Events.LEVEL_SWITCHED, onAudio)
      cleanupHandlers = () => {
        hls.off(HlsRuntime.Events.ERROR, onError)
        hls.off(HlsRuntime.Events.MANIFEST_PARSED, onAudio)
        hls.off(HlsRuntime.Events.AUDIO_TRACKS_UPDATED, onAudio)
        hls.off(HlsRuntime.Events.AUDIO_TRACK_SWITCHED, onAudio)
        hls.off(HlsRuntime.Events.LEVEL_SWITCHED, onAudio)
        if (applyPreferencesRef.current === applyPreferences) {
          applyPreferencesRef.current = null
        }
      }
    }

    void setup().catch(error => {
      if (cancelled) return
      fail(errorMessage(error, 'HLS playback failed'))
    })

    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [attempt, isHls, mediaRef, publishAudio, source])

  // A track key can resolve after the HLS source started (catalog metadata
  // arrives later); re-apply saved audio/quality preferences without
  // rebuilding the Hls instance.
  useEffect(() => {
    applyPreferencesRef.current?.()
  }, [preferenceKey])

  const retry = useCallback(() => setAttempt(value => value + 1), [])

  return { attempt, hlsError, hlsErrorDetails, isHls, retry }
}
