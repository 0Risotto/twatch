import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type JASSUBType from 'jassub'
import defaultFontUrl from 'jassub/dist/default.woff2?url'
import workerUrl from 'jassub/dist/jassub-worker.js?url'
import legacyWasmUrl from 'jassub/dist/jassub-worker.wasm.js?url'
import wasmUrl from 'jassub/dist/jassub-worker.wasm?url'
import modernWasmUrl from 'jassub/dist/jassub-worker-modern.wasm?url'
import type { RefObject } from 'react'

import type { SubtitleTrack } from '@/types/api'

import { api } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/config/storageKeys'

import {
  matchingSubtitles,
  rawSubtitleUrl,
  subtitleExtension,
  subtitleLabel,
  subtitleLanguage,
  subtitleToVtt,
  subtitleUrl,
} from '@/features/player/subtitles'

import type { PlaybackTrack } from './playbackTrack'
import { trackPreferenceKey } from './playbackTrack'

export type SubtitleSize = 'sm' | 'md' | 'lg'
export type SubtitleBackground = 'soft' | 'solid' | 'none'

// Subtitle text is scaled from the rendered stage height so captions stay
// readable both in a window and in fullscreen instead of staying pinned to a
// small fixed pixel size.
const SUBTITLE_SIZE_RATIOS: Record<SubtitleSize, number> = {
  sm: 0.032,
  md: 0.044,
  lg: 0.058,
}
const SUBTITLE_FALLBACK_PX: Record<SubtitleSize, number> = { sm: 32, md: 44, lg: 58 }

export function subtitleFontPixels(size: SubtitleSize, stageHeight: number): number {
  if (!Number.isFinite(stageHeight) || stageHeight <= 0) return SUBTITLE_FALLBACK_PX[size]
  return Math.max(22, Math.round(stageHeight * SUBTITLE_SIZE_RATIOS[size]))
}

// libass rescales selective override values from PlayResY=288 and JASSUB
// applies a 0.3 font scale, so the effective rendered size is
// FontSize * frameHeight / 960. Match the native caption ratios
// (3.2% / 4.4% / 5.8%) so switching between native and ASS tracks keeps the
// same apparent S/M/L sizing.
const ASS_FONT_SIZES: Record<SubtitleSize, number> = { sm: 31, md: 42, lg: 56 }
// libass stores colours as 0xRRGGBBAA with alpha 00 = opaque, FF = transparent.
const ASS_TEXT_COLOUR = 0xffffff00
const ASS_BOX_COLOURS: Record<SubtitleBackground, number> = {
  soft: 0x00000061,
  solid: 0x00000014,
  none: 0x00000000,
}

interface JassubClock {
  timeOffset: number
  setCurrentTime: (isPaused?: boolean, currentTime?: number, rate?: number) => void
  _onDemandRender?: boolean
}

function syncAssClock(instance: JASSUBType, video: HTMLVideoElement, timingOffset: number): void {
  const internal = instance as unknown as JassubClock
  internal.timeOffset = timingOffset
  const onDemand =
    typeof internal._onDemandRender === 'boolean'
      ? internal._onDemandRender
      : 'requestVideoFrameCallback' in video
  try {
    // In on-demand mode the worker must stay paused; rendering is driven by
    // requestVideoFrameCallback demand messages. Passing isPaused=false starts
    // a free-running extrapolated render loop that drifts from the video clock,
    // especially after changing delay or the HLS offset while playing.
    instance.setCurrentTime(
      video.paused || onDemand,
      video.currentTime + timingOffset,
      video.playbackRate,
    )
  } catch {
    // The worker may still be initializing.
  }
}

export interface ExternalSubtitle {
  name: string
  content: string
}

export interface SubtitleSource extends SubtitleTrack {
  external?: boolean
  embedded?: boolean
  content?: string
  url?: string
  language?: string | null
  title?: string | null
  codec?: string | null
  default?: boolean
  forced?: boolean
  bitmap?: boolean
}

export interface NativeSubtitleTrack {
  key: string
  name: string
  url: string
  srclang: string
  label: string
}

