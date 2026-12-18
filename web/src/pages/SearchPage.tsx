import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { Loader2, Search } from 'lucide-react'
import { motion } from 'motion/react'

import type { CatalogItem, MediaType } from '@/types/api'

import { api } from '@/lib/api'
import { stagger } from '@/lib/motion'
import { useDebounced } from '@/lib/useDebounced'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/PageHeader'

import { CatalogItemDialog } from '@/features/catalog/CatalogItemDialog'
import { CatalogResultCard, TYPE_FILTERS } from '@/features/catalog/catalogUi'

export function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins })
  const queryParam = searchParams.get('q') ?? ''
  const [query, setQuery] = useState(queryParam)
  const [type, setType] = useState<MediaType | 'all'>('all')
  const [selected, setSelected] = useState<CatalogItem | null>(null)
  const debounced = useDebounced(query.trim(), 280)
  const types = type === 'all' ? [] : [type]
  const canSearch = debounced.length >= 2

  useEffect(() => {
    if (queryParam !== query) {
      setQuery(queryParam)
    }
    // Only react to URL changes, not to local typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParam])

  useEffect(() => {
    const current = searchParams.get('q') ?? ''
    if (debounced !== current) {
      setSearchParams(debounced ? { q: debounced } : {}, { replace: true })
    }
    // Only mirror the debounced query into the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])

  const search = useQuery({
    queryKey: ['catalog-search', debounced, type],
    queryFn: () => api.catalogSearch(debounced, types, 0),
    enabled: canSearch,
    placeholderData: previous => previous,
    staleTime: 30_000,
  })

  const items = search.data?.items ?? []
  const pluginFailures = search.data?.failures ?? []

  return (
    <div className="space-y-8">
      <PageHeader title="Search" />

      <div className="panel p-4 sm:p-5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-5 top-1/2 size-[18px] -translate-y-1/2 text-[var(--muted)]" />
          {canSearch && search.isFetching && (
            <Loader2 className="absolute right-5 top-1/2 size-[18px] -translate-y-1/2 animate-spin text-[var(--accent)]" />
          )}
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search movies, shows, anime, books, music…"
            aria-label="Search catalog"
            autoFocus
            className="h-14 w-full rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] pl-12 pr-12 text-[15px] text-[var(--fg)] outline-none transition placeholder:text-[var(--faint)] focus:border-[color-mix(in_srgb,var(--accent)_52%,transparent)] focus:shadow-[0_0_0_4px_var(--accent-soft)]"
          />
        </div>
        <div className="mt-4 overflow-x-auto pb-1">
          <SegmentedControl
            options={TYPE_FILTERS}
            value={type}
            onChange={value => setType(value as MediaType | 'all')}
          />
        </div>
      </div>

      {!canSearch && (
        <EmptyState
          icon={<Search className="size-6" />}
          title="Search"
          description={
            query.trim().length > 0
              ? 'Keep typing — enter at least two characters.'
              : 'Search installed plugins and your local library.'
          }
        />
      )}

      {canSearch && search.isLoading && <SkeletonRows count={6} />}

      {canSearch && search.isError && (
        <EmptyState
          icon={<Search className="size-6" />}
          title="Search failed"
          description={
            search.error instanceof Error ? search.error.message : 'The catalog did not respond.'
          }
          action={
            <Button variant="secondary" onClick={() => void search.refetch()}>
              Try again
            </Button>
          }
        />
      )}

      {canSearch && !search.isLoading && !search.isError && items.length === 0 && (
        <EmptyState
          title="No results"
          description="Try a different search or install another plugin."
        />
      )}

      {canSearch && pluginFailures.length > 0 && (
        <p className="rounded-[12px] border border-[var(--warning-soft)] bg-[var(--warning-soft)] px-4 py-3 text-[13px] text-[var(--warning)]">
          {pluginFailures.length} plugin{pluginFailures.length === 1 ? '' : 's'} did not respond;
          showing the remaining results.
        </p>
      )}

      {items.length > 0 && (
        <motion.div
          variants={stagger}
          initial="initial"
          animate="animate"
          className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3"
        >
          {items.map(item => (
            <CatalogResultCard
              key={`${item.pluginId}:${item.id}`}
              item={item}
              plugins={plugins.data}
              onOpen={setSelected}
            />
          ))}
        </motion.div>
      )}

      <CatalogItemDialog item={selected} plugins={plugins.data} onClose={() => setSelected(null)} />
    </div>
  )
}
