import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  Check,
  ChevronDown,
  Copy,
  GripHorizontal,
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
import { formatTime } from '@/lib/format'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button, IconButton } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'

import type { PartyController } from './useWatchParty'

const POSITION_KEY = 'twatch.party-widget-position:v1'
const AUTO_COLLAPSE_MS = 4_500
const IDLE_FADE_MS = 8_000
const MINI_GAP = 8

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

interface WidgetPosition {
  x: number
  y: number
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

function clampPosition(position: WidgetPosition, width: number, height: number): WidgetPosition {
  const margin = 8
  const maxX = Math.max(margin, window.innerWidth - width - margin)
  const maxY = Math.max(margin, window.innerHeight - height - margin)
  return {
    x: Math.min(maxX, Math.max(margin, position.x)),
    y: Math.min(maxY, Math.max(margin, position.y)),
  }
}

function defaultPosition(width: number, height: number): WidgetPosition {
  const margin = 16
  const onPlayer = window.location.pathname === '/player'
  const bottom = onPlayer
    ? window.innerWidth < 640
      ? 176
      : 116
    : window.innerWidth < 768
      ? 84
      : 20
  return clampPosition(
    { x: window.innerWidth - width - margin, y: window.innerHeight - height - bottom },
    width,
    height,
  )
}

function avoidBox(
  position: WidgetPosition,
  width: number,
  height: number,
  box: Box | null,
): WidgetPosition {
  const base = clampPosition(position, width, height)
  if (!box) return base
  const overlaps =
    base.x < box.left + box.width + MINI_GAP &&
    base.x + width + MINI_GAP > box.left &&
    base.y < box.top + box.height + MINI_GAP &&
    base.y + height + MINI_GAP > box.top
  if (!overlaps) return base
  const margin = 8
  const above = { x: base.x, y: box.top - height - MINI_GAP }
  if (above.y >= margin) return clampPosition(above, width, height)
  const left = { x: box.left - width - MINI_GAP, y: base.y }
  if (left.x >= margin) return clampPosition(left, width, height)
  const below = { x: base.x, y: box.top + box.height + MINI_GAP }
  if (below.y + height <= window.innerHeight - margin) {
    return clampPosition(below, width, height)
  }
  return clampPosition(base, width, height)
}

function avoidMiniPlayer(
  position: WidgetPosition,
  width: number,
  height: number,
  mini: Box | null,
  controls: Box | null,
): WidgetPosition {
  const clearMini = avoidBox(position, width, height, mini)
  return avoidBox(clearMini, width, height, controls)
}

function readPosition(): WidgetPosition | null {
  try {
    const raw = window.localStorage.getItem(POSITION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WidgetPosition>
    if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return { x: parsed.x as number, y: parsed.y as number }
    }
  } catch {
    // Ignore invalid stored positions.
  }
  return null
}

function miniPlayerBox(): Box | null {
  const element = document.querySelector('[data-player-dock="mini"]')
  if (!element) return null
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function playerControlsBox(): Box | null {
  const element =
    document.querySelector('.player-dock-surface') ??
    document.querySelector('.player-controls [data-player-controls]') ??
    document.querySelector('.player-controls')
  if (!element) return null
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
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

export function PartyOverlay({ party, duration }: { party: PartyController; duration: number }) {
  const dialogOpen = useUiStore(state => state.partyDialogOpen)
  const setDialogOpen = useUiStore(state => state.setPartyDialogOpen)
  const addToast = useAppStore(state => state.addToast)
  const [expanded, setExpanded] = useState(false)
  const [idle, setIdle] = useState(false)
  const [inviteLink, setInviteLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [inviteCopied, setInviteCopied] = useState(false)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [position, setPosition] = useState<WidgetPosition | null>(() => readPosition())
  const [mini, setMini] = useState<Box | null>(null)
  const [controlsBox, setControlsBox] = useState<Box | null>(null)
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 264,
    height: 52,
  })
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(() =>
    typeof document === 'undefined' ? null : document.body,
  )
  const widgetRef = useRef<HTMLDivElement | null>(null)
  const suppressClickRef = useRef(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)
  const collapseTimer = useRef(0)
  const idleTimer = useRef(0)
  const room = party.room
  const pending = party.pending
  const self = party.self
  const hasMedia = room?.media != null

  useEffect(() => {
    if (room?.code) {
      setDialogOpen(false)
      setExpanded(true)
      setIdle(false)
    } else {
      setExpanded(false)
      setIdle(false)
    }
  }, [room?.code, setDialogOpen])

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

  // Measure the widget and keep an eye on the mini-player so the overlay can
  // stay out of its way while still remembering the user's preferred spot.
  useEffect(() => {
    const update = () => {
      const widget = widgetRef.current
      if (widget) {
        const width = widget.offsetWidth
        const height = widget.offsetHeight
        setSize(current =>
          Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1
            ? current
            : { width, height },
        )
      }
      setMini(miniPlayerBox())
      setControlsBox(playerControlsBox())
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    if (observer && widgetRef.current) observer.observe(widgetRef.current)
    const timer = window.setInterval(update, 350)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.clearInterval(timer)
      window.removeEventListener('resize', update)
    }
  }, [room?.code, expanded, dialogOpen])

  const clearTimers = useCallback(() => {
    window.clearTimeout(collapseTimer.current)
    window.clearTimeout(idleTimer.current)
  }, [])

  const scheduleAutoCollapse = useCallback(() => {
    clearTimers()
    if (!room || pending || !party.connected) return
    collapseTimer.current = window.setTimeout(() => {
      setExpanded(false)
      idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_FADE_MS)
    }, AUTO_COLLAPSE_MS)
  }, [clearTimers, party.connected, pending, room])

  useEffect(() => {
    if (!room) return
    scheduleAutoCollapse()
    return clearTimers
  }, [clearTimers, room, room?.participants.length, scheduleAutoCollapse])

  useEffect(() => {
    if (pending) {
      setExpanded(true)
      setIdle(false)
    }
    scheduleAutoCollapse()
  }, [pending, scheduleAutoCollapse])

  const wake = useCallback(() => {
    setIdle(false)
    if (room) scheduleAutoCollapse()
  }, [room, scheduleAutoCollapse])

  useEffect(() => {
    if (!room) return
    const onActivity = () => setIdle(false)
    window.addEventListener('pointermove', onActivity, { passive: true })
    return () => window.removeEventListener('pointermove', onActivity)
  }, [room])

  const preferred = position ?? defaultPosition(size.width, size.height)
  const resolved = avoidMiniPlayer(preferred, size.width, size.height, mini, controlsBox)

  const beginDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    const widget = widgetRef.current
    if (!widget) return
    const rect = widget.getBoundingClientRect()
    const origin = position ?? { x: rect.left, y: rect.top }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.setAttribute('data-dragging', 'true')
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      moved: false,
    }
    setIdle(false)
  }

  const moveDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true
    if (!drag.moved) return
    const widget = widgetRef.current
    const width = widget?.offsetWidth ?? size.width
    const height = widget?.offsetHeight ?? size.height
    setPosition(clampPosition({ x: drag.originX + dx, y: drag.originY + dy }, width, height))
  }

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    event.currentTarget.removeAttribute('data-dragging')
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // Pointer may already be released.
    }
    if (!drag.moved) {
      if (room) {
        if (!expanded) {
          setExpanded(true)
          wake()
        } else {
          setExpanded(false)
        }
      }
      return
    }
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 0)
    setPosition(current => {
      if (!current) return current
      try {
        window.localStorage.setItem(POSITION_KEY, JSON.stringify(current))
      } catch {
        // Persistence is best-effort.
      }
      return current
    })
    wake()
  }

  if (!portalTarget) return null

  const copyCode = async () => {
    if (!room) return
    try {
      await navigator.clipboard.writeText(room.code)
      setCopied(true)
      wake()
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
      wake()
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not create the invite link')
    } finally {
      setInviteBusy(false)
    }
  }

  const canCancel = Boolean(
    pending && self && (self.isOwner || pending.requestedBy === self.clientId),
  )
  const canForce = Boolean(pending && self?.isOwner)

  const widget = (
    <div
      ref={widgetRef}
      data-party-widget
      style={{ left: resolved.x, top: resolved.y }}
      onPointerEnter={() => {
        setIdle(false)
        clearTimers()
      }}
      onPointerLeave={() => scheduleAutoCollapse()}
      onFocusCapture={() => {
        setIdle(false)
        clearTimers()
      }}
      onBlurCapture={() => scheduleAutoCollapse()}
      className={cn(
        'fixed z-40 flex flex-col items-end gap-2 text-[var(--fg)] transition-[opacity,transform] duration-200 ease-[var(--ease-out)]',
        room && idle && !expanded && 'opacity-55',
        room && pending && 'pointer-events-auto',
      )}
    >
      {room && pending && expanded && (
        <div
          role="status"
          aria-label="Pending watch party change"
          className="w-[min(300px,calc(100vw-2rem))] rounded-[12px] border border-[var(--warning)]/45 bg-[var(--surface)] px-3 py-2.5 text-[var(--fg)] shadow-[var(--shadow-lg)]"
        >
          <div className="flex items-start gap-2">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-[var(--warning)]" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium leading-snug">
                {pending.requestedByName} wants to {party.describeAction(pending.action)}
              </p>
              <p className="mt-0.5 text-[10px] text-[var(--muted)]">
                {pending.waitingFor.length > 0
                  ? `Waiting for ${pending.waitingFor
                      .map(item =>
                        item.downloadProgress > 0 && item.downloadProgress < 0.999
                          ? `${item.name} (${Math.round(item.downloadProgress * 100)}%)`
                          : item.name,
                      )
                      .join(', ')}`
                  : 'Everyone is ready — applying…'}
              </p>
            </div>
          </div>
          <div className="mt-2 flex items-center justify-end gap-1.5">
            {canForce && (
              <button
                type="button"
                onClick={party.forcePending}
                className="rounded-[7px] border border-[var(--warning)]/45 bg-[var(--warning-soft)] px-2 py-1 text-[10px] font-semibold text-[var(--warning)] transition-colors hover:border-[var(--warning)]"
              >
                Force
              </button>
            )}
            {canCancel && (
              <button
                type="button"
                onClick={party.cancelPending}
                className="rounded-[7px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2 py-1 text-[10px] font-medium text-[var(--muted-strong)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {room && expanded && (
        <section
          role="region"
          aria-label="Watch party room"
          className="w-[280px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] shadow-[var(--shadow-lg)]"
        >
          <div
            className="flex cursor-grab touch-none items-center gap-2 border-b border-[var(--border-soft)] bg-[var(--surface-2)]/60 px-3 py-2.5 active:cursor-grabbing"
            onPointerDown={beginDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            title="Drag watch party widget"
          >
            <GripHorizontal className="size-3.5 shrink-0 text-[var(--faint)]" />
            <div className="min-w-0 flex-1">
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
            <button
              type="button"
              aria-label="Collapse watch party widget"
              onClick={() => setExpanded(false)}
              className="grid size-7 place-items-center rounded-[8px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--fg)]"
            >
              <ChevronDown className="size-3.5" />
            </button>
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
                  <IconButton
                    label="Sync my player to the party"
                    size="sm"
                    onClick={party.resyncNow}
                  >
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
      )}

      {room ? (
        <button
          type="button"
          aria-label="Watch party"
          aria-expanded={expanded}
          onPointerDown={beginDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onFocus={wake}
          className={cn(
            'flex touch-none items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--fg)] shadow-[var(--shadow-md)] transition-colors hover:bg-[var(--surface-2)]',
            expanded && 'border-[var(--accent)]',
          )}
        >
          <GripHorizontal className="size-3 text-[var(--faint)]" />
          <Radio className="size-3.5 text-[var(--accent)]" />
          <span>{room.participants.length}</span>
          <span
            className={cn(
              'size-1.5 rounded-full',
              party.connected ? 'bg-[var(--success)]' : 'bg-[var(--warning)] animate-pulse',
            )}
          />
          {!hasMedia && <span className="text-[var(--muted)]">waiting</span>}
          {pending && (
            <span className="ml-0.5 flex items-center gap-1 rounded-full border border-[var(--warning)]/30 bg-[var(--warning-soft)] px-1.5 py-0.5 text-[9px] text-[var(--warning)]">
              <TriangleAlert className="size-2.5" />
              waiting
            </span>
          )}
        </button>
      ) : (
        <button
          type="button"
          aria-label="Watch party"
          onPointerDown={beginDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClick={() => {
            if (suppressClickRef.current) return
            setDialogOpen(true)
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setDialogOpen(true)
            }
          }}
          className="flex cursor-grab touch-none items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--fg)] shadow-[var(--shadow-md)] transition-colors hover:bg-[var(--surface-2)] active:cursor-grabbing"
        >
          <GripHorizontal className="size-3 text-[var(--faint)]" />
          <Users className="size-4 text-[var(--accent)]" />
          <span>Watch party</span>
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
