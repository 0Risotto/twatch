import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Copy, ListVideo, Maximize2, Pause, Play, TriangleAlert, Upload, X } from 'lucide-react'
import { m } from 'motion/react'
import type { RefObject } from 'react'

import type { QueueFile } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes, formatPlaybackTimes, formatSpeed } from '@/lib/format'
import { fetchMediaMeta } from '@/lib/mediaMeta'
import { LOCAL_RATE_BOUNDS, PLAYER_HUD_EVENT, rateStatusText } from '@/lib/playbackRate'
import type { HlsAudioController } from '@/lib/useHlsPlayback'

import { useAppStore } from '@/store/app'

import { VideoSurface } from '@/components/media/VideoSurface'

import { NEXT_UP_SECONDS } from './playbackContext'
import type { PlaybackQueueDetail, PlaybackTrack } from './playbackTrack'
import { trackPreferenceKey } from './playbackTrack'
import type { PlayerClock } from './playerClock'
import { usePlayerClock } from './playerClock'
import { PlayerControls } from './PlayerControls'
import { compactPlayerTitle } from './playerTitle'
import { PluginOverlay } from './PluginOverlay'
import { SpeedButton, SpeedHud } from './SpeedControl'
import { useMediaChapters } from './useMediaChapters'
import type { useMediaPlayer } from './useMediaPlayer'
import { usePlayerHeading } from './usePlayerHeading'
import { usePlayerTouchGestures } from './usePlayerTouchGestures'
import type { useSubtitleTracks } from './useSubtitleTracks'

type Player = ReturnType<typeof useMediaPlayer>
type Subtitles = ReturnType<typeof useSubtitleTracks>

const PLAYER_SHORTCUTS: Array<[string, string]> = [
  ['Space / K', 'Play or pause'],
  ['J / L', 'Seek −10s / +10s'],
  ['← / →', 'Seek −5s / +5s'],
  ['Shift + ←/→', 'Seek −30s / +30s'],
  ['↑ / ↓', 'Volume up / down'],
  ['M', 'Mute'],
  ['F', 'Fullscreen'],
  ['P', 'Picture in picture'],
  ['C', 'Cycle subtitles'],
  ['N / B', 'Next / previous file'],
  ['[ / ]', 'Speed − / + 0.25× (0.25×–4×)'],
  ['\\', 'Reset speed to 1×'],
  ['Home / End', 'Start / end of video'],
  ['D', 'Toggle diagnostics (dev)'],
  ['?', 'Toggle this help'],
]

function measureBufferAhead(media: HTMLMediaElement | null): number {
  if (!media) return 0
  let ahead = 0
  for (let index = 0; index < media.buffered.length; index += 1) {
    const start = media.buffered.start(index)
    const end = media.buffered.end(index)
    if (media.currentTime >= start - 0.25 && media.currentTime <= end) {
      ahead = Math.max(ahead, end - media.currentTime)
    }
  }
  return ahead
}

function readDiagnosticsPreference(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get('diagnostics') === '1') return true
    return window.localStorage.getItem('twatch.player-diagnostics') === '1'
  } catch {
    return false
  }
}

function canToggleDiagnostics(): boolean {
  if (import.meta.env.DEV) return true
  try {
    return (
      new URLSearchParams(window.location.search).has('diagnostics') ||
      window.localStorage.getItem('twatch.player-diagnostics') === '1'
    )
  } catch {
    return false
  }
}

function CompactPlayerClock({ clock, duration }: { clock: PlayerClock; duration: number }) {
  const { currentTime } = usePlayerClock(clock)
  const { elapsed, remaining } = formatPlaybackTimes(currentTime, duration)
  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  return (
    <div className="mt-1 flex items-center gap-2">
      <div className="h-[2px] flex-1 overflow-hidden rounded-[1px] bg-white/20">
        <div className="h-full bg-[var(--accent)]" style={{ width: `${progress}%` }} />
      </div>
      <span className="shrink-0 font-mono text-[9px] tabular text-white/60">
        {elapsed} / {remaining}
      </span>
    </div>
  )
}

