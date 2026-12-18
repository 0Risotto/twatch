import { motion } from 'motion/react'
import type { ReactNode } from 'react'

import { easeOut } from '@/lib/motion'

interface PageHeaderProps {
  eyebrow?: string
  title: string
  description?: string
  actions?: ReactNode
  media?: ReactNode
}

export function PageHeader({ eyebrow, title, description, actions, media }: PageHeaderProps) {
  return (
    <motion.header
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: easeOut }}
      className="mb-7 flex flex-wrap items-start justify-between gap-5"
    >
      <div className="flex min-w-0 items-start gap-5">
        {media}
        <div className="min-w-0">
          {eyebrow && (
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
              {eyebrow}
            </p>
          )}
          <h1 className="text-[clamp(1.75rem,2.8vw,2.5rem)] font-semibold leading-[1.12] tracking-[-0.035em] text-[var(--fg)]">
            {title}
          </h1>
          {description && (
            <p className="mt-2.5 max-w-3xl text-[15px] leading-relaxed text-[var(--muted)]">
              {description}
            </p>
          )}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-3">{actions}</div>}
    </motion.header>
  )
}

export function SectionHeader({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string
  action?: ReactNode
}) {
  return (
    <div className="mb-4 flex items-center justify-between gap-4">
      <div>
        <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">{title}</h2>
        {hint && <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">{hint}</p>}
      </div>
      {action}
    </div>
  )
}
