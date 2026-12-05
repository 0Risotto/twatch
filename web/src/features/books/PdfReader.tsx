import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { Loader2 } from 'lucide-react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type PDFPageProxy,
  TextLayer,
} from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import type { LibraryEntry } from '@/types/api'

import { scrollElementBy } from './scroll'
import type { ReaderHandle, ReaderProgress, TocEntry } from './types'

GlobalWorkerOptions.workerSrc = workerSrc

interface PdfReaderProps {
  entry: LibraryEntry
  initialLocator?: string
  onToc: (toc: TocEntry[]) => void
  onProgress: (progress: ReaderProgress) => void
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
  onVisible: (pageNumber: number, ratio: number) => void
  registerPage: (pageNumber: number, node: HTMLDivElement | null) => void
}

function PdfPage({ pdf, pageNumber, width, onVisible, registerPage }: PdfPageProps) {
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
    >
      {visible ? (
        <>
          <canvas ref={canvasRef} className="block max-w-full" />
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
  { entry, initialLocator, onToc, onProgress },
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
      scrollToPage(currentPage + 1)
    },
    prev() {
      scrollToPage(currentPage - 1)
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
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-3 pb-16">
        <div
          ref={contentRef}
          className="mx-auto flex w-full max-w-[1100px] flex-col items-center gap-4"
        >
          {document && numPages > 0
            ? Array.from({ length: numPages }, (_, index) => (
                <PdfPage
                  key={index + 1}
                  pdf={document}
                  pageNumber={index + 1}
                  width={width}
                  onVisible={onVisible}
                  registerPage={registerPage}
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
    </div>
  )
})
