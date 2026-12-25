import { useState } from 'react'

import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

export function SettingsSection({
  id,
  icon,
  title,
  description,
  children,
  action,
  collapsible = false,
  defaultOpen = true,
}: {
  id?: string
  icon: ReactNode
  title: string
  description?: ReactNode
  children: ReactNode
  action?: ReactNode
  collapsible?: boolean
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = id ? `${id}-body` : undefined
  const iconBadge = (
    <span className="grid size-10 shrink-0 place-items-center rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--accent)]">
      {icon}
    </span>
  )

  return (
    <section id={id} className="panel scroll-mt-24 overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-soft)] px-5 py-4">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen(value => !value)}
            className="flex min-w-0 flex-1 items-center gap-4 text-left"
          >
            {iconBadge}
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold text-[var(--fg)]">{title}</span>
              {description ? (
                <span className="mt-0.5 block text-xs leading-relaxed text-[var(--muted)]">
                  {description}
                </span>
              ) : null}
            </span>
            <ChevronDown
              className={cn(
                'ml-auto size-4 shrink-0 text-[var(--muted)] transition-transform duration-200',
                open && 'rotate-180',
              )}
            />
          </button>
        ) : (
          <div className="flex items-center gap-4">
            {iconBadge}
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--fg)]">{title}</h2>
              {description ? (
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">{description}</p>
              ) : null}
            </div>
          </div>
        )}
        {action}
      </header>
      {(!collapsible || open) && (
        <div id={bodyId} className="p-5">
          {children}
        </div>
      )}
    </section>
  )
}
