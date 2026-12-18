import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import type { CatalogItem, CatalogRelease, PluginSummary } from '@/types/api'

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
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const [importingRelease, setImportingRelease] = useState<string | null>(null)

  useEffect(() => {
    setEpisodeId(null)
  }, [item?.pluginId, item?.type, item?.id])

  const detail = useQuery({
    queryKey: ['catalog-item', item?.pluginId, item?.type, item?.id],
    queryFn: () => api.catalogItem(item!.pluginId, item!.type, item!.id),
    enabled: item !== null,
    staleTime: 60_000,
  })

  const releases = useQuery({
    queryKey: ['catalog-releases', item?.pluginId, item?.type, item?.id, episodeId],
    queryFn: () =>
      api.catalogReleases(item!.pluginId, item!.type, item!.id, episodeId ?? undefined),
    enabled: item !== null,
    staleTime: 30_000,
  })

  const activeItem = detail.data ?? item
  const pluginLabel = activeItem ? pluginName(plugins, activeItem.pluginId) : ''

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
        maxWidth={880}
        footer={
          activeItem && (
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          )
        }
      >
        {activeItem && (
          <div className="space-y-6">
            <div className="flex flex-col gap-5 sm:flex-row">
              <CatalogPoster item={activeItem} className="h-[270px] w-[180px] shrink-0" />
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
    </>
  )
}
