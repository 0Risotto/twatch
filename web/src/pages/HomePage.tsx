import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Loader2, Plus, Search, Settings2 } from 'lucide-react'
import { motion } from 'motion/react'

import type { CatalogItem, CatalogRow, MediaType, PluginSummary } from '@/types/api'

import { api } from '@/lib/api'
import { formatBytes, pluralize } from '@/lib/format'
import { stagger } from '@/lib/motion'
import { useDebounced } from '@/lib/useDebounced'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { CoverArt } from '@/components/CoverArt'
import { PageHeader } from '@/components/PageHeader'

import { CatalogItemDialog } from '@/features/catalog/CatalogItemDialog'
import {
  CatalogPoster,
  CatalogResultCard,
  pluginName,
  TYPE_FILTERS,
  typeLabel,
} from '@/features/catalog/catalogUi'

function ShelfCard({ item, onOpen }: { item: CatalogItem; onOpen: (item: CatalogItem) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className="group w-[184px] shrink-0 text-left align-top"
    >
      <div className="transition-transform duration-200 group-hover:-translate-y-1">
        <CatalogPoster
          item={item}
          className="aspect-[2/3] w-full rounded-[10px] border-[var(--border-soft)] transition-colors group-hover:border-[var(--border-strong)]"
        />
      </div>
      <p className="mt-2.5 line-clamp-2 text-[13px] font-medium leading-snug text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
        {item.title}
      </p>
    </button>
  )
}

function CatalogShelf({
  row,
  plugins,
  onOpen,
}: {
  row: CatalogRow
  plugins: PluginSummary[] | undefined
  onOpen: (item: CatalogItem) => void
}) {
  const shelf = useQuery({
    queryKey: ['catalog-row', row.pluginId, row.id],
    queryFn: () => api.catalogRow(row.pluginId, row.id, 0),
    staleTime: 60_000,
  })
  if (shelf.isLoading) {
    return (
      <div>
        <p className="mb-3 text-base font-semibold text-[var(--fg)]">{row.name}</p>
        <SkeletonRows count={2} />
      </div>
    )
  }
  if (shelf.isError || !shelf.data?.items.length) return null
  return (
    <section>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">{row.name}</h2>
        <span className="text-xs uppercase tracking-[0.06em] text-[var(--faint)]">
          {pluginName(plugins, row.pluginId)}
        </span>
      </div>
      <div className="-mx-2 overflow-x-auto pb-2">
        <div className="flex gap-4 px-2">
          {shelf.data.items.map(item => (
            <ShelfCard key={`${item.pluginId}:${item.id}`} item={item} onOpen={onOpen} />
          ))}
        </div>
      </div>
    </section>
  )
}

export function HomePage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins })
  const config = useAppStore(state => state.config)
  const session = useAppStore(state => state.session)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)

  const queryParam = searchParams.get('q')
  const [query, setQuery] = useState(queryParam ?? '')
  const [type, setType] = useState<MediaType | 'all'>('all')
  const [selected, setSelected] = useState<CatalogItem | null>(null)
  const debounced = useDebounced(query.trim(), 280)

  useEffect(() => {
    if (queryParam !== null && queryParam !== query) {
      setQuery(queryParam)
    }
    // Only react to URL changes, not to local typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParam])
  const types = type === 'all' ? [] : [type]
  const canSearch = debounced.length >= 2

  const hasPlugins = (plugins.data?.length ?? 0) > 0
  const rows = useQuery({
    queryKey: ['catalog-rows'],
    queryFn: api.catalogRows,
    enabled: hasPlugins && !canSearch,
    staleTime: 60_000,
  })
  const local = useQuery({
    queryKey: ['catalog-local', type],
    queryFn: () => api.catalogLocal(types),
    enabled: !canSearch,
    staleTime: 30_000,
  })

  const search = useQuery({
    queryKey: ['catalog-search', debounced, type],
    queryFn: () => api.catalogSearch(debounced, types, 0),
    enabled: canSearch,
    placeholderData: previous => previous,
    staleTime: 30_000,
  })

  const items = search.data?.items ?? []
  const pluginFailures = search.data?.failures ?? []
  const idleRows = useMemo(
    () => (type === 'all' ? rows.data : rows.data?.filter(row => row.type === type)),
    [rows.data, type],
  )

  const openItem = (item: CatalogItem) => {
    setSelected(item)
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Home"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => navigate('/settings#plugins')}>
              <Settings2 className="size-4" />
              Plugins
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setAddTorrentOpen(true)}
              className="gap-1.5"
            >
              <Plus className="size-4" />
              Add torrent
            </Button>
          </>
        }
      />

      {session && (
        <div className="panel flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-center gap-4">
            <CoverArt title={session.name} className="h-[62px] w-[42px] shrink-0" />
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--accent)]">
                Active session
              </p>
              <p className="mt-1 truncate text-[15px] font-semibold text-[var(--fg)]">
                {session.name}
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {pluralize(session.files.length, 'file')} · {formatBytes(session.totalSize)} ·{' '}
                {session.selectedCount} selected
              </p>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => navigate('/torrent')}>
            Resume
            <ArrowUpRight className="size-3.5" />
          </Button>
        </div>
      )}

      <div className="panel p-4 sm:p-5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-5 top-1/2 size-[18px] -translate-y-1/2 text-[var(--muted)]" />
          {search.isFetching && (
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

      {!hasPlugins && !plugins.isLoading && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-3.5">
          <p className="text-[13px] text-[var(--muted)]">
            No plugins installed. Local library results still work.{' '}
            {config?.pluginsDir && (
              <span className="font-mono text-[var(--faint)]">{config.pluginsDir}</span>
            )}
          </p>
          <Button variant="secondary" size="sm" onClick={() => navigate('/settings#plugins')}>
            Add plugins
          </Button>
        </div>
      )}

      {!canSearch &&
        (local.data?.length || idleRows?.length ? (
          <div className="space-y-10">
            {local.data?.length ? (
              <section>
                <div className="mb-3 flex items-baseline justify-between gap-4">
                  <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">
                    Local library
                  </h2>
                  <span className="text-xs uppercase tracking-[0.06em] text-[var(--faint)]">
                    {local.data.length} items
                  </span>
                </div>
                <div className="-mx-2 overflow-x-auto pb-2">
                  <div className="flex gap-4 px-2">
                    {local.data.map(item => (
                      <ShelfCard
                        key={`${item.pluginId}:${item.id}`}
                        item={item}
                        onOpen={openItem}
                      />
                    ))}
                  </div>
                </div>
              </section>
            ) : null}
            {idleRows?.map(row => (
              <CatalogShelf
                key={`${row.pluginId}:${row.id}`}
                row={row}
                plugins={plugins.data}
                onOpen={openItem}
              />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<Search className="size-6" />}
            title={type === 'all' ? 'Search' : 'No results for this type'}
            description={
              type === 'all'
                ? 'Enter at least two characters.'
                : `No installed plugin exposes a ${typeLabel(type).toLowerCase()} shelf.`
            }
          />
        ))}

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

      {pluginFailures.length > 0 && (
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
              onOpen={openItem}
            />
          ))}
        </motion.div>
      )}

      <CatalogItemDialog item={selected} plugins={plugins.data} onClose={() => setSelected(null)} />
    </div>
  )
}
