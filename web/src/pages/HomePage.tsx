import { lazy, Suspense, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { Loader2, Play, Plus, Search, Settings2 } from 'lucide-react'

import type {
  CatalogItem,
  CatalogRow,
  ContinueWatchingItem,
  MediaType,
  PluginSummary,
} from '@/types/api'

import { api } from '@/lib/api'
import { formatTime } from '@/lib/format'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { CoverArt } from '@/components/CoverArt'
import { PageHeader } from '@/components/PageHeader'

import { CatalogSearchExperience } from '@/features/catalog/CatalogSearchExperience'
import { CatalogPoster, pluginName, typeLabel } from '@/features/catalog/catalogUi'

const CatalogItemDialog = lazy(() =>
  import('@/features/catalog/CatalogItemDialog').then(module => ({
    default: module.CatalogItemDialog,
  })),
)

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

function ContinueWatchingShelf({
  entries,
  busy,
  onResume,
}: {
  entries: ContinueWatchingItem[]
  busy: string | null
  onResume: (entry: ContinueWatchingItem) => Promise<void>
}) {
  return (
    <section>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Continue watching
        </h2>
        <span className="text-xs uppercase tracking-[0.06em] text-[var(--faint)]">
          {entries.length} in progress
        </span>
      </div>
      <div className="-mx-2 overflow-x-auto pb-2">
        <div className="flex gap-4 px-2">
          {entries.map(entry => (
            <button
              key={entry.id}
              type="button"
              aria-label={`Resume ${entry.title}`}
              disabled={busy === entry.id}
              onClick={() => void onResume(entry)}
              className="group w-[184px] shrink-0 text-left align-top disabled:opacity-70"
            >
              <div className="relative aspect-[2/3] overflow-hidden rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] shadow-[var(--shadow-sm)] transition-[transform,border-color] duration-200 group-hover:-translate-y-1 group-hover:border-[var(--border-strong)]">
                <CoverArt title={entry.title} className="h-full w-full" />
                <div className="absolute inset-0 bg-black/0 transition-colors group-hover:bg-black/25" />
                <span className="absolute inset-0 grid place-items-center opacity-0 transition-opacity group-hover:opacity-100">
                  {busy === entry.id ? (
                    <Loader2 className="size-6 animate-spin text-white" />
                  ) : (
                    <span className="grid size-10 place-items-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-[var(--shadow-md)]">
                      <Play className="ml-0.5 size-4 fill-current" />
                    </span>
                  )}
                </span>
                <div className="absolute inset-x-0 bottom-0 h-[3px] bg-black/70">
                  <div
                    className="h-full bg-[var(--accent)]"
                    style={{
                      width: `${Math.min(100, Math.max(2, Math.round(entry.progress * 100)))}%`,
                    }}
                  />
                </div>
              </div>
              <p className="mt-2.5 line-clamp-2 text-[13px] font-medium leading-snug text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
                {entry.title}
              </p>
              <p className="mt-1 truncate text-[11px] text-[var(--muted)]">{entry.subtitle}</p>
              <p className="mt-0.5 font-mono text-[10px] text-[var(--faint)]">
                {formatTime(entry.position)} / {formatTime(entry.duration)}
              </p>
            </button>
          ))}
        </div>
      </div>
    </section>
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
    staleTime: 5 * 60_000,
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
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins })
  const config = useAppStore(state => state.config)
  const setSession = useAppStore(state => state.setSession)
  const addToast = useAppStore(state => state.addToast)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)
  const [resuming, setResuming] = useState<string | null>(null)
  const [selected, setSelected] = useState<CatalogItem | null>(null)

  const hasPlugins = (plugins.data?.length ?? 0) > 0
  const rows = useQuery({
    queryKey: ['catalog-rows'],
    queryFn: api.catalogRows,
    enabled: hasPlugins,
    staleTime: 5 * 60_000,
  })
  const continueWatching = useQuery({
    queryKey: ['continue-watching'],
    queryFn: api.continueWatching,
    staleTime: 0,
  })
  const continueEntries = continueWatching.data ?? []

  const resume = async (entry: ContinueWatchingItem) => {
    setResuming(entry.id)
    try {
      if (entry.source === 'library' && entry.libraryId) {
        navigate(`/player?library=${encodeURIComponent(entry.libraryId)}`, {
          state: { from: '/' },
        })
        return
      }
      if (!entry.url) return
      const session = await api.openHistory(entry.url)
      setSession(session)
      const file =
        session.files.find(item => item.name === entry.subtitle) ??
        session.files.find(item => item.name.split(/[\\/]/).pop() === entry.subtitle)
      if (!file) {
        addToast('warning', 'That file is no longer in the torrent')
        navigate('/torrent')
        return
      }
      const download = await api.watchFile(file.index)
      navigate(`/player?download=${download.id}`, { state: { from: '/' } })
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not resume playback')
    } finally {
      setResuming(null)
    }
  }

  const renderIdle = (type: MediaType | 'all') => {
    const idleRows = type === 'all' ? rows.data : rows.data?.filter(row => row.type === type)
    return (
      <div className="space-y-8">
        {continueEntries.length > 0 && (
          <ContinueWatchingShelf entries={continueEntries} busy={resuming} onResume={resume} />
        )}

        {idleRows?.length ? (
          <div className="space-y-10">
            {idleRows.map(row => (
              <CatalogShelf
                key={`${row.pluginId}:${row.id}`}
                row={row}
                plugins={plugins.data}
                onOpen={setSelected}
              />
            ))}
          </div>
        ) : continueEntries.length === 0 && !continueWatching.isLoading && !rows.isLoading ? (
          <EmptyState
            icon={<Search className="size-6" />}
            title={type === 'all' ? 'Search' : 'No results for this type'}
            description={
              type === 'all'
                ? 'Enter at least two characters.'
                : `No installed plugin exposes a ${typeLabel(type).toLowerCase()} shelf.`
            }
          />
        ) : null}
      </div>
    )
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

      {!hasPlugins && !plugins.isLoading && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-3.5">
          <p className="text-[13px] text-[var(--muted)]">
            No plugins installed. Local files remain available in Search and Library.{' '}
            {config?.pluginsDir && (
              <span className="font-mono text-[var(--faint)]">{config.pluginsDir}</span>
            )}
          </p>
          <Button variant="secondary" size="sm" onClick={() => navigate('/settings#plugins')}>
            Add plugins
          </Button>
        </div>
      )}

      <CatalogSearchExperience autoFocus idleContent={renderIdle} />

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
