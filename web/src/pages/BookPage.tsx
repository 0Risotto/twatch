import { useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, BookOpen, ExternalLink } from 'lucide-react'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/PageHeader'

import { EpubReader } from '@/features/books/EpubReader'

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
  const isPdf = entry?.name.toLowerCase().endsWith('.pdf') ?? false
  const isText = entry?.name.toLowerCase().endsWith('.txt') ?? false
  const isEpub = entry?.name.toLowerCase().endsWith('.epub') ?? false
  const embedded = Boolean(entry && (isPdf || isText))

  const back = () => {
    if (window.history.length > 1) navigate(-1)
    else navigate('/library')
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
    <div className="space-y-4">
      <PageHeader
        eyebrow="Reading"
        title={entry?.name ?? 'Book'}
        description={entry ? `${entry.relativePath} · ${entry.media.kind}` : 'Loading local book…'}
        actions={
          <Button variant="secondary" size="sm" onClick={back}>
            <ArrowLeft className="size-4" />
            Back
          </Button>
        }
      />

      {library.isLoading && <SkeletonRows count={4} />}

      {entry && isEpub && <EpubReader entry={entry} />}

      {entry && embedded && (
        <div className="panel overflow-hidden bg-[var(--surface-2)]">
          <iframe
            src={entry.streamPath}
            title={entry.name}
            className="h-[calc(100vh-230px)] min-h-[560px] w-full border-0"
          />
        </div>
      )}

      {entry && !embedded && !isEpub && (
        <div className="panel flex min-h-[360px] flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <BookOpen className={cn('size-10 text-[var(--accent)]')} />
          <h2 className="text-base font-semibold text-[var(--fg)]">
            This format needs an external viewer
          </h2>
          <p className="max-w-md text-sm leading-relaxed text-[var(--muted)]">
            PDF and plain-text books are shown in the app. Other book formats such as MOBI and CBZ
            are available through the local stream for now.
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
    </div>
  )
}
