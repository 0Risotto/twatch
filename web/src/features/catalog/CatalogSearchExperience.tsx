import { lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, History, Search, X } from 'lucide-react'

import type { CatalogItem, CatalogPluginStatus, MediaType } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { useDebounced } from '@/lib/useDebounced'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { ToolbarSelect } from '@/components/ui/ToolbarSelect'

import { CatalogResultGrid, pluginName, TYPE_FILTERS, typeLabel } from './catalogUi'

const CatalogItemDialog = lazy(() =>
  import('./CatalogItemDialog').then(module => ({ default: module.CatalogItemDialog })),
)

type SortMode = 'relevance' | 'title' | 'newest' | 'oldest'

interface SavedFilter {
  signature: string
  label: string
  type: MediaType | 'all'
  pluginId: string
  year: string
  genre: string
  sort: SortMode
}

const RECENT_SEARCHES_KEY = 'twatch.catalog-recent-searches'
const RECENT_FILTERS_KEY = 'twatch.catalog-recent-filters'
const MAX_RECENT = 8

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeStorage(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable in private browsing; recents are optional.
  }
}

function filterLabel(
  type: MediaType | 'all',
  pluginId: string,
  year: string,
  genre: string,
  sort: SortMode,
  plugins: Parameters<typeof pluginName>[0],
): string {
  const parts: string[] = []
  if (type !== 'all') parts.push(typeLabel(type))
  if (pluginId !== 'all') parts.push(pluginName(plugins, pluginId))
  if (year !== 'all') parts.push(year)
  if (genre !== 'all') parts.push(genre)
  if (sort !== 'relevance') {
    parts.push(
      {
        title: 'Title A–Z',
        newest: 'Newest',
        oldest: 'Oldest',
        relevance: '',
      }[sort],
    )
  }
  return parts.join(' · ') || 'All results'
}

function statusLabel(status: CatalogPluginStatus): string {
  if (status.ok) {
    return status.durationMs >= 2000 ? `${status.durationMs} ms · slow` : `${status.durationMs} ms`
  }
  return status.timedOut ? 'timed out' : 'failed'
}

