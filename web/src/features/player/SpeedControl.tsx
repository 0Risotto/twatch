import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { Gauge, RotateCcw } from 'lucide-react'

import { cn } from '@/lib/cn'
import {
  clampRate,
  formatRate,
  isNormalRate,
  isPresetActive,
  LOCAL_RATE_BOUNDS,
  presetsForBounds,
  type RateBounds,
  rateButtonLabel,
  rateValueText,
} from '@/lib/playbackRate'

interface SpeedButtonProps {
  rate: number
  onRate: (rate: number) => void
  bounds?: RateBounds
  partyActive?: boolean
  portal?: boolean
  className?: string
}

export function SpeedButton({
  rate,
  onRate,
  bounds = LOCAL_RATE_BOUNDS,
  partyActive = false,
  portal = false,
  className,
}: SpeedButtonProps) {
  const [open, setOpen] = useState(false)
  const [portalStyle, setPortalStyle] = useState<{ left: number; bottom: number } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const popoverId = useId()
  const safeRate = clampRate(rate, bounds)
  const presets = presetsForBounds(bounds)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (containerRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(() => {
    if (!open) return
    const current = popoverRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
    ;(current ?? popoverRef.current?.querySelector<HTMLElement>('input[type="range"]'))?.focus()
  }, [open])

  useLayoutEffect(() => {
    if (!open || !portal) return
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      setPortalStyle({
        left: Math.max(8, Math.min(window.innerWidth - 272, rect.right - 256)),
        bottom: Math.max(8, window.innerHeight - rect.top + 8),
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, portal])

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const popover = open ? (
    <div
      id={popoverId}
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close(true)
        }
      }}
      style={
        portal && portalStyle
          ? { position: 'fixed', left: portalStyle.left, bottom: portalStyle.bottom, zIndex: 60 }
          : undefined
      }
      className={cn(
        'w-64 rounded-[14px] border border-white/15 bg-black p-3 text-white shadow-2xl',
        !portal && 'absolute bottom-12 right-0 z-40',
      )}
    >
      <div className="flex items-baseline justify-between gap-2 px-1 pb-2">
        <h3
          id={titleId}
          className="text-[11px] font-semibold uppercase tracking-[0.1em] text-white/55"
        >
          Playback speed
        </h3>
        <span className="font-mono text-xs font-semibold tabular text-white/90" aria-hidden="true">
          {formatRate(safeRate)}
        </span>
      </div>
      <div role="group" aria-label="Speed presets" className="grid grid-cols-4 gap-1">
        {presets.map(preset => {
          const active = isPresetActive(safeRate, preset)
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={active}
              aria-label={rateButtonLabel(preset)}
              onClick={() => onRate(preset)}
              className={cn(
                'h-9 rounded-[8px] px-1 font-mono text-xs font-semibold tabular transition-colors',
                'hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80',
                active
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-white/70 hover:text-white',
              )}
            >
              {formatRate(preset)}
            </button>
          )
        })}
      </div>
      <label className="mt-3 block px-1">
        <span className="flex items-center justify-between text-[11px] text-white/65">
          <span>Fine speed</span>
          <span className="font-mono tabular text-white/85">{formatRate(safeRate)}</span>
        </span>
        <input
          type="range"
          min={bounds.min}
          max={bounds.max}
          step={0.25}
          value={safeRate}
          aria-label="Fine playback speed"
          aria-valuetext={rateValueText(safeRate)}
          onChange={event => onRate(Number(event.target.value))}
          className="mt-2 h-4 w-full cursor-pointer accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
        />
      </label>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 pt-2">
        <button
          type="button"
          onClick={() => onRate(1)}
          disabled={isNormalRate(safeRate)}
          className="inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2 text-[11px] font-medium text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:opacity-40"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          Reset to normal
        </button>
        <span className="text-[10px] text-white/40">[ slower · ] faster</span>
      </div>
      {partyActive && (
        <p className="mt-2 rounded-[8px] bg-white/8 px-2 py-1.5 text-[10px] leading-relaxed text-white/60">
          Speed changes apply to everyone in the watch party.
        </p>
      )}
    </div>
  ) : null

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <button
        ref={triggerRef}
        type="button"
        data-speed-trigger
        aria-label={`Playback speed: ${formatRate(safeRate)}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={`Playback speed: ${formatRate(safeRate)} ([ slower, ] faster, \\ reset)`}
        onClick={() => setOpen(value => !value)}
        className={cn(
          'inline-flex h-9 shrink-0 items-center gap-1 rounded-[10px] px-2 font-mono text-xs font-semibold tabular transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80',
          isNormalRate(safeRate)
            ? 'text-white/85 hover:bg-white/12 hover:text-white'
            : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110',
        )}
      >
        <Gauge className="size-4" aria-hidden="true" />
        <span>{formatRate(safeRate)}</span>
      </button>
      {portal && popover ? createPortal(popover, document.body) : popover}
    </div>
  )
}

export function SpeedHud({ message }: { message: string | null }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-speed-hud
      className={cn(
        'pointer-events-none absolute left-1/2 top-16 z-40 -translate-x-1/2 rounded-[10px] border border-white/15',
        'bg-black/85 px-3.5 py-2 text-[13px] font-semibold text-white shadow-xl transition-opacity duration-150 motion-reduce:transition-none',
        message ? 'opacity-100' : 'opacity-0',
      )}
    >
      {message ?? ''}
    </div>
  )
}
