import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { Copy, Highlighter, Loader2, StickyNote, X } from 'lucide-react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type PDFPageProxy,
  TextLayer,
} from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import type { LibraryEntry } from '@/types/api'

import { Button } from '@/components/ui/Button'

import { HIGHLIGHT_COLORS } from './annotationColors'
import { scrollElementBy } from './scroll'
import type {
  ReaderAnnotation,
  ReaderAnnotationRect,
  ReaderHandle,
  ReaderProgress,
  TocEntry,
} from './types'

GlobalWorkerOptions.workerSrc = workerSrc

interface PdfReaderProps {
  entry: LibraryEntry
  initialLocator?: string
  spread: boolean
  annotations: ReaderAnnotation[]
  onToc: (toc: TocEntry[]) => void
  onProgress: (progress: ReaderProgress) => void
  onAddAnnotation: (annotation: Omit<ReaderAnnotation, 'id' | 'createdAt'>) => void
}

interface PdfSelection {
  page: number
  text: string
  locator: string
  rects: ReaderAnnotationRect[]
}

function pageFromLocator(locator: string | undefined): number {
  if (!locator?.startsWith('page:')) return 1
  const value = Number(locator.slice(5))
  return Number.isFinite(value) && value > 0 ? value : 1
}

interface OutlineItem {
  title: string
  dest: string | unknown[] | null
  items?: OutlineItem[]
}

async function flattenOutline(
  pdf: PDFDocumentProxy,
  items: OutlineItem[],
  depth: number,
  out: TocEntry[],
): Promise<void> {
  for (const item of items) {
    let destination = item.dest
    if (typeof destination === 'string') {
      destination = await pdf.getDestination(destination).catch(() => null)
    }
    if (Array.isArray(destination) && destination[0]) {
      const index = await pdf.getPageIndex(destination[0] as never).catch(() => null)
      if (index !== null) {
        out.push({
          id: `pdf-${out.length}`,
          label: item.title || `Section ${out.length + 1}`,
          depth,
          locator: `page:${index + 1}`,
        })
      }
    }
    if (item.items?.length) {
      await flattenOutline(pdf, item.items, depth + 1, out)
    }
  }
}

interface PdfPageProps {
  pdf: PDFDocumentProxy
  pageNumber: number
  width: number
  annotations: ReaderAnnotation[]
  onVisible: (pageNumber: number, ratio: number) => void
  registerPage: (pageNumber: number, node: HTMLDivElement | null) => void
  onHoverAnnotation: (annotation: ReaderAnnotation | null, point?: { x: number; y: number }) => void
}

