import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'

import ePub, { type Book, type Contents, type NavItem, type Rendition } from '@likecoin/epub-ts'
import { Copy, Highlighter, Loader2, StickyNote, X } from 'lucide-react'

import type { LibraryEntry } from '@/types/api'

import { cn } from '@/lib/cn'
import { errorMessage } from '@/lib/errors'

import { Button } from '@/components/ui/Button'

import { HIGHLIGHT_COLORS } from './annotationColors'
import { readerKeyAction } from './keyboard'
import { nextScrollGesture, scrollElementBy, type ScrollGesture } from './scroll'
import type {
  ReaderAnnotation,
  ReaderHandle,
  ReaderProgress,
  ReaderSelection,
  TocEntry,
} from './types'

interface EpubReaderProps {
  entry: LibraryEntry
  initialLocator?: string
  fontSize: number
  spread: boolean
  annotations: ReaderAnnotation[]
  onToc: (toc: TocEntry[]) => void
  onProgress: (progress: ReaderProgress) => void
  onAddAnnotation: (annotation: Omit<ReaderAnnotation, 'id' | 'createdAt'>) => void
}

function flattenToc(items: NavItem[], depth = 0): TocEntry[] {
  const result: TocEntry[] = []
  for (const item of items) {
    if (item.href) {
      result.push({
        id: `${item.id || item.href}-${result.length}`,
        label: item.label || item.href,
        depth,
        locator: item.href,
      })
    }
    if (item.subitems?.length) result.push(...flattenToc(item.subitems, depth + 1))
  }
  return result
}

function chapterForHref(toc: TocEntry[], href: string): string | undefined {
  const normalized = href.split('#')[0]
  return toc.find(item => item.locator.split('#')[0] === normalized)?.label
}

