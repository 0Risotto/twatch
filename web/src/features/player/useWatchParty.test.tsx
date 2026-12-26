import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PartyPendingAction, PartyRoomSnapshot } from '@/types/party'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { withMedia } from '@/test/fixtures'

import { downloadTrack } from './playbackTrack'
import { useWatchParty } from './useWatchParty'

vi.mock('@/lib/api', () => ({
  api: {
    config: vi.fn(),
    createParty: vi.fn(),
    leaveParty: vi.fn(),
    partyState: vi.fn(),
    rescanPartyLocal: vi.fn(),
  },
}))

class FakeWebSocket {
  static OPEN = 1
  static CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.OPEN
  sent: string[] = []
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({} as CloseEvent)
  }

  emitOpen() {
    this.onopen?.({} as Event)
  }

  emitSnapshot(room: PartyRoomSnapshot) {
    this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', room }) } as MessageEvent)
  }
}

function makeTrack() {
  return downloadTrack(
    withMedia({
      id: 7,
      torrentId: 3,
      torrentName: 'Matrix',
      label: 'Matrix.mkv',
      fileNames: ['Matrix.mkv'],
      url: 'magnet:matrix',
      progress: 1,
      speed: 0,
      uploadSpeed: 0,
      peers: 0,
      totalSize: 1000,
      downloaded: 1000,
      etaSeconds: null,
      isStreaming: false,
      state: 'completed',
      streamPath: '/api/transcode/download/7/index.m3u8',
      subtitles: [],
      error: null,
      fileIndex: 0,
      queue: [],
      resumePosition: null,
    }),
  )
}

function makeRoom(overrides: Partial<PartyRoomSnapshot> = {}): PartyRoomSnapshot {
  const now = Date.now()
  return {
    code: 'ABCDEFGH',
    ownerId: 'party-owner',
    media: {
      title: 'Matrix',
      subtitle: 'Matrix.mkv',
      filename: 'Matrix.mkv',
      queue: [{ index: 0, name: 'Matrix.mkv', size: 1000 }],
      source: { kind: 'torrent', url: 'magnet:matrix', torrentName: 'Matrix' },
    },
    playback: {
      revision: 1,
      queueIndex: 0,
      paused: true,
      position: 0,
      rate: 1,
      updatedAtMs: now,
      executeAtMs: now,
    },
    participants: [
      {
        clientId: 'party-owner',
        name: 'Alex',
        position: 0,
        bufferedAhead: 0,
        queueIndex: 0,
        status: 'paused',
        revision: 1,
        driftSeconds: 0,
        ready: true,
        localReady: true,
        downloadProgress: 1,
        updatedAtMs: now,
        isOwner: true,
      },
    ],
    pending: null,
    createdAtMs: now,
    serverTimeMs: now,
    ...overrides,
  }
}

function mediaElement() {
  const media = document.createElement('video')
  let currentTime = 0
  let paused = true
  Object.defineProperty(media, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: value => {
      currentTime = value
    },
  })
  Object.defineProperty(media, 'paused', { configurable: true, get: () => paused })
  Object.defineProperty(media, 'readyState', { configurable: true, value: 4 })
  media.play = vi.fn(async () => {
    paused = false
  })
  media.pause = vi.fn(() => {
    paused = true
  })
  return media
}

beforeEach(() => {
  window.sessionStorage.setItem('twatch.party-client-id', 'party-owner')
  FakeWebSocket.instances.length = 0
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.mocked(api.config).mockRejectedValue(new Error('skip config refresh'))
  vi.mocked(api.createParty).mockResolvedValue(makeRoom())
  vi.mocked(api.leaveParty).mockResolvedValue({ ok: true })
  vi.mocked(api.partyState).mockResolvedValue({
    enabled: false,
    role: null,
    code: null,
    remoteUrl: null,
    room: null,
    localMedia: null,
    error: null,
    serverTimeMs: Date.now(),
  })
  useAppStore.setState({ config: null })
})

