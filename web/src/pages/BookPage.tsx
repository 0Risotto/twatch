import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  Highlighter,
  ListTree,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'

import { Button, IconButton } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { readerKeyAction } from '@/features/books/keyboard'
import { nextScrollGesture, type ScrollGesture } from '@/features/books/scroll'
import type { ReaderHandle, ReaderProgress, TocEntry } from '@/features/books/types'
import { useReaderState } from '@/features/books/useReaderState'

const EpubReader = lazy(() =>
  import('@/features/books/EpubReader').then(module => ({ default: module.EpubReader })),
)
const PdfReader = lazy(() =>
  import('@/features/books/PdfReader').then(module => ({ default: module.PdfReader })),
)

function ReaderFallback() {
  return (
    <div className="panel min-h-[360px] flex-1 p-6">
      <SkeletonRows count={8} />
    </div>
  )
}

type SidebarTab = 'contents' | 'notes' | 'bookmarks'

function formatOf(name: string): string {
  const extension = name.split('.').pop()?.toUpperCase()
  return extension || 'BOOK'
}

const OPEN_BOOKS_KEY = 'twatch.reader.open-books'
const MAX_OPEN_BOOKS = 8

function readOpenBooks(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(OPEN_BOOKS_KEY) ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string').slice(-MAX_OPEN_BOOKS)
      : []
  } catch {
    return []
  }
}

function writeOpenBooks(ids: string[]): void {
  try {
    window.localStorage.setItem(OPEN_BOOKS_KEY, JSON.stringify(ids.slice(-MAX_OPEN_BOOKS)))
  } catch {
    // Tabs are best-effort.
  }
}

interface TocNode extends TocEntry {
  children: TocNode[]
}

function buildTocTree(entries: TocEntry[]): TocNode[] {
  const roots: TocNode[] = []
  const stack: TocNode[] = []

  for (const entry of entries) {
    const node: TocNode = { ...entry, children: [] }
    while (stack.length > 0 && stack[stack.length - 1].depth >= node.depth) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push(node)
  }

  return roots
}

function findAncestorIds(nodes: TocNode[], id: string, path: string[] = []): string[] | null {
  for (const node of nodes) {
    if (node.id === id) return path
    const nested = findAncestorIds(node.children, id, [...path, node.id])
    if (nested !== null) return nested
  }
  return null
}

function pageOfLocator(locator: string): number | null {
  if (!locator.startsWith('page:')) return null
  const page = Number(locator.slice(5))
  return Number.isFinite(page) ? page : null
}

