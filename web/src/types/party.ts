import type { DownloadSnapshot, LibraryEntry } from '@/types/api'

export type PartyStatus =
  'playing' | 'paused' | 'buffering' | 'loading' | 'ready' | 'unavailable' | 'offline'

export interface PartyQueueItem {
  index: number
  name: string
  size: number
}

export interface PartyTorrentFallback {
  url: string
  torrentName: string
  fileIndex: number
}

export type PartyMediaSource =
  | { kind: 'torrent'; url: string; torrentName: string }
  | {
      kind: 'localFile'
      fingerprint: string
      fileName: string
      fileSize: number
      torrent?: PartyTorrentFallback | null
    }

export interface PartyMedia {
  title: string
  subtitle: string
  filename: string
  queue: PartyQueueItem[]
  source: PartyMediaSource
}

export interface PartyPlayback {
  revision: number
  queueIndex: number
  paused: boolean
  position: number
  rate: number
  updatedAtMs: number
  executeAtMs: number
}

export interface PartyParticipant {
  clientId: string
  name: string
  position: number
  bufferedAhead: number
  queueIndex: number
  status: PartyStatus
  revision: number
  driftSeconds: number
  ready: boolean
  localReady: boolean
  downloadProgress: number
  rate?: number | null
  updatedAtMs: number
  isOwner: boolean
}

export interface PartyWaiting {
  clientId: string
  name: string
  status: PartyStatus
  driftSeconds: number
  localReady: boolean
  downloadProgress: number
  rate?: number | null
}

export type PartyAction =
  | { kind: 'play' }
  | { kind: 'pause' }
  | { kind: 'seek'; position: number }
  | { kind: 'setRate'; rate: number }
  | { kind: 'next' }
  | { kind: 'prev' }
  | { kind: 'select'; queueIndex: number }
  | { kind: 'cancelPending' }
  | { kind: 'forcePending' }

export interface PartyPendingAction {
  id: string
  requestedBy: string
  requestedByName: string
  action: PartyAction
  automatic: boolean
  createdAtMs: number
  expiresAtMs: number
  waitingFor: PartyWaiting[]
}

export interface PartyRoomSnapshot {
  code: string
  ownerId: string
  media: PartyMedia | null
  playback: PartyPlayback
  participants: PartyParticipant[]
  pending: PartyPendingAction | null
  createdAtMs: number
  serverTimeMs: number
}

export type PartyEvent =
  | { type: 'snapshot'; room: PartyRoomSnapshot }
  | { type: 'closed'; code: string; reason: string }
  | { type: 'error'; message: string }

export interface PartyInvite {
  token: string
  path: string
  url: string | null
}

export interface GuestLocalMedia {
  key: string
  status: 'ready' | 'downloading' | 'missing' | 'error'
  progress: number
  error: string | null
  download: DownloadSnapshot | null
  libraryEntry: LibraryEntry | null
  libraryEntries: LibraryEntry[]
  queueIndex: number
  queue: PartyQueueItem[]
}

export interface PartyLocalState {
  enabled: boolean
  role: 'host' | 'guest' | null
  code: string | null
  remoteUrl: string | null
  room: PartyRoomSnapshot | null
  localMedia: GuestLocalMedia | null
  error: string | null
  serverTimeMs: number
}
