import { Check, Minus } from 'lucide-react'

import { cn } from '@/lib/cn'

interface SelectionCheckboxProps {
  checked: boolean
  indeterminate?: boolean
  label: string
  onChange: () => void
  disabled?: boolean
  className?: string
}

export function SelectionCheckbox({
  checked,
  indeterminate = false,
  label,
  onChange,
  disabled = false,
  className,
}: SelectionCheckboxProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={label}
      disabled={disabled}
      onClick={event => {
        event.stopPropagation()
        if (!disabled) onChange()
      }}
      className={cn(
        'grid size-5 shrink-0 place-items-center rounded-[4px] border transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        checked || indeterminate
          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
          : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-transparent hover:border-[var(--accent)]',
        className,
      )}
    >
      {indeterminate ? (
        <Minus className="size-3.5" strokeWidth={3} />
      ) : (
        <Check className="size-3.5" strokeWidth={3} />
      )}
    </button>
  )
}
