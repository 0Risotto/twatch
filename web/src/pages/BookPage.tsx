import { useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  Highlighter,
  ListTree,
  Minus,
  Plus,
  StickyNote,
  Trash2,
} from 'lucide-react'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'

import { Button, IconButton } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ProgressBar } from '@/components/ui/Progress'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { EpubReader } from '@/features/books/EpubReader'
import { PdfReader } from '@/features/books/PdfReader'
import type { ReaderHandle, ReaderProgress, TocEntry } from '@/features/books/types'
import { useReaderState } from '@/features/books/useReaderState'

type SidebarTab = 'contents' | 'notes'

function formatOf(name: string): string {
  const extension = name.split('.').pop()?.toUpperCase()
  return extension || 'BOOK'
}

export function BookPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const libraryId = params.get('library')
  const library = useQuery({
    queryKey: ['library'],
    queryFn: api.library,
    enabled: Boolean(libraryId),
    staleTime: 30_000,
  })
  const entry = libraryId ? (library.data?.find(item => item.id === libraryId) ?? null) : null
  const reader = useRef<ReaderHandle>(null)
  const { state, setProgress, setSettings, addAnnotation, removeAnnotation } = useReaderState(
    entry?.id ?? null,
  )
  const [toc, setToc] = useState<TocEntry[]>([])
  const [tab, setTab] = useState<SidebarTab>('contents')
  const [pageNote, setPageNote] = useState('')

  const progress: ReaderProgress = state.progress
  const isPdf = entry?.name.toLowerCase().endsWith('.pdf') ?? false
  const isEpub = entry?.name.toLowerCase().endsWith('.epub') ?? false
  const isText = entry?.name.toLowerCase().endsWith('.txt') ?? false
  const hasReader = Boolean(entry && (isPdf || isEpub || isText))
  const notes = state.annotations

  const back = () => {
    if (window.history.length > 1) navigate(-1)
    else navigate('/library')
  }

  const addPageNote = () => {
    if (!entry || !pageNote.trim()) return
    addAnnotation({
      kind: 'note',
      color: '#f6d365',
      locator: progress.locator || 'page:1',
      chapter: progress.label,
      text: '',
      note: pageNote.trim(),
    })
    setPageNote('')
  }

  if (!libraryId || (!library.isLoading && !entry)) {
    return (
      <EmptyState
        icon={<BookOpen className="size-6" />}
        title="Book not found"
        description="This book is no longer in the local library."
        action={<Button onClick={() => navigate('/library')}>Open library</Button>}
      />
    )
  }

  return (
    <div className="flex h-[calc(100dvh-112px)] min-h-0 flex-col gap-3 overflow-hidden max-md:h-[calc(100dvh-176px)]">
      <div className="panel flex flex-wrap items-center gap-2 px-3 py-2">
        <Button variant="ghost" size="sm" onClick={back} aria-label="Back">
          <ArrowLeft className="size-4" />
          <span className="hidden sm:inline">Back</span>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold tracking-[-0.01em] text-[var(--fg)]">
            {entry?.name ?? 'Book'}
          </h1>
          <p className="mt-0.5 truncate text-[10px] uppercase tracking-[0.09em] text-[var(--faint)]">
            {entry ? `${formatOf(entry.name)} · ${progress.label || 'Ready'}` : 'Loading…'}
          </p>
        </div>
        <div className="hidden items-center gap-2 sm:flex">
          <div className="w-28">
            <ProgressBar progress={progress.percent / 100} height={4} />
          </div>
          <span className="w-9 text-right font-mono text-[10px] tabular text-[var(--muted)]">
            {Math.round(progress.percent)}%
          </span>
        </div>
        <div className="flex items-center gap-1">
          <IconButton
            label="Previous page"
            variant="ghost"
            size="sm"
            onClick={() => reader.current?.prev()}
          >
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton
            label="Next page"
            variant="ghost"
            size="sm"
            onClick={() => reader.current?.next()}
          >
            <ChevronRight className="size-4" />
          </IconButton>
        </div>
        {isEpub && (
          <IconButton
            label={state.settings.spread ? 'Single page view' : 'Two page view'}
            variant={state.settings.spread ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setSettings({ ...state.settings, spread: !state.settings.spread })}
          >
            <Columns2 className="size-4" />
          </IconButton>
        )}
        {isEpub && (
          <div className="flex items-center gap-1 rounded-[3px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-0.5">
            <IconButton
              label="Decrease font size"
              variant="ghost"
              size="sm"
              disabled={state.settings.fontSize <= 70}
              onClick={() =>
                setSettings({ ...state.settings, fontSize: state.settings.fontSize - 10 })
              }
            >
              <Minus className="size-3.5" />
            </IconButton>
            <span className="min-w-9 text-center font-mono text-[10px] text-[var(--muted)]">
              {state.settings.fontSize}%
            </span>
            <IconButton
              label="Increase font size"
              variant="ghost"
              size="sm"
              disabled={state.settings.fontSize >= 180}
              onClick={() =>
                setSettings({ ...state.settings, fontSize: state.settings.fontSize + 10 })
              }
            >
              <Plus className="size-3.5" />
            </IconButton>
          </div>
        )}
      </div>

      {library.isLoading && <SkeletonRows count={4} />}

      {entry && (
        <div className="grid min-h-0 flex-1 gap-3 xl:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="panel min-h-0 overflow-hidden">
            <div className="flex items-center gap-1 border-b border-[var(--border-soft)] px-2 py-2">
              <button
                type="button"
                onClick={() => setTab('contents')}
                className={cn(
                  'flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[3px] text-[11px] font-semibold transition-colors',
                  tab === 'contents'
                    ? 'bg-[var(--surface-2)] text-[var(--fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]',
                )}
              >
                <ListTree className="size-3.5" />
                Contents
              </button>
              <button
                type="button"
                onClick={() => setTab('notes')}
                className={cn(
                  'flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[3px] text-[11px] font-semibold transition-colors',
                  tab === 'notes'
                    ? 'bg-[var(--surface-2)] text-[var(--fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]',
                )}
              >
                <Highlighter className="size-3.5" />
                Notes
                {notes.length > 0 && (
                  <span className="rounded-full bg-[var(--accent)] px-1.5 text-[9px] text-[var(--accent-fg)]">
                    {notes.length}
                  </span>
                )}
              </button>
            </div>
            <div className="h-[calc(100%-46px)] overflow-y-auto p-2">
              {tab === 'contents' ? (
                toc.length ? (
                  <div className="space-y-0.5">
                    {toc.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => reader.current?.goTo(item.locator)}
                        className={cn(
                          'flex w-full items-start gap-2 rounded-[3px] px-2 py-1.5 text-left text-[11px] leading-snug transition-colors hover:bg-[var(--surface-2)]',
                          progress.label === item.label
                            ? 'bg-[var(--accent-soft)] text-[var(--fg)]'
                            : 'text-[var(--muted)]',
                        )}
                        style={{ paddingLeft: `${8 + item.depth * 10}px` }}
                      >
                        <span className="mt-1 size-1 shrink-0 rounded-full bg-current opacity-40" />
                        <span className="line-clamp-2">{item.label}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="px-2 py-4 text-xs leading-relaxed text-[var(--muted)]">
                    {isPdf
                      ? 'This PDF has no outline. Use the page controls to navigate.'
                      : 'No chapter list is available for this book.'}
                  </p>
                )
              ) : (
                <div className="space-y-2">
                  {isPdf && (
                    <div className="rounded-[3px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-2">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
                        Page note · {progress.label}
                      </p>
                      <textarea
                        value={pageNote}
                        onChange={event => setPageNote(event.target.value)}
                        placeholder="What do you want to remember?"
                        rows={3}
                        className="input mt-1.5 min-h-[64px] resize-y py-2 text-xs"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        className="mt-1.5"
                        disabled={!pageNote.trim()}
                        onClick={addPageNote}
                      >
                        <StickyNote className="size-3.5" />
                        Save page note
                      </Button>
                    </div>
                  )}
                  {notes.length === 0 ? (
                    <p className="px-2 py-4 text-xs leading-relaxed text-[var(--muted)]">
                      No highlights or notes yet. Select text in the book to add one.
                    </p>
                  ) : (
                    notes.map(annotation => (
                      <div
                        key={annotation.id}
                        className="group rounded-[3px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-2"
                      >
                        <button
                          type="button"
                          onClick={() => reader.current?.goTo(annotation.locator)}
                          className="flex w-full items-start gap-2 text-left"
                        >
                          <span
                            className="mt-1 size-2.5 shrink-0 rounded-full border border-black/10"
                            style={{ background: annotation.color }}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block line-clamp-2 text-[11px] leading-snug text-[var(--fg)]">
                              {annotation.note || annotation.text || annotation.chapter}
                            </span>
                            <span className="mt-0.5 block truncate text-[9px] uppercase tracking-[0.06em] text-[var(--faint)]">
                              {annotation.chapter || annotation.kind}
                            </span>
                          </span>
                        </button>
                        <div className="mt-1 flex justify-end">
                          <IconButton
                            label="Remove annotation"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeAnnotation(annotation.id)}
                          >
                            <Trash2 className="size-3" />
                          </IconButton>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </aside>

          <section className="flex min-h-0 flex-col gap-3">
            {isEpub && (
              <EpubReader
                ref={reader}
                entry={entry}
                initialLocator={state.progress.locator}
                fontSize={state.settings.fontSize}
                spread={state.settings.spread}
                annotations={notes}
                onToc={setToc}
                onProgress={setProgress}
                onAddAnnotation={addAnnotation}
              />
            )}

            {isPdf && (
              <PdfReader
                ref={reader}
                entry={entry}
                initialLocator={state.progress.locator}
                onToc={setToc}
                onProgress={setProgress}
              />
            )}

            {isText && (
              <div className="panel min-h-0 flex-1 overflow-hidden bg-[var(--surface-2)]">
                <iframe
                  src={entry.streamPath}
                  title={entry.name}
                  className="h-full min-h-0 w-full border-0"
                />
              </div>
            )}

            {!hasReader && (
              <div className="panel flex min-h-[360px] flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <BookOpen className="size-10 text-[var(--accent)]" />
                <h2 className="text-base font-semibold text-[var(--fg)]">
                  This format needs an external viewer
                </h2>
                <p className="max-w-md text-sm leading-relaxed text-[var(--muted)]">
                  PDF, EPUB, and plain-text books are shown in the app. Other book formats are
                  available through the local stream for now.
                </p>
                <a
                  href={entry.streamPath}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary h-9 px-3 text-xs"
                >
                  <ExternalLink className="size-4" />
                  Open file
                </a>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