const JASSUB_ASSET_VERSION = 'jassub-1'
const assetUrl = (url: string) => `${url}?v=${JASSUB_ASSET_VERSION}`

interface SubtitlePreference {
  name: string | null
  delay: number
  size: SubtitleSize
  background: SubtitleBackground
  outline: boolean
}

const STORAGE_KEY = STORAGE_KEYS.subtitlePreferences
const DEFAULTS_KEY = STORAGE_KEYS.subtitleDefaults
const SIZES: SubtitleSize[] = ['sm', 'md', 'lg']
const BACKGROUNDS: SubtitleBackground[] = ['soft', 'solid', 'none']

interface SubtitleDefaults {
  language?: string | null
  size: SubtitleSize
  background: SubtitleBackground
  outline: boolean
}

const BUILTIN_DEFAULTS: SubtitleDefaults = {
  size: 'md',
  background: 'soft',
  outline: true,
}

export function readSubtitleDefaults(): SubtitleDefaults {
  const defaults: SubtitleDefaults = { ...BUILTIN_DEFAULTS }
  try {
    const raw = window.localStorage.getItem(DEFAULTS_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults
    if (typeof parsed.size === 'string' && SIZES.includes(parsed.size as SubtitleSize)) {
      defaults.size = parsed.size as SubtitleSize
    }
    if (
      typeof parsed.background === 'string' &&
      BACKGROUNDS.includes(parsed.background as SubtitleBackground)
    ) {
      defaults.background = parsed.background as SubtitleBackground
    }
    if (typeof parsed.outline === 'boolean') defaults.outline = parsed.outline
    if (Object.prototype.hasOwnProperty.call(parsed, 'language')) {
      if (parsed.language === null) defaults.language = null
      else if (typeof parsed.language === 'string' && parsed.language.trim()) {
        defaults.language = parsed.language.trim()
      }
    }
  } catch {
    // Ignore malformed defaults.
  }
  return defaults
}

function writeSubtitleDefaults(patch: Partial<SubtitleDefaults>): void {
  try {
    const next: SubtitleDefaults = { ...readSubtitleDefaults() }
    if (patch.size !== undefined) next.size = patch.size
    if (patch.background !== undefined) next.background = patch.background
    if (patch.outline !== undefined) next.outline = patch.outline
    if (Object.prototype.hasOwnProperty.call(patch, 'language')) {
      if (patch.language === null) next.language = null
      else if (typeof patch.language === 'string' && patch.language.trim()) {
        next.language = patch.language.trim()
      } else {
        delete next.language
      }
    }
    window.localStorage.setItem(DEFAULTS_KEY, JSON.stringify(next))
  } catch {
    // Preference persistence is best-effort.
  }
}

function normalizePreference(value: Partial<SubtitlePreference>): SubtitlePreference {
  return {
    name: typeof value.name === 'string' ? value.name : null,
    delay: typeof value.delay === 'number' && Number.isFinite(value.delay) ? value.delay : 0,
    size: value.size && SIZES.includes(value.size) ? value.size : 'md',
    background:
      value.background && BACKGROUNDS.includes(value.background) ? value.background : 'soft',
    outline: typeof value.outline === 'boolean' ? value.outline : true,
  }
}

function readStore(): Record<string, SubtitlePreference> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Partial<SubtitlePreference>>
    if (!parsed || typeof parsed !== 'object') return {}
    return Object.fromEntries(
      Object.entries(parsed).map(([key, value]) => [key, normalizePreference(value)]),
    )
  } catch {
    return {}
  }
}

function writeStore(store: Record<string, SubtitlePreference>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Preference persistence is best-effort.
  }
}

function trackLanguageCode(track: SubtitleSource): string {
  return subtitleLanguage(track.language ?? track.name).code
}

