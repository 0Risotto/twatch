import { lazy, Suspense, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Bookmark, Loader2, Search, X } from 'lucide-react'

import type { CatalogItem, PluginSummary, WatchlistEntry } from '@/types/api'

import { api } from '@/lib/api'
import { errorMessage } from '@/lib/errors'
import { formatDate } from '@/lib/format'
import { queryKeys } from '@/lib/queryKeys'

import { useAppStore } from '@/store/app'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Skeleton } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/layout/PageHeader'
import { typeLabel } from '@/components/media/MediaTypeMeta'

import { byline, CatalogPoster, pluginName } from '@/features/catalog/catalogUi'

const CatalogItemDialog = lazy(() =>
  import('@/features/catalog/CatalogItemDialog').then(module => ({
    default: module.CatalogItemDialog,
  })),
)

function entryKey(entry: WatchlistEntry): string {
  return `${entry.item.pluginId}:${entry.item.type}:${entry.item.id}`
}

function WatchlistCard({
  entry,
  plugins,
  removing,
  onOpen,
  onRemove,
}: {
  entry: WatchlistEntry
  plugins: PluginSummary[] | undefined
  removing: boolean
  onOpen: (item: CatalogItem) => void
  onRemove: (entry: WatchlistEntry) => void
}) {
  const item = entry.item
  const creators = byline(item)
  const savedAt = Math.floor(entry.addedAtMs / 1000)
  return (
    <div className="group relative min-w-0">
      <button
        type="button"
        aria-label={`Open ${item.title}`}
        onClick={() => onOpen(item)}
        className="w-full min-w-0 rounded-[10px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
      >
        <div className="transition-transform duration-200 group-hover:-translate-y-1">
          <CatalogPoster
            item={item}
            className="aspect-[2/3] w-full rounded-[10px] border-[var(--border-soft)] transition-colors group-hover:border-[var(--border-strong)]"
          />
        </div>
        <div className="mt-3 min-w-0 space-y-1.5 px-0.5">
          <p className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
            {item.title}
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium text-[var(--muted)]">
            <span className="font-semibold text-[var(--accent)]">{typeLabel(item.type)}</span>
            {item.year && <span>{item.year}</span>}
            {creators && <span className="line-clamp-1 min-w-0">{creators}</span>}
          </div>
          <p className="pt-0.5 text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--faint)]">
            {pluginName(plugins, item.pluginId)}
          </p>
          {savedAt > 0 && (
            <p className="text-[10px] text-[var(--faint)]">Saved {formatDate(savedAt)}</p>
          )}
        </div>
      </button>
      <button
        type="button"
        aria-label={`Remove ${item.title} from watchlist`}
        title="Remove from watchlist"
        disabled={removing}
        onClick={() => onRemove(entry)}
        className="absolute right-2 top-2 z-10 grid size-8 place-items-center rounded-[8px] border border-white/15 bg-black/70 text-white/85 shadow-md backdrop-blur transition-colors hover:bg-black/90 hover:text-white disabled:opacity-60"
      >
        {removing ? <Loader2 className="size-3.5 animate-spin" /> : <X className="size-3.5" />}
      </button>
    </div>
  )
}

function WatchlistSkeleton() {
  return (
    <div
      className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7"
      aria-label="Loading watchlist"
    >
      {Array.from({ length: 10 }).map((_, index) => (
        <div key={index} className="space-y-2.5">
          <Skeleton className="aspect-[2/3] w-full rounded-[10px]" />
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-2.5 w-2/5" />
        </div>
      ))}
    </div>
  )
}

export function WatchlistPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const addToast = useAppStore(state => state.addToast)
  const [selectedItem, setSelectedItem] = useState<CatalogItem | null>(null)
  const [removingKey, setRemovingKey] = useState<string | null>(null)

  const plugins = useQuery({
    queryKey: queryKeys.plugins,
    queryFn: () => api.plugins(),
    staleTime: 30_000,
  })
  const watchlist = useQuery({
    queryKey: queryKeys.watchlist,
    queryFn: () => api.watchlist(),
    staleTime: 30_000,
  })
  const entries = watchlist.data ?? []

  const removeEntry = async (entry: WatchlistEntry) => {
    const key = entryKey(entry)
    setRemovingKey(key)
    try {
      await api.removeFromWatchlist({
        pluginId: entry.item.pluginId,
        type: entry.item.type,
        id: entry.item.id,
      })
      await queryClient.invalidateQueries({ queryKey: queryKeys.watchlist })
      addToast('success', `Removed ${entry.item.title} from watchlist`)
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not remove this item from your watchlist'))
    } finally {
      setRemovingKey(null)
    }
  }

  return (
    <div>
      <PageHeader
        title="Watchlist"
        description="Catalog items you saved for later."
        actions={
          <Button variant="secondary" onClick={() => navigate('/search')}>
            <Search className="size-4" />
            Search catalog
          </Button>
        }
      />

      {watchlist.isLoading ? (
        <WatchlistSkeleton />
      ) : watchlist.isError ? (
        <EmptyState
          icon={<AlertTriangle className="size-7" />}
          title="Could not load your watchlist"
          description={errorMessage(
            watchlist.error,
            'Something went wrong while loading saved items.',
          )}
          action={
            <Button variant="secondary" onClick={() => void watchlist.refetch()}>
              Try again
            </Button>
          }
        />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<Bookmark className="size-7" />}
          title="Your watchlist is empty"
          description="Save movies, shows, books, and more from the catalog to keep them in one place."
          action={
            <Button variant="primary" onClick={() => navigate('/search')}>
              <Search className="size-4" />
              Find something to watch
            </Button>
          }
        />
      ) : (
        <section aria-label="Saved catalog items">
          <div className="mb-5 flex items-baseline gap-3">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">
              Saved items
            </h2>
            <span className="text-xs uppercase tracking-[0.06em] text-[var(--faint)]">
              {entries.length} saved
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {entries.map(entry => (
              <WatchlistCard
                key={entryKey(entry)}
                entry={entry}
                plugins={plugins.data}
                removing={removingKey === entryKey(entry)}
                onOpen={setSelectedItem}
                onRemove={entry => void removeEntry(entry)}
              />
            ))}
          </div>
        </section>
      )}

      {selectedItem && (
        <Suspense fallback={null}>
          <CatalogItemDialog
            item={selectedItem}
            plugins={plugins.data}
            onClose={() => setSelectedItem(null)}
          />
        </Suspense>
      )}
    </div>
  )
}
