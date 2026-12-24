import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PartyParticipant, PartyPendingAction, PartyRoomSnapshot } from '@/types/party'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { PartyOverlay } from './PartyOverlay'
import type { PartyController } from './useWatchParty'

function participant(overrides: Partial<PartyParticipant> = {}): PartyParticipant {
  return {
    clientId: 'owner-1',
    name: 'Alex',
    position: 12,
    bufferedAhead: 4,
    queueIndex: 0,
    status: 'playing',
    revision: 1,
    driftSeconds: 0,
    ready: true,
    localReady: true,
    downloadProgress: 1,
    updatedAtMs: 0,
    isOwner: true,
    ...overrides,
  }
}

function makeRoom(overrides: Partial<PartyRoomSnapshot> = {}): PartyRoomSnapshot {
  return {
    code: 'ABCDEFGH',
    ownerId: 'owner-1',
    media: null,
    playback: {
      revision: 1,
      queueIndex: 0,
      paused: true,
      position: 12,
      rate: 1,
      updatedAtMs: 0,
      executeAtMs: 0,
    },
    participants: [
      participant(),
      participant({ clientId: 'guest-2', name: 'Sam', isOwner: false }),
    ],
    pending: null,
    createdAtMs: 0,
    serverTimeMs: 0,
    ...overrides,
  }
}

function makePending(): PartyPendingAction {
  return {
    id: 'pending-1',
    requestedBy: 'guest-2',
    requestedByName: 'Sam',
    action: { kind: 'seek', position: 30 },
    automatic: false,
    createdAtMs: 0,
    expiresAtMs: 60_000,
    waitingFor: [
      {
        clientId: 'owner-1',
        name: 'Alex',
        status: 'loading',
        driftSeconds: 0,
        localReady: false,
        downloadProgress: 0.4,
      },
    ],
  }
}

function makeController(overrides: Partial<PartyController> = {}): PartyController {
  const room = overrides.room ?? null
  const self = room?.participants.find(item => item.clientId === room.ownerId) ?? null
  return {
    enabled: true,
    room,
    localState: null,
    connected: true,
    busy: false,
    name: 'Alex',
    setName: vi.fn(),
    createRoom: vi.fn(async () => {}),
    joinRoom: vi.fn(async () => {}),
    leaveRoom: vi.fn(async () => {}),
    requestToggle: vi.fn(),
    requestPlay: vi.fn(),
    requestPause: vi.fn(),
    requestSeek: vi.fn(),
    requestRate: vi.fn(),
    requestNext: vi.fn(),
    requestPrev: vi.fn(),
    requestSelectByIndex: vi.fn(),
    requestSelectQueueIndex: vi.fn(),
    cancelPending: vi.fn(),
    forcePending: vi.fn(),
    resyncNow: vi.fn(),
    rescanLocal: vi.fn(async () => {}),
    isActive: room !== null,
    hasMedia: room?.media != null,
    isOwner: room?.ownerId === self?.clientId,
    isGuest: false,
    attachCurrentMedia: vi.fn(async () => {}),
    self,
    pending: room?.pending ?? null,
    pendingLabel: null,
    describeAction: action => (action.kind === 'seek' ? 'seek to 0:30' : 'change playback'),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useUiStore.setState({ partyDialogOpen: false })
  useAppStore.setState({ config: null })
})

