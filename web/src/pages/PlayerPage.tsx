import { useEffect } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Copy, Eye } from 'lucide-react'

import { api } from '@/lib/api'
import { fileKind } from '@/lib/fileIcons'
import { formatBytes } from '@/lib/format'

import { useAppStore } from '@/store/app'

import { usePlayback } from '@/features/player/playbackContext'
import { downloadTrack } from '@/features/player/playbackTrack'
import { hlsUrlFor, useDirectAudioProbe } from '@/features/player/useDirectAudioProbe'

import { PlayerEmptyState } from './player/PlayerEmptyState'
import { PlayerSlot } from './player/PlayerSlot'

export function PlayerPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const downloads = useAppStore(state => state.downloads)
  const addToast = useAppStore(state => state.addToast)
  const {
    track: activeTrack,
    cover,
    player,
    activate,
    activateLibrary,
    deactivate,
    registerSlot,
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

  const autoDownload =
    !requestedId && !requestedLibraryId && !activeTrack
      ? (downloads.find(item => item.media.streamPath) ??
        downloads.find(item => item.isStreaming) ??
        null)
      : null
  const autoId = autoDownload?.id ?? null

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

  const requestedDownload = requestedId ? downloads.find(item => item.id === requestedId) : null
  const track = requestedLibraryId
    ? activeTrack?.source === 'library' && activeTrack.library?.id === requestedLibraryId
      ? activeTrack
      : null
    : requestedDownload
      ? downloadTrack(requestedDownload)
      : (activeTrack ?? (autoDownload ? downloadTrack(autoDownload) : null))

  const download = track?.download ?? null
  const directAudio = useDirectAudioProbe(track)
  const streamUrl = directAudio.pending
    ? null
    : directAudio.useHls && track
      ? hlsUrlFor(track)
      : (track?.streamPath ?? null)
  const kind = fileKind(track?.media.filename ?? '')
  const video = track?.media.kind === 'video'
  const audio = track?.media.kind === 'audio'
  const image = track?.media.kind === 'image'
  const previewable = video || audio || image
  const preparing =
    Boolean(directAudio.pending) ||
    (Boolean(download) && !streamUrl && download?.state !== 'failed')
  const probingAudio = directAudio.pending
  const waitingForPeers = Boolean(download) && download?.peers === 0 && download?.speed === 0
  const error = Boolean(track) && (player.state.error || download?.state === 'failed')
  const dockActive = Boolean(track && streamUrl && (video || audio) && !error)

  const goBack = () => {
    const from = (location.state as { from?: string } | null)?.from
    if (from) {
      navigate(from)
      return
    }
    if (window.history.length > 1) navigate(-1)
    else navigate(track?.source === 'library' ? '/library' : '/downloads')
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
        track={track}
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
          <h1 className="truncate text-base font-semibold text-white sm:text-lg">{track.title}</h1>
          <p className="mt-1 truncate text-xs text-white/55 sm:text-[13px]">
            {track.subtitle} · {formatBytes(track.size)}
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
