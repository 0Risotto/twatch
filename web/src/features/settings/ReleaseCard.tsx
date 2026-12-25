import { ChevronDown, ExternalLink } from 'lucide-react'

import { cn } from '@/lib/cn'
import type { ReleaseNote } from '@/lib/releases'

import { Badge } from '@/components/ui/Badge'

import { renderMarkdown } from './releaseMarkdown'

export function ReleaseCard({
  note,
  open,
  current,
  latest,
  onToggle,
}: {
  note: ReleaseNote
  open: boolean
  current: boolean
  latest: boolean
  onToggle: () => void
}) {
  return (
    <article
      className={cn(
        'overflow-hidden rounded-[12px] border bg-[var(--surface-2)] transition-colors',
        open ? 'border-[var(--border-strong)]' : 'border-[var(--border-soft)]',
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--hover)]"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-semibold text-[var(--fg)]">{note.tag}</span>
          {current && <Badge tone="accent">Installed</Badge>}
          {!current && latest && <Badge tone="success">Latest</Badge>}
        </div>
        <ChevronDown
          className={cn(
            'size-4 shrink-0 text-[var(--muted)] transition-transform duration-200',
            open && 'rotate-180',
          )}
        />
      </button>
      {open && (
        <div className="space-y-4 border-t border-[var(--border-soft)] bg-[var(--surface)] px-4 py-4">
          <div className="space-y-4">{renderMarkdown(note.markdown)}</div>
          <a
            href={note.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent)] hover:underline"
          >
            Open GitHub release
            <ExternalLink className="size-3" />
          </a>
        </div>
      )}
    </article>
  )
}
