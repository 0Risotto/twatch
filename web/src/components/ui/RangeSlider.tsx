import type { CSSProperties } from 'react'

import { cn } from '@/lib/cn'

interface RangeSliderProps {
  value: number
  onChange: (value: number) => void
  ariaLabel: string
  ariaValueText?: string
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  className?: string
}

export function RangeSlider({
  value,
  onChange,
  ariaLabel,
  ariaValueText,
  min = 0,
  max = 1,
  step = 0.01,
  disabled = false,
  className,
}: RangeSliderProps) {
  const clamped = Math.max(min, Math.min(max, value))
  const percent = max > min ? ((clamped - min) / (max - min)) * 100 : 0
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={clamped}
      disabled={disabled}
      onChange={event => onChange(Number(event.target.value))}
      aria-label={ariaLabel}
      aria-valuetext={ariaValueText}
      style={{ '--range-fill': `${percent}%` } as CSSProperties}
      className={cn('range-slider', className)}
    />
  )
}
