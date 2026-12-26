import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import type { ReactNode } from 'react'

import type { DownloadSnapshot, LibraryEntry, PlaybackSnapshot } from '@/types/api'

import { api } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/config/storageKeys'
import { useCover } from '@/lib/covers'
import { errorMessage } from '@/lib/errors'
import { mediaKind } from '@/lib/fileKinds'
import { onLiveFrame, sendLiveMessage } from '@/lib/liveSocket'

import { useAppStore } from '@/store/app'

import {
  applyRate,
  applyTransientRate,
  clampRate,
  emitPlayerHud,
  isTransientRate,
  LOCAL_RATE_BOUNDS,
  rateLimitText,
} from '@/features/player/playbackRate'
import {
  DOWNLOAD_HEARTBEAT_INTERVAL_MS,
  PREPARE_TIMEOUT_MS,
  preparePollDelay,
  TRANSCODE_LEASE_INTERVAL_MS,
} from '@/features/player/streamTiming'
import { useHlsDuration } from '@/features/player/useHlsDuration'
import { useStableDownload } from '@/features/player/useStableDownload'

import { PartyOverlay } from './PartyOverlay'
import type { PlaybackContextValue } from './playbackContext'
import { NEXT_UP_SECONDS, PlaybackContext } from './playbackContext'
import { downloadTrack, initialHlsResumeOffset, libraryTrack } from './playbackTrack'
import { PlayerDock } from './PlayerDock'
import { hlsUrlFor, useDirectAudioProbe } from './useDirectAudioProbe'
import { useExternalSubtitle } from './useExternalSubtitle'
import { useMediaPlayer } from './useMediaPlayer'
import { usePlayerShortcuts } from './usePlayerShortcuts'
import { useSingleMediaPlayback } from './useSingleMediaPlayback'
import { useSubtitleTracks } from './useSubtitleTracks'
import type { PartyController } from './useWatchParty'
import { useWatchParty } from './useWatchParty'

const ACTIVE_DOWNLOAD_KEY = STORAGE_KEYS.activeDownload
const AUTO_FULLSCREEN_KEY = STORAGE_KEYS.playerAutoFullscreen
const CLIENT_ID_KEY = STORAGE_KEYS.clientId

interface SeekDecision {
  allow: boolean
  position: number | null
  reason: string | null
}

function readClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_KEY)
    if (existing) return existing
    const next =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    window.localStorage.setItem(CLIENT_ID_KEY, next)
    return next
  } catch {
    return 'local-client'
  }
}

function makeRequestId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function readAutoFullscreen(): boolean {
  try {
    return window.localStorage.getItem(AUTO_FULLSCREEN_KEY) !== '0'
  } catch {
    return true
  }
}

function rememberAutoFullscreen(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_FULLSCREEN_KEY, enabled ? '1' : '0')
  } catch {
    // Best-effort persistence.
  }
}

