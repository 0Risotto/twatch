import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronRight,
  Download,
  FileVideo,
  Loader2,
  Tv,
} from 'lucide-react'

import type {
  CatalogEpisode,
  CatalogItem,
  CatalogRelease,
  FileSnapshot,
  PluginSummary,
} from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { errorMessage } from '@/lib/errors'
import { canPreview, fileKind, isImage } from '@/lib/fileKinds'
import { formatBytes } from '@/lib/format'
import { queryKeys } from '@/lib/queryKeys'

import { useAppStore } from '@/store/app'

import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { ToolbarSelect } from '@/components/ui/ToolbarSelect'

import { TYPE_ICONS, typeLabel } from '@/components/media/MediaTypeMeta'

import { byline, CatalogPoster, pluginName } from './catalogUi'

const NO_EPISODES: CatalogEpisode[] = []

function episodeCode(episode: CatalogEpisode): string | null {
  if (episode.season == null || episode.episode == null) return null
  return `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`
}

function EpisodeStill({
  episode,
  className,
  showCode = true,
}: {
  episode: CatalogEpisode
  className?: string
  showCode?: boolean
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [episode.thumbnail])
  const code = showCode ? episodeCode(episode) : null
  const showImage = Boolean(episode.thumbnail) && !failed

  return (
    <div
      className={cn(
        'relative aspect-video shrink-0 overflow-hidden rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface)]',
        className,
      )}
    >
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
  )
}

function EpisodeCard({ episode, onSelect }: { episode: CatalogEpisode; onSelect: () => void }) {
  const code = episodeCode(episode)
  return (
    <button
      type="button"
      onClick={onSelect}
      className="group flex w-full items-start gap-4 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-3.5 text-left transition-[border-color,background-color] duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)]"
    >
      <EpisodeStill episode={episode} showCode={false} className="w-[188px] sm:w-[206px]" />
      <div className="flex min-w-0 flex-1 items-start justify-between gap-3 py-0.5">
        <div className="min-w-0 flex-1">
          {code && (
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              {code}
            </p>
          )}
          <p className="mt-1 line-clamp-2 text-[15px] font-semibold leading-snug text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
            {episode.title}
          </p>
          {episode.description && (
            <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--muted)]">
              {episode.description}
            </p>
          )}
        </div>
        <span className="mt-0.5 hidden shrink-0 items-center gap-1.5 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--muted)] transition-colors group-hover:border-[var(--accent)] group-hover:text-[var(--accent)] sm:inline-flex">
          Releases
          <ChevronRight className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
        </span>
        <ChevronRight className="mt-1 size-4 shrink-0 text-[var(--faint)] transition-colors group-hover:text-[var(--accent)] sm:hidden" />
      </div>
    </button>
  )
}

function RatingMeter({ value }: { value: string }) {
  const numeric = Number.parseFloat(value)
  if (!Number.isFinite(numeric)) return null
  const clamped = Math.min(10, Math.max(0, numeric))
  const fraction = clamped / 10
  const radius = 38
  const arcLength = Math.PI * radius
  const needleAngle = Math.PI - fraction * Math.PI
  const needleX = 50 + Math.cos(needleAngle) * 24
  const needleY = 48 - Math.sin(needleAngle) * 24

  return (
    <span
      role="meter"
      aria-label="IMDb rating"
      aria-valuemin={0}
      aria-valuemax={10}
      aria-valuenow={clamped}
      title={`IMDb rating ${numeric.toFixed(1)} / 10`}
      className="inline-flex flex-col items-center"
    >
      <svg viewBox="0 0 100 54" className="h-[28px] w-[56px] shrink-0" aria-hidden="true">
        <path
          d="M 12 48 A 38 38 0 0 1 88 48"
          fill="none"
          stroke="var(--surface-3)"
          strokeWidth="7"
          strokeLinecap="round"
        />
        <path
          d="M 12 48 A 38 38 0 0 1 88 48"
          fill="none"
          stroke="var(--accent)"
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={arcLength}
          strokeDashoffset={arcLength * (1 - fraction)}
        />
        <line
          x1="50"
          y1="48"
          x2={needleX}
          y2={needleY}
          stroke="var(--fg)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <circle cx="50" cy="48" r="3.5" fill="var(--fg)" />
      </svg>
      <span className="-mt-1 font-mono text-[13px] font-semibold leading-none tracking-[-0.02em] text-[var(--fg)]">
        {numeric.toFixed(1)}
      </span>
      <span className="mt-1 text-[8px] font-semibold uppercase tracking-[0.1em] text-[var(--faint)]">
        IMDb
      </span>
    </span>
  )
}

