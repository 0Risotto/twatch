import type { ReactNode } from 'react'

export function InlineCode({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-1 py-0.5 font-mono text-[11px] text-[var(--fg)]">
      {children}
    </span>
  )
}