function readActiveDownload(): number | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_DOWNLOAD_KEY)
    const id = Number(raw)
    return Number.isFinite(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

function rememberActiveDownload(id: number): void {
  try {
    window.localStorage.setItem(ACTIVE_DOWNLOAD_KEY, String(id))
  } catch {
    // Best-effort persistence.
  }
}

function forgetActiveDownload(): void {
  try {
    window.localStorage.removeItem(ACTIVE_DOWNLOAD_KEY)
  } catch {
    // Best-effort persistence.
  }
}

interface SeekOptions {
  paused?: boolean
  rate?: number
}

export function PlaybackProvider({ children }: { children: ReactNode }) {
  useSingleMediaPlayback()
  const booted = useAppStore(state => state.booted)
  const addToast = useAppStore(state => state.addToast)
  const location = useLocation()
  const navigate = useNavigate()

  const [clientId] = useState(readClientId)
  const [activeId, setActiveId] = useState<number | null>(null)
  const [activeLibrary, setActiveLibrary] = useState<LibraryEntry | null>(null)
  const [activeLibraryEntries, setActiveLibraryEntries] = useState<LibraryEntry[]>([])
  const [fallback, setFallback] = useState<DownloadSnapshot | null>(null)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const [restoredPause, setRestoredPause] = useState(false)
  const [autoFullscreen, setAutoFullscreen] = useState(readAutoFullscreen)
  const [chromeVisible, setChromeVisible] = useState(true)
  const [hlsFallback, setHlsFallback] = useState<{ key: string } | null>(null)
  const [hlsStart, setHlsStart] = useState<{ key: string; offset: number }>({
    key: '',
    offset: 0,
  })
  const [hlsBurnIn, setHlsBurnIn] = useState<{
    key: string
    subtitleStream: number | null
  }>({ key: '', subtitleStream: null })
  const [hlsBitmapKey, setHlsBitmapKey] = useState('')
  const [hlsRestartPaused, setHlsRestartPaused] = useState(false)
  const [resumeSuppressed, setResumeSuppressed] = useState(false)
  const hlsOffsetRef = useRef(0)
  const currentTrackKeyRef = useRef('')
  const initialHlsOffsetRef = useRef(0)
  const setHlsOffset = useCallback((offset: number) => {
    hlsOffsetRef.current = offset
    setHlsStart({ key: currentTrackKeyRef.current, offset })
  }, [])
  const hlsPauseAfterRestartRef = useRef(false)
  const hlsRestartRateRef = useRef<number | null>(null)
  const hlsPendingSeekRef = useRef<{ target: number; media: HTMLMediaElement | null } | null>(null)
  const hlsRestartPausedRef = useRef(false)
  hlsRestartPausedRef.current = hlsRestartPaused
  const restoredPauseRef = useRef(false)
  restoredPauseRef.current = restoredPause
  const resumeSuppressedRef = useRef(false)
  resumeSuppressedRef.current = resumeSuppressed
  const [nextUpOpen, setNextUpOpen] = useState(false)
  const activeRef = useRef<number | null>(null)
  const autoFullscreenTried = useRef(false)
  const restoreId = useRef<number | null>(readActiveDownload())
  const restoreTried = useRef(false)

  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const subtitleCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const rawPlayerRef = useRef<ReturnType<typeof useMediaPlayer> | null>(null)
  const requestSeekRef = useRef<(target: number) => void>(() => undefined)
  const performSeekRef = useRef<(target: number, options?: SeekOptions) => void>(() => undefined)
  const activeLibraryIdRef = useRef<string | null>(null)
  const activeStreamIdRef = useRef<number | null>(null)
  const partyRef = useRef<PartyController | null>(null)

  const storeDownload = useStableDownload(activeId)
  const download = storeDownload ?? (fallback && fallback.id === activeId ? fallback : null)
  activeStreamIdRef.current = download?.isStreaming ? download.id : null

  useEffect(() => {
    if (storeDownload && fallback?.id === activeId) setFallback(null)
  }, [activeId, fallback, storeDownload])

  const track = useMemo(
    () =>
      activeLibrary
        ? libraryTrack(activeLibrary, activeLibraryEntries)
        : download
          ? downloadTrack(download)
          : null,
    [activeLibrary, activeLibraryEntries, download],
  )
  const trackKey = track?.key ?? ''
  const initialTrackHlsOffset = initialHlsResumeOffset(track)
  currentTrackKeyRef.current = trackKey
  initialHlsOffsetRef.current = initialTrackHlsOffset
  const hlsOffset = hlsStart.key === trackKey ? hlsStart.offset : initialTrackHlsOffset
  hlsOffsetRef.current = hlsOffset

  useEffect(() => {
    const key = currentTrackKeyRef.current
    const offset = initialHlsOffsetRef.current
    hlsOffsetRef.current = offset
    hlsPauseAfterRestartRef.current = false
    hlsRestartPausedRef.current = false
    resumeSuppressedRef.current = false
    setHlsStart({ key, offset })
    setHlsBurnIn({ key, subtitleStream: null })
    setHlsBitmapKey('')
    setHlsRestartPaused(false)
    setResumeSuppressed(false)
    setHlsFallback(null)
  }, [track?.key])
  const directAudio = useDirectAudioProbe(track)

  // If the audio-track probe resolves to HLS after direct playback already
  // started, carry the current position across the source switch.
  const probeWasHls = useRef(false)
  useEffect(() => {
    const wasHls = probeWasHls.current
    probeWasHls.current = directAudio.useHls
    if (!directAudio.useHls || wasHls || !track) return
    const media = mediaRef.current
    const rate =
      media && Number.isFinite(media.playbackRate) && !isTransientRate(media)
        ? clampRate(media.playbackRate)
        : (rawPlayerRef.current?.state.rate ?? 1)
    const paused = media
      ? media.paused
      : (rawPlayerRef.current?.state.paused ?? restoredPauseRef.current)
    hlsRestartRateRef.current = rate
    hlsPauseAfterRestartRef.current = paused
    hlsRestartPausedRef.current = paused
    setHlsRestartPaused(paused)
    const resumeAt = rawPlayerRef.current?.clock.getSnapshot().currentTime ?? 0
    if (resumeAt > 5) {
      resumeSuppressedRef.current = true
      setResumeSuppressed(true)
      hlsOffsetRef.current = resumeAt
      setHlsOffset(resumeAt)
      setHlsFallback({ key: track.key })
    }
  }, [directAudio.useHls, setHlsOffset, track])

  // Renew the server-side stream lease while this browser has the stream open.
  // The lease keeps the file selected even when other tabs stream other files
  // from the same torrent; it expires automatically if the tab disappears.
  useEffect(() => {
    if (!download?.isStreaming) return
    const id = download.id
    let cancelled = false
    const heartbeat = () => {
      if (!cancelled) void api.heartbeatDownload(id).catch(() => {})
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') heartbeat()
    }
    heartbeat()
    const interval = window.setInterval(heartbeat, DOWNLOAD_HEARTBEAT_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [download?.id, download?.isStreaming])

  const { externalSubtitle, setExternalSubtitle } = useExternalSubtitle(track, addToast)
  const toggleAutoFullscreen = useCallback(() => {
    setAutoFullscreen(previous => {
      const next = !previous
      rememberAutoFullscreen(next)
      return next
    })
  }, [])
  const loadExternalSubtitle = useCallback(
    async (file: File) => {
      if (!/\.(srt|vtt|ass|ssa)$/i.test(file.name)) {
        addToast('warning', 'Choose an SRT, VTT, ASS or SSA subtitle file')
        return
      }
      try {
        const content = await file.text()
        setExternalSubtitle({ name: file.name, content })
        addToast('success', `Loaded ${file.name}`)
      } catch (error) {
        addToast('error', errorMessage(error, 'Could not read that subtitle file'))
      }
    },
    [addToast, setExternalSubtitle],
  )
  const removeExternalSubtitle = useCallback(() => setExternalSubtitle(null), [setExternalSubtitle])

  const coverTitle =
    track?.source === 'download'
      ? track.torrentName
      : track?.source === 'library'
        ? (track.library?.catalogLink?.title ?? null)
        : null
  const cover = useCover(
    coverTitle,
    track ? mediaKind(track.torrentName) : undefined,
    Boolean(coverTitle),
  )
  const video = track?.media.kind === 'video'
  const audio = track?.media.kind === 'audio'
  const fallbackActive = hlsFallback?.key === track?.key
  const useHlsSource = directAudio.useHls || fallbackActive
  const baseHlsActive = track?.media.playback === 'hls' || useHlsSource
  const hlsActive = baseHlsActive || (trackKey !== '' && hlsBitmapKey === trackKey)
  const subtitles = useSubtitleTracks(
    track,
    mediaRef,
    containerRef,
    subtitleCanvasRef,
    externalSubtitle,
    hlsActive ? hlsOffset : 0,
  )
  // Never block direct playback on the optional audio-track probe. A
  // single-audio MP4 starts immediately; if the probe later detects multiple
  // tracks on a browser without native audio-track support, the memoized
  // playback track switches to HLS and the media surface follows.
  const burnInStream = hlsBurnIn.key === trackKey ? hlsBurnIn.subtitleStream : null
  const effectiveStreamPath =
    hlsActive && track
      ? (hlsUrlFor(track, clientId, hlsOffset, burnInStream) ?? track.streamPath)
      : (track?.streamPath ?? null)
  const playbackTrack = useMemo(() => {
    if (!track) return null
    const trackWithResume =
      resumeSuppressed || (hlsActive && hlsOffset > 0.05)
        ? { ...track, resumePosition: null }
        : track
    if (
      trackWithResume.streamPath === effectiveStreamPath &&
      hlsActive === (trackWithResume.media.playback === 'hls')
    ) {
      return trackWithResume
    }
    return {
      ...trackWithResume,
      streamPath: effectiveStreamPath,
      media: {
        ...trackWithResume.media,
        playback: hlsActive ? 'hls' : trackWithResume.media.playback,
        streamPath: effectiveStreamPath,
      },
    }
  }, [effectiveStreamPath, hlsActive, hlsOffset, resumeSuppressed, track])
  const streamUrl = effectiveStreamPath

  // Bitmap subtitle tracks cannot be attached as WebVTT text tracks; switching
  // them restarts the HLS transcode at the current position so ffmpeg burns the
  // selected stream into the video.
  useEffect(() => {
    if (!trackKey) return
    if (hlsBurnIn.key !== trackKey) return
    const nextStream = subtitles.selectedBitmapStream
    if (hlsBurnIn.subtitleStream === nextStream) return
    const media = mediaRef.current
    const offset = hlsOffsetRef.current
    const current =
      media && Number.isFinite(media.currentTime)
        ? media.currentTime + offset
        : (rawPlayerRef.current?.clock.getSnapshot().currentTime ?? offset)
    const target = Number.isFinite(current) ? Math.max(0, current) : 0
    const rate =
      media && Number.isFinite(media.playbackRate) && !isTransientRate(media)
        ? clampRate(media.playbackRate)
        : (rawPlayerRef.current?.state.rate ?? 1)
    const paused = media
      ? media.paused
      : (rawPlayerRef.current?.state.paused ?? false) || restoredPauseRef.current
    hlsPauseAfterRestartRef.current = paused
    hlsRestartRateRef.current = rate
    hlsRestartPausedRef.current = paused
    setHlsRestartPaused(paused)
    resumeSuppressedRef.current = true
    setResumeSuppressed(true)
    hlsPendingSeekRef.current = null
    hlsOffsetRef.current = target
    setHlsStart({ key: trackKey, offset: target })
    if (nextStream !== null) setHlsBitmapKey(trackKey)
    setHlsBurnIn({ key: trackKey, subtitleStream: nextStream })
  }, [hlsBurnIn, subtitles.selectedBitmapStream, trackKey])

  useEffect(() => {
    const media = mediaRef.current
    if (hlsPauseAfterRestartRef.current) {
      hlsPauseAfterRestartRef.current = false
      media?.pause()
    }
    const rate = hlsRestartRateRef.current
    if (rate !== null) {
      hlsRestartRateRef.current = null
      if (Number.isFinite(rate) && rate > 0) {
        if (rawPlayerRef.current?.syncRate) rawPlayerRef.current.syncRate(rate)
        else applyRate(media, rate)
      }
    }
    hlsPendingSeekRef.current = null
  }, [streamUrl])

  const inlineVideo = !hlsActive && track?.media.playback === 'direct' && video
  const transcodePath = hlsActive && video ? streamUrl : null
  const mode: 'full' | 'mini' = location.pathname === '/player' ? 'full' : 'mini'

  const transcodeSource = hlsActive && track && streamUrl ? track.source : null
  const transcodeId =
    hlsActive && track && streamUrl
      ? track.source === 'download'
        ? (track.download?.id ?? null)
        : track.source === 'library'
          ? (track.library?.id ?? null)
          : null
      : null

  // Keep the server-side transcoder alive while this client owns the stream,
  // including while paused; release immediately when switching/closing.
  useEffect(() => {
    if (!transcodeSource || transcodeId === null) return
    const source = transcodeSource
    let cancelled = false
    const lease = () => {
      if (!cancelled) void api.leaseTranscode(source, transcodeId, clientId).catch(() => {})
    }
    const release = (keepalive = false) => {
      void api.releaseTranscode(source, transcodeId, clientId, { keepalive }).catch(() => {})
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') lease()
    }
    lease()
    const timer = window.setInterval(lease, TRANSCODE_LEASE_INTERVAL_MS)
    const onPageHide = () => release(true)
    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisible)
      release()
    }
  }, [clientId, transcodeId, transcodeSource])

  const releaseCurrentStream = useCallback(() => {
    const id = activeStreamIdRef.current
    if (id != null) void api.releaseDownloadStream(id).catch(() => {})
  }, [])

  useEffect(() => {
    const onPageHide = () => {
      const id = activeStreamIdRef.current
      if (id != null) void api.releaseDownloadStream(id, { keepalive: true }).catch(() => {})
    }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [])

  useEffect(() => {
    const id = download?.id
    if (!id || download?.media?.streamPath) return
    let cancelled = false

    const run = async () => {
      let resumeRequested = false
      let attempts = 0
      try {
        const deadline = Date.now() + PREPARE_TIMEOUT_MS
        let entry = useAppStore.getState().downloads.find(item => item.id === id)
        if (!entry) {
          const list = await api.downloads()
          if (cancelled) return
          useAppStore.getState().setDownloads(list)
          entry = list.find(item => item.id === id)
        }
        while (!cancelled && entry) {
          if (entry.media?.streamPath || entry.state === 'failed') return
          if (!entry.isStreaming) return
          if (!resumeRequested && (entry.state === 'paused' || entry.state === 'completed')) {
            resumeRequested = true
            await api.resumeDownload(id)
          }
          if (cancelled) return
          if (Date.now() >= deadline) {
            addToast('warning', 'Stream is taking too long to prepare')
            return
          }
          attempts += 1
          await new Promise(resolve => setTimeout(resolve, preparePollDelay(attempts)))
          if (cancelled) return
          const list = await api.downloads()
          if (cancelled) return
          useAppStore.getState().setDownloads(list)
          entry = list.find(item => item.id === id)
        }
      } catch (error) {
        if (!cancelled) {
          addToast('error', errorMessage(error, 'Could not prepare stream'))
        }
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [addToast, download?.id, download?.media?.streamPath])

  const queue = useMemo(() => track?.queue ?? [], [track?.queue])
  const queueIndex = queue.findIndex(file => file.index === (track?.fileIndex ?? 0))
  const hasPrev = queueIndex > 0
  const hasNext = queueIndex >= 0 && queueIndex + 1 < queue.length

  const activate = useCallback(
    (id: number | null, options?: { restored?: boolean }) => {
      if (id === null) {
        releaseCurrentStream()
        activeRef.current = null
        activeLibraryIdRef.current = null
        setActiveId(null)
        setActiveLibrary(null)
        forgetActiveDownload()
        return
      }
      if (activeRef.current !== id) releaseCurrentStream()
      if (
        activeRef.current !== id &&
        (activeRef.current !== null || activeLibraryIdRef.current !== null)
      ) {
        rawPlayerRef.current?.saveProgress(true)
      }
      if (!options?.restored) setRestoredPause(false)
      if (activeRef.current !== id) {
        activeRef.current = id
        setFallback(null)
      }
      activeLibraryIdRef.current = null
      setActiveLibrary(null)
      rememberActiveDownload(id)
      setActiveId(id)
      const state = useAppStore.getState()
      if (!state.downloads.some(item => item.id === id)) {
        void api
          .downloads()
          .then(list => useAppStore.getState().setDownloads(list))
          .catch(() => {
            // The next WebSocket snapshot will fill this in.
          })
      }
    },
    [releaseCurrentStream],
  )

  const activateLibrary = useCallback(
    (entry: LibraryEntry | null, entries?: LibraryEntry[]) => {
      if (!entry) {
        activeLibraryIdRef.current = null
        setActiveLibrary(null)
        setActiveLibraryEntries([])
        return
      }
      if (activeRef.current !== null || activeStreamIdRef.current !== null) {
        releaseCurrentStream()
      }
      if (
        activeLibraryIdRef.current !== entry.id &&
        (activeRef.current !== null || activeLibraryIdRef.current !== null)
      ) {
        rawPlayerRef.current?.saveProgress(true)
      }
      activeRef.current = null
      activeLibraryIdRef.current = entry.id
      setRestoredPause(false)
      setFallback(null)
      setActiveId(null)
      setActiveLibrary(entry)
      setActiveLibraryEntries(entries ?? [])
      forgetActiveDownload()
    },
    [releaseCurrentStream],
  )

  const restoreCandidateReady = useAppStore(state => {
    const id = restoreId.current
    return (
      id !== null && state.downloads.some(item => item.id === id && Boolean(item.media?.streamPath))
    )
  })

  // Restore the last stream after a reload, but keep it paused. If the daemon
  // restarted and the stream is gone, leave the saved download in the list
  // rather than opening an empty miniplayer.
  useEffect(() => {
    if (restoreTried.current || !booted) return
    if (activeId !== null || activeLibrary) {
      restoreTried.current = true
      return
    }
    restoreTried.current = true
    const id = restoreId.current
    if (!id) return
    if (restoreCandidateReady) {
      setRestoredPause(true)
      activate(id, { restored: true })
    } else {
      forgetActiveDownload()
    }
  }, [activate, activeId, activeLibrary, booted, restoreCandidateReady])

  const switchTo = useCallback(
    async (index: number) => {
      setNextUpOpen(false)
      rawPlayerRef.current?.saveProgress(true)
      releaseCurrentStream()
      if (track?.source === 'library' && track.libraryQueue.length > 0) {
        const nextEntry = track.libraryQueue.find((_, queueIndex) => queueIndex === index)
        if (!nextEntry) return
        activateLibrary(nextEntry, track.libraryQueue)
        if (location.pathname === '/player') {
          navigate(`/player?library=${encodeURIComponent(nextEntry.id)}`, {
            replace: true,
            state: location.state,
          })
        }
        return
      }
      if (!download) return
      try {
        const next = await api.watchFile(index)
        activeRef.current = next.id
        setRestoredPause(false)
        rememberActiveDownload(next.id)
        setFallback(next)
        setActiveId(next.id)
        if (location.pathname === '/player') {
          navigate(`/player?download=${next.id}`, { replace: true, state: location.state })
        }
      } catch (reason) {
        addToast('error', errorMessage(reason, 'Could not start playback'))
      }
    },
    [
      activateLibrary,
      addToast,
      download,
      location.pathname,
      location.state,
      navigate,
      releaseCurrentStream,
      track,
    ],
  )

  const playPrev = useCallback(() => {
    if (partyRef.current?.hasMedia) {
      partyRef.current.requestPrev()
      return
    }
    if (hasPrev) void switchTo(queue[queueIndex - 1].index)
  }, [hasPrev, queue, queueIndex, switchTo])

  const playNext = useCallback(() => {
    if (partyRef.current?.hasMedia) {
      partyRef.current.requestNext()
      return
    }
    if (hasNext) void switchTo(queue[queueIndex + 1].index)
  }, [hasNext, queue, queueIndex, switchTo])

  const hlsActiveRef = useRef(hlsActive)
  hlsActiveRef.current = hlsActive
  const partySetRate = useCallback((rate: number, options?: { transient?: boolean }) => {
    if (!Number.isFinite(rate)) return
    if (options?.transient) {
      applyTransientRate(mediaRef.current, rate, {
        restoreRate: rawPlayerRef.current?.state.rate ?? 1,
        bounds: LOCAL_RATE_BOUNDS,
      })
      return
    }
    if (rawPlayerRef.current?.syncRate) rawPlayerRef.current.syncRate(rate)
    else applyRate(mediaRef.current, rate)
  }, [])
  const partyGetPosition = useCallback(() => {
    const media = mediaRef.current
    const pending = hlsPendingSeekRef.current
    if (hlsActiveRef.current && pending && pending.media === media) {
      return Math.max(0, pending.target)
    }
    if (media && Number.isFinite(media.currentTime)) {
      const offset = hlsActiveRef.current ? hlsOffsetRef.current : 0
      return Math.max(0, media.currentTime + offset)
    }
    return Math.max(0, rawPlayerRef.current?.clock.getSnapshot().currentTime ?? 0)
  }, [])
  const partySeekTo = useCallback((target: number, options: { paused: boolean; rate: number }) => {
    performSeekRef.current(target, options)
  }, [])
  const partyPlayback = useMemo(
    () => ({ getPosition: partyGetPosition, seekTo: partySeekTo, setRate: partySetRate }),
    [partyGetPosition, partySeekTo, partySetRate],
  )
  const party = useWatchParty({ clientId, track, mediaRef, switchTo, playback: partyPlayback })
  partyRef.current = party
  const guestMediaSigRef = useRef<string | null>(null)
  const partyIsOwner = party.isOwner
  const partyIsGuest = party.isGuest
  const partyRoom = party.room
  const attachPartyMedia = party.attachCurrentMedia
  const guestLocalMedia = party.localState?.localMedia

  useEffect(() => {
    guestMediaSigRef.current = null
  }, [partyRoom?.code])

  useEffect(() => {
    if (!booted || !partyIsOwner || partyIsGuest || !partyRoom) return
    if (!track || (track.media.kind !== 'video' && track.media.kind !== 'audio')) return
    void attachPartyMedia()
  }, [attachPartyMedia, booted, partyIsGuest, partyIsOwner, partyRoom, track])

  useEffect(() => {
    if (!booted || !partyIsGuest) return
    const local = guestLocalMedia
    if (!local) return
    if (local.libraryEntry) {
      const sig = `library:${local.key}:${local.libraryEntry.id}`
      if (guestMediaSigRef.current === sig) return
      guestMediaSigRef.current = sig
      activateLibrary(
        local.libraryEntry,
        local.libraryEntries.length > 0 ? local.libraryEntries : [local.libraryEntry],
      )
      navigate(`/player?library=${encodeURIComponent(local.libraryEntry.id)}`, {
        replace: location.pathname === '/player',
      })
      return
    }
    if (local.download) {
      const sig = `download:${local.key}:${local.download.id}`
      if (guestMediaSigRef.current !== sig) {
        guestMediaSigRef.current = sig
        setFallback(local.download)
        activeRef.current = local.download.id
        activeLibraryIdRef.current = null
        setActiveLibrary(null)
        setRestoredPause(false)
        rememberActiveDownload(local.download.id)
        setActiveId(local.download.id)
        navigate(`/player?download=${local.download.id}`, {
          replace: location.pathname === '/player',
        })
      } else if (activeRef.current === local.download.id) {
        setFallback(current =>
          current && current.id === local.download?.id ? local.download : current,
        )
      }
      return
    }
    if (local.status === 'missing' || local.status === 'error') {
      const sig = `missing:${local.key}`
      if (guestMediaSigRef.current === sig) return
      guestMediaSigRef.current = sig
      rawPlayerRef.current?.pause()
      releaseCurrentStream()
      activeRef.current = null
      activeLibraryIdRef.current = null
      setRestoredPause(false)
      setActiveId(null)
      setActiveLibrary(null)
      setFallback(null)
      forgetActiveDownload()
      addToast('warning', local.error ?? 'This file is not available locally yet.')
    }
  }, [
    activateLibrary,
    addToast,
    booted,
    guestLocalMedia,
    location.pathname,
    navigate,
    partyIsGuest,
    releaseCurrentStream,
  ])

  const controlledSwitchTo = useCallback(
    (index: number) => {
      if (partyRef.current?.hasMedia) {
        partyRef.current.requestSelectByIndex(index)
        return
      }
      void switchTo(index)
    },
    [switchTo],
  )

  const dismissNextUp = useCallback(() => setNextUpOpen(false), [])
  const playNextRef = useRef(playNext)
  playNextRef.current = playNext

  useEffect(() => {
    if (!nextUpOpen) return
    const timer = window.setTimeout(() => {
      setNextUpOpen(false)
      playNextRef.current()
    }, NEXT_UP_SECONDS * 1_000)
    return () => window.clearTimeout(timer)
  }, [nextUpOpen])

  useEffect(() => {
    setNextUpOpen(false)
  }, [track?.key])

  useEffect(() => {
    if (party.hasMedia) setNextUpOpen(false)
  }, [party.hasMedia])

  const handleEnded = useCallback(() => {
    if (partyRef.current?.hasMedia) return
    if (hasNext) setNextUpOpen(true)
  }, [hasNext])

  const hlsDuration = useHlsDuration(hlsActive ? streamUrl : null)
  const player = useMediaPlayer(playbackTrack, mediaRef, {
    artworkUrl: cover?.url,
    duration: hlsDuration,
    timeOffset: hlsActive ? hlsOffset : 0,
    onEnded: handleEnded,
    onNext: playNext,
    onPrev: playPrev,
    onSeek: target => requestSeekRef.current(target),
  })
  rawPlayerRef.current = player
  const pendingSeeks = useRef(
    new Map<string, { respond: (decision: SeekDecision) => void; cancel: () => void }>(),
  )

  useEffect(() => {
    if (!player.state.error || !track || !video || hlsActive) return
    const transcodeSource = hlsUrlFor(track, clientId)
    if (!transcodeSource || track.streamPath === transcodeSource) return
    const resumeAt = player.clock.getSnapshot().currentTime
    resumeSuppressedRef.current = true
    setResumeSuppressed(true)
    if (Number.isFinite(resumeAt) && resumeAt > 0.5) {
      hlsOffsetRef.current = resumeAt
      setHlsOffset(resumeAt)
    }
    const media = mediaRef.current
    const rate =
      media && Number.isFinite(media.playbackRate) && !isTransientRate(media)
        ? clampRate(media.playbackRate)
        : (rawPlayerRef.current?.state.rate ?? 1)
    hlsRestartRateRef.current = rate
    const paused = media
      ? media.paused
      : (rawPlayerRef.current?.state.paused ?? false) || restoredPauseRef.current
    hlsPauseAfterRestartRef.current = paused
    hlsRestartPausedRef.current = paused
    setHlsRestartPaused(paused)
    setHlsFallback({ key: track.key })
    addToast('info', 'Direct playback failed; switching to compatibility mode')
  }, [addToast, clientId, hlsActive, player.clock, player.state.error, setHlsOffset, track, video])

  const shouldRestartHls = useCallback(
    (target: number) => {
      if (!hlsActive || !track) return false
      const media = mediaRef.current
      const offset = hlsOffsetRef.current
      if (!media || media.readyState < 1) return true
      // Seeking inside the already-buffered display range is instant. Any
      // other target restarts ffmpeg at the target offset; seeking into an
      // event playlist range that ffmpeg has not produced yet would stall.
      for (let index = 0; index < media.buffered.length; index += 1) {
        const start = media.buffered.start(index) + offset
        const end = media.buffered.end(index) + offset
        if (target >= start - 0.05 && target <= end - 0.25) return false
      }
      return true
    },
    [hlsActive, track],
  )

  const performSeek = useCallback(
    (target: number, options?: SeekOptions) => {
      if (!track) return
      const media = mediaRef.current
      const applyOptions = (element: HTMLMediaElement | null) => {
        if (!options || !element) return
        const rate = options.rate ?? element.playbackRate
        if (Number.isFinite(rate) && rate > 0) {
          applyRate(element, rate)
          rawPlayerRef.current?.syncRate(rate)
        }
        if (options.paused === true) {
          element.pause()
        } else if (options.paused === false && element.paused) {
          void element.play().catch(() => {
            // Autoplay policy or a source restart may require another gesture.
          })
        }
      }
      if (hlsActive) {
        let bounded = Math.max(0, target)
        // Event playlists only expose the generated prefix as media.duration;
        // clamp against the probed full duration when it is available.
        if (hlsDuration && hlsDuration > 0) {
          bounded = Math.min(bounded, Math.max(0, hlsDuration - 1))
        }
        resumeSuppressedRef.current = true
        setResumeSuppressed(true)
        if (shouldRestartHls(bounded)) {
          const paused =
            options?.paused ??
            (media ? media.paused : hlsRestartPausedRef.current || restoredPauseRef.current)
          const rate =
            options?.rate ??
            (media && Number.isFinite(media.playbackRate) && !isTransientRate(media)
              ? media.playbackRate
              : (rawPlayerRef.current?.state.rate ?? 1))
          hlsRestartRateRef.current = clampRate(rate)
          const pendingSeek = { target: bounded, media }
          hlsPendingSeekRef.current = pendingSeek
          window.setTimeout(() => {
            if (hlsPendingSeekRef.current === pendingSeek) hlsPendingSeekRef.current = null
          }, 5_000)
          hlsPauseAfterRestartRef.current = paused
          hlsRestartPausedRef.current = paused
          setHlsRestartPaused(paused)
          hlsOffsetRef.current = bounded
          setHlsOffset(bounded)
          return
        }
        rawPlayerRef.current?.seek(bounded)
        applyOptions(mediaRef.current ?? media)
        return
      }
      resumeSuppressedRef.current = true
      setResumeSuppressed(true)
      rawPlayerRef.current?.seek(target)
      applyOptions(mediaRef.current ?? media)
    },
    [hlsActive, hlsDuration, setHlsOffset, shouldRestartHls, track],
  )
  performSeekRef.current = performSeek

  const requestSeek = useCallback(
    (rawTarget: number) => {
      const activePlayer = rawPlayerRef.current
      if (!track || !activePlayer) return
      const media = mediaRef.current
      const offset = hlsActive ? hlsOffsetRef.current : 0
      const current =
        media && Number.isFinite(media.currentTime)
          ? media.currentTime + offset
          : activePlayer.clock.getSnapshot().currentTime
      const mediaDuration = media && Number.isFinite(media.duration) ? media.duration + offset : 0
      const advertised = hlsActive && hlsDuration != null && hlsDuration > 0 ? hlsDuration : null
      const duration =
        advertised != null ? advertised : Math.max(mediaDuration, activePlayer.state.duration)
      const liveDownload =
        activeId == null
          ? null
          : (useAppStore.getState().downloads.find(item => item.id === activeId) ?? null)
      const downloadedFraction =
        activeLibrary || !liveDownload?.isStreaming
          ? 1
          : liveDownload.complete || liveDownload.state === 'completed'
            ? 1
            : Math.max(0, Math.min(1, liveDownload.progress))
      const seekMargin =
        liveDownload?.isStreaming && !(liveDownload.complete || liveDownload.state === 'completed')
          ? liveDownload.totalSize > 0
            ? Math.min(0.03, Math.max(0.005, (6 * 1024 * 1024) / liveDownload.totalSize))
            : 0.01
          : 0
      const seekableFraction = Math.max(0, downloadedFraction - seekMargin)
      const knownTotal = hlsActive ? (hlsDuration ?? 0) : duration
      const hlsCeiling =
        hlsActive && knownTotal > 0
          ? Math.max(0, knownTotal - 1)
          : hlsActive
            ? Number.POSITIVE_INFINITY
            : duration
      const seekCeiling =
        duration > 0
          ? downloadedFraction < 0.999 && knownTotal > 0
            ? Math.min(knownTotal * seekableFraction, hlsCeiling)
            : hlsCeiling
          : Number.POSITIVE_INFINITY
      const target = Number.isFinite(rawTarget)
        ? Math.max(0, Math.min(rawTarget, seekCeiling))
        : current
      if (partyRef.current?.hasMedia) {
        partyRef.current.requestSeek(target)
        return
      }
      // Latest seek wins: cancel older in-flight requests/timeouts.
      for (const pending of pendingSeeks.current.values()) pending.cancel()
      pendingSeeks.current.clear()
      const requestId = makeRequestId()
      let settled = false
      const fallback = window.setTimeout(() => {
        if (!pendingSeeks.current.delete(requestId) || settled) return
        settled = true
        performSeek(target)
      }, 800)
      const cancel = () => {
        if (settled) return
        settled = true
        window.clearTimeout(fallback)
        pendingSeeks.current.delete(requestId)
      }
      pendingSeeks.current.set(requestId, {
        cancel,
        respond: decision => {
          if (settled) return
          settled = true
          window.clearTimeout(fallback)
          if (decision.allow) {
            performSeek(decision.position ?? target)
          } else {
            addToast('warning', decision.reason ?? 'Seek blocked')
          }
        },
      })
      const sent = sendLiveMessage({
        type: 'playback.seekRequest',
        requestId,
        clientId,
        sessionId: track.key,
        from: current,
        to: target,
        source: 'user',
      })
      if (!sent) {
        window.clearTimeout(fallback)
        pendingSeeks.current.delete(requestId)
        if (!settled) {
          settled = true
          performSeek(target)
        }
      }
    },
    [
      activeId,
      activeLibrary,
      addToast,
      clientId,
      hlsActive,
      hlsDuration,
      mediaRef,
      performSeek,
      track,
    ],
  )
  requestSeekRef.current = requestSeek

  type PolicyPlayer = ReturnType<typeof useMediaPlayer> & { seekToEnd: () => void }
  const policyPlayer = useMemo<PolicyPlayer>(
    () => ({
      ...player,
      toggle: () => {
        if (partyRef.current?.hasMedia) {
          partyRef.current.requestToggle()
          return
        }
        player.toggle()
      },
      seek: (time: number) => {
        if (partyRef.current?.hasMedia) {
          partyRef.current.requestSeek(time)
          return
        }
        requestSeek(time)
      },
      skip: (delta: number) => {
        const media = mediaRef.current
        const offset = hlsActive ? hlsOffsetRef.current : 0
        const current =
          media && Number.isFinite(media.currentTime)
            ? media.currentTime + offset
            : (rawPlayerRef.current?.clock.getSnapshot().currentTime ?? 0)
        if (partyRef.current?.hasMedia) {
          partyRef.current.requestSeek(current + delta)
          return
        }
        requestSeek(current + delta)
      },
      seekToEnd: () => {
        const media = mediaRef.current
        const offset = hlsActive ? hlsOffsetRef.current : 0
        const advertised = hlsActive && hlsDuration != null && hlsDuration > 0 ? hlsDuration : null
        const duration =
          advertised ??
          Math.max(
            media && Number.isFinite(media.duration) ? media.duration + offset : 0,
            rawPlayerRef.current?.state.duration ?? 0,
          )
        if (!Number.isFinite(duration) || duration <= 0) return
        const target = Math.max(0, duration - (hlsActive ? 1 : 0.1))
        if (partyRef.current?.hasMedia) {
          partyRef.current.requestSeek(target)
          return
        }
        requestSeek(target)
      },
      setRate: (rate: number) => {
        if (!Number.isFinite(rate)) return
        const next = clampRate(rate)
        if (partyRef.current?.hasMedia) {
          partyRef.current.requestRate(next)
          return
        }
        player.setRate(next)
      },
      previewRate: (rate: number) => {
        if (partyRef.current?.hasMedia) return
        player.previewRate(rate)
      },
      endPreview: () => {
        if (partyRef.current?.hasMedia) return
        player.endPreview()
      },
    }),
    [hlsActive, hlsDuration, mediaRef, player, requestSeek],
  )
  const cycleSubtitles = useCallback(() => {
    const tracks = subtitles.tracks
    if (tracks.length === 0) return
    if (!subtitles.selected) {
      subtitles.selectTrack(tracks[0].name)
      return
    }
    const index = tracks.findIndex(track => track.name === subtitles.selected)
    subtitles.selectTrack(index >= 0 && index + 1 < tracks.length ? tracks[index + 1].name : null)
  }, [subtitles])

  useEffect(
    () =>
      onLiveFrame(frame => {
        if (frame.type === 'playbackCommands' && frame.clientId === clientId) {
          for (const command of frame.commands) {
            switch (command.command) {
              case 'seek':
                performSeekRef.current(command.position)
                break
              case 'play':
                rawPlayerRef.current?.play()
                break
              case 'pause':
                rawPlayerRef.current?.pause()
                break
              case 'setRate':
                rawPlayerRef.current?.syncRate(command.rate)
                break
            }
          }
        } else if (frame.type === 'playbackSeekDecision') {
          const pending = pendingSeeks.current.get(frame.requestId)
          if (pending) {
            pendingSeeks.current.delete(frame.requestId)
            pending.respond({
              allow: frame.allow,
              position: frame.position,
              reason: frame.reason,
            })
          }
        }
      }),
    [clientId],
  )

  usePlayerShortcuts({
    enabled: mode === 'full' && Boolean(track && streamUrl && (video || audio)),
    toggle: policyPlayer.toggle,
    seek: policyPlayer.seek,
    skip: policyPlayer.skip,
    setVolume: policyPlayer.setVolume,
    volume: () => mediaRef.current?.volume ?? 1,
    toggleMute: player.toggleMute,
    toggleFullscreen: () =>
      player.toggleFullscreen(mode === 'full' ? document.documentElement : containerRef.current),
    seekToEnd: () => policyPlayer.seekToEnd(),
    togglePip: () => void player.togglePiP(),
    cycleSubtitles,
    next: playNext,
    prev: playPrev,
    setRate: policyPlayer.setRate,
    rate: () => player.state.rate,
    rateBounds: LOCAL_RATE_BOUNDS,
    rateRepeat: !party.hasMedia,
    onRateLimit: (direction, bounds) => emitPlayerHud(rateLimitText(direction, bounds)),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.fullscreenElement) void document.exitFullscreen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (location.pathname === '/player') return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
  }, [location.pathname])

  useEffect(() => {
    if (!restoredPause || player.state.paused) return
    const media = mediaRef.current
    if (!media || media.paused) return
    restoredPauseRef.current = false
    setRestoredPause(false)
  }, [mediaRef, player.state.paused, restoredPause])

  useEffect(() => {
    if (!hlsActive || player.state.paused || !hlsRestartPaused) return
    const media = mediaRef.current
    if (!media || media.paused) return
    hlsRestartPausedRef.current = false
    setHlsRestartPaused(false)
  }, [hlsActive, hlsRestartPaused, mediaRef, player.state.paused])

  useEffect(() => {
    if (!hlsActive || !streamUrl || hlsRestartPaused || restoredPause) return
    const media = mediaRef.current
    if (!media) return
    let cancelled = false
    let started = false
    const detach = () => {
      media.removeEventListener('loadedmetadata', tryPlay)
      media.removeEventListener('canplay', tryPlay)
      media.removeEventListener('pause', stop)
      media.removeEventListener('twatch:userpause', stop)
    }
    const stop = () => {
      cancelled = true
      detach()
    }
    const tryPlay = () => {
      if (cancelled || started || media.ended) return
      started = true
      // Only nudge initial playback once. Leaving readiness listeners attached
      // would restart the transcode after the user paused during buffering.
      detach()
      const result = media.play?.()
      if (result && typeof result.catch === 'function') {
        void result.catch(() => {
          // Autoplay policy may require another click; controls stay visible.
        })
      }
    }
    media.addEventListener('loadedmetadata', tryPlay)
    media.addEventListener('canplay', tryPlay)
    media.addEventListener('pause', stop)
    media.addEventListener('twatch:userpause', stop)
    if (media.readyState >= 1) tryPlay()
    return () => {
      cancelled = true
      detach()
    }
  }, [hlsActive, hlsRestartPaused, restoredPause, streamUrl])

  const saveProgress = player.saveProgress
  const deactivate = useCallback(() => {
    saveProgress(true)
    mediaRef.current?.pause()
    releaseCurrentStream()
    activeRef.current = null
    activeLibraryIdRef.current = null
    setRestoredPause(false)
    setActiveId(null)
    setActiveLibrary(null)
    setFallback(null)
    forgetActiveDownload()
  }, [releaseCurrentStream, saveProgress])

  const registerSlot = useCallback((node: HTMLDivElement | null) => setSlot(node), [])

  const dockActive = Boolean(track && streamUrl && (audio || inlineVideo || transcodePath))

  const liveMedia = useMemo(() => {
    if (!track) return null
    return {
      id: track.key,
      source: track.source,
      title: track.title,
      filename: track.media.filename,
      kind: track.media.kind,
      torrentName: track.torrentName,
      fileIndex: track.fileIndex,
      queue: track.queue.map(file => ({
        index: file.index,
        name: file.name,
        size: file.size,
      })),
    }
  }, [track])

  const liveSnapshot = useMemo<PlaybackSnapshot>(() => {
    const state = player.state
    return {
      clientId,
      sessionId: track?.key ?? 'idle',
      active: dockActive,
      media: liveMedia,
      position: 0,
      duration: state.duration,
      paused: state.paused,
      buffering: state.waiting,
      rate: state.rate,
      volume: state.volume,
      muted: state.muted,
      buffered: [],
      downloadedBytes: null,
      totalBytes: track?.download?.totalSize ?? null,
      downloadProgress: null,
      downloadSpeed: null,
      peers: null,
      subtitleTrack: subtitles.selected,
      updatedAtMs: 0,
    }
  }, [
    clientId,
    dockActive,
    liveMedia,
    player.state,
    subtitles.selected,
    track?.key,
    track?.download?.totalSize,
  ])
  const liveSnapshotRef = useRef(liveSnapshot)
  liveSnapshotRef.current = liveSnapshot

  const buildLiveSnapshot = useCallback((): PlaybackSnapshot => {
    const clock = rawPlayerRef.current?.clock.getSnapshot() ?? { currentTime: 0, buffered: [] }
    const activeDownloadId = activeRef.current
    const liveDownload =
      activeDownloadId === null
        ? null
        : (useAppStore.getState().downloads.find(item => item.id === activeDownloadId) ?? null)
    return {
      ...liveSnapshotRef.current,
      position: clock.currentTime,
      buffered: clock.buffered.map(range => ({ start: range.start, end: range.end })),
      downloadedBytes: liveDownload?.downloaded ?? null,
      totalBytes: liveDownload?.totalSize ?? liveSnapshotRef.current.totalBytes,
      downloadProgress: liveDownload?.progress ?? null,
      downloadSpeed: liveDownload?.speed ?? null,
      peers: liveDownload?.peers ?? null,
      updatedAtMs: Date.now(),
    }
  }, [])

  useEffect(() => {
    const liveSignature = (snapshot: PlaybackSnapshot) =>
      [
        snapshot.active ? 1 : 0,
        snapshot.sessionId,
        snapshot.media?.id ?? '',
        snapshot.media?.queue.length ?? 0,
        snapshot.position.toFixed(3),
        snapshot.duration.toFixed(3),
        snapshot.paused ? 1 : 0,
        snapshot.buffering ? 1 : 0,
        snapshot.rate,
        snapshot.volume,
        snapshot.muted ? 1 : 0,
        snapshot.buffered
          .map(range => `${range.start.toFixed(2)}-${range.end.toFixed(2)}`)
          .join(','),
        snapshot.downloadedBytes ?? '',
        snapshot.totalBytes ?? '',
        snapshot.downloadProgress ?? '',
        snapshot.downloadSpeed ?? '',
        snapshot.peers ?? '',
        snapshot.subtitleTrack ?? '',
        snapshot.media?.fileIndex ?? '',
      ].join('|')
    let lastSignature = ''
    const send = (force = false) => {
      const snapshot = buildLiveSnapshot()
      if (!force && !snapshot.active && lastSignature === '') return
      const signature = liveSignature(snapshot)
      if (!force && signature === lastSignature) return
      lastSignature = signature
      const now = Date.now()
      sendLiveMessage({
        type: 'playback.state',
        state: { ...snapshot, updatedAtMs: now },
      })
    }
    send(true)
    const timer = window.setInterval(() => send(), 500)
    return () => {
      window.clearInterval(timer)
      sendLiveMessage({
        type: 'playback.state',
        state: { ...buildLiveSnapshot(), active: false, paused: true, updatedAtMs: Date.now() },
      })
    }
  }, [buildLiveSnapshot, clientId])

  useEffect(() => {
    if (location.pathname !== '/player') {
      autoFullscreenTried.current = false
      return
    }
    if (!autoFullscreen || !dockActive || autoFullscreenTried.current) return
    const element = document.documentElement
    if (!element?.requestFullscreen) return
    autoFullscreenTried.current = true
    if (document.fullscreenElement) return
    void element.requestFullscreen().catch(() => {
      // Route changes are not a user gesture in every browser. Retry on the
      // first click inside the player, which is allowed to enter fullscreen.
      const retry = () => {
        element.removeEventListener('pointerdown', retry)
        if (!document.fullscreenElement) void element.requestFullscreen().catch(() => {})
      }
      element.addEventListener('pointerdown', retry, { once: true, capture: true })
    })
  }, [autoFullscreen, dockActive, location.pathname])

  useEffect(() => {
    if (mode !== 'full' || !dockActive) setChromeVisible(true)
  }, [dockActive, mode])

  const value = useMemo<PlaybackContextValue>(
    () => ({
      track: playbackTrack,
      cover,
      player: policyPlayer,
      subtitles,
      party,
      mediaRef,
      containerRef,
      subtitleCanvasRef,
      hasPrev,
      hasNext,
      playPrev,
      playNext,
      nextUpOpen,
      dismissNextUp,
      switchTo: controlledSwitchTo,
      activate,
      activateLibrary,
      deactivate,
      registerSlot,
      mode,
      streamUrl,
      dockActive,
      autoPlay: !restoredPause && !hlsRestartPaused,
      autoFullscreen,
      toggleAutoFullscreen,
      chromeVisible,
      setChromeVisible,
      externalSubtitle,
      setExternalSubtitle,
      loadExternalSubtitle,
      removeExternalSubtitle,
    }),
    [
      activate,
      activateLibrary,
      subtitleCanvasRef,
      autoFullscreen,
      chromeVisible,
      cover,
      deactivate,
      dockActive,
      externalSubtitle,
      hasNext,
      hasPrev,
      loadExternalSubtitle,
      mediaRef,
      mode,
      nextUpOpen,
      dismissNextUp,
      controlledSwitchTo,
      hlsRestartPaused,
      party,
      removeExternalSubtitle,
      streamUrl,
      playNext,
      playPrev,
      policyPlayer,
      registerSlot,
      restoredPause,
      setExternalSubtitle,
      subtitles,
      playbackTrack,
      toggleAutoFullscreen,
    ],
  )

  return (
    <PlaybackContext.Provider value={value}>
      {children}
      <PlayerDock slot={slot} playback={value} />
      <PartyOverlay
        party={party}
        duration={player.state.duration}
        chromeHidden={mode === 'full' && !chromeVisible}
      />
    </PlaybackContext.Provider>
  )
}
