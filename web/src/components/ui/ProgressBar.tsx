import { useEffect } from 'react'

import { m, useSpring, useTransform } from 'motion/react'

import { cn } from '@/lib/cn'

interface ProgressBarProps {
  progress: number
  className?: string
  tone?: 'accent' | 'success' | 'warning' | 'danger' | 'stream'
  height?: number
  ariaLabel?: string
}

const toneColors = {
  accent: 'var(--accent)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  danger: 'var(--danger)',
  stream: 'var(--badge-stream)',
}

export function ProgressBar({
  progress,
  className,
  tone = 'accent',
  height = 6,
  ariaLabel,
}: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(1, progress))
  const value = useSpring(0, { stiffness: 120, damping: 24, mass: 0.9 })
  const scaleX = useTransform(value, latest => Math.max(0, Math.min(1, latest)))

  useEffect(() => {
    value.set(clamped)
  }, [clamped, value])

  return (
    <div
      className={cn(
        'relative w-full overflow-hidden rounded-full bg-[var(--surface-3)]',
        className,
      )}
      style={{ height }}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
    >
      <m.div
        className="absolute inset-y-0 left-0 w-full origin-left rounded-full"
        style={{ scaleX, background: toneColors[tone] }}
      />
    </div>
  )
}
