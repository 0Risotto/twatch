import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { Loader2 } from 'lucide-react'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, TextLayer } from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import type { LibraryEntry } from '@/types/api'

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

export const PdfReader = forwardRef<ReaderHandle, PdfReaderProps>(function PdfReader(
  { entry, initialLocator, onToc, onProgress },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const textLayerTaskRef = useRef<{ cancel: () => void } | null>(null)
  const pdfRef = useRef<PDFDocumentProxy | null>(null)
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null)
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null)
  const [pageNumber, setPageNumber] = useState(() => pageFromLocator(initialLocator))
  const [numPages, setNumPages] = useState(0)
  const [width, setWidth] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useImperativeHandle(ref, () => ({
    goTo(locator) {
      setPageNumber(pageFromLocator(locator))
    },
    next() {
      setPageNumber(current => Math.min(numPages || current, current + 1))
    },
    prev() {
      setPageNumber(current => Math.max(1, current - 1))
    },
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
        setPageNumber(pageFromLocator(initialLocator))
        const outline = await loaded.getOutline().catch(() => null)
        const entries: TocEntry[] = []
        if (outline) {
          for (const item of outline) {
            let destination = item.dest
            if (typeof destination === 'string') {
              destination = await loaded.getDestination(destination).catch(() => null)
            }
            if (!Array.isArray(destination) || !destination[0]) continue
            const index = await loaded.getPageIndex(destination[0]).catch(() => null)
            if (index === null) continue
            entries.push({
              id: `pdf-${entries.length}`,
              label: item.title,
              depth: 0,
              locator: `page:${index + 1}`,
            })
          }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.streamPath, onToc])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width
      if (next && next > 0) setWidth(next)
    })
    observer.observe(container)
    setWidth(container.clientWidth)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const pdf = document
    const canvas = canvasRef.current
    if (!pdf || !canvas || width <= 0) return
    let cancelled = false
    renderTaskRef.current?.cancel()
    textLayerTaskRef.current?.cancel()

    const render = async () => {
      const page = await pdf.getPage(pageNumber)
      if (cancelled) return
      const base = page.getViewport({ scale: 1 })
      const scale = Math.max(0.5, Math.min(2.4, (width - 2) / base.width))
      const viewport = page.getViewport({ scale })
      const ratio = window.devicePixelRatio || 1
      const cssWidth = Math.floor(viewport.width)
      const cssHeight = Math.floor(viewport.height)
      canvas.width = Math.floor(viewport.width * ratio)
      canvas.height = Math.floor(viewport.height * ratio)
      canvas.style.width = `${cssWidth}px`
      canvas.style.height = `${cssHeight}px`
      if (pageRef.current) {
        pageRef.current.style.width = `${cssWidth}px`
        pageRef.current.style.height = `${cssHeight}px`
      }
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
      if (cancelled || !textLayerRef.current) return
      textLayerRef.current.innerHTML = ''
      const textLayer = new TextLayer({
        textContentSource: await page.getTextContent(),
        container: textLayerRef.current,
        viewport,
      })
      textLayerTaskRef.current = textLayer
      await textLayer.render()
    }
    render().catch(reason => {
      if (cancelled) return
      setError(reason instanceof Error ? reason.message : 'Could not render this page.')
    })

    return () => {
      cancelled = true
      renderTaskRef.current?.cancel()
      textLayerTaskRef.current?.cancel()
      renderTaskRef.current = null
      textLayerTaskRef.current = null
    }
  }, [document, pageNumber, width])

  useEffect(() => {
    if (!numPages) return
    onProgress({
      locator: `page:${pageNumber}`,
      percent: Math.round((pageNumber / numPages) * 1000) / 10,
      label: `Page ${pageNumber} of ${numPages}`,
    })
  }, [numPages, onProgress, pageNumber])

  return (
    <div className="panel flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface-2)]">
      <div className="relative min-h-0 flex-1 overflow-y-auto p-3">
        <div ref={containerRef} className="mx-auto flex w-full justify-center">
          <div
            ref={pageRef}
            className="relative shrink-0 overflow-hidden shadow-[var(--shadow-md)]"
          >
            <canvas ref={canvasRef} className="block max-w-full" />
            <div ref={textLayerRef} className="textLayer" />
          </div>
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
