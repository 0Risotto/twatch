import { useEffect } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Copy, Eye } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'

import { api } from '@/lib/api'
import { fileKind } from '@/lib/fileIcons'
import { formatBytes } from '@/lib/format'

import { useAppStore } from '@/store/app'
import { useStableDownload } from '@/store/useStableDownload'

import { usePlayback } from '@/features/player/playbackContext'
import { downloadTrack } from '@/features/player/playbackTrack'
import { useDirectAudioProbe } from '@/features/player/useDirectAudioProbe'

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

      <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start gap-4 bg-gradient-to-b from-black/80 via-black/30 to-transparent p-5 sm:p-7">
        <button
          type="button"
          onClick={goBack}
          aria-label="Back"
          className="pointer-events-auto grid size-10 shrink-0 place-items-center rounded-full border border-white/15 bg-black/45 text-white/80 backdrop-blur transition-colors hover:bg-black/70 hover:text-white"
        >
          <ArrowLeft className="size-[18px]" />
        </button>
        <div className="min-w-0 pt-0.5">
          <h1 className="truncate text-base font-semibold text-white sm:text-lg">
            {displayTrack?.title}
          </h1>
          <p className="mt-1 truncate text-xs text-white/55 sm:text-[13px]">
            {displayTrack?.subtitle} · {formatBytes(displayTrack?.size ?? 0)}
          </p>
        </div>
        <div className="pointer-events-auto ml-auto flex items-center gap-2">
          {streamUrl && (
            <button
              type="button"
              onClick={() => void copyStream()}
              aria-label="Copy stream URL"
              title="Copy stream URL"
              className="grid size-10 place-items-center rounded-full border border-white/15 bg-black/45 text-white/75 backdrop-blur transition-colors hover:bg-black/70 hover:text-white"
            >
              <Copy className="size-[18px]" />
            </button>
          )}
          {streamUrl && !previewable && (
            <a
              href={streamUrl}
              target="_blank"
              rel="noreferrer"
              className="flex h-10 items-center gap-2 rounded-full border border-white/15 bg-black/45 px-4 text-[13px] text-white/80 backdrop-blur transition-colors hover:bg-black/70 hover:text-white"
            >
              <Eye className="size-4" />
              Open file
            </a>
          )}
        </div>
      </div>
    </div>
  )
}