function pickReleaseFile(files: FileSnapshot[], release: CatalogRelease): FileSnapshot | null {
  if (release.fileIndex != null) {
    const byIndex = files.find(file => file.index === release.fileIndex)
    if (byIndex) return byIndex
  }
  const wanted = release.filename?.trim().toLowerCase()
  if (wanted) {
    const exact = files.find(file => file.name.toLowerCase() === wanted)
    if (exact) return exact
    const base = wanted.split(/[\\/]/).pop()
    if (base) {
      const byBase = files.find(file => {
        const name = file.name.toLowerCase()
        return name === base || name.endsWith(`/${base}`) || name.endsWith(`\\${base}`)
      })
      if (byBase) return byBase
    }
  }
  const playable = files.filter(file => canPreview(fileKind(file.name)))
  return playable.find(file => !isImage(fileKind(file.name))) ?? playable[0] ?? null
}

type ReleaseSort = 'default' | 'seeders' | 'size-desc' | 'size-asc' | 'quality' | 'name'

const BOOK_QUALITY_ORDER = ['pdf', 'epub', 'mobi', 'azw3', 'azw', 'fb2', 'cbz', 'cbr', 'djvu']

function qualityRank(quality: string | null): number {
  if (!quality) return -1
  const lower = quality.toLowerCase()
  const bookRank = BOOK_QUALITY_ORDER.indexOf(lower)
  if (bookRank >= 0) return 100 - bookRank
  const resolution = /(\d{3,4})[pi]/.exec(lower)
  if (resolution) return Number(resolution[1])
  if (/\b8k\b/.test(lower)) return 4320
  if (/\b4k\b|\buhd\b/.test(lower)) return 2160
  if (/\b2k\b/.test(lower)) return 1440
  if (/\bfhd\b/.test(lower)) return 1080
  if (/\bhd\b/.test(lower)) return 720
  if (/\bsd\b/.test(lower)) return 480
  return 0
}

function sortReleases(list: CatalogRelease[], sort: ReleaseSort): CatalogRelease[] {
  if (sort === 'default' || list.length < 2) return list
  return [...list].sort((left, right) => {
    if (sort === 'seeders') {
      const leftSeeders = left.seeders ?? -1
      const rightSeeders = right.seeders ?? -1
      return rightSeeders - leftSeeders || left.title.localeCompare(right.title)
    }
    if (sort === 'size-desc' || sort === 'size-asc') {
      if (left.size == null && right.size == null) return left.title.localeCompare(right.title)
      if (left.size == null) return 1
      if (right.size == null) return -1
      const size = sort === 'size-desc' ? right.size - left.size : left.size - right.size
      return size || left.title.localeCompare(right.title)
    }
    if (sort === 'quality') {
      return (
        qualityRank(right.quality) - qualityRank(left.quality) ||
        (right.quality ?? '').localeCompare(left.quality ?? '') ||
        left.title.localeCompare(right.title)
      )
    }
    return left.title.localeCompare(right.title)
  })
}

