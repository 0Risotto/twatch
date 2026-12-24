import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Eye } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fileKind } from '@/lib/fileIcons'

import { useAppStore } from '@/store/app'
import { useStableDownload } from '@/store/useStableDownload'

import { usePlayback } from '@/features/player/playbackContext'
import { downloadTrack } from '@/features/player/playbackTrack'
import { useDirectAudioProbe } from '@/features/player/useDirectAudioProbe'
import { usePlayerHeading } from '@/features/player/usePlayerHeading'

import { PlayerEmptyState } from './player/PlayerEmptyState'
import { PlayerSlot } from './player/PlayerSlot'

export function PlayerPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const addToast = useAppStore(state => state.addToast)
  const {
    track: activeTrack,
    cover,
    player,
    activate,
    activateLibrary,
    deactivate,
    registerSlot,
    streamUrl: playbackStreamUrl,
    chromeVisible,
  } = usePlayback()

  const requestedId = Number(params.get('download')) || null
  const requestedLibraryId = params.get('library')

  const library = useQuery({
    queryKey: ['library'],
    queryFn: api.library,
    enabled: Boolean(requestedLibraryId),
    staleTime: 0,
  })
  const libraryEntry =
    (requestedLibraryId && library.data?.find(entry => entry.id === requestedLibraryId)) || null

  const autoId = useAppStore(state => {
    if (requestedId || requestedLibraryId || activeTrack) return null
    const list = state.downloads
    return (
      (list.find(item => item.media.streamPath) ?? list.find(item => item.isStreaming))?.id ?? null
    )
  })
  const autoDownload = useStableDownload(autoId)

  useEffect(() => {
    if (requestedId) activate(requestedId)
  }, [activate, requestedId])

  useEffect(() => {
    if (libraryEntry) activateLibrary(libraryEntry, library.data)
  }, [activateLibrary, library.data, libraryEntry])

  useEffect(() => {
    if (!requestedLibraryId || libraryEntry) return
    const activeIsRequested =
      activeTrack?.source === 'library' && activeTrack.library?.id === requestedLibraryId
    if (activeIsRequested) {
      if (!library.isLoading) deactivate()
      return
    }
    if (activeTrack) deactivate()
  }, [activeTrack, deactivate, library.isLoading, libraryEntry, requestedLibraryId])

  useEffect(() => {
    if (autoId) activate(autoId)
  }, [activate, autoId])

  const requestedDownload = useStableDownload(requestedId)
  const resumeRequestedStream =
    requestedDownload?.isStreaming === true && requestedDownload.state === 'paused'
      ? requestedDownload.id
      : null
  useEffect(() => {
    if (resumeRequestedStream === null) return
    void api.resumeDownload(resumeRequestedStream).catch(error => {
      addToast('error', error instanceof Error ? error.message : 'Could not resume stream')
    })
  }, [addToast, resumeRequestedStream])

  const track = requestedLibraryId
    ? activeTrack?.source === 'library' && activeTrack.library?.id === requestedLibraryId
      ? activeTrack
      : null
    : requestedDownload
      ? downloadTrack(requestedDownload)
      : (activeTrack ?? (autoDownload ? downloadTrack(autoDownload) : null))

  const download = track?.download ?? null
  const directAudio = useDirectAudioProbe(track)
  const streamUrl = playbackStreamUrl ?? track?.streamPath ?? null
  const preparingDraft = Boolean(download) && !streamUrl && download?.state !== 'failed'
  const liveDownload = useAppStore(
    useShallow(state => {
      if (!preparingDraft || !download) return null
      const item = state.downloads.find(candidate => candidate.id === download.id)
      if (!item) return null
      return {
        progress: item.progress,
        speed: item.speed,
        peers: item.peers,
        etaSeconds: item.etaSeconds,
        state: item.state,
      }
    }),
  )
  const displayDownload = download && liveDownload ? { ...download, ...liveDownload } : download
  const displayTrack =
    track && displayDownload && displayDownload !== download
      ? { ...track, download: displayDownload }
      : track
  const kind = fileKind(displayTrack?.media.filename ?? '')
  const video = displayTrack?.media.kind === 'video'
  const audio = displayTrack?.media.kind === 'audio'
  const image = displayTrack?.media.kind === 'image'
  const previewable = video || audio || image
  const preparing = Boolean(displayDownload) && !streamUrl && displayDownload?.state !== 'failed'
  const probingAudio = directAudio.pending
  const waitingForPeers =
    Boolean(displayDownload) && displayDownload?.peers === 0 && displayDownload?.speed === 0
  const error = Boolean(displayTrack) && (player.state.error || displayDownload?.state === 'failed')
  const dockActive = Boolean(displayTrack && streamUrl && (video || audio) && !error)
  const heading = usePlayerHeading(displayTrack)

  const chromeRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (chromeVisible) return
    const active = document.activeElement
    if (active instanceof HTMLElement && chromeRef.current?.contains(active)) active.blur()
  }, [chromeVisible])

  const goBack = () => {
    const from = (location.state as { from?: string } | null)?.from
    const leave = () => {
      if (from) {
        navigate(from)
        return
      }
      if (window.history.length > 1) navigate(-1)
      else navigate(track?.source === 'library' ? '/library' : '/downloads')
    }
    if (document.fullscreenElement) {
      void document
        .exitFullscreen()
        .catch(() => undefined)
        .finally(leave)
      return
    }
    leave()
  }

  const copyStream = async () => {
    if (!streamUrl) return
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${streamUrl}`)
      addToast('success', 'Stream URL copied')
    } catch {
      addToast('warning', 'Clipboard is unavailable')
    }
  }

  if (!track) {
    return (
      <div className="min-h-dvh bg-[var(--bg)] px-4 py-6 sm:px-6 lg:px-8">
        <PlayerEmptyState />
      </div>
    )
  }

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-black">
      <PlayerSlot
        track={displayTrack!}
        kind={kind}
        streamUrl={streamUrl}
        coverUrl={cover?.url ?? null}
        audio={audio}
        image={image}
        previewable={previewable}
        dockActive={dockActive}
        preparing={preparing}
        probingAudio={probingAudio}
        waitingForPeers={waitingForPeers}
        error={error}
        fullPage
        player={player}
        onRegisterSlot={registerSlot}
        onCopy={() => void copyStream()}
      />

      <div
        ref={chromeRef}
        data-player-chrome
        aria-hidden={!chromeVisible}
        inert={!chromeVisible}
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start gap-3 bg-gradient-to-b from-black/80 via-black/30 to-transparent p-5 transition-opacity duration-200 sm:p-7',
          chromeVisible ? 'opacity-100' : 'opacity-0',
        )}
      >
        <button
          type="button"
          onClick={goBack}
          aria-label="Back"
          tabIndex={chromeVisible ? 0 : -1}
          className={cn(
            'grid size-11 shrink-0 place-items-center text-white transition-opacity hover:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 sm:size-12',
            chromeVisible ? 'pointer-events-auto' : 'pointer-events-none',
          )}
        >
          <ArrowLeft className="size-7 stroke-[2.5] sm:size-8" />
        </button>
        <div className="min-w-0 pt-0.5">
          <h1 className="truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] text-white sm:text-[28px]">
            {heading.title}
          </h1>
          {heading.subtitle && (
            <p className="mt-0.5 truncate text-xs font-medium text-white/55 sm:text-sm">
              {heading.subtitle}
            </p>
          )}
        </div>
        {streamUrl && !previewable && (
          <div
            className={cn(
              'ml-auto flex items-center gap-2',
              chromeVisible ? 'pointer-events-auto' : 'pointer-events-none',
            )}
          >
            <a
              href={streamUrl}
              target="_blank"
              rel="noreferrer"
              tabIndex={chromeVisible ? 0 : -1}
              className="flex h-10 items-center gap-2 rounded-full border border-white/15 bg-black/45 px-4 text-[13px] text-white/80 backdrop-blur transition-colors hover:bg-black/70 hover:text-white"
            >
              <Eye className="size-4" />
              Open file
            </a>
          </div>
        )}
      </div>
    </div>
  )
}
