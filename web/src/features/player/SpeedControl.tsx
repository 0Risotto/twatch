import { cn } from '@/lib/cn'

import { RangeSlider } from '@/components/ui/RangeSlider'

import {
  clampRate,
  formatRate,
  LOCAL_RATE_BOUNDS,
  PLAYBACK_RATE_STEP,
  type RateBounds,
  rateValueText,
} from '@/features/player/playbackRate'

interface SpeedSliderProps {
  rate: number
  onRate: (rate: number) => void
  bounds?: RateBounds
}

export function SpeedSlider({ rate, onRate, bounds = LOCAL_RATE_BOUNDS }: SpeedSliderProps) {
  const safeRate = clampRate(rate, bounds)
  return (
    <div className="px-1 pb-2">
      <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-white/65">
        <span>Playback speed</span>
        <span className="font-mono tabular text-white/85">{formatRate(safeRate)}</span>
      </div>
      <RangeSlider
        min={bounds.min}
        max={bounds.max}
        step={PLAYBACK_RATE_STEP}
        value={safeRate}
        onChange={value => onRate(clampRate(value, bounds))}
        ariaLabel="Playback speed"
        ariaValueText={rateValueText(safeRate)}
        className="mt-2 w-full"
      />
      <div className="mt-1 flex items-center justify-between px-0.5 font-mono text-[9px] text-white/35">
        <span>{formatRate(bounds.min)}</span>
        <span>1×</span>
        <span>{formatRate(bounds.max)}</span>
      </div>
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
