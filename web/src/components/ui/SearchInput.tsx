import { forwardRef, type KeyboardEventHandler } from 'react'

import { Loader2, Search } from 'lucide-react'

import { cn } from '@/lib/cn'

interface SearchInputProps {
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  placeholder?: string
  loading?: boolean
  autoFocus?: boolean
  size?: 'md' | 'lg'
  className?: string
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    value,
    onChange,
    ariaLabel,
    placeholder,
    loading = false,
    autoFocus = false,
    size = 'md',
    className,
    onKeyDown,
  },
  ref,
) {
  const large = size === 'lg'
  return (
    <div className={cn('relative', className)}>
      <Search
        className={cn(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-[var(--muted)]',
          large ? 'left-5 size-[18px]' : 'left-3.5 size-4',
        )}
      />
      {loading && (
        <Loader2
          className={cn(
            'pointer-events-none absolute top-1/2 -translate-y-1/2 animate-spin text-[var(--accent)]',
            large ? 'right-5 size-[18px]' : 'right-3.5 size-4',
          )}
        />
      )}
      <input
        ref={ref}
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
        className={cn(
          'w-full border border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--fg)] outline-none transition placeholder:text-[var(--faint)] focus:border-[var(--accent)]',
          large
            ? 'h-14 rounded-[12px] pl-12 pr-12 text-[15px] focus:shadow-[0_0_0_4px_var(--accent-soft)]'
            : 'h-11 rounded-[10px] pl-10 pr-4 text-[13px]',
        )}
      />
    </div>
  )
})