function defaultTrack(
  fileName: string,
  tracks: SubtitleSource[],
  preferredLanguage?: string,
): string | null {
  const matching = matchingSubtitles(fileName, tracks)
  const candidates = matching.length ? matching : tracks
  const nonForced = candidates.filter(track => !track.forced && !/forced/i.test(track.name))
  if (preferredLanguage) {
    const preferred = nonForced.find(track => trackLanguageCode(track) === preferredLanguage)
    if (preferred) return preferred.name
  }
  const english = nonForced.filter(track => trackLanguageCode(track).startsWith('en'))
  const preferred =
    nonForced.find(track => track.default) ?? english[0] ?? nonForced[0] ?? candidates[0]
  return preferred?.name ?? null
}

/**
 * Manages subtitle track selection, delay, and styling.
 *
 * Delay is applied directly to the loaded VTT cues so it works with the
 * browser's native `<track>` renderer without a second subtitle engine.
 */
export function useSubtitleTracks(
  track: PlaybackTrack | null,
  mediaRef: RefObject<HTMLMediaElement | null>,
  containerRef: RefObject<HTMLElement | null>,
  subtitleCanvasRef: RefObject<HTMLCanvasElement | null>,
  externalSubtitle: ExternalSubtitle | null,
  offset = 0,
) {
  const preferenceKey = trackPreferenceKey(track)
  const torrentId = track?.torrentId ?? null
  const fileName = track?.media.filename ?? ''
  const streamPath = track?.streamPath ?? null
  const streamReady = Boolean(streamPath)
  const streamingDownload = Boolean(
    track?.source === 'download' &&
    track.download &&
    !(track.download.complete || track.download.state === 'completed') &&
    track.download.progress < 0.999,
  )
  const baseTracks = useMemo(() => {
    // Sidecar subtitles are served through the torrent handle. A completed
    // local copy without a torrent id can still expose embedded subtitles,
    // but its torrent sidecars are not available.
    if (track?.source === 'download' && track.torrentId === null) return []
    return track?.subtitles ?? []
  }, [track?.source, track?.subtitles, track?.torrentId])
  const [embeddedTracks, setEmbeddedTracks] = useState<SubtitleSource[]>([])
  const [embeddedLoading, setEmbeddedLoading] = useState(false)
  const embeddedSource = track?.source ?? null
  const embeddedId = track?.source === 'download' ? track.download?.id : track?.library?.id

  useEffect(() => {
    setEmbeddedTracks([])
    if (!embeddedSource || embeddedId === undefined || embeddedId === null) {
      setEmbeddedLoading(false)
      return
    }
    // The embedded-subtitle route needs a ready stream. Opening a torrent
    // creates the download before its stream path exists, so wait for it.
    // Only key on readiness, not the HLS `start` query changing on every seek:
    // resetting here would drop the selected track and re-probe the file.
    if (!streamReady) {
      setEmbeddedLoading(true)
      return
    }

    let cancelled = false
    let retryTimer = 0
    let readyTimer = 0
    let started = false
    let detachReady = () => undefined as void
    setEmbeddedLoading(true)

    const load = (attempt: number) => {
      api
        .embeddedSubtitles(embeddedSource, embeddedId)
        .then(items => {
          if (cancelled) return
          setEmbeddedTracks(items.map(item => ({ ...item, embedded: true, url: item.url })))
          setEmbeddedLoading(false)
        })
        .catch(() => {
          if (cancelled) return
          if (attempt >= 3) {
            setEmbeddedTracks([])
            setEmbeddedLoading(false)
            return
          }
          retryTimer = window.setTimeout(() => load(attempt + 1), 750 * 2 ** attempt)
        })
    }

    const start = () => {
      if (started || cancelled) return
      started = true
      detachReady()
      load(0)
    }

    if (streamingDownload) {
      // Launching ffprobe while the very first torrent pieces are still
      // arriving can hold the probe until the gateway timeout. Wait until the
      // player has buffered data before probing subtitles.
      const checkReady = () => {
        const media = mediaRef.current
        return Boolean(media && media.readyState >= 2)
      }
      if (checkReady()) {
        start()
      } else {
        const media = mediaRef.current
        const onReady = () => {
          if (checkReady()) start()
        }
        media?.addEventListener('loadeddata', onReady)
        media?.addEventListener('canplay', onReady)
        media?.addEventListener('playing', onReady)
        readyTimer = window.setInterval(onReady, 250)
        detachReady = () => {
          window.clearInterval(readyTimer)
          media?.removeEventListener('loadeddata', onReady)
          media?.removeEventListener('canplay', onReady)
          media?.removeEventListener('playing', onReady)
        }
      }
    } else {
      start()
    }

    return () => {
      cancelled = true
      window.clearTimeout(retryTimer)
      detachReady()
    }
  }, [embeddedId, embeddedSource, mediaRef, streamReady, streamingDownload])

  const tracks = useMemo<SubtitleSource[]>(() => {
    const merged: SubtitleSource[] = [...baseTracks, ...embeddedTracks]
    if (externalSubtitle) {
      merged.push({
        index: -1,
        name: externalSubtitle.name,
        external: true,
        content: externalSubtitle.content,
      })
    }
    return merged
  }, [baseTracks, embeddedTracks, externalSubtitle])
  const trackKey = `${baseTracks.map(track => `${track.index}:${track.name}`).join('|')}|embedded:${embeddedTracks
    .map(track => `${track.index}:${track.name}`)
    .join('|')}|ext:${externalSubtitle?.name ?? ''}:${externalSubtitle?.content.length ?? 0}`

  const [selected, setSelected] = useState<string | null>(null)
  const [delay, setDelay] = useState(0)
  const [size, setSize] = useState<SubtitleSize>('md')
  const [background, setBackground] = useState<SubtitleBackground>('soft')
  const [outline, setOutline] = useState(true)
  const [assFailed, setAssFailed] = useState(false)
  const baseTimes = useRef(new WeakMap<TextTrackCue, { start: number; end: number }>())
  const tracksRef = useRef(tracks)
  tracksRef.current = tracks
  const jassubRef = useRef<JASSUBType | null>(null)
  const timingOffsetRef = useRef(offset - delay)
  timingOffsetRef.current = offset - delay
  const restoredPreferenceRef = useRef<string | null>(null)
  const preferenceDirtyRef = useRef(false)

  const selectedTrack = tracks.find(track => track.name === selected) ?? null
  const selectedIndex = selectedTrack?.index ?? null
  const rawNameExtension = selectedTrack ? subtitleExtension(selectedTrack.name) : ''
  const selectedNameExtension = ['srt', 'vtt', 'ass', 'ssa'].includes(rawNameExtension)
    ? rawNameExtension
    : ''
  const selectedCodec = selectedTrack?.codec?.toLowerCase() ?? ''
  const selectedExtension =
    selectedNameExtension ||
    (selectedCodec === 'ass' || selectedCodec === 'ssa' ? selectedCodec : '')
  const selectedIsAss = selectedExtension === 'ass' || selectedExtension === 'ssa'
  const selectedExternalContent = selectedTrack?.external ? (selectedTrack.content ?? '') : ''
  const embeddedRawUrl =
    selectedTrack?.embedded && selectedTrack.url
      ? `${selectedTrack.url}${selectedTrack.url.includes('?') ? '&' : '?'}format=raw`
      : null
  const nativeFallback = selectedIsAss && assFailed
  const selectedBitmapStream = selectedTrack?.bitmap ? selectedTrack.index : null

  const nativeTracks = useMemo<NativeSubtitleTrack[]>(
    () =>
      tracks
        .filter(track => !track.bitmap)
        .map(track => {
          const language = subtitleLanguage(track.name)
          const label = subtitleLabel(track)
          return {
            key: `${track.external ? 'external' : track.embedded ? 'embedded' : 'torrent'}:${track.index}:${track.name}`,
            name: track.name,
            url:
              track.url ??
              (track.external
                ? `data:text/vtt;charset=utf-8,${encodeURIComponent(
                    subtitleToVtt(track.name, track.content ?? ''),
                  )}`
                : torrentId !== null
                  ? subtitleUrl(torrentId, track.index)
                  : ''),
            srclang: language.code,
            label: track.external ? `${label} (external)` : label,
          }
        }),
    [torrentId, tracks],
  )

  // Give a newly selected/loaded track a fresh chance to initialize JASSUB.
  useEffect(() => {
    setAssFailed(false)
  }, [selected, selectedExtension, selectedExternalContent, streamPath, torrentId])

  // Restore the last choice for this series or file once per key; later
  // asynchronous track discovery must not clobber in-session user changes.
  useEffect(() => {
    if (!preferenceKey) {
      setSelected(null)
      return
    }
    const defaults = readSubtitleDefaults()
    if (tracks.length === 0) {
      setDelay(0)
      setSize(defaults.size)
      setBackground(defaults.background)
      setOutline(defaults.outline)
      setSelected(null)
      return
    }
    if (restoredPreferenceRef.current === preferenceKey && preferenceDirtyRef.current) {
      return
    }
    if (restoredPreferenceRef.current !== preferenceKey) {
      restoredPreferenceRef.current = preferenceKey
      preferenceDirtyRef.current = false
    }
    const current = tracksRef.current
    const defaultLanguage =
      typeof defaults.language === 'string' ? defaults.language : undefined
    const saved = readStore()[preferenceKey]
    if (saved) {
      setDelay(saved.delay)
      setSize(saved.size)
      setBackground(saved.background)
      setOutline(saved.outline)
      if (saved.name === null) {
        setSelected(null)
        return
      }
      const savedTrack = current.find(track => track.name === saved.name) ?? null
      const savedForced = Boolean(savedTrack?.forced) || /forced/i.test(saved.name)
      if (savedForced) {
        // Older builds defaulted to the forced track. Migrate that saved
        // choice to a full track when one is available so dialogue is visible.
        const preferred = defaultTrack(fileName, current, defaultLanguage)
        setSelected(preferred)
        if (preferred) {
          const store = readStore()
          store[preferenceKey] = { ...saved, name: preferred }
          writeStore(store)
        }
        return
      }
      setSelected(savedTrack ? saved.name : defaultTrack(fileName, current, defaultLanguage))
      return
    }
    setDelay(0)
    setSize(defaults.size)
    setBackground(defaults.background)
    setOutline(defaults.outline)
    if (defaults.language === null) {
      setSelected(null)
      return
    }
    setSelected(defaultTrack(fileName, current, defaultLanguage))
  }, [fileName, preferenceKey, trackKey, tracks.length])

  // Loading an external file should select it immediately, after restore.
  useEffect(() => {
    if (externalSubtitle) setSelected(externalSubtitle.name)
  }, [externalSubtitle])

  const applyDelay = useCallback(() => {
    const media = mediaRef.current
    if (!media) return
    for (let index = 0; index < media.textTracks.length; index += 1) {
      const cues = media.textTracks[index].cues
      if (!cues) continue
      for (let cueIndex = 0; cueIndex < cues.length; cueIndex += 1) {
        const cue = cues[cueIndex]
        let base = baseTimes.current.get(cue)
        if (!base) {
          base = { start: cue.startTime, end: cue.endTime }
          baseTimes.current.set(cue, base)
        }
        const shiftedStart = base.start + delay - offset
        const shiftedEnd = base.end + delay - offset
        if (shiftedEnd <= 0) {
          cue.startTime = 0
          cue.endTime = 0
        } else {
          const start = Math.max(0, shiftedStart)
          cue.startTime = start
          cue.endTime = Math.max(start + 0.05, shiftedEnd)
        }
        const positionable = cue as VTTCue
        if (positionable.line === 'auto') {
          // Anchor the bottom of native cue boxes above the controls so
          // multi-line captions cannot run off the bottom of the video.
          positionable.snapToLines = false
          positionable.line = 86
          positionable.lineAlign = 'end'
        }
      }
    }
  }, [delay, mediaRef, offset])

  const syncNativeModes = useCallback(() => {
    const media = mediaRef.current
    if (!media) return
    const current = tracksRef.current.filter(track => !track.bitmap)
    for (let index = 0; index < media.textTracks.length; index += 1) {
      const track = current[index]
      const visible = track?.name === selected && (!selectedIsAss || nativeFallback)
      media.textTracks[index].mode = visible ? 'showing' : 'disabled'
    }
    applyDelay()
  }, [applyDelay, mediaRef, nativeFallback, selected, selectedIsAss])

  // Show the selected native track unless JASSUB owns ASS/SSA rendering.
  useEffect(() => {
    syncNativeModes()
    const timer = window.setTimeout(syncNativeModes, 250)
    return () => window.clearTimeout(timer)
  }, [syncNativeModes, streamPath, torrentId, trackKey])

  const applyAssStyleRef = useRef<(instance: JASSUBType | null) => void>(() => undefined)
  applyAssStyleRef.current = instance => {
    if (!instance) return
    const boxed = background !== 'none'
    // JASSUB's selective style override replaces every colour field, so
    // omitted values become opaque black. Pass the complete palette explicitly
    // (white text, black outline or background box) and respect libass's
    // RGBA byte order where alpha 00 is opaque.
    const boxColour = ASS_BOX_COLOURS[background]
    try {
      ;(
        instance as unknown as { styleOverride: (style: Record<string, unknown>) => void }
      ).styleOverride({
        FontSize: ASS_FONT_SIZES[size],
        PrimaryColour: ASS_TEXT_COLOUR,
        SecondaryColour: ASS_TEXT_COLOUR,
        OutlineColour: boxed ? boxColour : 0x00000000,
        BackColour: boxed ? boxColour : 0x000000ff,
        BorderStyle: boxed ? 3 : 1,
        Outline: boxed ? (outline ? 4 : 2) : outline ? 2 : 0,
        // JASSUB's selective style override also replaces attributes. Be
        // explicit so the zero-initialized override does not silently strip
        // weight/styling from every ASS track.
        Bold: -1,
        Italic: 0,
        Underline: 0,
        StrikeOut: 0,
        Shadow: 0,
      })
    } catch {
      // Older runtimes may not expose style overrides.
    }
  }

  useEffect(() => {
    applyAssStyleRef.current(jassubRef.current)
  }, [background, outline, size, selectedIndex, selectedIsAss, streamPath])

  // ASS/SSA tracks are rendered by libass through JASSUB for real styling.
  useEffect(() => {
    const video = mediaRef.current as HTMLVideoElement | null
    const canvas = subtitleCanvasRef.current
    if (selectedIndex === null || !selectedIsAss || !video || !canvas || assFailed) {
      return
    }
    const subUrl =
      embeddedRawUrl ?? (torrentId !== null ? rawSubtitleUrl(torrentId, selectedIndex) : null)
    if (!selectedExternalContent && !subUrl) return

    let instance: JASSUBType | null = null
    let disposed = false
    let cleanup: (() => void) | null = null
    const fail = () => {
      if (disposed) return
      setAssFailed(true)
      try {
        instance?.destroy()
      } catch {
        // Ignore teardown failures.
      }
      if (jassubRef.current === instance) jassubRef.current = null
    }

    const setup = async () => {
      const { default: JASSUBRuntime } = await import('jassub')
      if (disposed) return
      try {
        instance = new JASSUBRuntime({
          video,
          canvas,
          ...(selectedExternalContent
            ? { subContent: selectedExternalContent }
            : { subUrl: subUrl! }),
          workerUrl: assetUrl(workerUrl),
          wasmUrl: assetUrl(wasmUrl),
          legacyWasmUrl: assetUrl(legacyWasmUrl),
          modernWasmUrl: assetUrl(modernWasmUrl),
          timeOffset: timingOffsetRef.current,
          availableFonts: {
            'liberation sans': assetUrl(defaultFontUrl),
            arial: assetUrl(defaultFontUrl),
            roboto: assetUrl(defaultFontUrl),
          },
          fallbackFont: 'liberation sans',
        })
        jassubRef.current = instance
        instance.addEventListener('error', fail)
        syncAssClock(instance, video, timingOffsetRef.current)
      } catch {
        fail()
        return
      }

      const active = instance
      const resize = () => {
        try {
          active?.resize()
        } catch {
          // The canvas may not have a video frame yet.
        }
      }
      resize()
      const retryTimers = [window.setTimeout(resize, 250), window.setTimeout(resize, 1_000)]
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
      observer?.observe(canvas)
      video.addEventListener('loadedmetadata', resize)
      video.addEventListener('loadeddata', resize)
      video.addEventListener('canplay', resize)
      video.addEventListener('playing', resize)
      // JASSUB's on-demand renderer only listens to requestVideoFrameCallback;
      // explicitly resync its clock/rate on rate and transport transitions.
      const resyncClock = () => syncAssClock(active, video, timingOffsetRef.current)
      video.addEventListener('ratechange', resyncClock)
      video.addEventListener('play', resyncClock)
      video.addEventListener('pause', resyncClock)
      video.addEventListener('seeking', resyncClock)
      video.addEventListener('seeked', resyncClock)
      const onReady = () => {
        resize()
        applyAssStyleRef.current(active)
        syncAssClock(active, video, timingOffsetRef.current)
      }
      active.addEventListener('ready', onReady)
      applyAssStyleRef.current(active)

      cleanup = () => {
        disposed = true
        observer?.disconnect()
        for (const timer of retryTimers) window.clearTimeout(timer)
        video.removeEventListener('loadedmetadata', resize)
        video.removeEventListener('loadeddata', resize)
        video.removeEventListener('canplay', resize)
        video.removeEventListener('playing', resize)
        video.removeEventListener('ratechange', resyncClock)
        video.removeEventListener('play', resyncClock)
        video.removeEventListener('pause', resyncClock)
        video.removeEventListener('seeking', resyncClock)
        video.removeEventListener('seeked', resyncClock)
        active?.removeEventListener('ready', onReady)
        active?.removeEventListener('error', fail)
        try {
          active?.destroy()
        } catch {
          // Ignore teardown failures.
        }
        if (jassubRef.current === active) jassubRef.current = null
      }
    }

    void setup().catch(fail)
    return () => {
      disposed = true
      cleanup?.()
    }
  }, [
    subtitleCanvasRef,
    assFailed,
    embeddedRawUrl,
    mediaRef,
    selectedExternalContent,
    selectedIsAss,
    selectedIndex,
    streamPath,
    torrentId,
  ])

  // JASSUB adds timeOffset to the video clock; invert delay so positive delay
  // means later subtitles, matching the native <track> cue behavior.
  useEffect(() => {
    const instance = jassubRef.current
    const video = mediaRef.current as HTMLVideoElement | null
    if (!instance || !video) return
    syncAssClock(instance, video, offset - delay)
  }, [delay, mediaRef, offset, selectedIndex, selectedIsAss, streamPath])

  // Cues arrive after metadata; listen for track load events as they land.
  useEffect(() => {
    const media = mediaRef.current
    if (!media) return
    const onLoaded = () => {
      syncNativeModes()
      applyDelay()
    }
    media.addEventListener('loadedmetadata', onLoaded)
    media.addEventListener('canplay', onLoaded)
    const elements = [...media.querySelectorAll('track')]
    for (const element of elements) {
      element.addEventListener('load', onLoaded)
    }
    const timer = window.setTimeout(onLoaded, 500)
    return () => {
      media.removeEventListener('loadedmetadata', onLoaded)
      media.removeEventListener('canplay', onLoaded)
      for (const element of elements) {
        element.removeEventListener('load', onLoaded)
      }
      window.clearTimeout(timer)
    }
  }, [applyDelay, mediaRef, streamPath, syncNativeModes, torrentId, trackKey])

  // Apply subtitle size, background, and outline through CSS variables. Set
  // them on the video element as well so the ::cue pseudo-element inherits
  // them reliably, and recompute the pixel size when the stage resizes.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const backgroundValue =
      background === 'soft'
        ? 'rgba(0, 0, 0, 0.62)'
        : background === 'solid'
          ? 'rgba(0, 0, 0, 0.92)'
          : 'transparent'
    const shadowValue = outline
      ? '0 1px 3px rgba(0, 0, 0, 0.95), 0 0 2px rgba(0, 0, 0, 0.9)'
      : 'none'
    const cueStyle = document.createElement('style')
    cueStyle.dataset.twatchSubtitleCue = 'true'
    document.head.appendChild(cueStyle)
    const apply = () => {
      const media = mediaRef.current
      const stageHeight = container.clientHeight || media?.clientHeight || 0
      const pixels = subtitleFontPixels(size, stageHeight)
      const targets: HTMLElement[] = [container]
      if (media instanceof HTMLElement) targets.push(media)
      for (const target of targets) {
        target.style.setProperty('--subtitle-size', `${pixels}px`)
        target.style.setProperty('--subtitle-bg', backgroundValue)
        target.style.setProperty('--subtitle-shadow', shadowValue)
      }
      // Explicit cue rules do not depend on custom-property inheritance into
      // Chromium's cue shadow tree, so changing S/M/L always takes effect.
      cueStyle.textContent = `.player-stage video::cue { font-size: ${pixels}px !important; background-color: ${backgroundValue} !important; text-shadow: ${shadowValue} !important; }`
    }
    apply()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => apply())
    observer?.observe(container)
    if (mediaRef.current instanceof HTMLElement) observer?.observe(mediaRef.current)
    window.addEventListener('resize', apply)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', apply)
      cueStyle.remove()
    }
  }, [background, containerRef, mediaRef, outline, size, streamPath])

  // Persist the preference for this series or file.
  useEffect(() => {
    if (!preferenceKey || tracks.length === 0) return
    const store = readStore()
    store[preferenceKey] = { name: selected, delay, size, background, outline }
    writeStore(store)
  }, [background, delay, outline, preferenceKey, selected, size, trackKey, tracks.length])

  const selectTrack = useCallback((name: string | null) => {
    preferenceDirtyRef.current = true
    setSelected(name)
    if (name === null) {
      writeSubtitleDefaults({ language: null })
      return
    }
    const track = tracksRef.current.find(candidate => candidate.name === name)
    if (!track || track.external) return
    const language = trackLanguageCode(track)
    if (language && language !== 'und') writeSubtitleDefaults({ language })
  }, [])
  const adjustDelay = useCallback((delta: number) => {
    preferenceDirtyRef.current = true
    setDelay(previous => {
      const next = Math.round((previous + delta) * 10) / 10
      return Math.max(-60, Math.min(60, next))
    })
  }, [])
  const resetDelay = useCallback(() => {
    preferenceDirtyRef.current = true
    setDelay(0)
  }, [])
  const updateDelay = useCallback<typeof setDelay>(value => {
    preferenceDirtyRef.current = true
    setDelay(value)
  }, [])
  const updateSize = useCallback<typeof setSize>(value => {
    preferenceDirtyRef.current = true
    setSize(previous => {
      const next = typeof value === 'function' ? value(previous) : value
      writeSubtitleDefaults({ size: next })
      return next
    })
  }, [])
  const updateBackground = useCallback<typeof setBackground>(value => {
    preferenceDirtyRef.current = true
    setBackground(previous => {
      const next = typeof value === 'function' ? value(previous) : value
      writeSubtitleDefaults({ background: next })
      return next
    })
  }, [])
  const updateOutline = useCallback<typeof setOutline>(value => {
    preferenceDirtyRef.current = true
    setOutline(previous => {
      const next = typeof value === 'function' ? value(previous) : value
      writeSubtitleDefaults({ outline: next })
      return next
    })
  }, [])

  return useMemo(
    () => ({
      tracks,
      nativeTracks,
      loadingEmbedded: embeddedLoading,
      selected,
      selectTrack,
      selectedIsAss,
      selectedBitmapStream,
      delay,
      setDelay: updateDelay,
      adjustDelay,
      resetDelay,
      size,
      setSize: updateSize,
      background,
      setBackground: updateBackground,
      outline,
      setOutline: updateOutline,
    }),
    [
      adjustDelay,
      background,
      delay,
      embeddedLoading,
      nativeTracks,
      outline,
      resetDelay,
      selectTrack,
      selected,
      selectedBitmapStream,
      selectedIsAss,
      updateBackground,
      updateDelay,
      updateOutline,
      updateSize,
      size,
      tracks,
    ],
  )
}