describe('PartyOverlay side rail', () => {
  it('opens the start/join dialog from the collapsed edge handle when there is no room', async () => {
    render(<PartyOverlay party={makeController()} duration={600} />)

    const handle = screen.getByRole('button', { name: 'Watch party' })
    expect(handle).toBeInTheDocument()
    expect(screen.queryByText('Watch together')).not.toBeInTheDocument()

    fireEvent.click(handle)
    expect(await screen.findByText('Watch together')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start party' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Join party' })).toBeInTheDocument()
  })

  it('stays collapsed by default and opens/closes the room panel on click', async () => {
    render(<PartyOverlay party={makeController({ room: makeRoom() })} duration={600} />)

    expect(screen.queryByRole('region', { name: 'Watch party room' })).not.toBeInTheDocument()
    const open = screen.getByRole('button', { name: 'Open watch party' })
    expect(open).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(open)
    expect(await screen.findByRole('region', { name: 'Watch party room' })).toBeInTheDocument()
    expect(screen.getByText('Party · ABCD-EFGH')).toBeInTheDocument()
    expect(screen.getByText('Alex (you) · host')).toBeInTheDocument()
    expect(screen.getByText('Sam')).toBeInTheDocument()

    const close = screen.getByRole('button', { name: 'Collapse watch party' })
    expect(close).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(close)
    expect(screen.queryByRole('region', { name: 'Watch party room' })).not.toBeInTheDocument()
  })

  it('collapses with Escape after opening the panel', async () => {
    render(<PartyOverlay party={makeController({ room: makeRoom() })} duration={600} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open watch party' }))
    expect(await screen.findByRole('region', { name: 'Watch party room' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Watch party room' })).not.toBeInTheDocument(),
    )
  })

  it('hides the collapsed side rail when the player chrome is idle', () => {
    const { rerender } = render(
      <PartyOverlay party={makeController()} duration={600} chromeHidden />,
    )

    const handle = screen.getByRole('button', { name: 'Watch party', hidden: true })
    expect(handle).toHaveClass('pointer-events-none')
    expect(handle.closest('[inert]')).not.toBeNull()
    expect(handle.closest('[aria-hidden="true"]')).not.toBeNull()

    rerender(<PartyOverlay party={makeController()} duration={600} chromeHidden={false} />)
    expect(handle).toHaveClass('pointer-events-auto')
    expect(handle.closest('[inert]')).toBeNull()
  })

  it('keeps an expanded or pending party panel visible while chrome is hidden', async () => {
    const { rerender } = render(
      <PartyOverlay party={makeController({ room: makeRoom() })} duration={600} />,
    )
    const open = screen.getByRole('button', { name: 'Open watch party' })
    fireEvent.click(open)
    expect(await screen.findByRole('region', { name: 'Watch party room' })).toBeInTheDocument()

    rerender(
      <PartyOverlay party={makeController({ room: makeRoom() })} duration={600} chromeHidden />,
    )
    expect(open.closest('[inert]')).toBeNull()
    expect(screen.getByRole('region', { name: 'Watch party room' })).toBeInTheDocument()

    rerender(
      <PartyOverlay
        party={makeController({ room: makeRoom({ pending: makePending() }) })}
        duration={600}
        chromeHidden
      />,
    )
    expect(
      await screen.findByRole('status', { name: 'Pending watch party change' }),
    ).toBeInTheDocument()
  })

  it('shows an automatic buffer hold and lets the host resume or stay paused', async () => {
    const pending: PartyPendingAction = {
      ...makePending(),
      id: 'hold-1',
      requestedBy: 'owner-1',
      requestedByName: 'Watch party',
      action: { kind: 'play' },
      automatic: true,
      waitingFor: [
        {
          clientId: 'guest-2',
          name: 'Sam',
          status: 'buffering',
          driftSeconds: -1,
          localReady: true,
          downloadProgress: 1,
        },
      ],
    }
    const party = makeController({ room: makeRoom({ pending }) })
    render(<PartyOverlay party={party} duration={600} />)

    const prompt = await screen.findByRole('status', { name: 'Pending watch party change' })
    expect(prompt.textContent).toContain('Paused — waiting for Sam')
    expect(prompt.textContent).toContain('resumes automatically')

    fireEvent.click(screen.getByRole('button', { name: 'Resume now' }))
    expect(party.forcePending).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Stay paused' }))
    expect(party.cancelPending).toHaveBeenCalledTimes(1)
  })

  it('auto-opens pending party changes and keeps the prompt actions accessible', async () => {
    const party = makeController({ room: makeRoom({ pending: makePending() }) })
    render(<PartyOverlay party={party} duration={600} />)

    const prompt = await screen.findByRole('status', {
      name: 'Pending watch party change',
    })
    expect(await screen.findByRole('region', { name: 'Watch party room' })).toBeInTheDocument()
    expect(prompt.textContent).toContain('Sam wants to seek to 0:30')
    expect(prompt.textContent).toContain('Alex (40%)')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(party.cancelPending).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Force' }))
    expect(party.forcePending).toHaveBeenCalledTimes(1)
  })
})
