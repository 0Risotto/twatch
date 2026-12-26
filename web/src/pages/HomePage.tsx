import { lazy, Suspense, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2, Play, Plus, Search, Settings2, X } from 'lucide-react'

import type {
  CatalogItem,
  CatalogRow,
  ContinueWatchingItem,
  MediaType,
  PluginSummary,
} from '@/types/api'
import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import { api } from '@/lib/api'
import { errorMessage } from '@/lib/errors'
import { formatTime } from '@/lib/format'
import { queryKeys } from '@/lib/queryKeys'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/layout/PageHeader'
import { CoverArt } from '@/components/media/CoverArt'
import { typeLabel } from '@/components/media/MediaTypeMeta'

import { CatalogSearchExperience } from '@/features/catalog/CatalogSearchExperience'
import { CatalogPoster, pluginName } from '@/features/catalog/catalogUi'
import { WatchlistBookmarkButton } from '@/features/catalog/WatchlistBookmarkButton'
import { LibraryPoster } from '@/features/library/LibraryPoster'
import {
  episodeCode as episodeCodeFor,
  type PlayerHeading,
  playerHeadingFromName,
} from '@/features/player/playerTitle'

const CatalogItemDialog = lazy(() =>
  import('@/features/catalog/CatalogItemDialog').then(module => ({
    default: module.CatalogItemDialog,
  })),
)

function ShelfCard({ item, onOpen }: { item: CatalogItem; onOpen: (item: CatalogItem) => void }) {
  return (
    <div className="group relative w-[184px] shrink-0 align-top">
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="block w-full text-left align-top focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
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
      <WatchlistBookmarkButton item={item} className="absolute right-2 top-2 z-10" />
    </div>
  )
}

interface ContinueLibraryMatch {
  group: LibraryGroupView
  file: LibraryFileView
}

function matchContinueLibrary(
  entry: ContinueWatchingItem,
  groups: LibraryGroupView[],
): ContinueLibraryMatch | null {
  for (const group of groups) {
    for (const file of group.files) {
      if (entry.libraryId && file.id === entry.libraryId) return { group, file }
      if (entry.url && file.historyUrl === entry.url) return { group, file }
    }
  }
  const base = (entry.subtitle.split(/[\\/]/).pop() ?? entry.subtitle).toLowerCase()
  for (const group of groups) {
    for (const file of group.files) {
      if (file.name.toLowerCase() === base) return { group, file }
    }
  }
  return null
}

function continueHeading(
  entry: ContinueWatchingItem,
  match: ContinueLibraryMatch | null,
): PlayerHeading {
  const fromSubtitle = playerHeadingFromName(entry.subtitle || entry.title)
  const fromTitle = playerHeadingFromName(entry.title || entry.subtitle)
  if (match) {
    const { group, file } = match
    const link = file.catalogLink
    const series =
      group.kind === 'series' ||
      group.kind === 'anime' ||
      link?.mediaType === 'series' ||
      link?.mediaType === 'anime' ||
      file.season != null ||
      file.episode != null
    if (!series) return { title: group.title, subtitle: null }
    const code =
      episodeCodeFor(file.season ?? link?.season, file.episode ?? link?.episode) ??
      fromSubtitle.subtitle?.split(' · ')[0] ??
      fromTitle.subtitle?.split(' · ')[0] ??
      null
    const episodeTitle =
      link?.episodeTitle ??
      (fromSubtitle.subtitle?.includes(' · ')
        ? fromSubtitle.subtitle.split(' · ').slice(1).join(' · ')
        : null)
    return {
      title: group.title,
      subtitle: code ? (episodeTitle ? `${code} · ${episodeTitle}` : code) : episodeTitle,
    }
  }
  if (fromSubtitle.subtitle) return fromSubtitle
  return fromTitle.title ? fromTitle : fromSubtitle
}

