import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { FileVideo, Loader2, Tv } from 'lucide-react'

import type { CatalogEpisode, CatalogItem, CatalogRelease, PluginSummary } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes } from '@/lib/format'

import { useAppStore } from '@/store/app'

import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PreviewDialog, type PreviewTarget } from '@/features/torrent/PreviewDialog'

import { byline, CatalogPoster, pluginName, TYPE_ICONS, typeLabel } from './catalogUi'

const NO_EPISODES: CatalogEpisode[] = []

function episodeCode(episode: CatalogEpisode): string | null {
  if (episode.season == null || episode.episode == null) return null
  return `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`
}

function EpisodeCard({
  episode,
  selected,
  onSelect,
}: {
  episode: CatalogEpisode
  selected: boolean
  onSelect: () => void
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [episode.thumbnail])
  const code = episodeCode(episode)
  const showImage = Boolean(episode.thumbnail) && !failed

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'group flex w-[310px] shrink-0 gap-3.5 rounded-[10px] border p-3 text-left transition-[border-color,background-color,transform] duration-150',
        selected
          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
          : 'border-[var(--border-soft)] bg-[var(--surface-2)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)]',
      )}
    >
      <div className="relative aspect-video w-[116px] shrink-0 overflow-hidden rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface)]">
        {showImage ? (
          <img
            src={episode.thumbnail ?? undefined}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
            onError={() => setFailed(true)}
          />
        ) : (
          <div className="grid h-full w-full place-items-center text-[var(--faint)]">
            <Tv className="size-6" />
          </div>
        )}
        {code && (
          <span className="absolute left-1.5 top-1.5 rounded-[4px] bg-black/80 px-1.5 py-0.5 font-mono text-[9px] font-semibold leading-none text-white">
            {code}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1 py-0.5">
        <p className="line-clamp-2 text-[13px] font-semibold leading-snug text-[var(--fg)]">
          {episode.title}
        </p>
        {episode.description && (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[var(--muted)]">
            {episode.description}
          </p>
        )}
      </div>
    </button>
  )
}

