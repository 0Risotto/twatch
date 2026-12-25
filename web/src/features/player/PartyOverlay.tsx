import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Link2,
  Loader2,
  LogOut,
  Radio,
  RotateCcw,
  TriangleAlert,
  Users,
} from 'lucide-react'

import type { PartyParticipant, PartyStatus } from '@/types/party'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { errorMessage } from '@/lib/errors'
import { formatTime } from '@/lib/format'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button, IconButton } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'

import type { PartyController } from './useWatchParty'

const STATUS_LABEL: Record<PartyStatus, string> = {
  playing: 'Synced',
  paused: 'Paused',
  buffering: 'Buffering',
  loading: 'Loading',
  ready: 'Ready',
  unavailable: 'Unavailable',
  offline: 'Offline',
}

const STATUS_TONE: Record<PartyStatus, string> = {
  playing: 'bg-[var(--success)]',
  paused: 'bg-[var(--warning)]',
  buffering: 'bg-[var(--warning)] animate-pulse',
  loading: 'bg-[var(--accent)] animate-pulse',
  ready: 'bg-[var(--success)]',
  unavailable: 'bg-[var(--danger)]',
  offline: 'bg-[var(--faint)]',
}

function participantLabel(participant: PartyParticipant, isSelf: boolean): string {
  if (participant.isOwner) return `${participant.name}${isSelf ? ' (you)' : ''} · host`
  return `${participant.name}${isSelf ? ' (you)' : ''}`
}