export const EpubReader = forwardRef<ReaderHandle, EpubReaderProps>(function EpubReader(
  { entry, initialLocator, fontSize, spread, annotations, onToc, onProgress, onAddAnnotation },
  ref,
) {
  const viewerRef = useRef<HTMLDivElement>(null)
  const bookRef = useRef<Book | null>(null)
  const renditionRef = useRef<Rendition | null>(null)
  const tocRef = useRef<TocEntry[]>([])
  const progressRef = useRef<ReaderProgress>({ locator: '', percent: 0, label: 'Reading' })
  const appliedRef = useRef(new Map<string, string>())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [selection, setSelection] = useState<ReaderSelection | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [copied, setCopied] = useState(false)

  const scrollBy = (delta: number) => scrollElementBy(viewerRef.current, delta)
  const first = () => {
    const locator = tocRef.current[0]?.locator
    void renditionRef.current?.display(locator || undefined)
  }
  const last = () => {
    const locator = tocRef.current[tocRef.current.length - 1]?.locator
    if (locator) void renditionRef.current?.display(locator)
  }

  useImperativeHandle(ref, () => ({
    goTo(locator) {
      void renditionRef.current?.display(locator)
    },
    next() {
      void renditionRef.current?.next()
    },
    prev() {
      void renditionRef.current?.prev()
    },
    first,
    last,
    scrollBy,
  }))

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    let cancelled = false
    setLoading(true)
    setLoaded(false)
    setError(null)
    appliedRef.current.clear()
    const controller = new AbortController()
    const applied = appliedRef.current

    const load = async () => {
      const response = await fetch(entry.streamPath, {
        credentials: 'same-origin',
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`Could not read EPUB (${response.status})`)
      const bytes = await response.arrayBuffer()
      if (cancelled) return
      const book = ePub()
      bookRef.current = book
      await book.open(bytes, 'binary')
      if (cancelled) return
      await book.ready
      if (cancelled) return
      const navigation = await book.loaded.navigation.catch(() => book.navigation)
      let entries = flattenToc(navigation?.toc ?? [])
      if (entries.length === 0) {
        entries = (book.spine?.items ?? [])
          .filter(item => item.linear !== 'no')
          .map((item, index) => ({
            id: `spine-${index}`,
            label: `Chapter ${index + 1}`,
            depth: 0,
            locator: item.href,
          }))
      }
      tocRef.current = entries
      onToc(entries)
      const rendition = book.renderTo(viewer, {
        width: '100%',
        height: '100%',
        flow: 'scrolled',
        spread: spread ? 'auto' : 'none',
      })
      renditionRef.current = rendition
      rendition.on('rendered', (_section, view) => {
        const document = view.contents?.document
        if (!document) return
        let heldScroll: ScrollGesture | null = null
        document.addEventListener('keydown', (event: KeyboardEvent) => {
          const action = readerKeyAction(event, document)
          if (!action) return
          event.preventDefault()
          event.stopPropagation()
          if (action === 'up' || action === 'down') {
            const { gesture, delta } = nextScrollGesture(heldScroll, action)
            heldScroll = gesture
            scrollElementBy(viewerRef.current, delta)
            return
          }
          if (action === 'first') {
            const locator = tocRef.current[0]?.locator
            void rendition.display(locator || undefined)
            return
          }
          if (action === 'last') {
            const locator = tocRef.current[tocRef.current.length - 1]?.locator
            if (locator) void rendition.display(locator)
            return
          }
          if (action === 'next') void rendition.next()
          else void rendition.prev()
        })
        document.addEventListener('keyup', (event: KeyboardEvent) => {
          const scrollKey = ['ArrowDown', 'ArrowUp', 'j', 'J', 'k', 'K'].includes(event.key)
          if (!heldScroll || !scrollKey) return
          heldScroll = null
        })
      })
      rendition.themes.fontSize(`${fontSize}%`)
      rendition.themes.default({
        '::selection': { background: '#f6d365', color: '#161616' },
        body: { 'user-select': 'text' },
      })
      await rendition.display(initialLocator || undefined)
      if (cancelled) return
      void book.locations.generate(1600).catch(() => {
        // Percentage progress is optional when a book has no usable locations.
      })
      rendition.on('relocated', (location: { start: { cfi: string; href: string } }) => {
        const cfi = location.start.cfi
        const percent = book.locations.percentageFromCfi(cfi)
        const progress: ReaderProgress = {
          locator: cfi,
          percent: typeof percent === 'number' ? Math.round(percent * 1000) / 10 : 0,
          label: chapterForHref(tocRef.current, location.start.href) ?? 'Reading',
          href: location.start.href,
        }
        progressRef.current = progress
        onProgress(progress)
      })
      rendition.on('selected', (cfiRange: string, contents: Contents) => {
        const text = contents.window.getSelection()?.toString().trim() ?? ''
        if (!text) return
        setSelection({
          locator: cfiRange,
          text,
          chapter: progressRef.current.label,
        })
      })
      setLoaded(true)
      setLoading(false)
    }
    load().catch(reason => {
      if (cancelled) return
      setLoading(false)
      setError(errorMessage(reason, 'Could not open this EPUB.'))
    })

    return () => {
      cancelled = true
      controller.abort()
      renditionRef.current?.destroy()
      bookRef.current?.destroy()
      renditionRef.current = null
      bookRef.current = null
      applied.clear()
    }
    // initialLocator is intentionally only read when opening a new book.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.streamPath, onProgress, onToc])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || !loaded) return
    rendition.themes.fontSize(`${fontSize}%`)
  }, [fontSize, loaded])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || !loaded) return
    rendition.spread(spread ? 'auto' : 'none')
  }, [loaded, spread])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || !loaded) return
    const current = new Map(annotations.map(annotation => [annotation.id, annotation.locator]))
    for (const [id, locator] of appliedRef.current) {
      if (!current.has(id)) {
        rendition.annotations.remove(locator, 'highlight')
        appliedRef.current.delete(id)
      }
    }
    for (const annotation of annotations) {
      if (!annotation.locator.startsWith('epubcfi')) continue
      if (appliedRef.current.has(annotation.id)) continue
      rendition.annotations.highlight(
        annotation.locator,
        { id: annotation.id },
        undefined,
        'twatch-epub-highlight',
        { fill: annotation.color, 'fill-opacity': '0.35', 'mix-blend-mode': 'multiply' },
      )
      appliedRef.current.set(annotation.id, annotation.locator)
    }
  }, [annotations, loaded])

  const copySelection = async () => {
    if (!selection) return
    try {
      await navigator.clipboard.writeText(selection.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  const saveHighlight = (color: string) => {
    if (!selection) return
    onAddAnnotation({
      kind: 'highlight',
      color,
      locator: selection.locator,
      chapter: selection.chapter,
      text: selection.text,
      note: '',
    })
    setSelection(null)
  }

  const saveNote = () => {
    if (!selection || !noteText.trim()) return
    onAddAnnotation({
      kind: 'note',
      color: HIGHLIGHT_COLORS[0],
      locator: selection.locator,
      chapter: selection.chapter,
      text: selection.text,
      note: noteText.trim(),
    })
    setSelection(null)
    setNoteOpen(false)
    setNoteText('')
  }

  return (
    <div className="panel relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface-2)]">
      <div className="relative min-h-0 flex-1">
        <div
          ref={viewerRef}
          className="h-full min-h-0 w-full overflow-y-auto pb-14"
          aria-label={`EPUB reader for ${entry.name}`}
        />
        {loading && (
          <div className="absolute inset-0 grid place-items-center bg-[var(--surface-2)]">
            <span className="flex items-center gap-2 text-xs text-[var(--muted)]">
              <Loader2 className="size-4 animate-spin" />
              Opening EPUB…
            </span>
          </div>
        )}
        {error && (
          <div className="absolute inset-0 grid place-items-center bg-[var(--surface-2)] px-6 text-center">
            <p className="max-w-sm text-xs text-[var(--danger)]">{error}</p>
          </div>
        )}

        {selection && (
          <div className="absolute bottom-4 left-1/2 z-20 w-[min(520px,calc(100%-2rem))] -translate-x-1/2 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] p-3 shadow-[var(--shadow-lg)]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
                  <Highlighter className="size-3 text-[var(--accent)]" />
                  Selected text
                </p>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--muted)]">
                  {selection.text}
                </p>
              </div>
              <button
                type="button"
                aria-label="Dismiss selection"
                className="text-[var(--faint)] hover:text-[var(--fg)]"
                onClick={() => {
                  setSelection(null)
                  setNoteOpen(false)
                }}
              >
                <X className="size-3.5" />
              </button>
            </div>
            {noteOpen ? (
              <div className="mt-2 space-y-2">
                <textarea
                  value={noteText}
                  onChange={event => setNoteText(event.target.value)}
                  placeholder="Write a note…"
                  rows={3}
                  autoFocus
                  className="input min-h-[72px] resize-y py-2 text-xs"
                />
                <div className="flex justify-end gap-1.5">
                  <Button variant="ghost" size="sm" onClick={() => setNoteOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={saveNote}
                    disabled={!noteText.trim()}
                  >
                    Save note
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {HIGHLIGHT_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Highlight ${color}`}
                    className={cn(
                      'size-6 rounded-full border border-black/10 transition-transform hover:scale-110',
                    )}
                    style={{ background: color }}
                    onClick={() => saveHighlight(color)}
                  />
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setNoteOpen(true)
                    setNoteText('')
                  }}
                >
                  <StickyNote className="size-3.5" />
                  Add note
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void copySelection()}>
                  <Copy className="size-3.5" />
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
})