export function CatalogItemDialog({
  item,
  plugins,
  onClose,
}: {
  item: CatalogItem | null
  plugins: PluginSummary[] | undefined
  onClose: () => void
}) {
  const navigate = useNavigate()
  const addToast = useAppStore(state => state.addToast)
  const [episodeId, setEpisodeId] = useState<string | null>(null)
  const [season, setSeason] = useState<number | null>(null)
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const [importingRelease, setImportingRelease] = useState<string | null>(null)

  const detail = useQuery({
    queryKey: ['catalog-item', item?.pluginId, item?.type, item?.id],
    queryFn: () => api.catalogItem(item!.pluginId, item!.type, item!.id),
    enabled: item !== null,
    staleTime: 60_000,
  })

  const activeItem = detail.data ?? item
  const pluginLabel = activeItem ? pluginName(plugins, activeItem.pluginId) : ''
  const episodes = detail.data?.episodes ?? item?.episodes ?? NO_EPISODES

  useEffect(() => {
    const first = episodes[0] ?? null
    setEpisodeId(first?.id ?? null)
    setSeason(first?.season ?? (episodes.length > 0 ? 0 : null))
  }, [episodes, item?.pluginId, item?.type, item?.id])

  const seasons = useMemo(
    () =>
      [...new Set(episodes.map(episode => episode.season ?? 0))].sort(
        (left, right) => left - right,
      ),
    [episodes],
  )
  const activeSeason = season != null && seasons.includes(season) ? season : (seasons[0] ?? null)
  const seasonEpisodes = useMemo(
    () =>
      activeSeason == null
        ? episodes
        : episodes.filter(episode => (episode.season ?? 0) === activeSeason),
    [activeSeason, episodes],
  )
  const selectedEpisode = episodes.find(episode => episode.id === episodeId) ?? null
  const hasEpisodes = episodes.length > 0
  const releasesEnabled =
    item !== null &&
    (!(activeItem?.type === 'series' && detail.isLoading && !detail.data) || detail.isError) &&
    (!hasEpisodes || episodeId !== null)

  const releases = useQuery({
    queryKey: ['catalog-releases', item?.pluginId, item?.type, item?.id, episodeId],
    queryFn: () =>
      api.catalogReleases(item!.pluginId, item!.type, item!.id, episodeId ?? undefined),
    enabled: releasesEnabled,
    staleTime: 30_000,
  })

  const selectSeason = (next: number) => {
    setSeason(next)
    const first = episodes.find(episode => (episode.season ?? 0) === next)
    if (first) setEpisodeId(first.id)
  }

  const importBook = async (release: CatalogRelease) => {
    if (!release.url) return
    setImportingRelease(release.id)
    try {
      const entry = await api.importBook(release.url)
      onClose()
      addToast('success', 'Book imported into the local library')
      navigate(`/book?library=${encodeURIComponent(entry.id)}`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not import the book')
    } finally {
      setImportingRelease(null)
    }
  }

  const previewRelease = (release: CatalogRelease) => {
    if (release.source === 'local') {
      onClose()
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

  return (
    <>
      <Modal
        open={item !== null}
        onOpenChange={open => {
          if (!open) onClose()
        }}
        title={activeItem?.title ?? 'Catalog item'}
        description={activeItem ? `${typeLabel(activeItem.type)} · ${pluginLabel}` : undefined}
        maxWidth={1120}
        className="rounded-[10px]"
        headerClassName="px-7 py-6 sm:px-8"
        titleClassName="text-[22px] leading-tight tracking-[-0.025em] sm:text-[26px]"
        bodyClassName="max-h-[min(86vh,920px)] px-7 py-7 sm:px-8 sm:py-8"
      >
        {activeItem && (
          <div className="space-y-8">
            <div className="flex flex-col gap-6 sm:flex-row sm:gap-8">
              <CatalogPoster
                item={activeItem}
                className="h-[320px] w-[214px] shrink-0 rounded-[10px] shadow-[var(--shadow-md)]"
              />
              <div className="min-w-0 flex-1 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="accent">
                    {TYPE_ICONS[activeItem.type]}
                    {typeLabel(activeItem.type)}
                  </Badge>
                  {activeItem.pluginId === 'local' && <Badge tone="success">Local</Badge>}
                  {activeItem.year && (
                    <span className="text-[13px] font-medium text-[var(--muted)]">
                      {activeItem.year}
                    </span>
                  )}
                  {activeItem.metadata.imdbRating && (
                    <span className="rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--fg)]">
                      ★ {activeItem.metadata.imdbRating}
                    </span>
                  )}
                  {activeItem.metadata.runtime && (
                    <span className="text-[13px] text-[var(--muted)]">
                      {activeItem.metadata.runtime}
                    </span>
                  )}
                </div>
                {byline(activeItem) && (
                  <p className="text-[15px] text-[var(--muted-strong)]">{byline(activeItem)}</p>
                )}
                {activeItem.description && (
                  <p className="text-[15px] leading-7 text-[var(--muted)]">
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

            {hasEpisodes && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">
                      Episodes
                    </h3>
                    <p className="mt-1 text-xs text-[var(--muted)]">
                      Pick an episode to see releases for that episode.
                    </p>
                  </div>
                  {seasons.length > 1 && (
                    <div className="flex max-w-full gap-1.5 overflow-x-auto pb-0.5">
                      {seasons.map(value => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => selectSeason(value)}
                          className={cn(
                            'shrink-0 rounded-[6px] border px-3 py-1.5 text-[11px] font-semibold transition-colors',
                            value === activeSeason
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-soft)] text-[var(--muted)] hover:text-[var(--fg)]',
                          )}
                        >
                          {value === 0 ? 'Specials' : `Season ${value}`}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
                  {seasonEpisodes.map(episode => (
                    <EpisodeCard
                      key={episode.id}
                      episode={episode}
                      selected={episode.id === episodeId}
                      onSelect={() => setEpisodeId(episode.id)}
                    />
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">
                    <span>Releases</span>
                    {releases.isFetching && <Loader2 className="size-3.5 animate-spin" />}
                  </h3>
                  {selectedEpisode && (
                    <p className="mt-1 truncate text-xs text-[var(--muted)]">
                      {episodeCode(selectedEpisode) ? `${episodeCode(selectedEpisode)} · ` : ''}
                      {selectedEpisode.title}
                    </p>
                  )}
                </div>
              </div>

              {hasEpisodes && episodeId === null ? (
                <p className="text-[13px] text-[var(--muted)]">
                  Choose an episode to load releases.
                </p>
              ) : releases.isLoading ? (
                <SkeletonRows count={2} />
              ) : releases.isError ? (
                <p className="rounded-[10px] border border-[var(--danger-soft)] bg-[var(--danger-soft)] px-4 py-3 text-[13px] text-[var(--danger)]">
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
                  {releases.data?.releases.map(release => {
                    const showFilename =
                      Boolean(release.filename) && release.filename !== release.title
                    return (
                      <div
                        key={release.id}
                        className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-4 transition-colors hover:border-[var(--border-strong)]"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-[14px] font-semibold leading-snug text-[var(--fg)]">
                            {release.title}
                          </p>
                          {showFilename && (
                            <p
                              className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--muted)]"
                              title={release.filename ?? undefined}
                            >
                              <FileVideo className="size-3.5 shrink-0 text-[var(--faint)]" />
                              <span className="truncate">{release.filename}</span>
                            </p>
                          )}
                          <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-[var(--muted)]">
                            {release.quality && (
                              <span className="rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface)] px-2 py-0.5 font-semibold text-[var(--fg)]">
                                {release.quality}
                              </span>
                            )}
                            {release.size != null && <span>{formatBytes(release.size)}</span>}
                            {release.seeders != null && (
                              <span className="font-medium text-[var(--success)]">
                                {release.seeders} seeders
                              </span>
                            )}
                            <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--faint)]">
                              {release.source}
                            </span>
                          </div>
                        </div>
                        {release.source === 'local' ? (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => previewRelease(release)}
                          >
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
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => previewRelease(release)}
                          >
                            Preview
                          </Button>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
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
    </>
  )
}
