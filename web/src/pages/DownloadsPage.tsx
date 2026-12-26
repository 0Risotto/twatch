import { type ReactNode, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowDownToLine,
  Captions,
  Check,
  Copy,
  Eye,
  FolderOpen,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { m } from 'motion/react'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { errorMessage } from '@/lib/errors'
import { fileKind, previewLabel } from '@/lib/fileKinds'
import { formatBytes, formatEta, formatPercent, formatSpeed, pluralize } from '@/lib/format'
import { springs } from '@/lib/motion'
import { queryKeys } from '@/lib/queryKeys'

import { useAppStore } from '@/store/app'

import { Badge } from '@/components/ui/Badge'
import { Button, IconButton } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { FileTypeIcon } from '@/components/ui/FileIcon'
import { Modal } from '@/components/ui/Modal'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { ToolbarSelect } from '@/components/ui/ToolbarSelect'

import { PageHeader } from '@/components/layout/PageHeader'
import { CoverArt } from '@/components/media/CoverArt'

import { LibraryPoster } from '@/features/library/LibraryPoster'
import {
  downloadHeading,
  findDownloadLibraryMatch,
  type PlayerHeading,
  type PlayerLibraryMatch,
} from '@/features/player/playerTitle'

type Tab = 'active' | 'seeding' | 'completed' | 'failed'

const toneForState = (state: DownloadSnapshot['state']) => {
  switch (state) {
    case 'completed':
      return 'success' as const
    case 'failed':
      return 'danger' as const
    case 'paused':
      return 'warning' as const
    case 'streaming':
      return 'stream' as const
    default:
      return 'accent' as const
  }
}

function Metric({
  label,
  value,
  detail,
  valueClassName,
}: {
  label: string
  value: ReactNode
  detail?: ReactNode
  valueClassName?: string
}) {
  return (
    <div className="min-w-0">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--faint)]">
        {label}
      </p>
      <div
        className={cn(
          'mt-1.5 truncate text-[17px] font-semibold leading-none tracking-[-0.02em] tabular text-[var(--fg)]',
          valueClassName,
        )}
      >
        {value}
      </div>
      {detail && <p className="mt-1.5 truncate text-[11px] text-[var(--muted)]">{detail}</p>}
    </div>
  )
}

interface DownloadPresentation {
  match: PlayerLibraryMatch | null
  heading: PlayerHeading
  poster: string | null
}

