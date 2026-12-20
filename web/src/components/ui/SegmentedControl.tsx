import { useId } from 'react'

import { m } from 'motion/react'

import { cn } from '@/lib/cn'
import { springs } from '@/lib/motion'

interface Option<T extends string> {
  value: T
  label: string
  icon?: React.ReactNode
}

interface SegmentedControlProps<T extends string> {
  options: Option<T>[]
  value: T
  onChange: (value: T) => void
  className?: string
  ariaLabel?: string
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className,
  ariaLabel,
}: SegmentedControlProps<T>) {
  const id = useId()
  return (
    <div
      className={cn(
        'relative inline-flex items-center gap-1 rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-1',
        className,
      )}
      role="tablist"
      aria-label={ariaLabel}
    >
      {options.map(option => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'relative z-10 inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-[8px] px-2.5 text-xs font-semibold transition-colors sm:gap-1.5 sm:px-4 sm:text-[13px]',
              active ? 'text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg)]',
            )}
          >
            {active && (
              <m.span
                layoutId={`segment-${id}`}
                className="absolute inset-0 -z-10 rounded-[8px] bg-[var(--surface)] shadow-[var(--shadow-sm)]"
                transition={springs.layout}
              />
            )}
            {option.icon}
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