function NextUpOverlay({
  file,
  detail,
  onPlayNow,
  onCancel,
}: {
  file: QueueFile
  detail: PlaybackQueueDetail | undefined
  onPlayNow: () => void
  onCancel: () => void
}) {
  const [remaining, setRemaining] = useState(NEXT_UP_SECONDS)
  useEffect(() => {
    setRemaining(NEXT_UP_SECONDS)
    const timer = window.setInterval(() => {
      setRemaining(value => Math.max(0, value - 1))
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [file.index])
  const label = detail
    ? detail.code
      ? `${detail.code} · ${detail.title}`
      : detail.title
    : file.name
  return (
    <m.div
      data-player-controls
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18 }}
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm sm:p-6"
    >
      <m.div
        initial={{ opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 460, damping: 34, mass: 0.8 }}
        className="w-full max-w-[460px] overflow-hidden rounded-[14px] border border-white/15 bg-[#0b0c0f] text-white shadow-2xl"
      >
        {detail?.thumbnail ? (
          <div className="relative aspect-video w-full overflow-hidden bg-black">
            <img
              src={detail.thumbnail}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
          </div>
        ) : (
          <div className="grid aspect-video w-full place-items-center bg-white/5 text-white/25">
            <ListVideo className="size-8" />
          </div>
        )}
        <div className="h-[3px] w-full bg-white/10">
          <div
            className="h-full bg-[var(--accent)] transition-[width] duration-1000 ease-linear"
            style={{ width: `${(remaining / NEXT_UP_SECONDS) * 100}%` }}
          />
        </div>
        <div className="space-y-3 p-5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
            Up next · playing in {remaining}s
          </p>
          <h3 className="text-[19px] font-semibold leading-tight tracking-[-0.02em]">{label}</h3>
          {detail?.description && (
            <p className="line-clamp-3 text-[13px] leading-relaxed text-white/55">
              {detail.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onPlayNow}
              className="inline-flex h-9 items-center gap-2 rounded-[10px] bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
            >
              <Play className="size-3.5 fill-current" />
              Play now
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex h-9 items-center rounded-[10px] border border-white/15 px-4 text-[13px] text-white/70 transition hover:bg-white/10 hover:text-white"
            >
              Cancel
            </button>
          </div>
        </div>
      </m.div>
    </m.div>
  )
}

function DiagnosticsOverlay({
  player,
  mediaRef,
  track,
}: {
  player: Player
  mediaRef: RefObject<HTMLMediaElement | null>
  track: PlaybackTrack
}) {
  const [droppedFrames, setDroppedFrames] = useState(0)
  const [bufferAhead, setBufferAhead] = useState(0)
  const liveDownload = useAppStore(state =>
    track.download ? (state.downloads.find(item => item.id === track.download?.id) ?? null) : null,
  )
  useEffect(() => {
    const read = () => {
      const media = mediaRef.current as
        | (HTMLMediaElement & {
            getVideoPlaybackQuality?: () => { droppedVideoFrames?: number }
            webkitDroppedFrameCount?: number
          })
        | null
      const quality = media?.getVideoPlaybackQuality?.()
      setDroppedFrames(quality?.droppedVideoFrames ?? media?.webkitDroppedFrameCount ?? 0)
      setBufferAhead(measureBufferAhead(media))
    }
    read()
    const timer = window.setInterval(read, 500)
    return () => window.clearInterval(timer)
  }, [mediaRef])
  const diagnostics = player.diagnostics
  const rows: Array<[string, string]> = [
    [
      'first frame',
      diagnostics.timeToFirstFrameMs == null ? '—' : `${diagnostics.timeToFirstFrameMs} ms`,
    ],
    ['rebuffers', String(diagnostics.rebufferCount)],
    [
      'last seek',
      diagnostics.lastSeekLatencyMs == null ? '—' : `${diagnostics.lastSeekLatencyMs} ms`,
    ],
    ['buffer ahead', `${bufferAhead.toFixed(1)} s`],
    ['dropped frames', String(droppedFrames)],
    ['mode', track.media.playback],
    [
      'download',
      liveDownload ? `${formatSpeed(liveDownload.speed)} · ${liveDownload.peers} peers` : '—',
    ],
    [
      'torrent',
      liveDownload
        ? `${Math.round(liveDownload.progress * 100)}% · ratio ${liveDownload.ratio.toFixed(2)}`
        : '—',
    ],
  ]
  return (
    <div
      role="status"
      aria-label="Playback diagnostics"
      className="pointer-events-none absolute left-3 top-20 z-30 w-60 rounded-[12px] border border-white/15 bg-black/85 p-3 font-mono text-[10px] text-white/80 shadow-xl"
    >
      <p className="mb-2 text-[9px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
        Playback diagnostics
      </p>
      <dl className="space-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3">
            <dt className="text-white/45">{label}</dt>
            <dd className="tabular text-white/90">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

interface PlayerStageProps {
  track: PlaybackTrack
  kind: 'video' | 'audio' | 'image'
  streamUrl: string | null
  coverUrl?: string | null
  mediaRef: RefObject<HTMLMediaElement | null>
  containerRef: RefObject<HTMLDivElement | null>
  subtitleCanvasRef: RefObject<HTMLCanvasElement | null>
  player: Player
  subtitles: Subtitles
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  nextUpOpen: boolean
  onDismissNextUp: () => void
  queue: QueueFile[]
  queueDetails: PlaybackQueueDetail[]
  queueIndex: number
  onSwitch: (index: number) => void
  externalSubtitleName: string | null
  onLoadExternalSubtitle: (file: File) => void
  onRemoveExternalSubtitle: () => void
  autoFullscreen: boolean
  onToggleAutoFullscreen: () => void
  partyActive?: boolean
  compact?: boolean
  autoPlay?: boolean
  onExpand?: () => void
  onClose?: () => void
  onOverlayVisibilityChange?: (visible: boolean) => void
}

export function PlayerStage({
  track,
  kind,
  streamUrl,
  coverUrl,
  mediaRef,
  containerRef,
  subtitleCanvasRef,
  player,
  subtitles,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  nextUpOpen,
  onDismissNextUp,
  queue,
  queueDetails,
  queueIndex,
  onSwitch,
  externalSubtitleName,
  onLoadExternalSubtitle,
  onRemoveExternalSubtitle,
  autoFullscreen,
  onToggleAutoFullscreen,
  partyActive = false,
  compact = false,
  autoPlay = true,
  onExpand,
  onClose,
  onOverlayVisibilityChange,
}: PlayerStageProps) {
  const { state } = player
  const [controlsVisible, setControlsVisible] = useState(true)
  const [audioController, setAudioController] = useState<HlsAudioController | null>(null)
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(readDiagnosticsPreference)
  const [showBuffering, setShowBuffering] = useState(false)
  const [speedHud, setSpeedHud] = useState<string | null>(null)
  const speedHudTimer = useRef(0)
  const lastRateRef = useRef(state.rate)
  const [resumedNotice, setResumedNotice] = useState(false)
  const [copiedError, setCopiedError] = useState(false)
  const hideTimer = useRef(0)
  const lastControlReveal = useRef(0)
  const pausedRef = useRef(state.paused)
  pausedRef.current = state.paused
  const menuOpenRef = useRef(menuOpen)
  menuOpenRef.current = menuOpen
  const streamUrlRef = useRef(streamUrl)
  const lastTouchAt = useRef(0)
  const prefetchedMeta = useRef(new Set<string>())
  const prefetchedPlaylist = useRef(new Set<string>())
  const prefetchedQueue = useRef(new Set<string>())
  const detailByIndex = useMemo(
    () => new Map(queueDetails.map(detail => [detail.index, detail])),
    [queueDetails],
  )
  const heading = usePlayerHeading(track)
  const nextQueueFile = queueIndex >= 0 ? (queue[queueIndex + 1] ?? null) : null
  const nextThumbnail = nextQueueFile
    ? (detailByIndex.get(nextQueueFile.index)?.thumbnail ?? null)
    : null

  useEffect(() => {
    setPlaylistOpen(false)
  }, [streamUrl, track.key])

  useEffect(() => {
    if (!playlistOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setPlaylistOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [playlistOpen])

  useEffect(() => {
    if (compact) return
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === '?') {
        event.preventDefault()
        event.stopPropagation()
        setShortcutsOpen(open => !open)
      } else if ((event.key === 'd' || event.key === 'D') && canToggleDiagnostics()) {
        event.preventDefault()
        event.stopPropagation()
        setDiagnosticsOpen(open => !open)
      } else if (event.key === 'Escape' && shortcutsOpen) {
        event.preventDefault()
        event.stopPropagation()
        setShortcutsOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [compact, shortcutsOpen])

  useEffect(() => {
    if (streamUrlRef.current === streamUrl) return
    streamUrlRef.current = streamUrl
    setAudioController(null)
  }, [streamUrl])

  useEffect(() => {
    if (Object.is(state.rate, lastRateRef.current)) return
    lastRateRef.current = state.rate
    window.clearTimeout(speedHudTimer.current)
    setSpeedHud(rateStatusText(state.rate))
    speedHudTimer.current = window.setTimeout(() => setSpeedHud(null), 900)
  }, [state.rate])

  useEffect(() => {
    const onHud = (event: Event) => {
      const message = (event as CustomEvent<string>).detail
      if (!message) return
      window.clearTimeout(speedHudTimer.current)
      setSpeedHud(message)
      speedHudTimer.current = window.setTimeout(() => setSpeedHud(null), 1_400)
    }
    window.addEventListener(PLAYER_HUD_EVENT, onHud)
    return () => {
      window.removeEventListener(PLAYER_HUD_EVENT, onHud)
      window.clearTimeout(speedHudTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!nextThumbnail) return
    const image = new Image()
    image.decoding = 'async'
    image.src = nextThumbnail
    return () => {
      image.src = ''
    }
  }, [nextThumbnail])

  const showControls = useCallback(
    (force = false) => {
      setControlsVisible(true)
      if (compact) return
      const now = performance.now()
      // Pointer moves arrive far faster than the hide timeout needs to be
      // reset; coalesce them so mousemove does not churn timers/renders.
      if (!force && now - lastControlReveal.current < 180) return
      lastControlReveal.current = now
      window.clearTimeout(hideTimer.current)
      hideTimer.current = window.setTimeout(function hide() {
        if (pausedRef.current || menuOpenRef.current) return
        const controls = document.querySelector(
          '.player-controls:hover, [data-player-controls]:hover, [data-player-chrome]:hover',
        )
        if (controls) {
          hideTimer.current = window.setTimeout(hide, 1_200)
          return
        }
        setControlsVisible(false)
      }, 2_600)
    },
    [compact],
  )

  useEffect(() => {
    showControls(true)
    return () => window.clearTimeout(hideTimer.current)
  }, [menuOpen, showControls, state.paused])

  // Pointer and keyboard activity anywhere in the full-page player should
  // reveal the controls, including over the top title and watch-party rail
  // (which are portalled outside the player stage).
  useEffect(() => {
    if (compact) return
    const reveal = () => showControls()
    const revealNow = () => showControls(true)
    window.addEventListener('pointermove', reveal, { passive: true })
    window.addEventListener('pointerdown', revealNow, { passive: true })
    window.addEventListener('touchstart', revealNow, { passive: true })
    window.addEventListener('keydown', reveal)
    return () => {
      window.removeEventListener('pointermove', reveal)
      window.removeEventListener('pointerdown', revealNow)
      window.removeEventListener('touchstart', revealNow)
      window.removeEventListener('keydown', reveal)
    }
  }, [compact, showControls])

  useEffect(() => {
    if (!player.state.resumed) {
      setResumedNotice(false)
      return
    }
    setResumedNotice(true)
    const timer = window.setTimeout(() => setResumedNotice(false), 8_000)
    return () => window.clearTimeout(timer)
  }, [player.state.resumed, track.key])

  const nextLibraryEntry =
    track.source === 'library' && track.libraryQueue.length > 1
      ? (track.libraryQueue[queueIndex + 1] ?? null)
      : null

  useEffect(() => {
    if (!nextLibraryEntry || nextLibraryEntry.media.kind === 'image') return
    const entryId = nextLibraryEntry.id
    if (!prefetchedMeta.current.has(entryId)) {
      prefetchedMeta.current.add(entryId)
      void fetchMediaMeta({ source: 'library', id: entryId }).then(meta => {
        if (!meta) prefetchedMeta.current.delete(entryId)
      })
    }
    const playlistUrl =
      nextLibraryEntry.media.playback === 'hls' ? nextLibraryEntry.media.streamPath : null
    if (!playlistUrl || prefetchedPlaylist.current.has(entryId)) return
    const startPlaylist = () => {
      if (prefetchedPlaylist.current.has(entryId)) return
      prefetchedPlaylist.current.add(entryId)
      void fetch(playlistUrl).then(
        response => {
          if (!response.ok) prefetchedPlaylist.current.delete(entryId)
        },
        () => prefetchedPlaylist.current.delete(entryId),
      )
    }
    const check = (time: number) => {
      const duration = player.state.duration
      if (duration > 0 && time >= Math.max(0, duration - 60)) startPlaylist()
    }
    check(player.clock.getSnapshot().currentTime)
    return player.clock.subscribe(() => check(player.clock.getSnapshot().currentTime))
  }, [nextLibraryEntry, player.clock, player.state.duration])

  // Warm up the next torrent episode shortly before this one ends. Prewarm
  // keeps the entry hidden until watchFile activates it, but selects its
  // pieces and starts the HLS transcode so switching is near-instant.
  useEffect(() => {
    if (track.source !== 'download' || !nextQueueFile) return
    const token = `${track.download?.url ?? track.key}:${nextQueueFile.index}`
    const startPrewarm = async () => {
      if (prefetchedQueue.current.has(token)) return
      prefetchedQueue.current.add(token)
      try {
        const snapshot = await api.prewarmFile(nextQueueFile.index)
        if (snapshot.media.playback === 'hls' && snapshot.id != null) {
          void fetchMediaMeta({ source: 'download', id: String(snapshot.id) })
          void fetch(`/api/transcode/download/${snapshot.id}/index.m3u8`).catch(() => {})
        }
      } catch {
        prefetchedQueue.current.delete(token)
      }
    }
    const check = (time: number) => {
      const duration = player.state.duration
      if (duration > 0 && time >= Math.max(0, duration - 60)) void startPrewarm()
    }
    check(player.clock.getSnapshot().currentTime)
    return player.clock.subscribe(() => check(player.clock.getSnapshot().currentTime))
  }, [
    nextQueueFile,
    player.clock,
    player.state.duration,
    track.download?.url,
    track.key,
    track.source,
  ])

  const errorDetails = useMemo(
    () =>
      JSON.stringify(
        {
          title: track.title,
          filename: track.media.filename,
          kind: track.media.kind,
          source: track.source,
          playback: track.media.playback,
          streamUrl,
          error: player.state.errorDetails,
          downloadError: track.download?.error ?? null,
        },
        null,
        2,
      ),
    [player.state.errorDetails, streamUrl, track],
  )

  const copyErrorDetails = () => {
    void navigator.clipboard
      ?.writeText(errorDetails)
      .then(() => {
        setCopiedError(true)
        window.setTimeout(() => setCopiedError(false), 1_500)
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    if (!state.waiting || state.paused || state.error) {
      setShowBuffering(false)
      return
    }
    const timer = window.setTimeout(() => setShowBuffering(true), 150)
    return () => window.clearTimeout(timer)
  }, [state.error, state.paused, state.waiting])

  const toggleFullscreen = () =>
    player.toggleFullscreen(compact ? containerRef.current : document.documentElement)
  const showOverlay = compact || controlsVisible || state.paused || playlistOpen || menuOpen

  useEffect(() => {
    onOverlayVisibilityChange?.(showOverlay)
  }, [onOverlayVisibilityChange, showOverlay])

  const chapters = useMediaChapters(track)
  const touchGestures = usePlayerTouchGestures({
    enabled:
      !compact &&
      kind === 'video' &&
      Boolean(streamUrl) &&
      !state.error &&
      !playlistOpen &&
      !shortcutsOpen &&
      !nextUpOpen,
    toggle: player.toggle,
    skip: player.skip,
    getVolume: () => mediaRef.current?.volume ?? player.state.volume,
    setVolume: player.setVolume,
    getRate: () => player.state.rate,
    setRate: player.setRate,
    previewRate: player.previewRate,
    endPreview: player.endPreview,
    rateBounds: LOCAL_RATE_BOUNDS,
    canHold: !partyActive,
  })

  return (
    <div
      ref={containerRef}
      className={cn(
        'player-stage relative h-full w-full overflow-hidden bg-black',
        !showOverlay && 'cursor-none',
      )}
      onPointerMove={() => showControls()}
      onPointerDown={() => showControls(true)}
      onTouchStart={event => {
        lastTouchAt.current = Date.now()
        showControls(true)
        touchGestures.handlers.onTouchStart(event)
      }}
      onTouchMove={touchGestures.handlers.onTouchMove}
      onTouchEnd={touchGestures.handlers.onTouchEnd}
      onTouchCancel={touchGestures.handlers.onTouchCancel}
      onDragOver={event => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return
        event.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={event => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setDragOver(false)
      }}
      onDrop={event => {
        event.preventDefault()
        setDragOver(false)
        const file = event.dataTransfer.files?.[0]
        if (file) onLoadExternalSubtitle(file)
      }}
    >
      {kind === 'video' && streamUrl && !state.error && (
        <VideoSurface
          source={streamUrl}
          mediaRef={mediaRef}
          poster={coverUrl ?? undefined}
          autoPlay={autoPlay}
          containerClassName="h-full w-full"
          className="h-full w-full bg-black object-contain"
          onClick={() => {
            if (compact && onExpand) {
              onExpand()
              return
            }
            if (Date.now() - lastTouchAt.current < 600) return
            player.toggle()
          }}
          onDoubleClick={toggleFullscreen}
          onHlsAudioController={setAudioController}
          preferenceKey={trackPreferenceKey(track)}
          errorCopy={{
            title: 'Could not prepare browser playback',
            description:
              'The local transcoder did not start. Check that ffmpeg is available, then retry.',
            retryLabel: 'Retry transcode',
          }}
        >
          {subtitles.nativeTracks.map(track => (
            <track
              key={track.key}
              kind="subtitles"
              src={track.url}
              srcLang={track.srclang}
              label={track.label}
            />
          ))}
        </VideoSurface>
      )}

      {kind === 'video' && streamUrl && !state.error && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <canvas
            ref={subtitleCanvasRef}
            aria-hidden="true"
            className="pointer-events-none block"
          />
        </div>
      )}

      {!compact && streamUrl && !state.error && queue.length > 1 && showOverlay && (
        <>
          {playlistOpen && (
            <button
              type="button"
              aria-label="Close playlist"
              className="absolute inset-0 z-20 cursor-default bg-transparent"
              onClick={() => setPlaylistOpen(false)}
            />
          )}
          <div
            className="absolute right-4 top-[72px] z-30 sm:right-7 sm:top-[84px]"
            data-player-controls
          >
            <button
              type="button"
              aria-label="Playlist"
              aria-expanded={playlistOpen}
              onClick={() => setPlaylistOpen(open => !open)}
              className="flex items-center gap-2 rounded-[10px] border border-white/15 bg-black/70 px-3.5 py-2 text-[13px] font-medium text-white/85 shadow-lg backdrop-blur transition-colors hover:bg-black/90 hover:text-white"
            >
              <ListVideo className="size-4 text-[var(--accent)]" />
              <span>Episodes</span>
              <span className="font-mono text-[11px] text-white/45">
                {Math.max(1, queueIndex + 1)} / {queue.length}
              </span>
            </button>
            {playlistOpen && (
              <div className="absolute right-0 mt-3 w-[380px] max-w-[calc(100vw-1.5rem)] rounded-[14px] border border-white/15 bg-black p-2.5 shadow-2xl">
                <div className="flex items-center justify-between px-2.5 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-white/50">
                  <span>Episodes</span>
                  <span>
                    {Math.max(1, queueIndex + 1)} / {queue.length}
                  </span>
                </div>
                <div className="max-h-[420px] overflow-y-auto">
                  {queue.map((file, index) => {
                    const detail = detailByIndex.get(file.index)
                    const label = detail
                      ? detail.code
                        ? `${detail.code} · ${detail.title}`
                        : detail.title
                      : file.name
                    const showSubtitle = Boolean(detail && detail.subtitle !== label)
                    return (
                      <button
                        key={file.index}
                        type="button"
                        onClick={() => {
                          onSwitch(file.index)
                          setPlaylistOpen(false)
                        }}
                        aria-current={index === queueIndex ? 'true' : undefined}
                        className={cn(
                          'flex w-full items-start gap-3 rounded-[10px] p-2.5 text-left transition-colors hover:bg-white/10',
                          index === queueIndex
                            ? 'bg-[var(--accent-soft)] text-[var(--fg)]'
                            : 'text-white/70 hover:text-white',
                        )}
                      >
                        <span className="relative aspect-video w-[86px] shrink-0 overflow-hidden rounded-[8px] border border-white/10 bg-white/5">
                          {detail?.thumbnail ? (
                            <img
                              src={detail.thumbnail}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="grid h-full w-full place-items-center text-white/25">
                              <ListVideo className="size-4" />
                            </span>
                          )}
                        </span>
                        <span className="min-w-0 flex-1 py-0.5">
                          <span className="block truncate text-[12.5px] font-semibold leading-snug">
                            {label}
                          </span>
                          {showSubtitle && detail && (
                            <span className="mt-1 block truncate font-mono text-[10px] text-white/40">
                              {detail.subtitle}
                            </span>
                          )}
                          {detail?.description && (
                            <span className="mt-1 line-clamp-2 block text-[10px] leading-relaxed text-white/35">
                              {detail.description}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 pt-0.5 font-mono text-[10px] tabular text-white/35">
                          {formatBytes(file.size)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {kind === 'audio' && streamUrl && !state.error && (
        <div
          className={cn(
            'absolute inset-0 flex flex-col items-center justify-center bg-[radial-gradient(ellipse_at_center,color-mix(in_srgb,var(--warning)_14%,transparent),transparent_68%)]',
            compact ? 'gap-2 p-4' : 'gap-6 p-8',
          )}
        >
          {coverUrl ? (
            <img
              src={coverUrl}
              alt=""
              referrerPolicy="no-referrer"
              className={cn(
                'rounded-[var(--radius-lg)] border border-white/10 object-cover shadow-[0_24px_80px_rgba(0,0,0,0.6)]',
                compact ? 'h-20 w-20' : 'h-44 w-44',
              )}
            />
          ) : (
            <div
              className={cn(
                'relative grid place-items-center rounded-full border border-white/15 bg-white/5',
                compact ? 'size-20' : 'size-40',
              )}
            >
              <div className="absolute inset-3 rounded-full border border-white/10" />
              <Play
                className={
                  compact ? 'size-7 text-[var(--warning)]' : 'size-10 text-[var(--warning)]'
                }
              />
            </div>
          )}
          <div className={cn('text-center', compact ? 'max-w-[14rem]' : 'max-w-lg')}>
            <p
              className={cn('truncate font-semibold text-white', compact ? 'text-xs' : 'text-base')}
            >
              {heading.title}
            </p>
            {heading.subtitle && (
              <p className={cn('mt-1 truncate text-white/55', compact ? 'text-[10px]' : 'text-xs')}>
                {heading.subtitle}
              </p>
            )}
          </div>
          {track.media.playback === 'hls' ? (
            <VideoSurface
              source={streamUrl}
              mediaRef={mediaRef}
              autoPlay={autoPlay}
              containerClassName="absolute inset-0"
              className="h-full w-full pointer-events-none opacity-0"
              onHlsAudioController={setAudioController}
              preferenceKey={trackPreferenceKey(track)}
              errorCopy={{
                title: 'Could not prepare audio playback',
                description: 'The local transcoder did not start. Retry after checking ffmpeg.',
                retryLabel: 'Retry transcode',
              }}
            />
          ) : (
            <audio
              key={streamUrl}
              ref={mediaRef as RefObject<HTMLAudioElement | null>}
              src={streamUrl}
              autoPlay={autoPlay}
              className="hidden"
            />
          )}
        </div>
      )}

      {kind === 'image' && streamUrl && !state.error && (
        <a
          href={streamUrl}
          target="_blank"
          rel="noreferrer"
          className="flex h-full items-center justify-center p-2"
          title="Open original image"
        >
          <img src={streamUrl} alt={track.title} className="max-h-full max-w-full object-contain" />
        </a>
      )}

      {state.error && (
        <div
          className={cn(
            'absolute inset-0 flex flex-col items-center justify-center bg-black/85 text-center text-white',
            compact ? 'gap-2 px-4' : 'gap-3 px-6',
          )}
        >
          <TriangleAlert
            className={compact ? 'size-5 text-[var(--warning)]' : 'size-8 text-[var(--warning)]'}
          />
          <p className={cn('font-semibold', compact ? 'text-xs' : 'text-sm')}>
            {kind === 'audio'
              ? 'Audio codec unsupported'
              : kind === 'image'
                ? 'Could not load this image'
                : 'Container cannot play in the browser'}
          </p>
          {!compact && (
            <p className="max-w-md text-xs leading-relaxed text-white/60">
              The stream is ready. Retry, or download the file and play it locally.
            </p>
          )}
          {!compact && player.state.errorDetails && (
            <p className="max-w-lg break-all font-mono text-[10px] leading-relaxed text-white/35">
              {player.state.errorDetails}
            </p>
          )}
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={player.retry}
              className="rounded-[10px] border border-white/20 bg-white/10 px-4 py-2 text-[13px] text-white hover:bg-white/20"
            >
              Retry
            </button>
            {streamUrl && (
              <a
                href={streamUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-[10px] border border-white/20 px-4 py-2 text-[13px] text-white/80 hover:bg-white/10"
              >
                Open file
              </a>
            )}
            <button
              type="button"
              onClick={copyErrorDetails}
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-white/20 px-4 py-2 text-[13px] text-white/75 hover:bg-white/10 hover:text-white"
            >
              <Copy className="size-3.5" />
              {copiedError ? 'Copied' : 'Copy details'}
            </button>
          </div>
        </div>
      )}

      <PluginOverlay compact={compact} />

      {!compact && diagnosticsOpen && (
        <DiagnosticsOverlay player={player} mediaRef={mediaRef} track={track} />
      )}

      {!compact && <SpeedHud message={speedHud} />}

      {!compact && resumedNotice && (
        <div className="absolute left-1/2 top-16 z-30 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-[10px] border border-white/15 bg-black/85 px-3 py-2 text-xs text-white/85 shadow-xl">
          <span>Resumed playback</span>
          <button
            type="button"
            onClick={() => {
              player.seek(0)
              setResumedNotice(false)
            }}
            className="whitespace-nowrap rounded-[8px] bg-white/12 px-2 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
          >
            Start over
          </button>
          <button
            type="button"
            aria-label="Dismiss resumed notice"
            onClick={() => setResumedNotice(false)}
            className="text-white/45 hover:text-white"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {touchGestures.feedback && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="pointer-events-none absolute left-1/2 top-1/2 z-40 -translate-x-1/2 -translate-y-1/2 rounded-[10px] border border-white/15 bg-black/80 px-4 py-2.5 text-[15px] font-semibold text-white shadow-xl"
        >
          {touchGestures.feedback}
        </div>
      )}

      {dragOver && !compact && (
        <div className="pointer-events-none absolute inset-0 z-50 grid place-items-center border-2 border-dashed border-[var(--accent)] bg-black/80 p-6 text-center text-white">
          <div>
            <Upload className="mx-auto size-8 text-[var(--accent)]" />
            <p className="mt-3 text-lg font-semibold">Drop subtitle file</p>
            <p className="mt-1 text-sm text-white/55">SRT, VTT, ASS, or SSA</p>
          </div>
        </div>
      )}

      {!compact && nextUpOpen && hasNext && nextQueueFile && (
        <NextUpOverlay
          file={nextQueueFile}
          detail={detailByIndex.get(nextQueueFile.index)}
          onPlayNow={onNext}
          onCancel={onDismissNextUp}
        />
      )}

      {shortcutsOpen && !compact && (
        <div
          data-player-controls
          className="absolute inset-0 z-50 grid place-items-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="player-shortcuts-title"
            className="w-full max-w-[560px] rounded-[14px] border border-white/15 bg-[#0b0c0f] p-5 text-white shadow-2xl"
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3
                  id="player-shortcuts-title"
                  className="text-lg font-semibold tracking-[-0.02em]"
                >
                  Player shortcuts
                </h3>
                <p className="mt-0.5 text-xs text-white/45">Press Esc or ? to close</p>
              </div>
              <button
                type="button"
                aria-label="Close shortcuts"
                onClick={() => setShortcutsOpen(false)}
                className="grid size-8 place-items-center rounded-[10px] text-white/60 hover:bg-white/10 hover:text-white"
              >
                <X className="size-4" />
              </button>
            </div>
            <dl className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {PLAYER_SHORTCUTS.map(([keys, label]) => (
                <div
                  key={keys}
                  className="flex items-center justify-between gap-3 border-b border-white/8 py-1.5 last:border-0"
                >
                  <dt className="text-[12px] text-white/75">{label}</dt>
                  <dd className="whitespace-nowrap rounded-[8px] border border-white/15 bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-white/85">
                    {keys}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}

      {showOverlay && kind !== 'image' && streamUrl && !state.error && (
        <>
          {!compact && state.paused && (
            <button
              type="button"
              onClick={() => player.toggle()}
              aria-label="Play"
              className="group/play absolute inset-0 z-10 grid place-items-center"
            >
              <Play className="ml-0.5 size-8 fill-current text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.85)] transition-transform duration-150 group-hover/play:scale-110" />
            </button>
          )}

          {compact ? (
            <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-2.5 pb-2 pt-8">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={player.toggle}
                  aria-label={state.paused ? 'Play' : 'Pause'}
                  className="grid size-8 shrink-0 place-items-center text-white/90 hover:text-white"
                >
                  {state.paused ? (
                    <Play className="ml-0.5 size-4 fill-current" />
                  ) : (
                    <Pause className="size-4 fill-current" />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[11px] font-semibold text-white">
                    {compactPlayerTitle(heading)}
                  </p>
                  <CompactPlayerClock clock={player.clock} duration={state.duration} />
                </div>
                <SpeedButton
                  rate={state.rate}
                  onRate={player.setRate}
                  partyActive={partyActive}
                  portal
                  className="shrink-0"
                />
                {onExpand && (
                  <button
                    type="button"
                    onClick={onExpand}
                    aria-label="Expand player"
                    title="Expand player"
                    className="grid size-7 shrink-0 place-items-center rounded-[8px] text-white/75 hover:bg-white/10 hover:text-white"
                  >
                    <Maximize2 className="size-3.5" />
                  </button>
                )}
                {onClose && (
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close player"
                    title="Close player"
                    className="grid size-7 shrink-0 place-items-center rounded-[8px] text-white/75 hover:bg-white/10 hover:text-white"
                  >
                    <X className="size-4" />
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div
              className={cn(
                'player-controls transition-opacity duration-200',
                showOverlay ? 'opacity-100' : 'pointer-events-none opacity-0',
              )}
            >
              <PlayerControls
                state={state}
                clock={player.clock}
                hasPrev={hasPrev}
                hasNext={hasNext}
                tracks={subtitles.tracks}
                selectedSubtitle={subtitles.selected}
                subtitleDelay={subtitles.delay}
                subtitleSize={subtitles.size}
                subtitleBackground={subtitles.background}
                subtitleOutline={subtitles.outline}
                chapters={chapters}
                audio={audioController}
                externalSubtitleName={externalSubtitleName}
                autoFullscreen={autoFullscreen}
                partyActive={partyActive}
                allowPip={kind === 'video'}
                bufferingVisible={showBuffering}
                downloadId={track.download?.id ?? null}
                fullyDownloaded={
                  track.source === 'library' ||
                  Boolean(track.download?.complete || track.download?.state === 'completed')
                }
                onMenuOpenChange={setMenuOpen}
                onToggle={player.toggle}
                onSkip={player.skip}
                onSeek={player.seek}
                onPrev={onPrev}
                onNext={onNext}
                onVolume={player.setVolume}
                onToggleMute={player.toggleMute}
                onRate={player.setRate}
                onToggleFullscreen={toggleFullscreen}
                onTogglePip={() => void player.togglePiP()}
                onToggleAutoFullscreen={onToggleAutoFullscreen}
                onLoadExternalSubtitle={onLoadExternalSubtitle}
                onRemoveExternalSubtitle={onRemoveExternalSubtitle}
                onSelectSubtitle={subtitles.selectTrack}
                onSubtitleDelay={subtitles.adjustDelay}
                onResetSubtitleDelay={subtitles.resetDelay}
                onSubtitleSize={subtitles.setSize}
                onSubtitleBackground={subtitles.setBackground}
                onToggleSubtitleOutline={() => subtitles.setOutline(value => !value)}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}