function PdfPage({
  pdf,
  pageNumber,
  width,
  annotations,
  onVisible,
  registerPage,
  onHoverAnnotation,
}: PdfPageProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null)
  const textTaskRef = useRef<{ cancel: () => void } | null>(null)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const node = wrapperRef.current
    if (!node) return
    registerPage(pageNumber, node)
    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[0]
        if (!entry) return
        if (entry.isIntersecting) setVisible(true)
        onVisible(pageNumber, entry.intersectionRatio)
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    )
    observer.observe(node)
    return () => {
      observer.disconnect()
      registerPage(pageNumber, null)
    }
  }, [onVisible, pageNumber, registerPage])

  useEffect(() => {
    if (!visible || width <= 0) return
    let cancelled = false
    renderTaskRef.current?.cancel()
    textTaskRef.current?.cancel()

    const render = async () => {
      const page: PDFPageProxy = await pdf.getPage(pageNumber)
      if (cancelled) return
      const base = page.getViewport({ scale: 1 })
      const scale = Math.max(0.45, Math.min(2.4, (width - 24) / base.width))
      const viewport = page.getViewport({ scale })
      const ratio = window.devicePixelRatio || 1
      const cssWidth = Math.floor(viewport.width)
      const cssHeight = Math.floor(viewport.height)
      const canvas = canvasRef.current
      const wrapper = wrapperRef.current
      if (!canvas || !wrapper || !textLayerRef.current) return

      wrapper.style.width = `${cssWidth}px`
      wrapper.style.height = `${cssHeight}px`
      canvas.width = Math.floor(viewport.width * ratio)
      canvas.height = Math.floor(viewport.height * ratio)
      canvas.style.width = `${cssWidth}px`
      canvas.style.height = `${cssHeight}px`

      const context = canvas.getContext('2d')
      if (!context) return
      const task = page.render({
        canvas,
        canvasContext: context,
        viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      })
      renderTaskRef.current = task
      await task.promise
      if (cancelled) return

      const layer = textLayerRef.current
      layer.innerHTML = ''
      layer.style.width = `${cssWidth}px`
      layer.style.height = `${cssHeight}px`
      layer.style.setProperty('--total-scale-factor', String(scale))
      layer.style.setProperty('--scale-factor', String(scale))
      const textLayer = new TextLayer({
        textContentSource: await page.getTextContent(),
        container: layer,
        viewport,
      })
      textTaskRef.current = textLayer
      await textLayer.render()
    }

    render().catch(reason => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not render page')
    })
    return () => {
      cancelled = true
      renderTaskRef.current?.cancel()
      textTaskRef.current?.cancel()
      renderTaskRef.current = null
      textTaskRef.current = null
    }
  }, [pageNumber, pdf, visible, width])

  return (
    <div
      ref={wrapperRef}
      data-pdf-page={pageNumber}
      className="relative shrink-0 bg-white shadow-[var(--shadow-md)]"
      onPointerMove={event => {
        if (!annotations.length) {
          onHoverAnnotation(null)
          return
        }
        const pageRect = event.currentTarget.getBoundingClientRect()
        const x = (event.clientX - pageRect.left) / pageRect.width
        const y = (event.clientY - pageRect.top) / pageRect.height
        const hit = annotations.find(annotation =>
          annotation.pdfPage === pageNumber
            ? annotation.pdfRects?.some(
                rect =>
                  x >= rect.x &&
                  x <= rect.x + rect.width &&
                  y >= rect.y &&
                  y <= rect.y + rect.height,
              )
            : false,
        )
        onHoverAnnotation(hit ?? null, hit ? { x: event.clientX, y: event.clientY } : undefined)
      }}
      onPointerLeave={() => onHoverAnnotation(null)}
    >
      {visible ? (
        <>
          <canvas ref={canvasRef} className="block max-w-full" />
          <div className="pointer-events-none absolute inset-0 z-0">
            {annotations.flatMap(annotation => {
              if (annotation.pdfPage !== pageNumber || !annotation.pdfRects?.length) return []
              return annotation.pdfRects.map((rect, index) => (
                <span
                  key={`${annotation.id}-${index}`}
                  className="absolute rounded-[1px] opacity-40"
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.width * 100}%`,
                    height: `${rect.height * 100}%`,
                    backgroundColor: annotation.color,
                  }}
                />
              ))
            })}
          </div>
          <div ref={textLayerRef} className="textLayer" />
        </>
      ) : (
        <div className="grid h-[360px] w-[min(100%,680px)] place-items-center text-[10px] text-[var(--muted)]">
          Page {pageNumber}
        </div>
      )}
      {error && (
        <p className="absolute inset-x-2 bottom-2 rounded bg-[var(--danger-soft)] p-1 text-[10px] text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  )
}

export const PdfReader = forwardRef<ReaderHandle, PdfReaderProps>(function PdfReader(
  { entry, initialLocator, spread, annotations, onToc, onProgress, onAddAnnotation },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const pageRefs = useRef(new Map<number, HTMLDivElement>())
  const pdfRef = useRef<PDFDocumentProxy | null>(null)
  const initialAppliedRef = useRef(false)
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [width, setWidth] = useState(0)
  const [currentPage, setCurrentPage] = useState(() => pageFromLocator(initialLocator))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selection, setSelection] = useState<PdfSelection | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [copied, setCopied] = useState(false)
  const [hoveredAnnotation, setHoveredAnnotation] = useState<{
    annotation: ReaderAnnotation
    point: { x: number; y: number }
  } | null>(null)

  useEffect(() => {
    if (
      hoveredAnnotation &&
      !annotations.some(item => item.id === hoveredAnnotation.annotation.id)
    ) {
      setHoveredAnnotation(null)
    }
  }, [annotations, hoveredAnnotation])

  const onHoverAnnotation = useCallback(
    (annotation: ReaderAnnotation | null, point?: { x: number; y: number }) => {
      setHoveredAnnotation(annotation && point ? { annotation, point } : null)
    },
    [],
  )

  const captureSelection = useCallback(() => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelection(null)
      return
    }
    const range = selection.getRangeAt(0)
    const start =
      range.startContainer instanceof HTMLElement
        ? range.startContainer
        : range.startContainer.parentElement
    const pageElement = start?.closest<HTMLElement>('[data-pdf-page]')
    if (
      !pageElement ||
      !start?.closest('.textLayer') ||
      pageElement.dataset.pdfPage === undefined
    ) {
      return
    }
    const page = Number(pageElement.dataset.pdfPage)
    const pageRect = pageElement.getBoundingClientRect()
    if (!pageRect.width || !pageRect.height) return
    const rects = Array.from(range.getClientRects()).flatMap(rect => {
      const left = Math.max(rect.left, pageRect.left)
      const right = Math.min(rect.right, pageRect.right)
      const top = Math.max(rect.top, pageRect.top)
      const bottom = Math.min(rect.bottom, pageRect.bottom)
      if (right - left < 1 || bottom - top < 1) return []
      return [
        {
          x: (left - pageRect.left) / pageRect.width,
          y: (top - pageRect.top) / pageRect.height,
          width: (right - left) / pageRect.width,
          height: (bottom - top) / pageRect.height,
        },
      ]
    })
    const text = selection.toString().trim()
    if (rects.length === 0 || !text) {
      setSelection(null)
      return
    }
    setSelection({ page, text, locator: `page:${page}`, rects })
  }, [])

  useEffect(() => {
    let timer: number | null = null
    const onSelectionChange = () => {
      if (window.getSelection()?.isCollapsed) return
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        captureSelection()
        timer = null
      }, 120)
    }
    window.document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      window.document.removeEventListener('selectionchange', onSelectionChange)
      if (timer) window.clearTimeout(timer)
    }
  }, [captureSelection])

  const clearSelection = () => {
    window.getSelection()?.removeAllRanges()
    setSelection(null)
    setNoteOpen(false)
    setNoteText('')
  }

  const saveSelection = (kind: 'highlight' | 'note', color: string, note = '') => {
    if (!selection) return
    onAddAnnotation({
      kind,
      color,
      locator: selection.locator,
      chapter: `Page ${selection.page}`,
      text: selection.text,
      note,
      pdfPage: selection.page,
      pdfRects: selection.rects,
    })
    clearSelection()
  }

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

  const registerPage = useCallback((pageNumber: number, node: HTMLDivElement | null) => {
    if (node) pageRefs.current.set(pageNumber, node)
    else pageRefs.current.delete(pageNumber)
  }, [])

  const scrollToPage = useCallback(
    (page: number, smooth = true) => {
      const target = Math.max(1, Math.min(numPages || page, page))
      setCurrentPage(target)
      const node = pageRefs.current.get(target)
      node?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' })
    },
    [numPages],
  )

  const onVisible = useCallback((pageNumber: number, ratio: number) => {
    if (ratio >= 0.5) setCurrentPage(pageNumber)
  }, [])

  const scrollBy = (delta: number) => scrollElementBy(scrollRef.current, delta)

  useImperativeHandle(ref, () => ({
    goTo(locator) {
      scrollToPage(pageFromLocator(locator))
    },
    next() {
      scrollToPage(currentPage + (spread ? 2 : 1))
    },
    prev() {
      scrollToPage(currentPage - (spread ? 2 : 1))
    },
    first() {
      scrollToPage(1, false)
    },
    last() {
      scrollToPage(numPages, false)
    },
    scrollBy,
  }))

  useEffect(() => {
    let cancelled = false
    const task = getDocument({ url: entry.streamPath, withCredentials: true })
    task.promise
      .then(async loaded => {
        if (cancelled) return
        pdfRef.current = loaded
        setDocument(loaded)
        setNumPages(loaded.numPages)
        const outline = await loaded.getOutline().catch(() => null)
        const entries: TocEntry[] = []
        if (outline?.length) {
          await flattenOutline(loaded, outline as OutlineItem[], 0, entries)
        }
        if (entries.length === 0) {
          for (let page = 1; page <= loaded.numPages; page += 1) {
            entries.push({
              id: `pdf-page-${page}`,
              label: `Page ${page}`,
              depth: 0,
              locator: `page:${page}`,
            })
          }
        }
        onToc(entries)
        setLoading(false)
      })
      .catch(reason => {
        if (cancelled) return
        setLoading(false)
        setError(reason instanceof Error ? reason.message : 'Could not open this PDF.')
      })
    return () => {
      cancelled = true
      task.destroy()
      pdfRef.current = null
    }
    // The document URL is the identity of the loaded PDF.
  }, [entry.streamPath, onToc])

  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width
      if (next && next > 0) setWidth(next)
    })
    observer.observe(content)
    setWidth(content.clientWidth)
    return () => observer.disconnect()
  }, [document])

  useEffect(() => {
    if (!numPages) return
    onProgress({
      locator: `page:${currentPage}`,
      percent: Math.round((currentPage / numPages) * 1000) / 10,
      label: `Page ${currentPage} of ${numPages}`,
    })
  }, [currentPage, numPages, onProgress])

  useEffect(() => {
    initialAppliedRef.current = false
  }, [entry.streamPath])

  useEffect(() => {
    if (!numPages || initialAppliedRef.current) return
    initialAppliedRef.current = true
    const initial = pageFromLocator(initialLocator)
    if (initial > 1) {
      requestAnimationFrame(() => scrollToPage(initial))
    }
  }, [initialLocator, numPages, scrollToPage])

  return (
    <div className="panel relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface-2)]">
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto p-3 pb-16"
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
      >
        <div
          ref={contentRef}
          className="mx-auto flex w-full max-w-[1100px] flex-col items-center gap-4"
        >
          {document && numPages > 0
            ? spread
              ? Array.from({ length: Math.ceil(numPages / 2) }, (_, index) => {
                  const first = index * 2 + 1
                  const pages = [first, first + 1].filter(page => page <= numPages)
                  const pageWidth = Math.max(160, (width - 12) / 2)
                  return (
                    <div key={first} className="flex w-full items-start justify-center gap-3">
                      {pages.map(page => (
                        <PdfPage
                          key={page}
                          pdf={document}
                          pageNumber={page}
                          width={pageWidth}
                          annotations={annotations}
                          onVisible={onVisible}
                          registerPage={registerPage}
                          onHoverAnnotation={onHoverAnnotation}
                        />
                      ))}
                    </div>
                  )
                })
              : Array.from({ length: numPages }, (_, index) => (
                  <PdfPage
                    key={index + 1}
                    pdf={document}
                    pageNumber={index + 1}
                    width={width}
                    annotations={annotations}
                    onVisible={onVisible}
                    registerPage={registerPage}
                    onHoverAnnotation={onHoverAnnotation}
                  />
                ))
            : null}
        </div>
        {loading && (
          <div className="absolute inset-0 grid place-items-center bg-[var(--surface-2)]">
            <span className="flex items-center gap-2 text-xs text-[var(--muted)]">
              <Loader2 className="size-4 animate-spin" />
              Opening PDF…
            </span>
          </div>
        )}
        {error && (
          <div className="absolute inset-0 grid place-items-center bg-[var(--surface-2)] px-6 text-center">
            <p className="max-w-sm text-xs text-[var(--danger)]">{error}</p>
          </div>
        )}
      </div>

      {hoveredAnnotation && (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[100] w-[min(18rem,calc(100vw-2rem))] rounded-[4px] border border-[var(--border-strong)] bg-[var(--surface)]/95 p-2 text-[11px] shadow-[var(--shadow-lg)] backdrop-blur-md"
          style={{
            left: Math.min(hoveredAnnotation.point.x + 12, window.innerWidth - 300),
            top: Math.min(hoveredAnnotation.point.y + 14, window.innerHeight - 150),
          }}
        >
          <p className="text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
            {hoveredAnnotation.annotation.note ? 'Note' : 'Highlight'} ·{' '}
            {hoveredAnnotation.annotation.chapter}
          </p>
          <p className="mt-1 line-clamp-4 leading-relaxed text-[var(--fg)]">
            {hoveredAnnotation.annotation.note || hoveredAnnotation.annotation.text}
          </p>
        </div>
      )}

      {selection && (
        <div className="absolute bottom-16 left-1/2 z-30 w-[min(520px,calc(100%-2rem))] -translate-x-1/2 rounded-[4px] border border-[var(--border-strong)] bg-[var(--surface)] p-3 shadow-[var(--shadow-lg)]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
                <Highlighter className="size-3 text-[var(--accent)]" />
                Selected text · Page {selection.page}
              </p>
              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--muted)]">
                {selection.text}
              </p>
            </div>
            <button
              type="button"
              aria-label="Dismiss PDF selection"
              className="text-[var(--faint)] hover:text-[var(--fg)]"
              onClick={clearSelection}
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
                  disabled={!noteText.trim()}
                  onClick={() => saveSelection('note', HIGHLIGHT_COLORS[0], noteText.trim())}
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
                  className="size-6 rounded-full border border-black/10 transition-transform hover:scale-110"
                  style={{ background: color }}
                  onClick={() => saveSelection('highlight', color)}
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
  )
})