export function BookPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const libraryId = params.get('library')
  const library = useQuery({
    queryKey: ['library'],
    queryFn: api.library,
    staleTime: 30_000,
  })
  const entry = libraryId ? (library.data?.find(item => item.id === libraryId) ?? null) : null
  const reader = useRef<ReaderHandle>(null)
  const {
    state,
    setProgress,
    setSettings,
    addAnnotation,
    removeAnnotation,
    addBookmark,
    removeBookmark,
  } = useReaderState(entry?.id ?? null)
  const [toc, setToc] = useState<TocEntry[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [tab, setTab] = useState<SidebarTab>('contents')
  const [openBooks, setOpenBooks] = useState<string[]>(readOpenBooks)
  const [pageNote, setPageNote] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [pageControlsVisible, setPageControlsVisible] = useState(true)
  const heldScroll = useRef<ScrollGesture | null>(null)
  const pageControlsRef = useRef<HTMLDivElement>(null)
  const pageControlsTimer = useRef<number | null>(null)

  const schedulePageControlsHide = useCallback(() => {
    if (pageControlsTimer.current) window.clearTimeout(pageControlsTimer.current)
    pageControlsTimer.current = window.setTimeout(() => {
      const controls = pageControlsRef.current
      if (controls?.matches(':hover') || controls?.contains(document.activeElement)) return
      setPageControlsVisible(false)
    }, 2600)
  }, [])

  const revealPageControls = useCallback(() => {
    setPageControlsVisible(true)
    schedulePageControlsHide()
  }, [schedulePageControlsHide])

  useEffect(() => {
    revealPageControls()
    return () => {
      if (pageControlsTimer.current) window.clearTimeout(pageControlsTimer.current)
    }
  }, [revealPageControls])

  const progress: ReaderProgress = state.progress
  const isPdf = entry?.name.toLowerCase().endsWith('.pdf') ?? false
  const isEpub = entry?.name.toLowerCase().endsWith('.epub') ?? false
  const isText = entry?.name.toLowerCase().endsWith('.txt') ?? false
  const hasReader = Boolean(entry && (isPdf || isEpub || isText))
  const notes = state.annotations
  const bookmarks = state.bookmarks

  useEffect(() => {
    if (!entry?.id) return
    setOpenBooks(previous => {
      if (previous.includes(entry.id)) return previous
      const next = [...previous, entry.id].slice(-MAX_OPEN_BOOKS)
      writeOpenBooks(next)
      return next
    })
  }, [entry?.id])

  useEffect(() => {
    revealPageControls()
  }, [progress.locator, revealPageControls])

  const tocTree = useMemo(() => buildTocTree(toc), [toc])
  const activeTocId = (() => {
    if (toc.length === 0) return null
    if (isPdf) {
      const current = pageOfLocator(progress.locator)
      if (current === null) return null
      const candidates = toc
        .map((item, index) => ({
          item,
          index,
          page: pageOfLocator(item.locator),
          depth: item.depth,
        }))
        .filter((entry): entry is typeof entry & { page: number } => entry.page !== null)
        .filter(entry => entry.page <= current)
        .sort((a, b) => a.page - b.page || a.depth - b.depth || a.index - b.index)
      return candidates.at(-1)?.item.id ?? null
    }
    if (isEpub) {
      const href = progress.href?.split('#')[0]
      if (href) {
        const exact = toc.find(item => item.locator.split('#')[0] === href)
        if (exact) return exact.id
      }
      return toc.find(item => item.label === progress.label)?.id ?? null
    }
    return null
  })()

  useEffect(() => {
    setExpanded(new Set())
  }, [entry?.id])

  useEffect(() => {
    if (!activeTocId) return
    const ancestors = findAncestorIds(tocTree, activeTocId)
    if (!ancestors?.length) return
    setExpanded(previous => {
      let changed = false
      const next = new Set(previous)
      for (const id of ancestors) {
        if (!next.has(id)) {
          next.add(id)
          changed = true
        }
      }
      return changed ? next : previous
    })
  }, [activeTocId, tocTree])

  useEffect(() => {
    if (!activeTocId || tab !== 'contents') return
    const timer = window.setTimeout(() => {
      document
        .querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(activeTocId)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [activeTocId, expanded, tab])

  useEffect(() => {
    if (!hasReader) return
    const onKeyDown = (event: KeyboardEvent) => {
      const action = readerKeyAction(event)
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      if (action === 'up' || action === 'down') {
        const { gesture, delta } = nextScrollGesture(heldScroll.current, action)
        heldScroll.current = gesture
        reader.current?.scrollBy(delta)
        return
      }
      if (action === 'first') reader.current?.first()
      else if (action === 'last') reader.current?.last()
      else if (action === 'next') reader.current?.next()
      else reader.current?.prev()
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (!heldScroll.current) return
      if (!['ArrowDown', 'ArrowUp', 'j', 'J', 'k', 'K'].includes(event.key)) return
      heldScroll.current = null
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [hasReader, revealPageControls])

  const toggleExpanded = (id: string) => {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderTocNode = (node: TocNode): ReactNode => {
    const hasChildren = node.children.length > 0
    const isExpanded = expanded.has(node.id)
    const isActive = activeTocId === node.id
    return (
      <div key={node.id} data-toc-id={node.id} style={{ paddingLeft: `${node.depth * 10}px` }}>
        <div
          className={cn(
            'flex items-start rounded-[3px] transition-colors',
            isActive ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-2)]',
          )}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${node.label}`}
              aria-expanded={isExpanded}
              onClick={() => toggleExpanded(node.id)}
              className="mt-0.5 grid size-6 shrink-0 place-items-center text-[var(--faint)] transition-colors hover:text-[var(--fg)]"
            >
              <ChevronRight
                className={cn('size-3 transition-transform', isExpanded && 'rotate-90')}
              />
            </button>
          ) : (
            <span className="size-6 shrink-0" />
          )}
          <button
            type="button"
            onClick={() => reader.current?.goTo(node.locator)}
            className={cn(
              'flex min-w-0 flex-1 items-start gap-2 py-1.5 pr-2 text-left text-[11px] leading-snug',
              isActive ? 'text-[var(--fg)]' : 'text-[var(--muted)]',
            )}
          >
            <span
              className={cn(
                'mt-1 size-1 shrink-0 rounded-full bg-current',
                isActive ? 'opacity-100' : 'opacity-40',
              )}
            />
            <span className="line-clamp-2">{node.label}</span>
            {hasChildren ? (
              <span className="ml-auto shrink-0 rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--faint)]">
                {node.children.length}
              </span>
            ) : null}
          </button>
        </div>
        {hasChildren && isExpanded ? <div>{node.children.map(renderTocNode)}</div> : null}
      </div>
    )
  }

  const back = () => {
    if (window.history.length > 1) navigate(-1)
    else navigate('/library')
  }

  const bookmarkCurrent = () => {
    if (!hasReader || !progress.locator) return
    addBookmark({
      locator: progress.locator,
      label: isEpub
        ? `${progress.label || 'Reading'} · ${Math.round(progress.percent)}%`
        : progress.label || 'Bookmark',
      chapter: progress.label,
    })
  }

  const switchBook = (id: string) => {
    navigate(`/book?library=${encodeURIComponent(id)}`)
  }

  const closeBook = (id: string) => {
    const remaining = openBooks.filter(bookId => bookId !== id)
    setOpenBooks(remaining)
    writeOpenBooks(remaining)
    if (entry?.id === id) {
      const fallback = remaining.at(-1)
      navigate(fallback ? `/book?library=${encodeURIComponent(fallback)}` : '/library', {
        replace: true,
      })
    }
  }

  const bookName = (id: string) => library.data?.find(item => item.id === id)?.name ?? 'Book'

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
      <div className="panel relative flex flex-wrap items-center gap-2 px-4 py-2.5">
        <Button variant="ghost" size="sm" onClick={back} aria-label="Back">
          <ArrowLeft className="size-4" />
          <span className="hidden sm:inline">Back</span>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold tracking-[-0.01em] text-[var(--fg)]">
            {entry?.name ?? 'Book'}
          </h1>
          <p className="mt-0.5 truncate text-[10px] uppercase tracking-[0.09em] text-[var(--faint)]">
            {entry ? formatOf(entry.name) : 'Loading…'}
          </p>
        </div>
        {hasReader && (
          <IconButton
            label="Bookmark this location"
            title="Bookmark this location"
            variant="ghost"
            size="sm"
            disabled={!progress.locator}
            onClick={bookmarkCurrent}
          >
            <BookmarkPlus className="size-4" />
          </IconButton>
        )}
        {(isEpub || isPdf) && (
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
          <div className="flex items-center gap-1 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-0.5">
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
        {openBooks.length > 1 && (
          <div className="order-last flex w-full items-center gap-1 overflow-x-auto border-t border-[var(--border-soft)] pt-2">
            {openBooks.map(id => (
              <div
                key={id}
                className={cn(
                  'flex shrink-0 items-center gap-0.5 rounded-[6px] border px-1 text-[10px]',
                  id === entry?.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--fg)]'
                    : 'border-[var(--border-soft)] text-[var(--muted)]',
                )}
              >
                <button
                  type="button"
                  onClick={() => switchBook(id)}
                  className="max-w-40 truncate px-1.5 py-1 text-left hover:text-[var(--fg)]"
                  title={bookName(id)}
                >
                  {bookName(id)}
                </button>
                <button
                  type="button"
                  onClick={() => closeBook(id)}
                  aria-label={`Close ${bookName(id)}`}
                  className="grid size-5 place-items-center rounded-[4px] text-[var(--faint)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)]"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {library.isLoading && <SkeletonRows count={4} />}

      {entry && (
        <div className="panel relative flex min-h-0 flex-1 overflow-hidden">
          {sidebarOpen && (
            <button
              type="button"
              aria-label="Close contents and notes"
              className="absolute inset-0 z-10 bg-black/45 md:hidden"
              onClick={() => setSidebarOpen(false)}
            />
          )}
          {!sidebarOpen && (
            <div className="absolute left-2 top-2 z-30 flex items-center gap-0.5 rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface)] p-0.5 shadow-[var(--shadow-md)]">
              <IconButton
                label="Show contents and notes"
                title="Show contents and notes"
                aria-controls="reader-contents"
                size="sm"
                onClick={() => setSidebarOpen(true)}
              >
                <PanelLeftOpen className="size-3.5" />
              </IconButton>
            </div>
          )}
          <aside
            id="reader-contents"
            inert={!sidebarOpen}
            aria-hidden={!sidebarOpen}
            className={cn(
              'relative z-20 flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-[var(--border-soft)] bg-[var(--surface)] transition-[width,opacity] duration-200 ease-out max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:shadow-[var(--shadow-lg)]',
              sidebarOpen ? 'w-[260px] opacity-100' : 'invisible w-0 border-transparent opacity-0',
            )}
          >
            <div className="flex h-full w-[260px] min-w-0 flex-col">
              <div className="flex items-center gap-1 border-b border-[var(--border-soft)] px-2 py-2">
                <button
                  type="button"
                  onClick={() => setTab('contents')}
                  className={cn(
                    'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[6px] text-[11px] font-semibold transition-colors',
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
                    'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[6px] text-[11px] font-semibold transition-colors',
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
                <button
                  type="button"
                  onClick={() => setTab('bookmarks')}
                  className={cn(
                    'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[6px] text-[11px] font-semibold transition-colors',
                    tab === 'bookmarks'
                      ? 'bg-[var(--surface-2)] text-[var(--fg)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]',
                  )}
                >
                  <Bookmark className="size-3.5" />
                  Marks
                  {bookmarks.length > 0 && (
                    <span className="rounded-full bg-[var(--accent)] px-1.5 text-[9px] text-[var(--accent-fg)]">
                      {bookmarks.length}
                    </span>
                  )}
                </button>
                <IconButton
                  label="Hide contents and notes"
                  title="Hide contents and notes"
                  aria-controls="reader-contents"
                  size="sm"
                  onClick={() => setSidebarOpen(false)}
                >
                  <PanelLeftClose className="size-3.5" />
                </IconButton>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {tab === 'contents' ? (
                  toc.length ? (
                    <div className="space-y-0.5">{tocTree.map(renderTocNode)}</div>
                  ) : (
                    <p className="px-2 py-4 text-xs leading-relaxed text-[var(--muted)]">
                      {isPdf
                        ? 'This PDF has no outline. Use the page controls to navigate.'
                        : 'No chapter list is available for this book.'}
                    </p>
                  )
                ) : tab === 'bookmarks' ? (
                  <div className="space-y-2">
                    {bookmarks.length === 0 ? (
                      <p className="px-2 py-4 text-xs leading-relaxed text-[var(--muted)]">
                        No bookmarks yet. Use the bookmark button in the header to save your current
                        page or location.
                      </p>
                    ) : (
                      bookmarks.map(bookmark => (
                        <div
                          key={bookmark.id}
                          className="group flex items-start gap-1 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-2"
                        >
                          <button
                            type="button"
                            onClick={() => reader.current?.goTo(bookmark.locator)}
                            className="flex min-w-0 flex-1 items-start gap-2 text-left"
                          >
                            <Bookmark className="mt-0.5 size-3.5 shrink-0 text-[var(--accent)]" />
                            <span className="min-w-0 flex-1">
                              <span className="block line-clamp-2 text-[11px] leading-snug text-[var(--fg)]">
                                {bookmark.label}
                              </span>
                              {bookmark.chapter && bookmark.chapter !== bookmark.label && (
                                <span className="mt-0.5 block truncate text-[9px] uppercase tracking-[0.06em] text-[var(--faint)]">
                                  {bookmark.chapter}
                                </span>
                              )}
                            </span>
                          </button>
                          <IconButton
                            label="Remove bookmark"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeBookmark(bookmark.id)}
                          >
                            <Trash2 className="size-3" />
                          </IconButton>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {isPdf && (
                      <div className="rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-2">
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
                          className="group rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-2"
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
            </div>
          </aside>

          <section
            tabIndex={0}
            aria-label="Book content"
            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Home End"
            onPointerMove={revealPageControls}
            onPointerDownCapture={revealPageControls}
            onFocusCapture={revealPageControls}
            onPointerDown={event => {
              if (
                event.target instanceof HTMLElement &&
                event.target.closest('button, a, input, textarea, select')
              ) {
                return
              }
              event.currentTarget.focus({ preventScroll: true })
            }}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-3 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/35 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)] [&>.panel]:rounded-none [&>.panel]:border-0 [&>.panel]:shadow-none"
          >
            {(isEpub || isPdf) && entry && (
              <Suspense fallback={<ReaderFallback />}>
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
                    spread={state.settings.spread}
                    annotations={notes}
                    onToc={setToc}
                    onProgress={setProgress}
                    onAddAnnotation={addAnnotation}
                  />
                )}
              </Suspense>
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
                  className="btn btn-primary h-9 rounded-[10px] px-3.5 text-xs"
                >
                  <ExternalLink className="size-4" />
                  Open file
                </a>
              </div>
            )}

            {(isPdf || isEpub) && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
                <div
                  ref={pageControlsRef}
                  role="group"
                  aria-label="Page navigation"
                  aria-hidden={!pageControlsVisible}
                  inert={!pageControlsVisible}
                  onPointerEnter={revealPageControls}
                  onPointerLeave={schedulePageControlsHide}
                  onFocusCapture={revealPageControls}
                  onBlurCapture={schedulePageControlsHide}
                  className={cn(
                    'pointer-events-auto flex items-center gap-0.5 rounded-[3px] border border-white/10 bg-[var(--bg)] px-1 py-0.5 shadow-[0_10px_30px_rgba(0,0,0,0.5)] transition-[opacity,transform] duration-300 ease-out',
                    pageControlsVisible
                      ? 'translate-y-0 opacity-90 hover:opacity-100 focus-within:opacity-100'
                      : 'pointer-events-none translate-y-2 opacity-0',
                  )}
                >
                  <IconButton
                    label="Previous page"
                    title="Previous page · Left arrow / Page Up / P"
                    aria-keyshortcuts="ArrowLeft PageUp P"
                    variant="ghost"
                    size="sm"
                    onClick={() => reader.current?.prev()}
                  >
                    <ChevronLeft className="size-4" />
                  </IconButton>
                  <span className="max-w-[15rem] truncate px-2 text-center font-mono text-[10px] text-[var(--muted)]">
                    {progress.label || 'Reading'}
                  </span>
                  <IconButton
                    label="Next page"
                    title="Next page · Right arrow / Page Down / Space / N"
                    aria-keyshortcuts="ArrowRight PageDown Space N"
                    variant="ghost"
                    size="sm"
                    onClick={() => reader.current?.next()}
                  >
                    <ChevronRight className="size-4" />
                  </IconButton>
                </div>
              </div>
            )}
          </section>

          <div
            role="progressbar"
            aria-label="Reading progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress.percent)}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-30 h-[2px] bg-[var(--border-soft)]/40"
          >
            <div
              className="h-full bg-[var(--accent)] transition-[width] duration-300 ease-out"
              style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
