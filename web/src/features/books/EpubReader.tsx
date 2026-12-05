import { useEffect, useRef, useState } from 'react'

import ePub, { type Book, type Rendition } from '@likecoin/epub-ts'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'

import type { LibraryEntry } from '@/types/api'

import { Button } from '@/components/ui/Button'

interface EpubReaderProps {
  entry: LibraryEntry
}

export function EpubReader({ entry }: EpubReaderProps) {
  const viewerRef = useRef<HTMLDivElement>(null)
  const bookRef = useRef<Book | null>(null)
  const renditionRef = useRef<Rendition | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    let cancelled = false
    setLoading(true)
    setError(null)

    const controller = new AbortController()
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
      const rendition = book.renderTo(viewer, { width: '100%', height: '100%' })
      renditionRef.current = rendition
      await rendition.display()
      if (!cancelled) setLoading(false)
    }
    load().catch(reason => {
      if (cancelled) return
      setLoading(false)
      setError(reason instanceof Error ? reason.message : 'Could not open this EPUB.')
    })

    return () => {
      cancelled = true
      controller.abort()
      renditionRef.current?.destroy()
      bookRef.current?.destroy()
      renditionRef.current = null
      bookRef.current = null
    }
  }, [entry.streamPath])

  return (
    <div className="panel overflow-hidden bg-[var(--surface-2)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-soft)] px-3 py-2">
        <span className="text-[11px] text-[var(--muted)]">
          EPUB · scroll or use the page controls
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label="Previous page"
            disabled={loading}
            onClick={() => void renditionRef.current?.prev()}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Next page"
            disabled={loading}
            onClick={() => void renditionRef.current?.next()}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
      <div className="relative">
        <div
          ref={viewerRef}
          className="h-[calc(100vh-300px)] min-h-[560px] w-full"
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
      </div>
    </div>
  )
}