function PartyParticipantRow({
  participant,
  isSelf,
  duration,
}: {
  participant: PartyParticipant
  isSelf: boolean
  duration: number
}) {
  const progress =
    duration > 0 ? Math.min(100, Math.max(0, (participant.position / duration) * 100)) : 0
  const drift = Math.abs(participant.driftSeconds)
  return (
    <li className="space-y-1.5 rounded-[9px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span className={cn('size-1.5 shrink-0 rounded-full', STATUS_TONE[participant.status])} />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--fg)]">
          {participantLabel(participant, isSelf)}
        </span>
        <span className="shrink-0 font-mono text-[10px] tabular text-[var(--muted)]">
          {formatTime(participant.position)}
        </span>
      </div>
      <div className="h-[3px] overflow-hidden rounded-full bg-[var(--surface-3)]">
        <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${progress}%` }} />
      </div>
      <div className="flex items-center justify-between gap-2 font-mono text-[9px] uppercase tracking-[0.06em] text-[var(--faint)]">
        <span>{partyStatusLabel(participant.status)}</span>
        <span>
          {participant.localReady
            ? participant.status === 'unavailable'
              ? 'missing'
              : 'local ✓'
            : participant.downloadProgress > 0 && participant.downloadProgress < 0.999
              ? `downloading ${Math.round(participant.downloadProgress * 100)}%`
              : drift >= 0.5
                ? participant.driftSeconds > 0
                  ? `ahead ${drift.toFixed(1)}s`
                  : `behind ${drift.toFixed(1)}s`
                : participant.ready
                  ? 'ready'
                  : 'preparing'}
        </span>
      </div>
    </li>
  )
}

function partyStatusLabel(status: PartyStatus): string {
  return STATUS_LABEL[status]
}

export function PartyOverlay({
  party,
  duration,
  chromeHidden = false,
}: {
  party: PartyController
  duration: number
  chromeHidden?: boolean
}) {
  const dialogOpen = useUiStore(state => state.partyDialogOpen)
  const setDialogOpen = useUiStore(state => state.setPartyDialogOpen)
  const addToast = useAppStore(state => state.addToast)
  const [expanded, setExpanded] = useState(false)
  const [inviteLink, setInviteLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [inviteCopied, setInviteCopied] = useState(false)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(() =>
    typeof document === 'undefined' ? null : document.body,
  )
  const room = party.room
  const pending = party.pending
  const self = party.self
  const hasMedia = room?.media != null
  const hidden = Boolean(chromeHidden) && !expanded && !dialogOpen && !pending

  useEffect(() => {
    if (room?.code) setDialogOpen(false)
  }, [room?.code, setDialogOpen])

  useEffect(() => {
    if (!room?.code) setExpanded(false)
  }, [room?.code])

  useEffect(() => {
    if (pending) setExpanded(true)
  }, [pending])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1_500)
    return () => window.clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!inviteCopied) return
    const timer = window.setTimeout(() => setInviteCopied(false), 1_800)
    return () => window.clearTimeout(timer)
  }, [inviteCopied])

  useEffect(() => {
    const syncTarget = () => {
      setPortalTarget((document.fullscreenElement as HTMLElement | null) ?? document.body)
    }
    syncTarget()
    document.addEventListener('fullscreenchange', syncTarget)
    return () => document.removeEventListener('fullscreenchange', syncTarget)
  }, [])

  useEffect(() => {
    if (!dialogOpen) return
    const leaveFullscreen = () => {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
    }
    leaveFullscreen()
    document.addEventListener('fullscreenchange', leaveFullscreen)
    return () => document.removeEventListener('fullscreenchange', leaveFullscreen)
  }, [dialogOpen])

  useEffect(() => {
    if (!expanded || !room) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expanded, room])

  const copyCode = async () => {
    if (!room) return
    try {
      await navigator.clipboard.writeText(room.code)
      setCopied(true)
    } catch {
      // Clipboard may be unavailable; the code remains visible.
    }
  }

  const copyInvite = async () => {
    if (!room || !self || inviteBusy) return
    setInviteBusy(true)
    try {
      const invite = await api.createPartyInvite({ code: room.code, clientId: self.clientId })
      await navigator.clipboard.writeText(invite.url ?? `${window.location.origin}${invite.path}`)
      setInviteCopied(true)
      addToast('success', 'Invite link copied')
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not create the invite link'))
    } finally {
      setInviteBusy(false)
    }
  }

  if (!portalTarget) return null

  const canCancel = Boolean(
    pending && self && (self.isOwner || pending.requestedBy === self.clientId),
  )
  const canForce = Boolean(pending && self?.isOwner)
  const waitingLabel = pending
    ? pending.waitingFor
        .map(item =>
          item.downloadProgress > 0 && item.downloadProgress < 0.999
            ? `${item.name} (${Math.round(item.downloadProgress * 100)}%)`
            : item.name,
        )
        .join(', ')
    : ''
  const pendingTitle = pending
    ? pending.automatic
      ? waitingLabel
        ? `Paused — waiting for ${waitingLabel}`
        : 'Everyone is ready — resuming…'
      : `${pending.requestedByName} wants to ${party.describeAction(pending.action)}`
    : ''
  const pendingDetail = pending
    ? pending.automatic
      ? waitingLabel
        ? 'Playback resumes automatically when everyone is ready.'
        : 'Resuming playback…'
      : waitingLabel
        ? `Waiting for ${waitingLabel}`
        : 'Everyone is ready — applying…'
    : ''

  const pendingPrompt = room && pending && (
    <div
      role="status"
      aria-label="Pending watch party change"
      className="pointer-events-auto w-[min(300px,calc(100vw-3.5rem))] rounded-[12px] border border-[var(--warning)]/45 bg-[var(--surface)] px-3 py-2.5 text-[var(--fg)] shadow-[var(--shadow-lg)]"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-[var(--warning)]" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium leading-snug">{pendingTitle}</p>
          <p className="mt-0.5 text-[10px] text-[var(--muted)]">{pendingDetail}</p>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-end gap-1.5">
        {canForce && (
          <button
            type="button"
            onClick={party.forcePending}
            className="rounded-[7px] border border-[var(--warning)]/45 bg-[var(--warning-soft)] px-2 py-1 text-[10px] font-semibold text-[var(--warning)] transition-colors hover:border-[var(--warning)]"
          >
            {pending.automatic ? 'Resume now' : 'Force'}
          </button>
        )}
        {canCancel && (
          <button
            type="button"
            onClick={party.cancelPending}
            className="rounded-[7px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2 py-1 text-[10px] font-medium text-[var(--muted-strong)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
          >
            {pending.automatic ? 'Stay paused' : 'Cancel'}
          </button>
        )}
      </div>
    </div>
  )

  const panel = room && expanded && (
    <section
      role="region"
      aria-label="Watch party room"
      className="pointer-events-auto max-h-[min(75dvh,560px)] w-[min(300px,calc(100vw-3.5rem))] overflow-y-auto rounded-l-[16px] border border-r-0 border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] shadow-[var(--shadow-lg)]"
    >
      <div className="border-b border-[var(--border-soft)] bg-[var(--surface-2)]/60 px-3 py-2.5">
        <p className="text-[9px] font-semibold uppercase tracking-[0.12em] text-[var(--faint)]">
          Party · {room.code.slice(0, 4)}-{room.code.slice(4)}
        </p>
        <p className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--fg)]">
          <span
            className={cn(
              'size-1.5 rounded-full',
              party.connected ? 'bg-[var(--success)]' : 'bg-[var(--warning)] animate-pulse',
            )}
          />
          {hasMedia ? `${room.participants.length} in party` : 'Waiting for media'}
        </p>
      </div>

      {!hasMedia && (
        <div className="border-b border-[var(--border-soft)] px-3.5 py-3 text-xs leading-relaxed text-[var(--muted)]">
          {party.isOwner
            ? 'Start playing any video or audio — this room will pick it up automatically and sync everyone.'
            : 'Waiting for the host to play something. Make sure you have the invite link pasted into twatch.'}
        </div>
      )}
      {party.isGuest && party.localState?.localMedia && (
        <div className="border-b border-[var(--border-soft)] px-3.5 py-2.5 text-[10px] leading-relaxed text-[var(--muted)]">
          {party.localState.localMedia.status === 'ready' &&
          party.localState.localMedia.libraryEntry ? (
            <span className="text-[var(--success)]">Playing from your local file ✓</span>
          ) : party.localState.localMedia.status === 'downloading' ? (
            <span>
              Downloading locally to this device…{' '}
              {Math.round(party.localState.localMedia.progress * 100)}%
            </span>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--warning)]">
                {party.localState.localMedia.error ?? 'This file is not available locally yet.'}
              </span>
              <button
                type="button"
                onClick={() => void party.rescanLocal()}
                className="shrink-0 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--fg)] transition-colors hover:border-[var(--border-strong)]"
              >
                Rescan
              </button>
            </div>
          )}
        </div>
      )}

      <div className="space-y-2.5 p-3">
        {party.isOwner && !hasMedia && (
          <Button
            variant="primary"
            size="sm"
            className="w-full"
            loading={inviteBusy}
            onClick={() => void copyInvite()}
          >
            {inviteCopied ? <Check className="size-3.5" /> : <Link2 className="size-3.5" />}
            {inviteCopied ? 'Invite link copied' : 'Copy invite link'}
          </Button>
        )}
        <ul className="max-h-[190px] space-y-1 overflow-y-auto pr-0.5">
          {room.participants.map(participant => (
            <PartyParticipantRow
              key={participant.clientId}
              participant={participant}
              isSelf={participant.clientId === self?.clientId}
              duration={duration}
            />
          ))}
        </ul>
        {!party.connected && (
          <p className="text-[10px] text-[var(--warning)]">Connecting to party updates…</p>
        )}
        <div className="flex items-center justify-between gap-1 border-t border-[var(--border-soft)] pt-2.5">
          <span className="text-[9px] uppercase tracking-[0.08em] text-[var(--faint)]">
            {hasMedia ? 'Everyone can control' : 'Share the invite while you choose'}
          </span>
          <div className="flex items-center gap-0.5">
            {party.isOwner && (
              <>
                <IconButton
                  label={inviteBusy ? 'Creating invite link…' : 'Copy party invite link'}
                  size="sm"
                  disabled={inviteBusy}
                  onClick={() => void copyInvite()}
                >
                  {inviteBusy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : inviteCopied ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Link2 className="size-3.5" />
                  )}
                </IconButton>
                <IconButton label="Copy party code" size="sm" onClick={() => void copyCode()}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </IconButton>
              </>
            )}
            {hasMedia && (
              <IconButton label="Sync my player to the party" size="sm" onClick={party.resyncNow}>
                <RotateCcw className="size-3.5" />
              </IconButton>
            )}
            <IconButton
              label={self?.isOwner ? 'End watch party' : 'Leave watch party'}
              size="sm"
              variant="danger"
              disabled={party.busy}
              onClick={() => void party.leaveRoom()}
            >
              <LogOut className="size-3.5" />
            </IconButton>
          </div>
        </div>
      </div>
    </section>
  )

  const widget = (
    <div
      data-player-chrome
      aria-hidden={hidden || undefined}
      inert={hidden}
      className={cn(
        'pointer-events-none fixed right-0 top-1/2 z-40 flex max-h-[calc(100dvh-1.5rem)] -translate-y-1/2 items-center text-[var(--fg)] transition-[opacity,translate] duration-200',
        hidden ? 'translate-x-full opacity-0' : 'translate-x-0 opacity-100',
      )}
    >
      <div
        className={cn(
          'flex min-h-0 flex-col items-end gap-2',
          hidden ? 'pointer-events-none' : 'pointer-events-auto',
        )}
      >
        {pendingPrompt}
        {panel}
      </div>
      {room ? (
        <button
          type="button"
          aria-label={expanded ? 'Collapse watch party' : 'Open watch party'}
          aria-expanded={expanded}
          onClick={() => setExpanded(current => !current)}
          className={cn(
            'group relative flex shrink-0 flex-col items-center gap-1 rounded-l-[14px] border border-r-0 border-[var(--border-strong)] bg-[var(--surface)] px-2 py-2.5 text-[11px] font-medium text-[var(--fg)] shadow-[var(--shadow-md)] transition-all duration-200 hover:bg-[var(--surface-2)]',
            hidden ? 'pointer-events-none' : 'pointer-events-auto',
            expanded ? 'border-[var(--accent)] opacity-100' : 'opacity-80 hover:opacity-100',
          )}
        >
          <span className="flex items-center gap-1">
            <Radio className="size-3.5 text-[var(--accent)]" />
            <span>{room.participants.length}</span>
          </span>
          <span
            className={cn(
              'size-1.5 rounded-full',
              party.connected ? 'bg-[var(--success)]' : 'bg-[var(--warning)] animate-pulse',
            )}
          />
          {pending && <TriangleAlert className="size-3 text-[var(--warning)]" />}
          <span className="mt-0.5 grid size-4 place-items-center text-[var(--muted)] transition-transform group-hover:text-[var(--fg)]">
            {expanded ? (
              <ChevronRight className="size-3.5" />
            ) : (
              <ChevronLeft className="size-3.5" />
            )}
          </span>
          {!expanded && (
            <span className="pointer-events-none absolute right-full top-1/2 mr-2 -translate-y-1/2 whitespace-nowrap rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--fg)] opacity-0 shadow-[var(--shadow-md)] transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              {hasMedia ? 'Watch party' : 'Waiting for media'}
            </span>
          )}
        </button>
      ) : (
        <button
          type="button"
          aria-label="Watch party"
          onClick={() => setDialogOpen(true)}
          className={cn(
            'group relative flex shrink-0 items-center gap-2 rounded-l-[14px] border border-r-0 border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-3 text-[12px] font-medium text-[var(--fg)] opacity-90 shadow-[var(--shadow-md)] transition-all duration-200 hover:bg-[var(--surface-2)] hover:opacity-100',
            hidden ? 'pointer-events-none' : 'pointer-events-auto',
          )}
        >
          <Users className="size-4 text-[var(--accent)]" />
          <ChevronLeft className="size-3.5 text-[var(--muted)] transition-transform group-hover:-translate-x-0.5 group-hover:text-[var(--fg)]" />
          <span className="pointer-events-none absolute right-full top-1/2 mr-2 -translate-y-1/2 whitespace-nowrap rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--fg)] opacity-0 shadow-[var(--shadow-md)] transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            Watch party
          </span>
        </button>
      )}
    </div>
  )

  const dialog = (
    <Modal
      open={!room && dialogOpen}
      onOpenChange={setDialogOpen}
      title="Watch together"
      description="Everyone controls the room. Each device plays its own local copy/download; only sync metadata goes through the public link."
      footer={
        <>
          <Button variant="ghost" onClick={() => setDialogOpen(false)}>
            Close
          </Button>
          <Button
            variant="secondary"
            loading={party.busy}
            disabled={!inviteLink.trim()}
            onClick={() => void party.joinRoom(inviteLink)}
          >
            Join party
          </Button>
          <Button variant="primary" loading={party.busy} onClick={() => void party.createRoom()}>
            Start party
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-[var(--fg)]">Your name</span>
          <input
            value={party.name}
            onChange={event => party.setName(event.target.value)}
            maxLength={32}
            aria-label="Party display name"
            className="input w-full"
          />
        </label>

        <div className="rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-3.5">
          <p className="text-sm font-semibold text-[var(--fg)]">Start a new party</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
            Creates an empty room right away. Invite people, then play any video or audio and the
            room will pick it up automatically.
          </p>
        </div>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-[var(--fg)]">Join with an invite link</span>
          <div className="flex gap-2">
            <input
              value={inviteLink}
              onChange={event => setInviteLink(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && inviteLink.trim()) {
                  void party.joinRoom(inviteLink)
                }
              }}
              placeholder="https://…/join/ABCD-EFGH?invite=…"
              aria-label="Party invite link"
              autoComplete="off"
              className="input min-w-0 flex-1 font-mono text-[11px]"
            />
          </div>
          <p className="text-[11px] text-[var(--muted)]">
            Your app downloads the torrent or finds the file locally, then syncs playback time
            through the tiny party control channel.
          </p>
        </div>
      </div>
    </Modal>
  )

  return createPortal(
    <>
      {widget}
      {dialog}
    </>,
    portalTarget,
  )
}
