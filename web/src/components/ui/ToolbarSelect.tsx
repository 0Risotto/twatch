import type { SelectHTMLAttributes } from 'react'

import { cn } from '@/lib/cn'

export function ToolbarSelect({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cn(
        'h-9 rounded-[8px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 text-[12px] font-medium text-[var(--fg)] outline-none focus:border-[var(--accent)]',
        className,
      )}
    />
  )
}