function DownloadCard({
  download,
  presentation,
  selectMode,
  selected,
  onToggleSelect,
  onRequestRemove,
}: {
  download: DownloadSnapshot
  presentation: DownloadPresentation
  selectMode: boolean
  selected: boolean
  onToggleSelect: () => void
  onRequestRemove: () => void
}) {
  const addToast = useAppStore(state => state.addToast)
  const seedAfterCompletion = useAppStore(state => state.config?.seedAfterCompletion ?? true)
  const showUploadMetrics =
    seedAfterCompletion || download.seeding || download.uploadSpeed > 0 || download.uploaded > 0
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const kind = fileKind(download.fileNames[0] ?? download.label)
  const previewable =
    download.media.kind === 'video' ||
    download.media.kind === 'audio' ||
    download.media.kind === 'image'
  const streamUrl = download.media.streamPath
  const PreviewIcon = download.media.kind === 'image' ? Eye : Play
  const { heading, match, poster } = presentation
  const displayName = heading.subtitle ? `${heading.title} · ${heading.subtitle}` : heading.title

  const call = async (name: string, action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(name)
    try {
      await action()
    } catch (error) {
      addToast('error', errorMessage(error, 'Action failed'))
    } finally {
      setBusy(null)
    }
  }

  const resume = () =>
    api.resumeDownload(download.id, download.isStreaming ? { background: true } : undefined)

  const pause = () =>
    void call(download.state === 'paused' ? 'resume' : 'pause', () =>
      download.state === 'paused' ? resume() : api.pauseDownload(download.id),
    )

  const openLibraryEntry = (entry: Pick<LibraryEntry, 'id' | 'media'>) =>
    navigate(
      entry.media.kind === 'book'
        ? `/book?library=${encodeURIComponent(entry.id)}`
        : `/player?library=${encodeURIComponent(entry.id)}`,
      { state: { from: '/downloads', libraryEntry: entry } },
    )

  const openLibrary = () => {
    if (match) {
      openLibraryEntry(match.file)
      return
    }
    void call('library', async () => {
      const entries = await api.library()
      const names = new Set(download.fileNames.map(name => name.split(/[\\/]/).pop() ?? name))
      const matches = (item: { name: string; relativePath: string; size: number }) =>
        names.has(item.name) || item.relativePath.endsWith(download.label)
      const entry =
        entries.find(item => matches(item) && item.size === download.totalSize) ??
        entries.find(matches)
      if (!entry) {
        addToast('warning', 'No matching file in the local library yet')
        return
      }
      openLibraryEntry(entry)
    })
  }

  const copyStream = async () => {
    if (!streamUrl) return
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${streamUrl}`)
      addToast('success', 'Stream URL copied')
    } catch {
      addToast('warning', 'Clipboard is unavailable')
    }
  }

  const eta = download.seeding
    ? 'Seeding'
    : download.state === 'completed'
      ? 'Done'
      : download.state === 'paused'
        ? 'Paused'
        : download.state === 'failed'
          ? 'Interrupted'
          : download.state === 'starting'
            ? 'Resuming'
            : formatEta(download.etaSeconds)

  return (
    <m.article
      layout
      transition={springs.smooth}
      className={cn('panel overflow-hidden', selected && 'ring-1 ring-[var(--accent)]')}
      data-download-id={download.id}
    >
      <div className="flex flex-col gap-5 p-5 sm:flex-row">
        <div className="flex shrink-0 items-start gap-3">
          {selectMode && (
            <SelectionCheckbox
              className="mt-1"
              checked={selected}
              label={`Select ${displayName}`}
              onChange={onToggleSelect}
            />
          )}
          <div className="relative h-[156px] w-[104px] shrink-0 self-start overflow-hidden rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] sm:h-[192px] sm:w-32">
            {match ? (
              <LibraryPoster group={match.group} files={[match.file]} />
            ) : poster ? (
              <img
                src={poster}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <CoverArt title={heading.title} className="h-full w-full border-0" />
            )}
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold text-[var(--fg)]">
                <FileTypeIcon
                  name={download.fileNames[0] ?? download.label}
                  className="size-4 shrink-0 text-[var(--muted)]"
                />
                <span className="truncate">{heading.title}</span>
              </h3>
              {heading.subtitle && (
                <p className="mt-1 truncate text-xs text-[var(--muted)]">{heading.subtitle}</p>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
              <Badge tone={download.seeding ? 'accent' : download.complete ? 'success' : 'neutral'}>
                {download.origin === 'local'
                  ? 'Local file'
                  : download.seeding
                    ? 'Seeding torrent'
                    : download.complete
                      ? 'Torrent complete'
                      : 'Torrent'}
              </Badge>
              {download.state === 'paused' && <Badge tone="warning">Paused</Badge>}
              {download.state === 'failed' && <Badge tone="danger">Interrupted</Badge>}
              {download.state === 'starting' && <Badge tone="neutral">Resuming</Badge>}
              {(download.subtitles?.length ?? 0) > 0 && (
                <Badge tone="neutral" className="shrink-0">
                  <Captions className="size-3" />
                  {download.subtitles?.length ?? 0} CC
                </Badge>
              )}
            </div>
          </div>

          <div className="mt-4 flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <ProgressBar
                progress={download.progress}
                height={8}
                tone={toneForState(download.state)}
              />
            </div>
            <span className="w-12 shrink-0 text-right font-mono text-sm font-semibold tabular text-[var(--fg)]">
              {formatPercent(download.progress)}
            </span>
          </div>

          <div
            className={cn(
              'mt-4 grid grid-cols-2 gap-4 border-t border-[var(--border-soft)] pt-4',
              showUploadMetrics ? 'sm:grid-cols-4' : 'sm:grid-cols-3',
            )}
          >
            <Metric
              label="Speed"
              value={formatSpeed(download.speed)}
              detail={pluralize(download.peers, 'peer')}
              valueClassName={download.speed > 0 ? 'text-[var(--success)]' : undefined}
            />
            {showUploadMetrics && (
              <Metric
                label="Upload"
                value={formatSpeed(download.uploadSpeed)}
                detail={`ratio ${download.ratio.toFixed(2)} · ${formatBytes(download.uploaded)} up`}
                valueClassName={download.uploadSpeed > 0 ? 'text-[var(--accent)]' : undefined}
              />
            )}
            <Metric label="ETA" value={eta} />
            <Metric
              label="Size"
              value={formatBytes(download.totalSize)}
              detail={`${formatBytes(download.downloaded)} downloaded`}
            />
          </div>

          {download.error && (
            <p className="mt-4 flex items-start gap-2 rounded-[10px] bg-[var(--danger-soft)] px-3 py-2.5 text-xs text-[var(--danger)]">
              <XCircle className="mt-0.5 size-3.5 shrink-0" />
              {download.error}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-soft)] px-5 py-3.5">
        {streamUrl && (
          <>
            {previewable ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  navigate(`/player?download=${download.id}`, { state: { from: '/downloads' } })
                }
              >
                <PreviewIcon className="size-3.5" />
                {previewLabel(kind)}
              </Button>
            ) : (
              <a
                href={streamUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-secondary h-9 px-3.5 text-xs"
              >
                <Eye className="size-3.5" />
                Open file
              </a>
            )}
            <IconButton label="Copy stream URL" size="sm" onClick={() => void copyStream()}>
              <Copy className="size-3.5" />
            </IconButton>
          </>
        )}
        {(download.state === 'completed' || download.state === 'failed' || !streamUrl) && (
          <Button variant="secondary" size="sm" loading={busy === 'library'} onClick={openLibrary}>
            <FolderOpen className="size-3.5" />
            Open local file
          </Button>
        )}
        {(download.state === 'downloading' ||
          download.state === 'streaming' ||
          download.state === 'paused') && (
          <Button
            variant="ghost"
            size="sm"
            loading={busy === 'pause' || busy === 'resume'}
            onClick={pause}
          >
            {download.state === 'paused' ? (
              <RotateCcw className="size-3.5" />
            ) : (
              <Pause className="size-3.5" />
            )}
            {download.state === 'paused' ? 'Resume' : 'Pause'}
          </Button>
        )}
        {download.state === 'failed' && (
          <Button
            variant="ghost"
            size="sm"
            loading={busy === 'resume'}
            onClick={() => void call('resume', resume)}
          >
            <RotateCcw className="size-3.5" />
            Retry
          </Button>
        )}
        {(download.seeding || (download.state === 'completed' && !download.isStreaming)) && (
          <Button
            variant="ghost"
            size="sm"
            loading={busy === 'seeding'}
            onClick={() =>
              void call('seeding', () => api.setDownloadSeeding(download.id, !download.seeding))
            }
          >
            <ArrowDownToLine className="size-3.5 rotate-180" />
            {download.seeding ? 'Stop seeding' : 'Seed'}
          </Button>
        )}
        <IconButton
          label="Remove from activity"
          size="sm"
          onClick={onRequestRemove}
          className="ml-auto"
        >
          <Trash2 className="size-3.5" />
        </IconButton>
      </div>
    </m.article>
  )
}

type SortMode = 'default' | 'largest' | 'fastest' | 'name'

export function DownloadsPage() {
  const queryClient = useQueryClient()
  const downloads = useAppStore(state => state.downloads)
  const seedAfterCompletion = useAppStore(state => state.config?.seedAfterCompletion ?? true)
  const libraryGroups = useQuery({
    queryKey: queryKeys.libraryGroups,
    queryFn: api.libraryGroups,
    staleTime: 10_000,
    retry: false,
  })
  const groups = libraryGroups.data?.groups
  const presentationFor = (download: DownloadSnapshot): DownloadPresentation => {
    const match = findDownloadLibraryMatch(download, groups)
    return {
      match,
      heading: downloadHeading(download, match),
      poster: download.poster ?? match?.group.poster ?? null,
    }
  }
  const removeDownload = useAppStore(state => state.optimisticRemoveDownload)
  const addToast = useAppStore(state => state.addToast)
  const [tab, setTab] = useState<Tab>('active')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortMode>('default')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<DownloadSnapshot | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)

  const active = useMemo(
    () =>
      downloads.filter(
        download =>
          !download.seeding &&
          !download.complete &&
          download.state !== 'completed' &&
          ['starting', 'downloading', 'streaming', 'paused'].includes(download.state),
      ),
    [downloads],
  )
  const seeding = useMemo(() => downloads.filter(download => download.seeding), [downloads])
  const completed = useMemo(
    () =>
      downloads.filter(
        download => (download.complete || download.state === 'completed') && !download.seeding,
      ),
    [downloads],
  )
  const failed = useMemo(
    () => downloads.filter(download => download.state === 'failed'),
    [downloads],
  )
  const localCompleted = completed.filter(download => download.origin === 'local').length
  const torrentCompleted = completed.length - localCompleted
  const totalSpeed = active.reduce((sum, download) => sum + download.speed, 0)
  const totalUpload = downloads.reduce((sum, download) => sum + download.uploadSpeed, 0)
  const totalSize = downloads.reduce((sum, download) => sum + download.totalSize, 0)
  const tabItems = useMemo(
    () =>
      tab === 'active'
        ? active
        : tab === 'seeding'
          ? seeding
          : tab === 'completed'
            ? completed
            : failed,
    [active, completed, failed, seeding, tab],
  )
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const base = needle
      ? tabItems.filter(download => {
          const heading = downloadHeading(download, findDownloadLibraryMatch(download, groups))
          return [
            heading.title,
            heading.subtitle ?? '',
            download.label,
            download.torrentName,
            ...download.fileNames,
          ]
            .join(' ')
            .toLowerCase()
            .includes(needle)
        })
      : tabItems
    if (sort === 'default') return base
    return [...base].sort((left, right) => {
      if (sort === 'largest') {
        return right.totalSize - left.totalSize || left.label.localeCompare(right.label)
      }
      if (sort === 'fastest') {
        return right.speed - left.speed || left.label.localeCompare(right.label)
      }
      return left.label.localeCompare(right.label)
    })
  }, [groups, query, sort, tabItems])
  const grouped = useMemo(() => {
    const groups: Array<{ key: string; items: DownloadSnapshot[] }> = []
    const byKey = new Map<string, (typeof groups)[number]>()
    for (const item of visible) {
      const key = item.url || item.torrentName
      let group = byKey.get(key)
      if (!group) {
        group = { key, items: [] }
        byKey.set(key, group)
        groups.push(group)
      }
      group.items.push(item)
    }
    return groups
  }, [visible])

  const pausedItems = active.filter(download => download.state === 'paused')

  const resumeAllPaused = async () => {
    if (pausedItems.length === 0 || bulkBusy) return
    setBulkBusy(true)
    try {
      const results = await Promise.allSettled(
        pausedItems.map(item =>
          api.resumeDownload(item.id, item.isStreaming ? { background: true } : undefined),
        ),
      )
      const resumed = results.filter(result => result.status === 'fulfilled').length
      const failed = results.length - resumed
      if (resumed > 0) {
        addToast('success', `Resumed ${resumed} ${resumed === 1 ? 'download' : 'downloads'}`)
      }
      if (failed > 0) addToast('warning', `${failed} could not be resumed`)
    } finally {
      setBulkBusy(false)
    }
  }

  const refreshAfterRemoval = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.libraryGroups })
    void queryClient.invalidateQueries({ queryKey: queryKeys.library })
    void queryClient.invalidateQueries({ queryKey: queryKeys.history })
    void queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching })
    void queryClient.invalidateQueries({ queryKey: queryKeys.catalogSearchRoot })
    void queryClient.invalidateQueries({ queryKey: queryKeys.catalogItemRoot })
    void queryClient.invalidateQueries({ queryKey: queryKeys.catalogReleasesRoot })
  }

  const confirmRemove = async (deleteFiles: boolean) => {
    if (!removeTarget || removeBusy) return
    const target = removeTarget
    setRemoveBusy(true)
    try {
      const report = await api.deleteDownloads(
        [target.id],
        deleteFiles ? { deleteFiles: true } : undefined,
      )
      if (report.failed.includes(String(target.id))) {
        throw new Error('Could not remove download')
      }
      removeDownload(target.id)
      refreshAfterRemoval()
      setRemoveTarget(null)
      addToast(
        'success',
        deleteFiles
          ? 'Removed download and deleted its files'
          : 'Removed from activity — files remain on disk',
      )
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not remove download'))
    } finally {
      setRemoveBusy(false)
    }
  }

  const toggleSelectMode = () => {
    setSelectMode(current => {
      if (current) setSelectedIds(new Set())
      return !current
    })
  }

  const toggleSelected = (id: number) => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allVisibleSelected = visible.length > 0 && visible.every(item => selectedIds.has(item.id))

  const toggleSelectAllVisible = () => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (allVisibleSelected) {
        for (const item of visible) next.delete(item.id)
      } else {
        for (const item of visible) next.add(item.id)
      }
      return next
    })
  }

  const stopAllSeeding = async () => {
    if (seeding.length === 0 || bulkBusy) return
    setBulkBusy(true)
    try {
      const results = await Promise.allSettled(
        seeding.map(item => api.setDownloadSeeding(item.id, false)),
      )
      const stopped = results.filter(result => result.status === 'fulfilled').length
      const failures = results.length - stopped
      if (stopped > 0) {
        addToast('success', `Stopped seeding ${stopped} ${stopped === 1 ? 'file' : 'files'}`)
      }
      if (failures > 0) addToast('warning', `${failures} could not be stopped`)
    } finally {
      setBulkBusy(false)
    }
  }

  const removeIds = async (ids: number[]) => {
    if (ids.length === 0 || bulkBusy) return
    setBulkBusy(true)
    try {
      const report = await api.deleteDownloads(ids)
      const failed = new Set(report.failed)
      const removedIds = ids.filter(id => !failed.has(String(id)))
      for (const id of removedIds) removeDownload(id)
      const removed = removedIds.length
      if (removedIds.length > 0) {
        refreshAfterRemoval()
        setSelectedIds(current => {
          const next = new Set(current)
          for (const id of removedIds) next.delete(id)
          return next
        })
      }
      if (removed > 0) {
        addToast(
          'success',
          `Removed ${removed} from activity${removed === 1 ? '' : 's'} — files remain on disk`,
        )
      }
      if (report.failed.length > 0) {
        addToast('warning', `${report.failed.length} could not be removed`)
      }
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not remove downloads'))
    } finally {
      setBulkBusy(false)
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Downloads"
        actions={
          <Link to="/search" className="btn btn-primary h-9 rounded-[10px] px-3.5 text-xs">
            <Search className="size-4" />
            Search
          </Link>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Down / Up
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--success)]">
            {formatSpeed(totalSpeed)}
          </p>
          <p className="mt-1 font-mono text-[11px] tabular text-[var(--muted)]">
            {seedAfterCompletion ? `↑ ${formatSpeed(totalUpload)}` : 'Uploads disabled'}
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Active
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">{active.length}</p>
          {failed.length > 0 && (
            <p className="mt-1 text-[11px] text-[var(--danger)]">{failed.length} failed</p>
          )}
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Seeding
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">
            {seeding.length}
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Completed
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{completed.length}</p>
          <p className="mt-1 text-[11px] text-[var(--muted)]">
            {localCompleted} local · {torrentCompleted} torrent
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Total size
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">
            {formatBytes(totalSize)}
          </p>
        </div>
      </div>

      <div className="panel flex flex-wrap items-center gap-4 p-4">
        <SegmentedControl
          className="max-w-full overflow-x-auto"
          options={[
            { value: 'active', label: `Active ${active.length}` },
            { value: 'seeding', label: `Seeding ${seeding.length}` },
            { value: 'completed', label: `Completed ${completed.length}` },
            { value: 'failed', label: `Failed ${failed.length}` },
          ]}
          value={tab}
          onChange={value => {
            setTab(value as Tab)
            setSelectedIds(new Set())
          }}
        />
        <SearchInput
          className="min-w-[220px] flex-1"
          value={query}
          onChange={setQuery}
          placeholder="Filter downloads…"
          ariaLabel="Filter downloads"
        />
        <span className="text-xs text-[var(--muted)]">
          {visible.length} shown
          {tab === 'active' && ` · ${active.length ? formatSpeed(totalSpeed) : 'Idle'}`}
        </span>
        <ToolbarSelect
          value={sort}
          onChange={value => setSort(value as SortMode)}
          ariaLabel="Sort downloads"
          options={[
            { value: 'default', label: 'Default order' },
            { value: 'largest', label: 'Largest first' },
            { value: 'fastest', label: 'Fastest first' },
            { value: 'name', label: 'Name A–Z' },
          ]}
        />
        <Button variant={selectMode ? 'primary' : 'secondary'} size="sm" onClick={toggleSelectMode}>
          {selectMode ? <X className="size-3.5" /> : <Check className="size-3.5" />}
          {selectMode ? 'Done' : 'Select'}
        </Button>
        {tab === 'active' && pausedItems.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            loading={bulkBusy}
            onClick={() => void resumeAllPaused()}
          >
            <RotateCcw className="size-3.5" />
            Resume all ({pausedItems.length})
          </Button>
        )}
        {tab === 'seeding' && seeding.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            loading={bulkBusy}
            onClick={() => void stopAllSeeding()}
          >
            Stop all
          </Button>
        )}
        {(tab === 'completed' || tab === 'failed') && tabItems.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            loading={bulkBusy}
            onClick={() => void removeIds(tabItems.map(item => item.id))}
          >
            Clear {tab}
          </Button>
        )}
      </div>

      {selectMode && (
        <div className="panel flex flex-wrap items-center gap-3 px-4 py-3">
          <span className="text-[13px] font-medium text-[var(--fg)]">
            {selectedIds.size} selected
          </span>
          <Button variant="secondary" size="sm" onClick={toggleSelectAllVisible}>
            {allVisibleSelected ? 'Clear shown' : 'Select all shown'}
          </Button>
          {selectedIds.size > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
              Clear
            </Button>
          )}
          <Button
            variant="danger"
            size="sm"
            className="ml-auto"
            loading={bulkBusy}
            disabled={selectedIds.size === 0}
            onClick={() => void removeIds([...selectedIds])}
          >
            <Trash2 className="size-3.5" />
            Remove {selectedIds.size > 0 ? selectedIds.size : ''}
          </Button>
        </div>
      )}

      {visible.length === 0 ? (
        tabItems.length > 0 && query.trim() ? (
          <EmptyState
            icon={<Search className="size-6" />}
            title="No matching downloads"
            description="Try a different search or clear the filter."
            action={
              <Button variant="secondary" size="sm" onClick={() => setQuery('')}>
                Clear filter
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<ArrowDownToLine className="size-6" />}
            title={
              tab === 'active'
                ? 'No active downloads'
                : tab === 'seeding'
                  ? 'Not seeding anything'
                  : tab === 'completed'
                    ? 'No completed downloads'
                    : 'No failed downloads'
            }
            description={
              tab === 'active'
                ? 'Downloading and streaming files appear here.'
                : tab === 'seeding'
                  ? 'Completed torrents stay here while seeding is enabled.'
                  : tab === 'completed'
                    ? 'Completed downloads appear here.'
                    : 'Failed downloads appear here.'
            }
            action={
              <Link to="/search" className="btn btn-secondary h-9 rounded-[10px] px-3.5 text-xs">
                <Search className="size-4" />
                Search
              </Link>
            }
          />
        )
      ) : (
        <m.div layout className={cn('grid gap-4', tab === 'active' && 'xl:grid-cols-2')}>
          {grouped.map(group => {
            const first = group.items[0]
            const groupPresentation = presentationFor(first)
            return group.items.length > 1 ? (
              <m.section
                layout
                key={group.key}
                className="col-span-full space-y-3"
                aria-label={`Torrent group ${groupPresentation.heading.title}`}
              >
                <header className="flex flex-wrap items-center gap-2 px-1">
                  <FolderOpen className="size-4 shrink-0 text-[var(--muted)]" />
                  <h2 className="min-w-0 truncate text-sm font-semibold text-[var(--fg)]">
                    {groupPresentation.heading.title}
                  </h2>
                  <Badge tone="neutral">{group.items.length} files</Badge>
                  <span className="ml-auto font-mono text-[11px] tabular text-[var(--muted)]">
                    {formatBytes(group.items.reduce((sum, item) => sum + item.totalSize, 0))}
                  </span>
                </header>
                <div className="grid gap-4 xl:grid-cols-2">
                  {group.items.map(download => (
                    <DownloadCard
                      key={download.id}
                      download={download}
                      presentation={presentationFor(download)}
                      selectMode={selectMode}
                      selected={selectedIds.has(download.id)}
                      onToggleSelect={() => toggleSelected(download.id)}
                      onRequestRemove={() => setRemoveTarget(download)}
                    />
                  ))}
                </div>
              </m.section>
            ) : (
              <DownloadCard
                key={first.id}
                download={first}
                presentation={groupPresentation}
                selectMode={selectMode}
                selected={selectedIds.has(first.id)}
                onToggleSelect={() => toggleSelected(first.id)}
                onRequestRemove={() => setRemoveTarget(first)}
              />
            )
          })}
        </m.div>
      )}

      <Modal
        open={removeTarget !== null}
        onOpenChange={open => {
          if (!open && !removeBusy) setRemoveTarget(null)
        }}
        title="Remove download?"
        description="You can remove just the activity entry or also delete the downloaded files from disk."
        footer={
          <>
            <Button variant="ghost" disabled={removeBusy} onClick={() => setRemoveTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              loading={removeBusy}
              onClick={() => void confirmRemove(false)}
            >
              Keep files
            </Button>
            <Button variant="danger" loading={removeBusy} onClick={() => void confirmRemove(true)}>
              <Trash2 className="size-4" />
              Delete files
            </Button>
          </>
        }
      >
        <p className="truncate text-sm font-medium text-[var(--fg)]">
          {removeTarget ? presentationFor(removeTarget).heading.title : ''}
        </p>
        {removeTarget && (
          <p className="mt-1 truncate text-xs text-[var(--muted)]">
            {removeTarget.torrentName} · {formatBytes(removeTarget.totalSize)}
          </p>
        )}
      </Modal>
    </div>
  )
}