afterEach(() => {
  window.sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('useWatchParty sync timeline', () => {
  it('reports source-time heartbeats through the playback adapter', async () => {
    const media = mediaElement()
    media.currentTime = 2
    const seekTo = vi.fn()
    const playback = { getPosition: () => 125.5, seekTo }
    const { result } = renderHook(() =>
      useWatchParty({
        clientId: 'local',
        track: makeTrack(),
        mediaRef: { current: media },
        switchTo: vi.fn(),
        playback,
      }),
    )

    await act(async () => {
      await result.current.createRoom()
    })
    const socket = FakeWebSocket.instances[0]
    act(() => socket.emitOpen())
    await waitFor(
      () => {
        const heartbeat = socket.sent
          .map(line => JSON.parse(line) as { type?: string; position?: number })
          .find(message => message.type === 'heartbeat')
        expect(heartbeat?.position).toBe(125.5)
      },
      { timeout: 1_500 },
    )
    expect(media.currentTime).toBe(2)
  })

  it('clamps requested rates to the shared 0.25x-4x range', async () => {
    const media = mediaElement()
    const playback = { getPosition: () => 0, seekTo: vi.fn() }
    const { result } = renderHook(() =>
      useWatchParty({
        clientId: 'local',
        track: makeTrack(),
        mediaRef: { current: media },
        switchTo: vi.fn(),
        playback,
      }),
    )
    await act(async () => {
      await result.current.createRoom()
    })
    const socket = FakeWebSocket.instances[0]
    act(() => socket.emitOpen())
    act(() => result.current.requestRate(9))
    act(() => result.current.requestRate(0.1))
    const rates = socket.sent
      .map(line => JSON.parse(line) as { action?: { kind?: string; rate?: number } })
      .filter(message => message.action?.kind === 'setRate')
      .map(message => message.action?.rate)
    expect(rates).toEqual([4, 0.25])
  })

  it('uses source time for drift so HLS offset does not trigger a bad seek', async () => {
    const media = mediaElement()
    media.currentTime = 0
    const seekTo = vi.fn()
    const now = Date.now()
    const initial = makeRoom({
      playback: {
        revision: 2,
        queueIndex: 0,
        paused: true,
        position: 120,
        rate: 1,
        updatedAtMs: now,
        executeAtMs: now,
      },
    })
    vi.mocked(api.createParty).mockResolvedValue(initial)
    const playback = { getPosition: () => 120, seekTo }
    const { result } = renderHook(() =>
      useWatchParty({
        clientId: 'local',
        track: makeTrack(),
        mediaRef: { current: media },
        switchTo: vi.fn(),
        playback,
      }),
    )

    await act(async () => {
      await result.current.createRoom()
    })
    expect(seekTo).not.toHaveBeenCalled()
  })

  it('routes paused and hard playing party seeks through the HLS-aware adapter', async () => {
    const media = mediaElement()
    media.currentTime = 0
    let sourcePosition = 0
    const seekTo = vi.fn((target: number, _options: { paused: boolean; rate: number }) => {
      sourcePosition = target
    })
    const playback = { getPosition: () => sourcePosition, seekTo }
    const { result } = renderHook(() =>
      useWatchParty({
        clientId: 'local',
        track: makeTrack(),
        mediaRef: { current: media },
        switchTo: vi.fn(),
        playback,
      }),
    )

    await act(async () => {
      await result.current.createRoom()
    })
    const socket = FakeWebSocket.instances[0]
    act(() => socket.emitOpen())

    const now = Date.now()
    act(() => {
      socket.emitSnapshot(
        makeRoom({
          playback: {
            revision: 2,
            queueIndex: 0,
            paused: true,
            position: 30,
            rate: 1,
            updatedAtMs: now,
            executeAtMs: now,
          },
        }),
      )
    })
    await waitFor(() => expect(seekTo).toHaveBeenCalledWith(30, { paused: true, rate: 1 }))
    expect(media.currentTime).toBe(0)

    seekTo.mockClear()
    sourcePosition = 0
    act(() => {
      socket.emitSnapshot(
        makeRoom({
          playback: {
            revision: 3,
            queueIndex: 0,
            paused: false,
            position: 75,
            rate: 1.25,
            updatedAtMs: Date.now(),
            executeAtMs: Date.now(),
          },
        }),
      )
    })
    await waitFor(() => expect(seekTo).toHaveBeenCalled())
    expect(seekTo.mock.calls[0]?.[1]).toEqual({ paused: false, rate: 1.25 })
    expect(seekTo.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(75)
    expect(media.currentTime).toBe(0)
  })

  it('resolves guest media even when the cached watch-party config is stale', async () => {
    const media = mediaElement()
    const localDownload = makeTrack().download
    if (!localDownload) throw new Error('missing download fixture')
    vi.mocked(api.partyState).mockResolvedValue({
      enabled: false,
      role: 'guest',
      code: 'ABCDEFGH',
      remoteUrl: 'https://party.test',
      room: makeRoom(),
      localMedia: {
        key: 'torrent:magnet:matrix:0:0',
        status: 'downloading',
        progress: 0.25,
        error: null,
        download: localDownload,
        libraryEntry: null,
        libraryEntries: [],
        queueIndex: 0,
        queue: [{ index: 0, name: 'Matrix.mkv', size: 1000 }],
      },
      error: null,
      serverTimeMs: Date.now(),
    })
    const { result } = renderHook(() =>
      useWatchParty({
        clientId: 'local',
        track: makeTrack(),
        mediaRef: { current: media },
        switchTo: vi.fn(),
        playback: { getPosition: () => 0, seekTo: vi.fn() },
      }),
    )

    await act(async () => {
      await result.current.createRoom()
    })

    await waitFor(() => expect(result.current.localState?.localMedia?.status).toBe('downloading'))
    expect(result.current.isGuest).toBe(true)
    expect(api.partyState).toHaveBeenCalled()
  })

  it('exposes automatic buffer holds in the room snapshot', async () => {
    const pending: PartyPendingAction = {
      id: 'hold-1',
      requestedBy: 'party-owner',
      requestedByName: 'Watch party',
      action: { kind: 'play' },
      automatic: true,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 20_000,
      waitingFor: [],
    }
    vi.mocked(api.createParty).mockResolvedValue(makeRoom({ pending }))
    const media = mediaElement()
    const { result } = renderHook(() =>
      useWatchParty({
        clientId: 'local',
        track: makeTrack(),
        mediaRef: { current: media },
        switchTo: vi.fn(),
        playback: { getPosition: () => 0, seekTo: vi.fn() },
      }),
    )

    await act(async () => {
      await result.current.createRoom()
    })
    expect(result.current.pending?.automatic).toBe(true)
    expect(result.current.pendingLabel).toBe('play')
  })
})