export function CatalogSearchExperience({
  autoFocus = false,
  idleContent,
  showDiscovery = true,
}: {
  autoFocus?: boolean
  idleContent?: (type: MediaType | 'all') => ReactNode
  showDiscovery?: boolean
}) {
  const [searchParams, setSearchParams] = useSearchParams()
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins })
  const queryParam = searchParams.get('q') ?? ''
  const writtenQuery = useRef<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(queryParam)
  const [type, setType] = useState<MediaType | 'all'>('all')
  const [pluginId, setPluginId] = useState('all')
  const [year, setYear] = useState('all')
  const [genre, setGenre] = useState('all')
  const [sort, setSort] = useState<SortMode>('relevance')
  const [selected, setSelected] = useState<CatalogItem | null>(null)
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    readStorage<string[]>(RECENT_SEARCHES_KEY, []),
  )
  const [recentFilters, setRecentFilters] = useState<SavedFilter[]>(() =>
    readStorage<SavedFilter[]>(RECENT_FILTERS_KEY, []),
  )
  const debounced = useDebounced(query.trim(), 280)
  const types = type === 'all' ? [] : [type]
  const canSearch = debounced.length >= 2

  useEffect(() => {
    if (writtenQuery.current === queryParam) {
      // This URL update came from our own debounced query; never let it
      // overwrite newer local typing while the next debounce is pending.
      writtenQuery.current = null
      return
    }
    if (queryParam !== query) {
      setQuery(queryParam)
    }
    // Only react to external URL changes, not to local typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParam])

  useEffect(() => {
    const current = searchParams.get('q') ?? ''
    if (debounced !== current) {
      writtenQuery.current = debounced
      setSearchParams(debounced ? { q: debounced } : {}, { replace: true })
    }
    // Only mirror the debounced query into the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, select, button, a, [contenteditable="true"]')
      ) {
        return
      }
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const search = useInfiniteQuery({
    queryKey: ['catalog-search', debounced, type],
    queryFn: ({ pageParam }) => api.catalogSearch(debounced, types, pageParam),
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextPage ?? undefined,
    enabled: canSearch,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

  const items = useMemo(() => {
    const seen = new Set<string>()
    const result: CatalogItem[] = []
    for (const page of search.data?.pages ?? []) {
      for (const item of page.items) {
        const key = `${item.pluginId}:${item.id}`
        if (seen.has(key)) continue
        seen.add(key)
        result.push(item)
      }
    }
    return result
  }, [search.data])

  const pluginStatuses = useMemo(() => {
    const map = new Map<string, CatalogPluginStatus>()
    for (const page of search.data?.pages ?? []) {
      for (const status of page.pluginStatuses ?? []) map.set(status.pluginId, status)
    }
    return [...map.values()]
  }, [search.data])

  const years = useMemo(
    () =>
      [...new Set(items.map(item => item.year).filter((value): value is number => value != null))]
        .sort((left, right) => right - left)
        .map(String),
    [items],
  )
  const genres = useMemo(
    () =>
      [...new Set(items.flatMap(item => item.genres))].sort((left, right) =>
        left.localeCompare(right),
      ),
    [items],
  )

  const visibleItems = useMemo(() => {
    const filtered = items.filter(item => {
      if (pluginId !== 'all' && item.pluginId !== pluginId) return false
      if (year !== 'all' && String(item.year ?? '') !== year) return false
      if (genre !== 'all' && !item.genres.includes(genre)) return false
      return true
    })
    if (sort === 'relevance' || filtered.length < 2) return filtered
    return [...filtered].sort((left, right) => {
      if (sort === 'title') return left.title.localeCompare(right.title)
      const leftYear = left.year ?? null
      const rightYear = right.year ?? null
      if (leftYear == null && rightYear == null) return left.title.localeCompare(right.title)
      if (leftYear == null) return 1
      if (rightYear == null) return -1
      const yearOrder = sort === 'newest' ? rightYear - leftYear : leftYear - rightYear
      return yearOrder || left.title.localeCompare(right.title)
    })
  }, [items, pluginId, year, genre, sort])

  const hasActiveFilters =
    pluginId !== 'all' || year !== 'all' || genre !== 'all' || sort !== 'relevance'

  const rememberSearch = (value: string) => {
    const cleaned = value.trim()
    if (cleaned.length < 2) return
    setRecentSearches(previous => {
      const next = [
        cleaned,
        ...previous.filter(entry => entry.toLowerCase() !== cleaned.toLowerCase()),
      ].slice(0, MAX_RECENT)
      writeStorage(RECENT_SEARCHES_KEY, next)
      return next
    })
  }

  useEffect(() => {
    if (!canSearch || !hasActiveFilters) return
    const signature = `${type}|${pluginId}|${year}|${genre}|${sort}`
    const entry: SavedFilter = {
      signature,
      label: filterLabel(type, pluginId, year, genre, sort, plugins.data),
      type,
      pluginId,
      year,
      genre,
      sort,
    }
    setRecentFilters(previous => {
      if (previous[0]?.signature === signature) return previous
      const next = [entry, ...previous.filter(item => item.signature !== signature)].slice(
        0,
        MAX_RECENT,
      )
      writeStorage(RECENT_FILTERS_KEY, next)
      return next
    })
  }, [canSearch, hasActiveFilters, type, pluginId, year, genre, sort, plugins.data])

  const applyFilter = (filter: SavedFilter) => {
    setType(filter.type)
    setPluginId(filter.pluginId)
    setYear(filter.year)
    setGenre(filter.genre)
    setSort(filter.sort)
  }

  const clearFilters = () => {
    setPluginId('all')
    setYear('all')
    setGenre('all')
    setSort('relevance')
  }

  const openItem = (item: CatalogItem) => {
    rememberSearch(debounced)
    setSelected(item)
  }

  const failedCount = pluginStatuses.filter(status => !status.ok).length
  const slowCount = pluginStatuses.filter(status => status.ok && status.durationMs >= 2000).length

  return (
    <div className="space-y-6">
      <div className="panel p-4 sm:p-5">
        <SearchInput
          ref={searchInputRef}
          size="lg"
          value={query}
          onChange={setQuery}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              rememberSearch(query)
            } else if (event.key === 'Escape') {
              if (query) setQuery('')
              else event.currentTarget.blur()
            }
          }}
          placeholder="Search movies, shows, anime, books, music…"
          ariaLabel="Search catalog"
          loading={canSearch && search.isFetching}
          autoFocus={autoFocus}
        />
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="min-w-0 overflow-x-auto pb-1">
            <SegmentedControl
              ariaLabel="Media type"
              options={TYPE_FILTERS}
              value={type}
              onChange={value => setType(value as MediaType | 'all')}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ToolbarSelect
              ariaLabel="Filter by source"
              value={pluginId}
              onChange={setPluginId}
              options={[
                { value: 'all', label: 'All sources' },
                { value: 'local', label: 'Local library' },
                ...(plugins.data?.map(plugin => ({ value: plugin.id, label: plugin.name })) ?? []),
              ]}
            />
            <ToolbarSelect
              ariaLabel="Filter by year"
              value={year}
              onChange={setYear}
              options={[
                { value: 'all', label: 'All years' },
                ...years.map(value => ({ value, label: value })),
              ]}
            />
            <ToolbarSelect
              ariaLabel="Filter by genre"
              value={genre}
              onChange={setGenre}
              options={[
                { value: 'all', label: 'All genres' },
                ...genres.map(value => ({ value, label: value })),
              ]}
            />
            <ToolbarSelect
              ariaLabel="Sort results"
              value={sort}
              onChange={value => setSort(value as SortMode)}
              options={[
                { value: 'relevance', label: 'Relevance' },
                { value: 'title', label: 'Title A–Z' },
                { value: 'newest', label: 'Newest' },
                { value: 'oldest', label: 'Oldest' },
              ]}
            />
            {hasActiveFilters && (
              <Button size="sm" variant="ghost" onClick={clearFilters}>
                <X className="size-3.5" />
                Clear filters
              </Button>
            )}
          </div>
        </div>
      </div>

      {!canSearch && (
        <div className="space-y-5">
          {showDiscovery && (
            <>
              {(recentSearches.length > 0 || recentFilters.length > 0) && (
                <div className="space-y-3">
                  {recentSearches.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--faint)]">
                        <History className="size-3.5" />
                        Recent searches
                      </span>
                      {recentSearches.map(term => (
                        <button
                          key={term}
                          type="button"
                          onClick={() => {
                            setQuery(term)
                            rememberSearch(term)
                          }}
                          className="rounded-full border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
                        >
                          {term}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setRecentSearches([])
                          writeStorage(RECENT_SEARCHES_KEY, [])
                        }}
                        className="text-[11px] font-medium text-[var(--faint)] hover:text-[var(--fg)]"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                  {recentFilters.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--faint)]">
                        Recent filters
                      </span>
                      {recentFilters.map(filter => (
                        <button
                          key={filter.signature}
                          type="button"
                          onClick={() => applyFilter(filter)}
                          className="rounded-full border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
                        >
                          {filter.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setRecentFilters([])
                          writeStorage(RECENT_FILTERS_KEY, [])
                        }}
                        className="text-[11px] font-medium text-[var(--faint)] hover:text-[var(--fg)]"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>
              )}

              {query.trim().length === 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--faint)]">
                    Popular filters
                  </span>
                  {TYPE_FILTERS.filter(option => option.value !== 'all').map(option => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => {
                        setType(option.value)
                        setPluginId('all')
                      }}
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                        type === option.value && pluginId === 'all'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]',
                      )}
                    >
                      {option.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setType('all')
                      setPluginId('local')
                    }}
                    className={cn(
                      'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                      pluginId === 'local'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]',
                    )}
                  >
                    Local library
                  </button>
                </div>
              )}
            </>
          )}

          {idleContent ? (
            idleContent(type)
          ) : (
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
        </div>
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

      {canSearch && !search.isLoading && !search.isError && pluginStatuses.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="font-semibold uppercase tracking-[0.08em] text-[var(--faint)]">
            Plugin status
          </span>
          {pluginStatuses.map(status => (
            <span
              key={status.pluginId}
              title={status.message ?? undefined}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium',
                status.ok
                  ? status.durationMs >= 2000
                    ? 'border-[var(--warning-soft)] bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--muted)]'
                  : 'border-[var(--warning-soft)] bg-[var(--warning-soft)] text-[var(--warning)]',
              )}
            >
              {status.ok ? (
                <CheckCircle2 className="size-3" />
              ) : (
                <AlertTriangle className="size-3" />
              )}
              {pluginName(plugins.data, status.pluginId)} · {statusLabel(status)}
            </span>
          ))}
          {(failedCount > 0 || slowCount > 0) && (
            <span className="text-[var(--warning)]">
              {failedCount > 0 && `${failedCount} failed`}
              {failedCount > 0 && slowCount > 0 && ' · '}
              {slowCount > 0 && `${slowCount} slow`}
            </span>
          )}
        </div>
      )}

      {canSearch && !search.isLoading && !search.isError && items.length === 0 && (
        <EmptyState
          title="No results"
          description="Try a different search or install another plugin."
        />
      )}

      {canSearch &&
        !search.isLoading &&
        !search.isError &&
        items.length > 0 &&
        visibleItems.length === 0 && (
          <EmptyState
            title="No matching results"
            description="Try clearing or changing the active filters."
            action={
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          />
        )}

      {visibleItems.length > 0 && (
        <div className="space-y-6">
          {hasActiveFilters && (
            <p className="text-xs text-[var(--muted)]">
              Showing {visibleItems.length} of {items.length} loaded results.
            </p>
          )}
          <CatalogResultGrid items={visibleItems} plugins={plugins.data} onOpen={openItem} />
        </div>
      )}

      {canSearch && search.hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            loading={search.isFetchingNextPage}
            onClick={() => void search.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      )}

      {selected !== null && (
        <Suspense fallback={null}>
          <CatalogItemDialog
            item={selected}
            plugins={plugins.data}
            onClose={() => setSelected(null)}
          />
        </Suspense>
      )}
    </div>
  )
}
