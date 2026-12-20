import { createContext, useContext } from 'react'

import type { RefObject } from 'react'

import type { CoverInfo, LibraryEntry } from '@/types/api'

import type { PlaybackTrack } from './playbackTrack'
import type { useMediaPlayer } from './useMediaPlayer'
import type { ExternalSubtitle, useSubtitleTracks } from './useSubtitleTracks'
import type { PartyController } from './useWatchParty'

type MediaPlayer = ReturnType<typeof useMediaPlayer>
type Subtitles = ReturnType<typeof useSubtitleTracks>

export const NEXT_UP_SECONDS = 10

export interface PlaybackContextValue {
  track: PlaybackTrack | null
  cover: CoverInfo | null
  player: MediaPlayer
  subtitles: Subtitles
  party: PartyController
  mediaRef: RefObject<HTMLMediaElement | null>
  containerRef: RefObject<HTMLDivElement | null>
  subtitleCanvasRef: RefObject<HTMLCanvasElement | null>
  getThumbnail: (time: number) => Promise<string | null>
  getCachedThumbnail: (time: number) => string | null
  prefetchThumbnail: (time: number) => void
  hasPrev: boolean
  hasNext: boolean
  playPrev: () => void
  playNext: () => void
  nextUpOpen: boolean
  dismissNextUp: () => void
  switchTo: (index: number) => void
  activate: (id: number | null) => void
  activateLibrary: (entry: LibraryEntry | null, entries?: LibraryEntry[]) => void
  deactivate: () => void
  registerSlot: (node: HTMLDivElement | null) => void
  mode: 'full' | 'mini'
  streamUrl: string | null
  dockActive: boolean
  autoPlay: boolean
  autoFullscreen: boolean
  toggleAutoFullscreen: () => void
  externalSubtitle: ExternalSubtitle | null
  setExternalSubtitle: (subtitle: ExternalSubtitle | null) => void
  loadExternalSubtitle: (file: File) => void
  removeExternalSubtitle: () => void
}

export const PlaybackContext = createContext<PlaybackContextValue | null>(null)

export function usePlayback(): PlaybackContextValue {
  const context = useContext(PlaybackContext)
  if (!context) throw new Error('usePlayback must be used inside PlaybackProvider')
  return context
}
