import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  BookOpen,
  Disc3,
  Film,
  Gamepad2,
  Loader2,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Tv,
} from 'lucide-react'
import { motion } from 'motion/react'

import type { CatalogItem, CatalogRelease, CatalogRow, MediaType, PluginSummary } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes, pluralize } from '@/lib/format'
import { riseItem, stagger } from '@/lib/motion'
import { useDebounced } from '@/lib/useDebounced'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { CoverArt } from '@/components/CoverArt'
import { PageHeader } from '@/components/PageHeader'

import { PreviewDialog, type PreviewTarget } from '@/features/torrent/PreviewDialog'

const TYPE_FILTERS: Array<{ value: MediaType | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'movie', label: 'Movies' },
  { value: 'series', label: 'Shows' },
  { value: 'anime', label: 'Anime' },
  { value: 'book', label: 'Books' },
  { value: 'music', label: 'Music' },
  { value: 'game', label: 'Games' },
]

const TYPE_ICONS: Record<MediaType, React.ReactNode> = {
  movie: <Film className="size-3" />,
  series: <Tv className="size-3" />,
  anime: <Sparkles className="size-3" />,
  book: <BookOpen className="size-3" />,
  music: <Disc3 className="size-3" />,
  game: <Gamepad2 className="size-3" />,
}

function typeLabel(type: MediaType): string {
  return {
    movie: 'Movie',
    series: 'Show',
    anime: 'Anime',
    book: 'Book',
    music: 'Music',
    game: 'Game',
  }[type]
}

function byline(item: CatalogItem): string | null {
  if (item.authors.length) return item.authors.join(', ')
  if (item.artists.length)
    return item.album ? `${item.artists.join(', ')} · ${item.album}` : item.artists.join(', ')
  return null
}

function Poster({ item, className }: { item: CatalogItem; className?: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [item.artwork.poster])
  if (item.artwork.poster && !failed) {
    return (
      <div
        className={cn(
          'relative overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface-2)]',
          className,
        )}
      >
        <img
          src={item.artwork.poster}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      </div>
    )
  }
  return <CoverArt title={item.title} kind={item.type} className={className} />
}

function pluginName(plugins: PluginSummary[] | undefined, id: string): string {
  if (id === 'local') return 'Local library'
  return plugins?.find(plugin => plugin.id === id)?.name ?? id
}