function ReleaseCard({
  release,
  itemType,
  busy,
  downloading,
  onAction,
  onDownload,
}: {
  release: CatalogRelease
  itemType: CatalogItem['type']
  busy: boolean
  downloading: boolean
  onAction: (release: CatalogRelease) => void
  onDownload: (release: CatalogRelease) => void
}) {
  const showFilename = Boolean(release.filename) && release.filename !== release.title
  return (
    <div
      data-release-id={release.id}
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
            <span className="font-medium text-[var(--success)]">{release.seeders} seeders</span>
          )}
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--faint)]">
            {release.source}
          </span>
        </div>
      </div>
      {release.source === 'local' ? (
        <Button size="sm" variant="primary" onClick={() => onAction(release)}>
          {itemType === 'book' ? 'Open' : 'Play'}
        </Button>
      ) : release.source === 'http' && release.url ? (
        <Button size="sm" variant="primary" loading={busy} onClick={() => onAction(release)}>
          {itemType === 'book' ? (release.quality === 'PDF' ? 'Read PDF' : 'Get book') : 'Open'}
        </Button>
      ) : release.magnet || release.url ? (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            loading={busy && !downloading}
            disabled={downloading}
            onClick={() => onAction(release)}
          >
            Watch
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={downloading}
            disabled={busy && !downloading}
            onClick={() => onDownload(release)}
          >
            <Download className="size-3.5" />
            Download
          </Button>
        </div>
      ) : null}
    </div>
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
  const queryClient = useQueryClient()
  const addToast = useAppStore(state => state.addToast)
  const setSession = useAppStore(state => state.setSession)
  const [episodeId, setEpisodeId] = useState<string | null>(null)
  const [season, setSeason] = useState<number | null>(null)
  const [startingRelease, setStartingRelease] = useState<string | null>(null)
  const [downloadingRelease, setDownloadingRelease] = useState<string | null>(null)
  const [importingRelease, setImportingRelease] = useState<string | null>(null)
  const [watchlistBusy, setWatchlistBusy] = useState(false)
  const [releaseSort, setReleaseSort] = useState<ReleaseSort>('default')

  const watchlist = useQuery({
    queryKey: queryKeys.watchlist,
    queryFn: () => api.watchlist(),
    enabled: item !== null,
    staleTime: 30_000,
  })

  const detail = useQuery({
    queryKey: queryKeys.catalogItem(item?.pluginId, item?.type, item?.id),
    queryFn: () => api.catalogItem(item!.pluginId, item!.type, item!.id),
    enabled: item !== null,
    staleTime: 5 * 60_000,
  })

  const activeItem = detail.data ?? item
  const pluginLabel = activeItem ? pluginName(plugins, activeItem.pluginId) : ''
  const episodes = detail.data?.episodes ?? item?.episodes ?? NO_EPISODES
  const hasEpisodes = episodes.length > 0
  const savedToWatchlist = activeItem
    ? (watchlist.data ?? []).some(
        entry =>
          entry.item.pluginId === activeItem.pluginId &&
          entry.item.type === activeItem.type &&
          entry.item.id === activeItem.id,
      )
    : false

  useEffect(() => {
    const first = episodes[0] ?? null
    setEpisodeId(null)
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
  const detailLoadingSeries = Boolean(
    activeItem?.type === 'series' && detail.isLoading && !detail.data,
  )
  const releasesEnabled =
    item !== null && !detailLoadingSeries && (!hasEpisodes || episodeId !== null)

  const releases = useQuery({
    queryKey: queryKeys.catalogReleases(item?.pluginId, item?.type, item?.id, episodeId),
    queryFn: () =>
      api.catalogReleases(item!.pluginId, item!.type, item!.id, episodeId ?? undefined),
    enabled: releasesEnabled,
    staleTime: 2 * 60_000,
  })
  const rawReleases = useMemo(() => releases.data?.releases ?? [], [releases.data])
  const sortedReleases = useMemo(
    () => sortReleases(rawReleases, releaseSort),
    [rawReleases, releaseSort],
  )

  const selectSeason = (next: number) => {
    setSeason(next)
    setEpisodeId(null)
  }

  const toggleWatchlist = async () => {
    if (!activeItem) return
    setWatchlistBusy(true)
    try {
      if (savedToWatchlist) {
        await api.removeFromWatchlist({
          pluginId: activeItem.pluginId,
          type: activeItem.type,
          id: activeItem.id,
        })
        addToast('success', `Removed ${activeItem.title} from watchlist`)
      } else {
        await api.addToWatchlist(activeItem)
        addToast('success', `Added ${activeItem.title} to watchlist`)
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.watchlist })
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not update your watchlist'))
    } finally {
      setWatchlistBusy(false)
    }
  }

  const importBook = async (release: CatalogRelease) => {
    if (!release.url) return
    setImportingRelease(release.id)
    try {
      const entry = await api.importBook(release.url)
      if (activeItem) {
        await api
          .recordCatalogOrigin({
            url: release.url,
            filename: entry.name,
            item: activeItem,
            episodeId: null,
          })
          .catch(() => undefined)
      }
      onClose()
      addToast('success', 'Book imported into the local library')
      navigate(`/book?library=${encodeURIComponent(entry.id)}`)
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not import the book'))
    } finally {
      setImportingRelease(null)
    }
  }

  const startRelease = async (release: CatalogRelease) => {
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
    const targetUrl = release.magnet ?? release.url
    if (!targetUrl) {
      addToast('info', 'This release does not expose a playable link yet.')
      return
    }
    setStartingRelease(release.id)
    const from = window.location.pathname + window.location.search
    try {
      const session = await api.preview(targetUrl)
      setSession(session)
      const file = pickReleaseFile(session.files, release)
      if (!file) throw new Error('No playable file found in this torrent')
      if (activeItem) {
        await api
          .recordCatalogOrigin({
            url: targetUrl,
            filename: file.name,
            item: activeItem,
            episodeId: episodeId ?? null,
          })
          .catch(() => undefined)
      }
      const download = await api.watchFile(file.index)
      onClose()
      navigate(`/player?download=${download.id}`, { state: { from } })
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not start playback'))
    } finally {
      setStartingRelease(null)
    }
  }

  const downloadRelease = async (release: CatalogRelease) => {
    const targetUrl = release.magnet ?? release.url
    if (!targetUrl) {
      addToast('info', 'This release does not expose a downloadable link yet.')
      return
    }
    setDownloadingRelease(release.id)
    try {
      const session = await api.preview(targetUrl)
      setSession(session)
      const file = pickReleaseFile(session.files, release)
      if (!file) throw new Error('No downloadable file found in this torrent')
      if (activeItem) {
        await api
          .recordCatalogOrigin({
            url: targetUrl,
            filename: file.name,
            item: activeItem,
            episodeId: episodeId ?? null,
          })
          .catch(() => undefined)
      }
      const entries = await api.downloadFiles([file.index])
      const entry = entries[0]
      if (entry) {
        const downloads = useAppStore.getState().downloads
        if (!downloads.some(item => item.id === entry.id)) {
          useAppStore.getState().setDownloads([entry, ...downloads])
        }
      }
      onClose()
      addToast('success', entry?.label ? `Started ${entry.label}` : 'Download started')
      navigate('/downloads')
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not start download'))
    } finally {
      setDownloadingRelease(null)
    }
  }

  const releaseHeader = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
        <span>Releases</span>
        {releases.isFetching && <Loader2 className="size-4 animate-spin" />}
      </h3>
      {sortedReleases.length > 1 && (
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--faint)]">
            Sort
          </span>
          <ToolbarSelect
            ariaLabel="Sort releases"
            value={releaseSort}
            onChange={value => setReleaseSort(value as ReleaseSort)}
            align="end"
            options={[
              { value: 'default', label: 'Default order' },
              { value: 'seeders', label: 'Most seeders' },
              { value: 'size-desc', label: 'Largest size' },
              { value: 'size-asc', label: 'Smallest size' },
              { value: 'quality', label: 'Highest quality' },
              { value: 'name', label: 'Name A–Z' },
            ]}
          />
        </div>
      )}
    </div>
  )

  const renderReleases = () => {
    if (detailLoadingSeries) return <SkeletonRows count={2} />
    if (releases.isLoading) return <SkeletonRows count={2} />
    if (releases.isError) {
      return (
        <p className="rounded-[10px] border border-[var(--danger-soft)] bg-[var(--danger-soft)] px-4 py-3 text-[13px] text-[var(--danger)]">
          {errorMessage(releases.error, 'Could not load releases.')}
        </p>
      )
    }
    if (sortedReleases.length === 0) {
      return (
        <p className="text-[13px] text-[var(--muted)]">
          This plugin did not return any releases for this item.
        </p>
      )
    }
    return (
      <div className={cn('grid gap-3', sortedReleases.length > 1 && 'md:grid-cols-2')}>
        {sortedReleases.map(release => (
          <ReleaseCard
            key={release.id}
            release={release}
            itemType={activeItem?.type ?? 'movie'}
            busy={
              importingRelease === release.id ||
              startingRelease === release.id ||
              downloadingRelease === release.id
            }
            downloading={downloadingRelease === release.id}
            onAction={startRelease}
            onDownload={downloadRelease}
          />
        ))}
      </div>
    )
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
        bodyClassName="max-h-[min(88vh,940px)] px-6 py-6 sm:px-7 sm:py-7"
        headless
      >
        {activeItem && (
          <div className="space-y-7">
            <div className="flex items-center justify-end pr-10">
              <Button
                variant={savedToWatchlist ? 'primary' : 'secondary'}
                size="sm"
                loading={watchlistBusy}
                aria-pressed={savedToWatchlist}
                onClick={() => void toggleWatchlist()}
              >
                {!watchlistBusy &&
                  (savedToWatchlist ? (
                    <BookmarkCheck className="size-3.5" />
                  ) : (
                    <Bookmark className="size-3.5" />
                  ))}
                {savedToWatchlist ? 'In watchlist' : 'Add to watchlist'}
              </Button>
            </div>
            {selectedEpisode ? (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 pr-12">
                  <button
                    type="button"
                    onClick={() => setEpisodeId(null)}
                    className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
                  >
                    <ArrowLeft className="size-3.5" />
                    All episodes
                  </button>
                  <span className="text-xs text-[var(--muted)]">
                    {activeSeason === 0 ? 'Specials' : `Season ${activeSeason}`}
                  </span>
                </div>

                <div className="flex flex-col gap-5 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-5 sm:flex-row sm:gap-6">
                  <EpisodeStill
                    episode={selectedEpisode}
                    className="w-full sm:w-[340px]"
                    showCode={false}
                  />
                  <div className="min-w-0 flex-1 space-y-3">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
                        {episodeCode(selectedEpisode) ?? 'Episode'}
                      </p>
                      <h3 className="mt-1 text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[var(--fg)]">
                        {selectedEpisode.title}
                      </h3>
                    </div>
                    {selectedEpisode.description && (
                      <p className="text-[14px] leading-6 text-[var(--muted)]">
                        {selectedEpisode.description}
                      </p>
                    )}
                  </div>
                </div>

                <section className="space-y-4">
                  {releaseHeader}
                  {renderReleases()}
                </section>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-5 pr-10 sm:flex-row sm:gap-6">
                  <CatalogPoster
                    item={activeItem}
                    className={cn(
                      'shrink-0 rounded-[10px] shadow-[var(--shadow-md)]',
                      hasEpisodes || detailLoadingSeries
                        ? 'h-[216px] w-[144px]'
                        : 'h-[306px] w-[204px]',
                    )}
                  />
                  <div className="min-w-0 flex-1 space-y-3">
                    <h2
                      className={cn(
                        'font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]',
                        hasEpisodes || detailLoadingSeries ? 'text-[24px]' : 'text-[28px]',
                      )}
                    >
                      {activeItem.title}
                    </h2>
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
                        <RatingMeter value={activeItem.metadata.imdbRating} />
                      )}
                      {activeItem.metadata.runtime && (
                        <span className="text-[13px] text-[var(--muted)]">
                          {activeItem.metadata.runtime}
                        </span>
                      )}
                    </div>
                    {byline(activeItem) && (
                      <p className="text-[14px] text-[var(--muted-strong)]">{byline(activeItem)}</p>
                    )}
                    {activeItem.description && (
                      <p
                        className={cn(
                          'leading-relaxed text-[var(--muted)]',
                          hasEpisodes || detailLoadingSeries
                            ? 'line-clamp-2 text-[13px]'
                            : 'text-[15px] leading-7',
                        )}
                      >
                        {activeItem.description}
                      </p>
                    )}
                    {activeItem.genres.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {activeItem.genres.map(genre => (
                          <Badge key={genre}>{genre}</Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {hasEpisodes ? (
                  <section className="space-y-4">
                    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-soft)] pb-4">
                      <div>
                        <h3 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
                          Episodes
                        </h3>
                        <p className="mt-1 text-[13px] text-[var(--muted)]">
                          {activeSeason === 0 ? 'Specials' : `Season ${activeSeason}`} ·{' '}
                          {seasonEpisodes.length} episode
                          {seasonEpisodes.length === 1 ? '' : 's'} · Select an episode to see its
                          releases.
                        </p>
                      </div>
                      {seasons.length > 1 && (
                        <div
                          className="flex max-w-full gap-1.5 overflow-x-auto pb-0.5"
                          aria-label="Seasons"
                        >
                          {seasons.map(value => (
                            <button
                              key={value}
                              type="button"
                              onClick={() => selectSeason(value)}
                              className={cn(
                                'shrink-0 rounded-[6px] border px-3.5 py-2 text-xs font-semibold transition-colors',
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
                    <div className="max-h-[560px] overflow-y-auto pr-1">
                      <div className="space-y-3">
                        {seasonEpisodes.map(episode => (
                          <EpisodeCard
                            key={episode.id}
                            episode={episode}
                            onSelect={() => setEpisodeId(episode.id)}
                          />
                        ))}
                      </div>
                    </div>
                  </section>
                ) : (
                  <section className="space-y-4">
                    {releaseHeader}
                    {renderReleases()}
                  </section>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  )
}
