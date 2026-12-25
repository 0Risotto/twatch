import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { RefObject } from 'react'

import type {
  PartyAction,
  PartyEvent,
  PartyLocalState,
  PartyPendingAction,
  PartyPlayback,
  PartyRoomSnapshot,
  PartyStatus,
} from '@/types/party'

import { api } from '@/lib/api'
import {
  applyRate,
  applyTransientRate,
  clampRate,
  formatRate,
  isTransientRate,
} from '@/lib/playbackRate'

import { useAppStore } from '@/store/app'

import type { PlaybackTrack } from './playbackTrack'

const PARTY_NAME_KEY = 'twatch.party-name'
const PARTY_CLIENT_ID_KEY = 'twatch.party-client-id'

function readPartyClientId(fallback: string): string {
  try {
    const existing = window.sessionStorage.getItem(PARTY_CLIENT_ID_KEY)
    if (existing) return existing
    const next =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${fallback}-${Date.now().toString(36)}`
    window.sessionStorage.setItem(PARTY_CLIENT_ID_KEY, next)
    return next
  } catch {
    return fallback
  }
}

function readPartyName(clientId: string): string {
  try {
    const stored = window.localStorage.getItem(PARTY_NAME_KEY)
    if (stored?.trim()) return stored.trim().slice(0, 32)
  } catch {
    // Best-effort persistence.
  }
  const suffix =
    clientId
      .replace(/[^a-z0-9]/gi, '')
      .slice(0, 4)
      .toUpperCase() || 'USER'
  return `Viewer ${suffix}`
}

function rememberPartyName(name: string): void {
  try {
    window.localStorage.setItem(PARTY_NAME_KEY, name)
  } catch {
    // Best-effort persistence.
  }
}

function queueIndexOfTrack(track: PlaybackTrack | null, room: PartyRoomSnapshot | null): number {
  if (!track) return -1
  if (room?.media?.source.kind === 'localFile') return 0
  if (track.queue.length === 0) return 0
  const position = track.queue.findIndex(file => file.index === track.fileIndex)
  return position >= 0 ? position : 0
}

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

function targetPosition(playback: PartyPlayback, serverNowMs: number): number {
  if (playback.paused) return playback.position
  const anchor = playback.executeAtMs > 0 ? playback.executeAtMs : playback.updatedAtMs
  if (serverNowMs <= anchor) return playback.position
  return playback.position + ((serverNowMs - anchor) / 1000) * playback.rate
}

function describeAction(action: PartyAction): string {
  switch (action.kind) {
    case 'seek':
      return `seek to ${Math.floor(action.position / 60)}:${String(
        Math.floor(action.position % 60),
      ).padStart(2, '0')}`
    case 'setRate':
      return `change speed to ${formatRate(action.rate)}`
    case 'next':
      return 'skip to the next episode'
    case 'prev':
      return 'go to the previous episode'
    case 'select':
      return `switch to episode ${action.queueIndex + 1}`
    case 'play':
      return 'play'
    case 'pause':
      return 'pause'
    case 'cancelPending':
      return 'cancel the pending change'
    case 'forcePending':
      return 'force the pending change'
  }
}

export interface PartyController {
  enabled: boolean
  room: PartyRoomSnapshot | null
  localState: PartyLocalState | null
  connected: boolean
  busy: boolean
  name: string
  setName: (name: string) => void
  createRoom: () => Promise<void>
  joinRoom: (inviteLink: string) => Promise<void>
  leaveRoom: () => Promise<void>
  requestToggle: () => void
  requestPlay: () => void
  requestPause: () => void
  requestSeek: (position: number) => void
  requestRate: (rate: number) => void
  requestNext: () => void
  requestPrev: () => void
  requestSelectByIndex: (index: number) => void
  requestSelectQueueIndex: (queueIndex: number) => void
  cancelPending: () => void
  forcePending: () => void
  resyncNow: () => void
  rescanLocal: () => Promise<void>
  isActive: boolean
  hasMedia: boolean
  isOwner: boolean
  isGuest: boolean
  attachCurrentMedia: () => Promise<void>
  self: PartyRoomSnapshot['participants'][number] | null
  pending: PartyPendingAction | null
  pendingLabel: string | null
  describeAction: (action: PartyAction) => string
}

export interface PartyPlaybackAdapter {
  /** Current position on the shared source/display timeline (includes HLS offset). */
  getPosition: () => number
  /** Seek on the shared timeline through the player's HLS-aware seek path. */
  seekTo: (target: number, options: { paused: boolean; rate: number }) => void
  /** Apply the room base rate, or a short-lived drift nudge that must not persist. */
  setRate?: (rate: number, options?: { transient?: boolean }) => void
}

interface UseWatchPartyOptions {
  clientId: string
  track: PlaybackTrack | null
  mediaRef: RefObject<HTMLMediaElement | null>
  switchTo: (index: number) => void | Promise<void>
  playback: PartyPlaybackAdapter
}

export function useWatchParty({
  clientId,
  track,
  mediaRef,
  switchTo,
  playback,
}: UseWatchPartyOptions): PartyController {
  const enabled = useAppStore(state => state.config?.watchPartyEnabled ?? false)
  const addToast = useAppStore(state => state.addToast)
  const [partyClientId] = useState(() => readPartyClientId(clientId))
  const [name, setNameState] = useState(() => readPartyName(partyClientId))
  const [room, setRoom] = useState<PartyRoomSnapshot | null>(null)
  const [localState, setLocalState] = useState<PartyLocalState | null>(null)
  const [connected, setConnected] = useState(false)
  const [busy, setBusy] = useState(false)
  const roomRef = useRef<PartyRoomSnapshot | null>(null)
  const localStateRef = useRef<PartyLocalState | null>(null)
  const localStateSignatureRef = useRef('')
  const trackRef = useRef(track)
  const switchToRef = useRef(switchTo)
  const playbackRef = useRef(playback)
  const addToastRef = useRef(addToast)
  const wsRef = useRef<WebSocket | null>(null)
  const offsetRef = useRef(0)
  const appliedRevisionRef = useRef(0)
  const pendingApplyTimerRef = useRef<number | null>(null)
  const pendingApplyRevisionRef = useRef<number | null>(null)
  const lastHardSeekRef = useRef(0)
  const appliedBaseRateRef = useRef<number | null>(null)
  const switchingQueueRef = useRef<string | null>(null)
  const switchingQueueAtRef = useRef(0)
  const attachingRef = useRef<string | null>(null)
  const applyNowRef = useRef<(() => void) | null>(null)
  trackRef.current = track
  switchToRef.current = switchTo
  playbackRef.current = playback
  addToastRef.current = addToast
  localStateRef.current = localState

  const updateRoom = useCallback((next: PartyRoomSnapshot | null) => {
    if (next?.code !== roomRef.current?.code) {
      appliedRevisionRef.current = 0
      lastHardSeekRef.current = 0
      appliedBaseRateRef.current = null
      pendingApplyRevisionRef.current = null
      if (pendingApplyTimerRef.current !== null) {
        window.clearTimeout(pendingApplyTimerRef.current)
        pendingApplyTimerRef.current = null
      }
    }
    roomRef.current = next
    if (next) offsetRef.current = next.serverTimeMs - Date.now()
    setRoom(next)
  }, [])

  const sendMessage = useCallback((payload: unknown): boolean => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    try {
      ws.send(JSON.stringify(payload))
      return true
    } catch {
      return false
    }
  }, [])

  const sendCommand = useCallback(
    (action: PartyAction) => {
      const current = roomRef.current
      if (!current) return
      if (!current.media && action.kind !== 'cancelPending' && action.kind !== 'forcePending') {
        return
      }
      if (!sendMessage({ type: 'command', action })) {
        addToastRef.current('warning', 'Watch party connection is not ready')
      }
    },
    [sendMessage],
  )

  const applyRoomPlayback = useCallback(
    (snapshot: PartyRoomSnapshot, force = false) => {
      const roomMedia = snapshot.media
      if (!roomMedia) return
      const media = mediaRef.current
      const currentTrack = trackRef.current
      const playback = snapshot.playback
      const now = Date.now() + offsetRef.current
      const executeAt = playback.executeAtMs > 0 ? playback.executeAtMs : playback.updatedAtMs

      // Commands are scheduled slightly ahead so both peers change state at the
      // same point on the shared host timeline.
      if (!force && executeAt > now + 8) {
        if (pendingApplyRevisionRef.current !== playback.revision) {
          if (pendingApplyTimerRef.current !== null) {
            window.clearTimeout(pendingApplyTimerRef.current)
          }
          pendingApplyRevisionRef.current = playback.revision
          pendingApplyTimerRef.current = window.setTimeout(
            () => {
              pendingApplyTimerRef.current = null
              pendingApplyRevisionRef.current = null
              applyNowRef.current?.()
            },
            Math.max(0, executeAt - now),
          )
        }
        return
      }
      if (pendingApplyTimerRef.current !== null) {
        window.clearTimeout(pendingApplyTimerRef.current)
        pendingApplyTimerRef.current = null
        pendingApplyRevisionRef.current = null
      }

      const targetQueueIndex = playback.queueIndex
      const targetItem = roomMedia.queue[targetQueueIndex]
      if (!targetItem) return
      const isGuest = localStateRef.current?.role === 'guest'
      const localQueueIndex = queueIndexOfTrack(currentTrack, snapshot)
      if (localQueueIndex !== targetQueueIndex) {
        if (isGuest) return
        const token = `${snapshot.code}:${targetQueueIndex}`
        if (
          currentTrack &&
          (switchingQueueRef.current !== token || Date.now() - switchingQueueAtRef.current > 5_000)
        ) {
          switchingQueueRef.current = token
          switchingQueueAtRef.current = Date.now()
          void Promise.resolve(switchToRef.current(targetItem.index)).catch(() => {
            switchingQueueRef.current = null
          })
        }
        return
      }
      switchingQueueRef.current = null
      if (!media || media.readyState < 1) return

      const adapter = playbackRef.current
      const baseRate = clampRate(playback.rate)
      const applyMediaRate = (rate: number, transient = false) => {
        const next = clampRate(rate)
        if (adapter.setRate) {
          adapter.setRate(transient ? rate : next, { transient })
          return
        }
        if (transient) {
          applyTransientRate(media, rate, { restoreRate: baseRate })
        } else {
          applyRate(media, next)
        }
      }
      const effectiveNow = Date.now() + offsetRef.current
      const target = Math.max(0, targetPosition(playback, effectiveNow))
      if (
        appliedBaseRateRef.current == null ||
        Math.abs(appliedBaseRateRef.current - baseRate) > 0.001
      ) {
        // Apply the room's base rate synchronously before any drift nudge so
        // a rate change lands exactly even when the apply timer is late.
        appliedBaseRateRef.current = baseRate
        applyMediaRate(baseRate)
      }
      if (playback.paused) {
        if (!media.paused) media.pause()
        if (!isTransientRate(media) && Math.abs(media.playbackRate - baseRate) > 0.001) {
          applyMediaRate(baseRate)
        }
        if (force || Math.abs(adapter.getPosition() - target) > 0.25) {
          adapter.seekTo(target, { paused: true, rate: baseRate })
        }
        appliedRevisionRef.current = playback.revision
        return
      }

      const drift = target - adapter.getPosition()
      const wallNow = Date.now()
      if (force || Math.abs(drift) > 1.25) {
        if (force || wallNow - lastHardSeekRef.current > 1_200) {
          adapter.seekTo(target, { paused: false, rate: baseRate })
          lastHardSeekRef.current = wallNow
          appliedRevisionRef.current = playback.revision
          return
        }
        applyMediaRate(baseRate)
      } else if (media.readyState >= 3 && !media.paused && Math.abs(drift) > 0.25) {
        const nudge = drift > 0 ? 1.03 : 0.97
        // The transient setter restores the base rate automatically if the
        // room closes or no further tick arrives.
        applyMediaRate(baseRate * nudge, true)
      } else if (media.readyState < 3 || Math.abs(drift) <= 0.25) {
        if (isTransientRate(media) || Math.abs(media.playbackRate - baseRate) > 0.001) {
          applyMediaRate(baseRate)
        }
      }
      if (media.paused) {
        void media.play().catch(() => {
          // Autoplay can require a direct gesture; the party panel exposes a
          // resync button and the heartbeat reports paused until it starts.
        })
      }
      appliedRevisionRef.current = playback.revision
    },
    [mediaRef],
  )

  const applyNow = useCallback(() => {
    const snapshot = roomRef.current
    if (snapshot) applyRoomPlayback(snapshot)
  }, [applyRoomPlayback])
  applyNowRef.current = applyNow

  // Connect the local party socket while a room is active. Host sockets attach
  // directly to the local room; guest sockets proxy to the remote host session.
  useEffect(() => {
    const code = room?.code
    if (!code) {
      const existing = wsRef.current
      wsRef.current = null
      existing?.close()
      setConnected(false)
      return
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(
      `${protocol}//${window.location.host}/api/party/ws?code=${encodeURIComponent(code)}&clientId=${encodeURIComponent(partyClientId)}`,
    )
    wsRef.current = socket
    socket.onopen = () => {
      if (wsRef.current === socket) setConnected(true)
    }
    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data as string) as PartyEvent
        if (message.type === 'snapshot') {
          updateRoom(message.room)
          applyNowRef.current?.()
        } else if (message.type === 'closed') {
          if (wsRef.current === socket) wsRef.current = null
          updateRoom(null)
          setLocalState(null)
          setConnected(false)
          applyNowRef.current = null
          socket.close()
          addToastRef.current('info', message.reason || 'Watch party ended')
        } else if (message.type === 'error') {
          addToastRef.current('warning', message.message)
        }
      } catch {
        // Ignore malformed frames.
      }
    }
    socket.onclose = () => {
      if (wsRef.current === socket) {
        wsRef.current = null
        setConnected(false)
        if (roomRef.current?.code === code) {
          updateRoom(null)
          setLocalState(null)
          addToastRef.current('warning', 'Disconnected from the watch party')
        }
      }
    }
    return () => {
      if (wsRef.current === socket) {
        wsRef.current = null
        setConnected(false)
      }
      socket.close()
    }
  }, [partyClientId, room?.code, updateRoom])

  // Apply remote timeline changes as soon as a snapshot arrives.
  useEffect(() => {
    if (!room) return
    applyRoomPlayback(room)
  }, [
    applyRoomPlayback,
    room,
    room?.playback.paused,
    room?.playback.position,
    room?.playback.queueIndex,
    room?.playback.rate,
    room?.playback.revision,
  ])

  // Poll local guest state so local media resolution/download progress stays
  // visible and can be handed to the local player.
  const roomCode = room?.code ?? null
  useEffect(() => {
    if (!enabled || !roomCode) {
      localStateSignatureRef.current = ''
      setLocalState(null)
      return
    }
    let cancelled = false
    const poll = async () => {
      try {
        const state = await api.partyState()
        if (cancelled) return
        // serverTimeMs changes every poll; compare the meaningful payload so an
        // unchanged room does not rerender the provider/context at 2.5 Hz.
        const { serverTimeMs: _serverTimeMs, ...stable } = state
        const signature = JSON.stringify(stable)
        if (signature === localStateSignatureRef.current) return
        localStateSignatureRef.current = signature
        setLocalState(state)
      } catch {
        // The next poll or party socket frame will recover.
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 800)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [enabled, roomCode])

  // Drift correction and participant progress heartbeats.
  useEffect(() => {
    if (!roomCode) return
    const tick = () => {
      const snapshot = roomRef.current
      if (!snapshot) return
      applyRoomPlayback(snapshot)
      const currentTrack = trackRef.current
      const media = mediaRef.current
      const localMedia = localStateRef.current?.localMedia ?? null
      const localQueueIndex = queueIndexOfTrack(currentTrack, snapshot)
      const targetQueueIndex = snapshot.media ? snapshot.playback.queueIndex : -1
      let status: PartyStatus
      let downloadProgress: number
      let localReady = false
      if (!currentTrack) {
        if (localMedia?.status === 'missing' || localMedia?.status === 'error') {
          status = 'unavailable'
        } else {
          status = 'loading'
        }
        downloadProgress = localMedia?.progress ?? 0
      } else if (!media) {
        status = 'loading'
        downloadProgress = localMedia?.progress ?? 0
      } else if (media.error) {
        status = 'unavailable'
        downloadProgress = localMedia?.progress ?? 0
      } else if (localQueueIndex !== targetQueueIndex) {
        status = 'loading'
        downloadProgress = localMedia?.progress ?? 0
      } else if (media.readyState < 1) {
        status = 'loading'
        downloadProgress = localMedia?.progress ?? 0
      } else {
        const ahead = measureBufferAhead(media)
        if (currentTrack.source === 'library') {
          downloadProgress = 1
          localReady =
            currentTrack.media.playback === 'hls'
              ? media.readyState >= 2 || ahead >= 0.25
              : media.readyState >= 1
        } else {
          const dl = currentTrack.download
          downloadProgress = dl?.complete ? 1 : Math.max(0, dl?.progress ?? 0)
          localReady =
            Boolean(currentTrack.streamPath) &&
            media.readyState >= 1 &&
            (Boolean(dl?.complete) || media.readyState >= 2 || ahead >= 0.25)
        }
        if (media.paused) {
          status = 'paused'
        } else if (media.readyState < 3) {
          status = 'buffering'
        } else {
          status = 'playing'
        }
      }
      const rawPosition = playbackRef.current.getPosition()
      const position = Number.isFinite(rawPosition) ? Math.max(0, rawPosition) : 0
      const rawBuffered = measureBufferAhead(media)
      const bufferedAhead = Number.isFinite(rawBuffered) ? Math.max(0, rawBuffered) : 0
      const appliedRevision = appliedRevisionRef.current
      const heartbeatRevision =
        snapshot.media && appliedRevision > 0 && appliedRevision < snapshot.playback.revision
          ? appliedRevision
          : snapshot.playback.revision
      const baseRate = isTransientRate(media)
        ? snapshot.playback.rate
        : media && Number.isFinite(media.playbackRate)
          ? clampRate(media.playbackRate)
          : snapshot.playback.rate
      sendMessage({
        type: 'heartbeat',
        position,
        bufferedAhead,
        queueIndex: Math.max(0, localQueueIndex),
        status,
        revision: heartbeatRevision,
        localReady,
        downloadProgress,
        rate: baseRate,
      })
    }
    tick()
    const timer = window.setInterval(tick, 300)
    return () => window.clearInterval(timer)
  }, [applyRoomPlayback, mediaRef, roomCode, sendMessage])

  // Leaving/unmounting a party closes the socket, which removes membership
  // server-side (and closes the room if the owner left).
  useEffect(() => {
    return () => {
      const socket = wsRef.current
      wsRef.current = null
      socket?.close()
    }
  }, [])

  const createRoom = useCallback(async () => {
    setBusy(true)
    try {
      const snapshot = await api.createParty({ clientId: partyClientId, name })
      updateRoom(snapshot)
      try {
        const nextConfig = await api.config()
        useAppStore.getState().setConfig(nextConfig)
      } catch {
        // The room still works; the next bootstrap refresh will update config.
      }
      addToastRef.current('success', `Watch party started · ${snapshot.code}`)
    } catch (error) {
      addToastRef.current(
        'error',
        error instanceof Error ? error.message : 'Could not start watch party',
      )
    } finally {
      setBusy(false)
    }
  }, [name, partyClientId, updateRoom])

  const attachCurrentMedia = useCallback(async () => {
    const snapshot = roomRef.current
    if (!snapshot || snapshot.ownerId !== partyClientId) return
    const currentTrack = trackRef.current
    if (
      !currentTrack ||
      (currentTrack.media.kind !== 'video' && currentTrack.media.kind !== 'audio')
    ) {
      return
    }
    if (snapshot.media) {
      const source = snapshot.media.source
      if (
        source.kind === 'torrent' &&
        currentTrack.source === 'download' &&
        source.url === currentTrack.historyUrl
      ) {
        return
      }
      if (
        source.kind === 'localFile' &&
        currentTrack.source === 'library' &&
        source.fileName === currentTrack.media.filename
      ) {
        return
      }
    }
    if (attachingRef.current === snapshot.code) return
    attachingRef.current = snapshot.code
    const element = mediaRef.current
    try {
      const updated = await api.attachPartyMedia({
        code: snapshot.code,
        clientId: partyClientId,
        sourceId: currentTrack.key,
        title: currentTrack.torrentName || currentTrack.title,
        subtitle: currentTrack.subtitle,
        filename: currentTrack.media.filename,
        position: playbackRef.current.getPosition(),
        paused: element?.paused ?? true,
        rate:
          element && Number.isFinite(element.playbackRate) && !isTransientRate(element)
            ? clampRate(element.playbackRate)
            : clampRate(snapshot.playback.rate),
      })
      updateRoom(updated)
    } catch (error) {
      addToastRef.current(
        'error',
        error instanceof Error ? error.message : 'Could not attach media to the party',
      )
    } finally {
      if (attachingRef.current === snapshot.code) attachingRef.current = null
    }
  }, [mediaRef, partyClientId, updateRoom])

  const joinRoom = useCallback(
    async (inviteLink: string) => {
      const link = inviteLink.trim()
      if (!link) {
        addToastRef.current('warning', 'Paste the full party invite link')
        return
      }
      setBusy(true)
      try {
        const joined = await api.joinParty({
          inviteUrl: link,
          clientId: partyClientId,
          name,
        })
        updateRoom(joined.room)
        try {
          const nextConfig = await api.config()
          useAppStore.getState().setConfig(nextConfig)
        } catch {
          // The room still works; the next bootstrap refresh will update config.
        }
        addToastRef.current('success', `Joined watch party · ${joined.code}`)
      } catch (error) {
        addToastRef.current(
          'error',
          error instanceof Error ? error.message : 'Could not join watch party',
        )
      } finally {
        setBusy(false)
      }
    },
    [name, partyClientId, updateRoom],
  )

  const leaveRoom = useCallback(async () => {
    const snapshot = roomRef.current
    if (!snapshot) return
    setBusy(true)
    const socket = wsRef.current
    wsRef.current = null
    socket?.close()
    updateRoom(null)
    setLocalState(null)
    setConnected(false)
    try {
      await api.leaveParty({ code: snapshot.code, clientId: partyClientId })
    } catch {
      // The socket close already removed membership if the room is gone.
    } finally {
      setBusy(false)
    }
  }, [partyClientId, updateRoom])

  const rescanLocal = useCallback(async () => {
    try {
      const state = await api.rescanPartyLocal()
      setLocalState(state)
    } catch (error) {
      addToastRef.current(
        'error',
        error instanceof Error ? error.message : 'Could not rescan local files',
      )
    }
  }, [])

  const setName = useCallback((next: string) => {
    const cleaned = next.slice(0, 32)
    setNameState(cleaned)
    rememberPartyName(cleaned.trim() || readPartyName(''))
  }, [])

  const self = useMemo(
    () => room?.participants.find(participant => participant.clientId === partyClientId) ?? null,
    [partyClientId, room?.participants],
  )

  const requestToggle = useCallback(() => {
    const snapshot = roomRef.current
    if (!snapshot) return
    sendCommand({ kind: snapshot.playback.paused ? 'play' : 'pause' })
  }, [sendCommand])

  const requestPlay = useCallback(() => sendCommand({ kind: 'play' }), [sendCommand])
  const requestPause = useCallback(() => sendCommand({ kind: 'pause' }), [sendCommand])
  const requestSeek = useCallback(
    (position: number) => {
      if (!Number.isFinite(position)) return
      sendCommand({ kind: 'seek', position: Math.max(0, position) })
    },
    [sendCommand],
  )
  const requestRate = useCallback(
    (rate: number) => {
      if (!Number.isFinite(rate)) return
      const next = clampRate(rate)
      if (
        roomRef.current &&
        Math.abs(roomRef.current.playback.rate - next) < 0.001 &&
        !roomRef.current.pending
      ) {
        return
      }
      sendCommand({ kind: 'setRate', rate: next })
    },
    [sendCommand],
  )
  const requestNext = useCallback(() => sendCommand({ kind: 'next' }), [sendCommand])
  const requestPrev = useCallback(() => sendCommand({ kind: 'prev' }), [sendCommand])
  const requestSelectQueueIndex = useCallback(
    (queueIndex: number) => sendCommand({ kind: 'select', queueIndex }),
    [sendCommand],
  )
  const requestSelectByIndex = useCallback(
    (index: number) => {
      const currentTrack = trackRef.current
      if (!currentTrack) return
      const position = currentTrack.queue.findIndex(file => file.index === index)
      if (position >= 0) sendCommand({ kind: 'select', queueIndex: position })
    },
    [sendCommand],
  )
  const cancelPending = useCallback(() => sendCommand({ kind: 'cancelPending' }), [sendCommand])
  const forcePending = useCallback(() => sendCommand({ kind: 'forcePending' }), [sendCommand])
  const resyncNow = useCallback(() => {
    const snapshot = roomRef.current
    if (snapshot) applyRoomPlayback(snapshot, true)
  }, [applyRoomPlayback])

  const pending = room?.pending ?? null
  const pendingLabel = pending ? describeAction(pending.action) : null
  const isGuest = localState?.role === 'guest'

  return useMemo<PartyController>(
    () => ({
      enabled,
      room,
      localState,
      connected,
      busy,
      name,
      setName,
      createRoom,
      joinRoom,
      leaveRoom,
      requestToggle,
      requestPlay,
      requestPause,
      requestSeek,
      requestRate,
      requestNext,
      requestPrev,
      requestSelectByIndex,
      requestSelectQueueIndex,
      cancelPending,
      forcePending,
      resyncNow,
      rescanLocal,
      isActive: room !== null,
      hasMedia: room?.media != null,
      isOwner: room !== null && room.ownerId === partyClientId,
      isGuest,
      attachCurrentMedia,
      self,
      pending,
      pendingLabel,
      describeAction,
    }),
    [
      busy,
      cancelPending,
      connected,
      createRoom,
      enabled,
      forcePending,
      joinRoom,
      leaveRoom,
      attachCurrentMedia,
      isGuest,
      localState,
      name,
      partyClientId,
      pending,
      pendingLabel,
      requestNext,
      requestPause,
      requestPlay,
      requestPrev,
      requestRate,
      requestSeek,
      requestSelectByIndex,
      requestSelectQueueIndex,
      requestToggle,
      resyncNow,
      rescanLocal,
      room,
      self,
      setName,
    ],
  )
}
