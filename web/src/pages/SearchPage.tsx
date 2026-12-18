import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import {
  ArrowDown,
  HardDrive,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react'
import { motion } from 'motion/react'

import type { SearchResult } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes, magnetFor } from '@/lib/format'
import { riseItem, stagger } from '@/lib/motion'
import { useDebounced } from '@/lib/useDebounced'

import { useAppStore } from '@/store/app'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { CoverArt } from '@/components/CoverArt'
import { CoverBackdrop } from '@/components/CoverBackdrop'
import { PageHeader } from '@/components/PageHeader'

import { PreviewDialog, type PreviewTarget } from '@/features/torrent/PreviewDialog'

type Sort = 'seeders' | 'size'

export function SearchPage() {
  const navigate = useNavigate()
  const searchConfigured = useAppStore(state => state.searchConfigured)

  const [searchParams] = useSearchParams()
  const queryParam = searchParams.get('q')
  const [query, setQuery] = useState(queryParam ?? '')
  const [sort, setSort] = useState<Sort>('seeders')
  const [activeIndex, setActiveIndex] = useState(0)
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const debounced = useDebounced(query.trim(), 280)
  const searchReady = searchConfigured && debounced.length >= 2

  const search = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api.search(debounced, 0),
    enabled: searchReady,
    placeholderData: previous => previous,
    staleTime: 30_000,
  })

  useEffect(() => {
    if (queryParam !== null && queryParam !== query) {
      setQuery(queryParam)
      setActiveIndex(0)
    }
    // Only react to URL changes, not to local typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParam])

  const results = useMemo(() => {
    if (!searchReady) return []
    const items = [...(search.data ?? [])]
    items.sort((a, b) => (sort === 'seeders' ? b.seeders - a.seeders : b.size - a.size))
    return items
  }, [search.data, sort, searchReady])

  const open = (result: SearchResult) => {
    setPreviewTarget({
      url: magnetFor(result),
      title: result.name,
      meta: `${result.seeders.toLocaleString()} seeders · ${formatBytes(result.size)}`,
    })
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex(index => Math.min(results.length - 1, index + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex(index => Math.max(0, index - 1))
    } else if (event.key === 'Enter' && results[activeIndex]) {
      event.preventDefault()
      open(results[activeIndex])
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Discovery"
        title="Find something worth watching"
        description="Search the JSON API you configured. Query text and poster titles go to the search and cover providers; your files stay local."
        actions={
          <Button variant="secondary" size="sm" onClick={() => navigate('/settings#search-api')}>
            <Settings2 className="size-4" />
            Search API
          </Button>
        }
      />

      <div className="panel p-4 sm:p-5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-5 top-1/2 size-[18px] -translate-y-1/2 text-[var(--muted)]" />
          {search.isFetching && (
            <Loader2 className="absolute right-5 top-1/2 size-[18px] -translate-y-1/2 animate-spin text-[var(--accent)]" />
          )}
          <input
            value={query}
            onChange={event => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={onKeyDown}
            placeholder="Search releases, titles, uploaders…"
            aria-label="Search torrents"
            autoFocus
            className="h-14 w-full rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] pl-12 pr-12 text-[15px] text-[var(--fg)] outline-none transition placeholder:text-[var(--faint)] focus:border-[color-mix(in_srgb,var(--accent)_52%,transparent)] focus:shadow-[0_0_0_4px_var(--accent-soft)]"
          />
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
            <span className="kbd">↑↓</span> navigate
            <span className="kbd ml-2">↵</span> preview
            <span className="ml-2 hidden sm:inline">· {results.length} results</span>
          </div>
          <SegmentedControl
            options={[
              { value: 'seeders', label: 'Top seeded' },
              { value: 'size', label: 'Largest' },
            ]}
            value={sort}
            onChange={value => setSort(value as Sort)}
          />
        </div>
      </div>

      {!searchConfigured && (
        <EmptyState
          icon={<Settings2 className="size-6" />}
          title="Connect a search API"
          description="twatch does not bundle a torrent index. Point it at any JSON endpoint that returns an array; map the fields once in Settings."
          action={
            <Button variant="primary" onClick={() => navigate('/settings#search-api')}>
              Configure search
            </Button>
          }
        />
      )}

      {searchConfigured && !searchReady && (
        <EmptyState
          icon={<Sparkles className="size-6" />}
          title="Search the index"
          description="Type at least two characters. Results are ranked by seeders by default and can be previewed before anything downloads."
        />
      )}

      {searchReady && search.isLoading && <SkeletonRows count={6} />}

      {searchReady && search.isError && (
        <EmptyState
          icon={<Search className="size-6" />}
          title="Search failed"
          description={
            search.error instanceof Error ? search.error.message : 'The search API did not respond.'
          }
          action={
            <Button variant="secondary" onClick={() => void search.refetch()}>
              Try again
            </Button>
          }
        />
      )}

      {searchReady && !search.isLoading && !search.isError && results.length === 0 && (
        <EmptyState
          title="No results"
          description="Nothing matched that query. Try a shorter title or a different uploader."
        />
      )}

      {results.length > 0 && (
        <motion.div variants={stagger} initial="initial" animate="animate" className="space-y-3">
          {results.map((result, index) => (
            <motion.div
              key={result.infoHash}
              variants={riseItem}
              className={cn(
                'group relative flex min-h-[140px] items-center gap-4 overflow-hidden rounded-[14px] border bg-[var(--card)] px-5 py-4 transition-[transform,border-color,box-shadow] duration-200 hover:scale-[1.004]',
                index === activeIndex
                  ? 'border-[color-mix(in_srgb,var(--accent)_48%,transparent)] shadow-[0_0_0_1px_var(--accent-subtle)]'
                  : 'border-[var(--border-soft)] hover:border-[var(--border-strong)]',
              )}
              onMouseEnter={() => setActiveIndex(index)}
            >
              <CoverBackdrop title={result.name} fallback="none" />
              <CoverArt
                title={result.name}
                fallback="none"
                className="relative z-10 h-[104px] w-[70px] shrink-0 shadow-[var(--shadow-md)]"
              />
              <div className="relative z-10 min-w-0 flex-1">
                <p
                  title={result.name}
                  className="line-clamp-2 text-[15px] font-medium leading-snug text-[var(--fg)]"
                >
                  {result.name}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--muted-strong)]">
                  <span className="flex items-center gap-1.5 font-semibold text-[var(--success)]">
                    <ArrowDown className="size-3.5" />
                    {result.seeders.toLocaleString()}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Users className="size-3.5" />
                    {result.leechers.toLocaleString()}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <HardDrive className="size-3.5" />
                    {formatBytes(result.size)}
                  </span>
                  {result.username && (
                    <span className="flex items-center gap-1.5">
                      <Upload className="size-3.5" />
                      {result.username}
                    </span>
                  )}
                </div>
              </div>
              <div className="relative z-10 shrink-0">
                <Button
                  variant={index === activeIndex ? 'primary' : 'secondary'}
                  size="md"
                  aria-label={`Preview ${result.name}`}
                  onClick={() => open(result)}
                  className={cn(
                    'shrink-0',
                    index !== activeIndex &&
                      'bg-[color-mix(in_srgb,var(--surface)_78%,transparent)] backdrop-blur-sm',
                  )}
                >
                  Preview
                </Button>
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}

      {results.length > 0 && (
        <p className="pb-2 text-center text-[11px] text-[var(--faint)]">
          Results come from your configured API. twatch never proxies or stores the index.
        </p>
      )}

      <PreviewDialog
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        onOpen={() => {
          setPreviewTarget(null)
          navigate('/torrent')
        }}
      />
    </div>
  )
}