function ShelfCard({
  item,
  plugins,
  onOpen,
}: {
  item: CatalogItem
  plugins: PluginSummary[] | undefined
  onOpen: (item: CatalogItem) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className="panel panel-hover group w-[196px] shrink-0 overflow-hidden p-3 text-left align-top"
    >
      <Poster item={item} className="aspect-[2/3] w-full" />
      <p className="mt-3 line-clamp-1 text-sm font-semibold text-[var(--fg)]">{item.title}</p>
      <p className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
        <span>{typeLabel(item.type)}</span>
        {item.year && <span>· {item.year}</span>}
        {item.pluginId === 'local' && <span className="text-[var(--success)]">· Local</span>}
      </p>
      <p className="mt-1.5 line-clamp-1 text-[10px] uppercase tracking-[0.06em] text-[var(--faint)]">
        {pluginName(plugins, item.pluginId)}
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
            <ShelfCard
              key={`${item.pluginId}:${item.id}`}
              item={item}
              plugins={plugins}
              onOpen={onOpen}
            />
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
  const addToast = useAppStore(state => state.addToast)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)

  const [query, setQuery] = useState(searchParams.get('q') ?? '')
  const [type, setType] = useState<MediaType | 'all'>('all')
  const [selected, setSelected] = useState<CatalogItem | null>(null)
  const [episodeId, setEpisodeId] = useState<string | null>(null)
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const [importingRelease, setImportingRelease] = useState<string | null>(null)
  const debounced = useDebounced(query.trim(), 280)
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

  const detail = useQuery({
    queryKey: ['catalog-item', selected?.pluginId, selected?.type, selected?.id],
    queryFn: () => api.catalogItem(selected!.pluginId, selected!.type, selected!.id),
    enabled: selected !== null,
    staleTime: 60_000,
  })

  const releases = useQuery({
    queryKey: ['catalog-releases', selected?.pluginId, selected?.type, selected?.id, episodeId],
    queryFn: () =>
      api.catalogReleases(selected!.pluginId, selected!.type, selected!.id, episodeId ?? undefined),
    enabled: selected !== null,
    staleTime: 30_000,
  })

  const items = search.data?.items ?? []
  const activeItem = detail.data ?? selected
  const pluginFailures = search.data?.failures ?? []
  const idleRows = useMemo(
    () => (type === 'all' ? rows.data : rows.data?.filter(row => row.type === type)),
    [rows.data, type],
  )

  const openItem = (item: CatalogItem) => {
    setSelected(item)
    setEpisodeId(null)
  }

  const previewRelease = (release: CatalogRelease) => {
    if (release.source === 'local') {
      setSelected(null)
      navigate(
        activeItem?.type === 'book'
          ? `/book?library=${encodeURIComponent(release.itemId)}`
          : `/player?library=${encodeURIComponent(release.itemId)}`,
      )
      return
    }
    if (release.source === 'http' && release.url) {
      if (activeItem?.type === 'book') {
        void importBook(release)
        return
      }
      window.open(release.url, '_blank', 'noopener,noreferrer')
      return
    }
    if (!release.magnet) {
      addToast('info', 'This release does not expose a playable link yet.')
      return
    }
    setPreviewTarget({
      url: release.magnet,
      title: release.title,
      meta: [release.quality, release.size ? formatBytes(release.size) : null]
        .filter(Boolean)
        .join(' · '),
      fileIndex: release.fileIndex ?? undefined,
      filename: release.filename ?? undefined,
    })
  }

  const importBook = async (release: CatalogRelease) => {
    if (!release.url) return
    setImportingRelease(release.id)
    try {
      const entry = await api.importBook(release.url)
      setSelected(null)
      addToast('success', 'Book imported into the local library')
      navigate(`/book?library=${encodeURIComponent(entry.id)}`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not import the book')
    } finally {
      setImportingRelease(null)
    }
  }

  const pluginLabel = useMemo(
    () => (selected ? pluginName(plugins.data, selected.pluginId) : ''),
    [plugins.data, selected],
  )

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
                        plugins={plugins.data}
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
          {items.map(item => {
            const creators = byline(item)
            return (
              <motion.button
                key={`${item.pluginId}:${item.id}`}
                variants={riseItem}
                type="button"
                onClick={() => openItem(item)}
                className="panel panel-hover group flex min-w-0 gap-4 overflow-hidden p-4 text-left"
              >
                <Poster item={item} className="h-[150px] w-[102px] shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="mb-2.5 flex flex-wrap items-center gap-2">
                    <Badge tone="accent">
                      {TYPE_ICONS[item.type]}
                      {typeLabel(item.type)}
                    </Badge>
                    {item.year && <span className="text-xs text-[var(--muted)]">{item.year}</span>}
                  </div>
                  <p className="line-clamp-2 text-[15px] font-semibold leading-snug text-[var(--fg)]">
                    {item.title}
                  </p>
                  {creators && (
                    <p className="mt-1.5 line-clamp-1 text-xs text-[var(--muted)]">{creators}</p>
                  )}
                  {item.description && (
                    <p className="mt-2.5 line-clamp-3 text-xs leading-relaxed text-[var(--muted)]">
                      {item.description}
                    </p>
                  )}
                  <p className="mt-3 text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--faint)]">
                    {pluginName(plugins.data, item.pluginId)}
                  </p>
                </div>
              </motion.button>
            )
          })}
        </motion.div>
      )}

      <Modal
        open={selected !== null}
        onOpenChange={open => {
          if (!open) setSelected(null)
        }}
        title={activeItem?.title ?? 'Catalog item'}
        description={activeItem ? `${typeLabel(activeItem.type)} · ${pluginLabel}` : undefined}
        maxWidth={880}
        footer={
          activeItem && (
            <Button variant="secondary" onClick={() => setSelected(null)}>
              Close
            </Button>
          )
        }
      >
        {activeItem && (
          <div className="space-y-6">
            <div className="flex flex-col gap-5 sm:flex-row">
              <Poster item={activeItem} className="h-[270px] w-[180px] shrink-0" />
              <div className="min-w-0 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="accent">
                    {TYPE_ICONS[activeItem.type]}
                    {typeLabel(activeItem.type)}
                  </Badge>
                  {activeItem.pluginId === 'local' && <Badge tone="success">Local</Badge>}
                  {activeItem.year && (
                    <span className="text-[13px] text-[var(--muted)]">{activeItem.year}</span>
                  )}
                </div>
                {byline(activeItem) && (
                  <p className="text-[15px] text-[var(--muted)]">{byline(activeItem)}</p>
                )}
                {activeItem.description && (
                  <p className="text-[15px] leading-relaxed text-[var(--muted)]">
                    {activeItem.description}
                  </p>
                )}
                {activeItem.genres.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {activeItem.genres.map(genre => (
                      <Badge key={genre}>{genre}</Badge>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {activeItem.episodes.length > 0 && (
              <div>
                <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
                  Episodes
                </h3>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEpisodeId(null)}
                    className={cn(
                      'rounded-[10px] border px-3.5 py-2 text-xs',
                      episodeId === null
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-soft)] text-[var(--muted)] hover:text-[var(--fg)]',
                    )}
                  >
                    All
                  </button>
                  {activeItem.episodes.map(episode => (
                    <button
                      key={episode.id}
                      type="button"
                      onClick={() => setEpisodeId(episode.id)}
                      className={cn(
                        'rounded-[10px] border px-3.5 py-2 text-xs',
                        episodeId === episode.id
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-soft)] text-[var(--muted)] hover:text-[var(--fg)]',
                      )}
                    >
                      {episode.season != null && episode.episode != null
                        ? `S${episode.season}E${episode.episode} · `
                        : ''}
                      {episode.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="mb-3 flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
                <span>Releases</span>
                {releases.isFetching && <Loader2 className="size-3.5 animate-spin" />}
              </h3>
              {releases.isLoading ? (
                <SkeletonRows count={2} />
              ) : releases.isError ? (
                <p className="rounded-[12px] border border-[var(--danger-soft)] bg-[var(--danger-soft)] px-4 py-3 text-[13px] text-[var(--danger)]">
                  {releases.error instanceof Error
                    ? releases.error.message
                    : 'Could not load releases.'}
                </p>
              ) : (releases.data?.releases.length ?? 0) === 0 ? (
                <p className="text-[13px] text-[var(--muted)]">
                  This plugin did not return any releases for this item.
                </p>
              ) : (
                <div className="space-y-3">
                  {releases.data?.releases.map(release => (
                    <div
                      key={release.id}
                      className="flex flex-wrap items-center gap-4 rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-3.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-[var(--fg)]">
                          {release.title}
                        </p>
                        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--muted)]">
                          <span>{release.source}</span>
                          {release.quality && <span>{release.quality}</span>}
                          {release.size != null && <span>{formatBytes(release.size)}</span>}
                          {release.seeders != null && (
                            <span className="text-[var(--success)]">{release.seeders} seeders</span>
                          )}
                        </p>
                      </div>
                      {release.source === 'local' ? (
                        <Button size="sm" variant="primary" onClick={() => previewRelease(release)}>
                          {activeItem.type === 'book' ? 'Open' : 'Play'}
                        </Button>
                      ) : release.source === 'http' && release.url ? (
                        <Button
                          size="sm"
                          variant="primary"
                          loading={importingRelease === release.id}
                          onClick={() => previewRelease(release)}
                        >
                          {activeItem.type === 'book'
                            ? release.quality === 'PDF'
                              ? 'Read PDF'
                              : 'Get book'
                            : 'Open'}
                        </Button>
                      ) : release.magnet ? (
                        <Button size="sm" variant="primary" onClick={() => previewRelease(release)}>
                          Preview
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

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