function ContinueWatchingShelf({
  entries,
  groups,
  busy,
  onResume,
  onClear,
  onMarkWatched,
}: {
  entries: ContinueWatchingItem[]
  groups: LibraryGroupView[]
  busy: string | null
  onResume: (entry: ContinueWatchingItem) => Promise<void>
  onClear: (entry: ContinueWatchingItem) => Promise<void>
  onMarkWatched: (entry: ContinueWatchingItem) => Promise<void>
}) {
  return (
    <section>
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Continue watching
        </h2>
        <span className="text-xs uppercase tracking-[0.06em] text-[var(--faint)]">
          {entries.length} in progress
        </span>
      </div>
      <div className="-mx-2 snap-x snap-mandatory overflow-x-auto pb-2">
        <div className="flex gap-4 px-2">
          {entries.map(entry => {
            const match = matchContinueLibrary(entry, groups)
            const heading = continueHeading(entry, match)
            const code =
              heading.subtitle?.startsWith('S') || heading.subtitle?.startsWith('Special ')
                ? heading.subtitle.split(' · ')[0]
                : null
            const resumeBusy = busy === `resume:${entry.id}`
            const clearBusy = busy === `clear:${entry.id}`
            const watchedBusy = busy === `watched:${entry.id}`
            const entryBusy = resumeBusy || clearBusy || watchedBusy
            return (
              <div key={entry.id} className="group relative w-[184px] shrink-0 snap-start">
                <button
                  type="button"
                  aria-label={`Resume ${heading.title}`}
                  disabled={entryBusy}
                  onClick={() => void onResume(entry)}
                  className="w-full text-left align-top disabled:opacity-70"
                >
                  <div className="relative aspect-[2/3] overflow-hidden rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] shadow-[var(--shadow-sm)] transition-[transform,border-color] duration-200 group-hover:-translate-y-1 group-hover:border-[var(--border-strong)]">
                    {match ? (
                      <LibraryPoster group={match.group} files={[match.file]} />
                    ) : (
                      <CoverArt title={heading.title} className="h-full w-full" />
                    )}
                    {code && (
                      <span className="absolute left-2 top-2 rounded-[5px] border border-white/10 bg-black/70 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white/90 backdrop-blur">
                        {code}
                      </span>
                    )}
                    <div className="absolute inset-0 bg-black/0 transition-colors group-hover:bg-black/25" />
                    <span className="absolute inset-0 grid place-items-center opacity-0 transition-opacity group-hover:opacity-100">
                      {resumeBusy ? (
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
                    {heading.title}
                  </p>
                  {heading.subtitle && (
                    <p className="mt-1 truncate text-[11px] text-[var(--muted)]">
                      {heading.subtitle}
                    </p>
                  )}
                  <p className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--faint)]">
                    <span>
                      {formatTime(entry.position)} / {formatTime(entry.duration)}
                    </span>
                    <span className="uppercase tracking-[0.06em]">
                      {entry.source === 'library' ? 'Local' : 'Torrent'}
                    </span>
                  </p>
                </button>
                <div className="absolute right-2 top-2 z-10 flex gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                  {entry.source === 'download' && entry.url && (
                    <button
                      type="button"
                      aria-label={`Mark ${heading.title} watched`}
                      title="Mark watched"
                      disabled={entryBusy}
                      onClick={() => void onMarkWatched(entry)}
                      className="grid size-7 place-items-center rounded-[7px] border border-white/15 bg-black/70 text-white/85 shadow-md backdrop-blur transition-colors hover:bg-black/90 hover:text-white disabled:opacity-60"
                    >
                      {watchedBusy ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Check className="size-3.5" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Clear progress for ${heading.title}`}
                    title="Clear progress"
                    disabled={entryBusy}
                    onClick={() => void onClear(entry)}
                    className="grid size-7 place-items-center rounded-[7px] border border-white/15 bg-black/70 text-white/85 shadow-md backdrop-blur transition-colors hover:bg-black/90 hover:text-white disabled:opacity-60"
                  >
                    {clearBusy ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <X className="size-3.5" />
                    )}
                  </button>
                </div>
              </div>
            )
          })}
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
    queryKey: queryKeys.catalogRow(row.pluginId, row.id),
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
  const queryClient = useQueryClient()
  const plugins = useQuery({ queryKey: queryKeys.plugins, queryFn: api.plugins })
  const config = useAppStore(state => state.config)
  const setSession = useAppStore(state => state.setSession)
  const addToast = useAppStore(state => state.addToast)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)
  const [resuming, setResuming] = useState<string | null>(null)
  const [selected, setSelected] = useState<CatalogItem | null>(null)

  const hasPlugins = (plugins.data?.length ?? 0) > 0
  const rows = useQuery({
    queryKey: queryKeys.catalogRows,
    queryFn: api.catalogRows,
    enabled: hasPlugins,
    staleTime: 5 * 60_000,
  })
  const continueWatching = useQuery({
    queryKey: queryKeys.continueWatching,
    queryFn: api.continueWatching,
    staleTime: 0,
  })
  const libraryGroups = useQuery({
    queryKey: queryKeys.libraryGroups,
    queryFn: api.libraryGroups,
    staleTime: 10_000,
    retry: false,
  })
  const continueEntries = continueWatching.data ?? []

  const refreshProgressQueries = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching })
    void queryClient.invalidateQueries({ queryKey: queryKeys.history })
    void queryClient.invalidateQueries({ queryKey: queryKeys.library })
  }

  const resume = async (entry: ContinueWatchingItem) => {
    setResuming(`resume:${entry.id}`)
    try {
      if (entry.source === 'library' && entry.libraryId) {
        navigate(`/player?library=${encodeURIComponent(entry.libraryId)}`, {
          state: { from: '/' },
        })
        return
      }
      if (!entry.url) return
      const session = await api.preview(entry.url)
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
      addToast('error', errorMessage(error, 'Could not resume playback'))
    } finally {
      setResuming(null)
    }
  }

  const clearProgress = async (entry: ContinueWatchingItem) => {
    setResuming(`clear:${entry.id}`)
    try {
      await api.resetProgress({
        source: entry.source === 'library' ? 'library' : 'history',
        url: entry.url ?? undefined,
        libraryId: entry.libraryId ?? undefined,
      })
      refreshProgressQueries()
      addToast('success', 'Removed from Continue watching', {
        label: 'Undo',
        onClick: () => {
          const target =
            entry.source === 'library'
              ? entry.libraryId
                ? `library:${entry.libraryId}`
                : null
              : entry.url
          if (!target) return
          void api
            .saveProgress(target, entry.subtitle, entry.position, entry.duration)
            .then(() => {
              refreshProgressQueries()
              addToast('success', 'Progress restored')
            })
            .catch(error => addToast('error', errorMessage(error, 'Could not restore progress')))
        },
      })
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not clear progress'))
    } finally {
      setResuming(null)
    }
  }

  const markWatched = async (entry: ContinueWatchingItem) => {
    if (!entry.url) return
    setResuming(`watched:${entry.id}`)
    try {
      await api.updateHistory({ url: entry.url, watched: true })
      refreshProgressQueries()
      addToast('success', 'Marked as watched', {
        label: 'Undo',
        onClick: () => {
          if (!entry.url) return
          void api
            .updateHistory({ url: entry.url, watched: false })
            .then(() =>
              api.saveProgress(entry.url!, entry.subtitle, entry.position, entry.duration),
            )
            .then(() => {
              refreshProgressQueries()
              addToast('success', 'Marked as unwatched')
            })
            .catch(error => addToast('error', errorMessage(error, 'Could not undo watched state')))
        },
      })
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not mark watched'))
    } finally {
      setResuming(null)
    }
  }

  const renderIdle = (type: MediaType | 'all') => {
    const idleRows = type === 'all' ? rows.data : rows.data?.filter(row => row.type === type)
    return (
      <div className="space-y-8">
        {continueEntries.length > 0 && (
          <ContinueWatchingShelf
            entries={continueEntries}
            groups={libraryGroups.data?.groups ?? []}
            busy={resuming}
            onResume={resume}
            onClear={clearProgress}
            onMarkWatched={markWatched}
          />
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

      <CatalogSearchExperience autoFocus idleContent={renderIdle} showDiscovery={false} />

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
