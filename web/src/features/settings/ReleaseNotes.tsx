import { type ReactNode, useState } from 'react'

import { ChevronDown, ExternalLink } from 'lucide-react'

import { cn } from '@/lib/cn'
import { currentReleaseVersion, RELEASE_NOTES, type ReleaseNote } from '@/lib/releases'

import { Badge } from '@/components/ui/Badge'

function safeHref(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const tokens = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+)/g
  const nodes: ReactNode[] = []
  let cursor = 0
  let index = 0
  for (const match of text.matchAll(tokens)) {
    const start = match.index ?? 0
    if (start > cursor) nodes.push(text.slice(cursor, start))
    const token = match[0]
    const key = `${keyPrefix}-${index}`
    index += 1
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--fg)]">
          {renderInline(token.slice(2, -2), key)}
        </strong>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-1 py-0.5 font-mono text-[11px] text-[var(--fg)]"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
      const href = link ? safeHref(link[2]) : null
      if (link && href) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
          >
            {link[1]}
          </a>,
        )
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith('http')) {
      const href = safeHref(token)
      if (href) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="break-all font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
          >
            {token}
          </a>,
        )
      } else {
        nodes.push(token)
      }
    } else {
      nodes.push(token)
    }
    cursor = start + token.length
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

interface ListItem {
  depth: number
  text: string
}

function renderMarkdown(markdown: string): ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const nodes: ReactNode[] = []
  let paragraph: string[] = []
  let list: ListItem[] = []
  let blockIndex = 0

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    const text = paragraph.join(' ')
    nodes.push(
      <p key={`p-${blockIndex}`} className="text-[13px] leading-relaxed text-[var(--muted-strong)]">
        {renderInline(text, `p-${blockIndex}`)}
      </p>,
    )
    blockIndex += 1
    paragraph = []
  }

  const flushList = () => {
    if (list.length === 0) return
    const items = list
    nodes.push(
      <ul
        key={`ul-${blockIndex}`}
        className="list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-[var(--muted-strong)]"
      >
        {items.map((item, index) => (
          <li
            key={`li-${blockIndex}-${index}`}
            style={item.depth > 0 ? { marginLeft: item.depth * 18 } : undefined}
          >
            {renderInline(item.text, `li-${blockIndex}-${index}`)}
          </li>
        ))}
      </ul>,
    )
    blockIndex += 1
    list = []
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      flushParagraph()
      flushList()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    if (heading) {
      flushParagraph()
      flushList()
      // The release card already shows the version title from the filename.
      if (heading[1].length <= 2) continue
      nodes.push(
        <h3
          key={`h-${blockIndex}`}
          className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]"
        >
          {renderInline(heading[2], `h-${blockIndex}`)}
        </h3>,
      )
      blockIndex += 1
      continue
    }
    const bullet = /^(\s*)-\s+(.*)$/.exec(rawLine)
    if (bullet) {
      flushParagraph()
      list.push({ depth: Math.floor(bullet[1].length / 2), text: bullet[2] })
      continue
    }
    flushList()
    paragraph.push(trimmed)
  }
  flushParagraph()
  flushList()
  return nodes
}

function ReleaseCard({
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

export function ReleaseNotes({ currentVersion }: { currentVersion?: string | null }) {
  const current = currentReleaseVersion(currentVersion)
  const initial = RELEASE_NOTES.some(note => note.version === current)
    ? current
    : (RELEASE_NOTES[0]?.version ?? null)
  const [openVersion, setOpenVersion] = useState<string | null>(initial)
  const latest = RELEASE_NOTES[0]?.version ?? null

  if (RELEASE_NOTES.length === 0) {
    return (
      <p className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-3.5 py-4 text-xs text-[var(--muted)]">
        No release notes are bundled with this build.
      </p>
    )
  }

  return (
    <div className="space-y-2">
      {RELEASE_NOTES.map(note => (
        <ReleaseCard
          key={note.version}
          note={note}
          open={openVersion === note.version}
          current={note.version === current}
          latest={note.version === latest}
          onToggle={() => setOpenVersion(note.version)}
        />
      ))}
    </div>
  )
}
