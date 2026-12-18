import { motion } from 'motion/react'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'
import { fade } from '@/lib/motion'

interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  className?: string
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <motion.div
      variants={fade}
      initial="initial"
      animate="animate"
      className={cn(
        'flex min-h-[340px] flex-col items-center justify-center rounded-[var(--radius-xl)] border border-dashed border-[var(--border-strong)] bg-[color-mix(in_srgb,var(--surface)_40%,transparent)] px-8 py-16 text-center',
        className,
      )}
    >
      {icon && (
        <div className="mb-5 grid size-16 place-items-center rounded-[16px] border border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--accent)] shadow-[var(--shadow-sm)]">
          {icon}
        </div>
      )}
      <h3 className="text-lg font-semibold tracking-[-0.01em] text-[var(--fg)]">{title}</h3>
      {description && (
        <p className="mt-2 max-w-md text-sm leading-relaxed text-[var(--muted)]">{description}</p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </motion.div>
  )
}
