import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Check,
  FolderOpen,
  Image as ImageIcon,
  LibraryBig,
  Link2,
  ListVideo,
  Loader2,
  Music,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Tv,
  X,
  XCircle,
} from 'lucide-react'
import { m } from 'motion/react'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'
import type { LibraryGroupView } from '@/types/library'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import {
  formatBytes,
  formatEta,
  formatPercent,
  formatRelative,
  formatSpeed,
  formatTime,
} from '@/lib/format'
import { springs } from '@/lib/motion'

import { useAppStore } from '@/store/app'

import { Badge } from '@/components/ui/Badge'
import { Button, IconButton } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { ProgressBar } from '@/components/ui/Progress'
import { SearchInput } from '@/components/ui/SearchInput'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { ToolbarSelect } from '@/components/ui/ToolbarSelect'

import { CoverArt } from '@/components/CoverArt'
import { PageHeader } from '@/components/PageHeader'

import { usePlayback } from '@/features/player/playbackContext'

type LinkFilter = 'all' | 'linked' | 'unmatched'

const ACTIVE_TRANSFER_STATES = ['starting', 'downloading', 'streaming', 'paused', 'failed'] as const

function groupKindLabel(kind: string): string {
  switch (kind) {
    case 'movie':
      return 'Movie'
    case 'series':
      return 'Series'
    case 'anime':
      return 'Anime'
    case 'music':
      return 'Music'
    case 'book':
      return 'Book'
    case 'game':
      return 'Game'
    default:
      return kind || 'Media'
  }
}

function FilmIcon({ entry }: { entry: LibraryEntry }) {
  return entry.media.playback === 'direct' ? <Play className="size-4" /> : <Tv className="size-4" />
}

function LibraryPoster({ group }: { group: LibraryGroupView }) {
  const representative =
    group.files.find(file => file.media.kind === 'video') ?? group.files[0] ?? null
  const [stage, setStage] = useState<'catalog' | 'local' | 'failed'>(() =>
    group.poster ? 'catalog' : 'local',
  )
  useEffect(() => {
    setStage(group.poster ? 'catalog' : 'local')
  }, [group.id, group.poster, group.thumbnailVersion])
  if (!representative || stage === 'failed') {
    return (
      <span className="grid h-full w-full place-items-center bg-[var(--surface-2)] text-[var(--accent)]">
        {representative?.media.kind === 'audio' ? (
          <Music className="size-8" />
        ) : representative?.media.kind === 'book' ? (
          <BookOpen className="size-8" />
        ) : representative ? (
          <FilmIcon entry={representative} />
        ) : (
          <FolderOpen className="size-8" />
        )}
      </span>
    )
  }
  const version = `${representative.modifiedMs ?? representative.size}-${group.thumbnailVersion}`
  const localSource = `/api/library/${encodeURIComponent(representative.id)}/thumbnail?v=${version}`
  const source = stage === 'catalog' && group.poster ? group.poster : localSource
  return (
    <img
      src={source}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setStage(current => (current === 'catalog' ? 'local' : 'failed'))}
      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
    />
  )
}

const PLAY_ICON = (entry: LibraryEntry) =>
  entry.media.kind === 'book' ? <BookOpen className="size-3.5" /> : <Play className="size-3.5" />

function LibraryGroupCard({
  group,
  selectedIds,
  selectMode,
  onToggleGroup,
  onPlay,
  onDelete,
  onOpenGroup,
}: {
  group: LibraryGroupView
  selectedIds: Set<string>
  selectMode: boolean
  onToggleGroup: (group: LibraryGroupView) => void
  onPlay: (entry: LibraryEntry) => void
  onDelete: (entry: LibraryEntry) => void
  onOpenGroup: (group: LibraryGroupView) => void
}) {
  const singleFile = group.files.length === 1 ? group.files[0] : null
  const allSelected = group.files.length > 0 && group.files.every(file => selectedIds.has(file.id))
  const openPrimary = () => {
    if (selectMode) {
      onToggleGroup(group)
      return
    }
    if (singleFile) {
      onPlay(singleFile)
      return
    }
    onOpenGroup(group)
  }

  return (
    <m.article
      layout
      transition={springs.smooth}
      className={cn(
        'group flex flex-col overflow-hidden rounded-[14px] border border-[var(--border-soft)] bg-[var(--surface)] shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--border-strong)]',
        allSelected && selectMode && 'ring-1 ring-[var(--accent)]',
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[var(--surface-2)]">
        <button
          type="button"
          onClick={openPrimary}
          aria-label={singleFile ? `Play ${group.title}` : `Open ${group.title}`}
          className="block h-full w-full text-left"
        >
          <LibraryPoster group={group} />
        </button>
        {selectMode && (
          <div className="absolute left-2 top-2 rounded-[6px] bg-[var(--surface)]/90 p-1 shadow">
            <SelectionCheckbox
              checked={allSelected}
              label={`Select ${singleFile ? singleFile.name : group.title}`}
              onChange={() => onToggleGroup(group)}
            />
          </div>
        )}
        <div className="pointer-events-none absolute right-2 top-2 flex flex-col items-end gap-1">
          <span className="inline-flex items-center rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--fg)] shadow-sm">
            {groupKindLabel(group.kind)}
          </span>
          {group.linked ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--success)] shadow-sm">
              <Link2 className="size-3" />
              Linked
            </span>
          ) : null}
          {group.files.length > 1 ? (
            <span className="inline-flex items-center rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--accent)] shadow-sm">
              {group.files.length} files
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-[var(--fg)]">{group.title}</h3>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              {group.year ? `${group.year} · ` : ''}
              {formatBytes(group.totalSize)}
              {group.updatedMs ? ` · ${formatRelative(group.updatedMs / 1000)}` : ''}
            </p>
          </div>
        </div>
        {group.genres.length > 0 ? (
          <p className="truncate text-[10px] font-medium uppercase tracking-[0.05em] text-[var(--faint)]">
            {group.genres.slice(0, 3).join(' · ')}
          </p>
        ) : null}
        {group.description ? (
          <p className="line-clamp-2 text-[11px] leading-relaxed text-[var(--muted)]">
            {group.description}
          </p>
        ) : singleFile && singleFile.displayTitle !== group.title ? (
          <p className="truncate text-[11px] text-[var(--muted)]">{singleFile.displayTitle}</p>
        ) : null}
        {singleFile && singleFile.resumePosition != null && singleFile.resumePosition > 5 ? (
          <p className="font-mono text-[10px] tabular text-[var(--faint)]">
            Resume · {formatTime(singleFile.resumePosition)}
          </p>
        ) : null}
        <div className="mt-auto flex items-center gap-1.5 pt-2">
          {singleFile ? (
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 flex-1"
              onClick={() => (selectMode ? onToggleGroup(group) : onPlay(singleFile))}
            >
              {PLAY_ICON(singleFile)}
              {singleFile.media.kind === 'book' ? 'Open' : 'Play'}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 flex-1"
              onClick={() => (selectMode ? onToggleGroup(group) : onOpenGroup(group))}
            >
              <ListVideo className="size-3.5" />
              {group.files.length} files
            </Button>
          )}
          {singleFile && !selectMode ? (
            <IconButton
              label={`Delete ${singleFile.name}`}
              variant="danger"
              size="sm"
              onClick={() => onDelete(singleFile)}
            >
              <Trash2 className="size-3.5" />
            </IconButton>
          ) : null}
        </div>
      </div>
    </m.article>
  )
}

function transferTone(download: DownloadSnapshot): 'accent' | 'warning' | 'danger' | 'stream' {
  if (download.state === 'failed') return 'danger'
  if (download.state === 'paused') return 'warning'
  if (download.state === 'streaming' || download.isStreaming) return 'stream'
  return 'accent'
}

function transferLabel(download: DownloadSnapshot): string {
  if (download.state === 'failed') return 'Failed'
  if (download.state === 'paused') return 'Paused'
  if (download.state === 'streaming' || download.isStreaming) return 'Streaming'
  if (download.state === 'starting') return 'Starting'
  return 'Downloading'
}

function ActiveTransfers({
  transfers,
  totalSpeed,
  busy,
  onToggle,
  onOpen,
  onRemove,
}: {
  transfers: DownloadSnapshot[]
  totalSpeed: number
  busy: string | null
  onToggle: (download: DownloadSnapshot) => void
  onOpen: (download: DownloadSnapshot) => void
  onRemove: (download: DownloadSnapshot) => void
}) {
  if (transfers.length === 0) return null
  return (
    <section id="active-transfers" className="panel overflow-hidden">
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border-soft)] px-4 py-3">
        <div className="flex items-center gap-2">
          <Loader2
            className={cn(
              'size-4 text-[var(--accent)]',
              transfers.some(download =>
                ['starting', 'downloading', 'streaming'].includes(download.state),
              ) && 'animate-spin',
            )}
          />
          <h2 className="text-sm font-semibold text-[var(--fg)]">Active transfers</h2>
          <Badge tone="accent">{transfers.length}</Badge>
        </div>
        <span className="ml-auto font-mono text-[11px] tabular text-[var(--muted)]">
          {totalSpeed > 0 ? formatSpeed(totalSpeed) : 'Idle'}
        </span>
      </header>
      <div className="divide-y divide-[var(--border-soft)]">
        {transfers.map(download => {
          const tone = transferTone(download)
          const canToggle = ['downloading', 'streaming', 'paused'].includes(download.state)
          const canOpen = Boolean(download.media.streamPath) && download.media.kind !== 'book'
          return (
            <div
              key={download.id}
              data-transfer-id={download.id}
              className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <CoverArt
                  title={download.torrentName}
                  className="h-12 w-8 shrink-0 rounded-[4px]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-xs font-medium text-[var(--fg)]">
                      {download.label}
                    </p>
                    <Badge tone={tone}>{transferLabel(download)}</Badge>
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-[var(--muted)]">
                    {download.torrentName} · {formatBytes(download.downloaded)} /{' '}
                    {formatBytes(download.totalSize)}
                    {download.state !== 'failed' && ` · ${formatSpeed(download.speed)}`}
                    {download.etaSeconds != null &&
                      download.state !== 'failed' &&
                      ` · ETA ${formatEta(download.etaSeconds)}`}
                  </p>
                  {download.error && (
                    <p className="mt-1 flex items-start gap-1.5 text-[11px] text-[var(--danger)]">
                      <XCircle className="mt-0.5 size-3 shrink-0" />
                      {download.error}
                    </p>
                  )}
                  <div className="mt-2 flex items-center gap-3">
                    <ProgressBar progress={download.progress} height={5} tone={tone} />
                    <span className="w-10 shrink-0 text-right font-mono text-[11px] font-semibold tabular text-[var(--fg)]">
                      {formatPercent(download.progress)}
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {canOpen && (
                  <Button variant="secondary" size="sm" onClick={() => onOpen(download)}>
                    <Play className="size-3.5" />
                    Open
                  </Button>
                )}
                {canToggle && (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busy === `toggle:${download.id}`}
                    onClick={() => onToggle(download)}
                  >
                    {download.state === 'paused' ? (
                      <RotateCcw className="size-3.5" />
                    ) : (
                      <Pause className="size-3.5" />
                    )}
                    {download.state === 'paused' ? 'Resume' : 'Pause'}
                  </Button>
                )}
                <IconButton
                  label={`Remove ${download.label} from transfers`}
                  variant="danger"
                  size="sm"
                  onClick={() => onRemove(download)}
                >
                  <Trash2 className="size-3.5" />
                </IconButton>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export function LibraryPage() {
  const navigate = useNavigate()
  const addToast = useAppStore(state => state.addToast)
  const downloads = useAppStore(state => state.downloads)
  const removeDownload = useAppStore(state => state.optimisticRemoveDownload)
  const { track, deactivate } = usePlayback()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [linkFilter, setLinkFilter] = useState<LinkFilter>('all')
  const [sort, setSort] = useState<'largest' | 'recent' | 'name'>('largest')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [scanning, setScanning] = useState(false)
  const [refreshingThumbnails, setRefreshingThumbnails] = useState(false)
  const [deleteTargets, setDeleteTargets] = useState<LibraryEntry[]>([])
  const [deleting, setDeleting] = useState(false)
  const [transferBusy, setTransferBusy] = useState<string | null>(null)
  const [removeTransferTarget, setRemoveTransferTarget] = useState<DownloadSnapshot | null>(null)
  const [removeTransferBusy, setRemoveTransferBusy] = useState(false)
  const [openGroup, setOpenGroup] = useState<LibraryGroupView | null>(null)
  const completedCountRef = useRef(0)
  const library = useQuery({
    queryKey: ['library-groups'],
    queryFn: api.libraryGroups,
    staleTime: 30_000,
  })

  const groups = useMemo(() => library.data?.groups ?? [], [library.data])
  const filteredGroups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = groups.filter(group => {
      if (linkFilter === 'linked' && !group.linked) return false
      if (linkFilter === 'unmatched' && group.linked) return false
      if (!needle) return true
      if (group.title.toLowerCase().includes(needle)) return true
      if (group.description?.toLowerCase().includes(needle)) return true
      if (group.genres.some(genre => genre.toLowerCase().includes(needle))) return true
      return group.files.some(
        file =>
          file.displayTitle.toLowerCase().includes(needle) ||
          file.name.toLowerCase().includes(needle) ||
          file.relativePath.toLowerCase().includes(needle),
      )
    })
    return list.sort((left, right) => {
      if (sort === 'largest') {
        return right.totalSize - left.totalSize || left.title.localeCompare(right.title)
      }
      if (sort === 'recent') {
        return (
          (right.updatedMs ?? 0) - (left.updatedMs ?? 0) || left.title.localeCompare(right.title)
        )
      }
      return left.title.localeCompare(right.title)
    })
  }, [groups, linkFilter, query, sort])

  const filteredFiles = useMemo(
    () => filteredGroups.flatMap(group => group.files.map(file => file)),
    [filteredGroups],
  )
  const allFiles = useMemo(() => groups.flatMap(group => group.files.map(file => file)), [groups])
  const selectedEntries = useMemo(
    () => allFiles.filter(entry => selectedIds.has(entry.id)),
    [allFiles, selectedIds],
  )
  const allFilteredSelected =
    filteredFiles.length > 0 && filteredFiles.every(entry => selectedIds.has(entry.id))
  const filesCount = library.data?.filesCount ?? 0
  const totalSize = library.data?.totalSize ?? 0

  const activeTransfers = useMemo(
    () =>
      downloads.filter(download =>
        (ACTIVE_TRANSFER_STATES as readonly string[]).includes(download.state),
      ),
    [downloads],
  )
  const activeFailed = activeTransfers.filter(download => download.state === 'failed').length
  const activeSpeed = activeTransfers.reduce(
    (sum, download) => sum + (download.state === 'failed' ? 0 : download.speed),
    0,
  )

  useEffect(() => {
    const completed = downloads.filter(download => download.state === 'completed').length
    const previous = completedCountRef.current
    completedCountRef.current = completed
    if (completed > previous) {
      void queryClient.invalidateQueries({ queryKey: ['library-groups'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    }
  }, [downloads, queryClient])

  const toggleGroupSelection = (group: LibraryGroupView) => {
    setSelectedIds(current => {
      const next = new Set(current)
      const allSelected = group.files.every(file => next.has(file.id))
      for (const file of group.files) {
        if (allSelected) next.delete(file.id)
        else next.add(file.id)
      }
      return next
    })
  }

  const toggleSelectAllFiltered = () => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (allFilteredSelected) {
        for (const entry of filteredFiles) next.delete(entry.id)
      } else {
        for (const entry of filteredFiles) next.add(entry.id)
      }
      return next
    })
  }

  const toggleSelectMode = () => {
    setSelectMode(current => {
      if (current) setSelectedIds(new Set())
      return !current
    })
  }

  const playEntry = (entry: LibraryEntry) => {
    navigate(
      entry.media.kind === 'book'
        ? `/book?library=${encodeURIComponent(entry.id)}`
        : `/player?library=${encodeURIComponent(entry.id)}`,
      { state: { from: '/library' } },
    )
  }

  const rescan = async () => {
    if (scanning) return
    setScanning(true)
    try {
      const data = await api.rescanLibrary()
      await queryClient.invalidateQueries({ queryKey: ['library-groups'] })
      addToast('success', `Library refreshed · ${data.length} files`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not scan the library')
    } finally {
      setScanning(false)
    }
  }

  const refreshThumbnails = async () => {
    if (refreshingThumbnails) return
    setRefreshingThumbnails(true)
    try {
      await api.refreshLibraryThumbnails()
      await queryClient.invalidateQueries({ queryKey: ['library-groups'] })
      addToast('success', 'Thumbnails refreshed')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not refresh thumbnails')
    } finally {
      setRefreshingThumbnails(false)
    }
  }

  const remove = async () => {
    if (deleteTargets.length === 0) return
    setDeleting(true)
    try {
      const targetIds = deleteTargets.map(entry => entry.id)
      const report =
        targetIds.length === 1
          ? await api.deleteLibraryFile(targetIds[0])
          : await api.deleteLibraryFiles(targetIds)
      const failed = new Set(report.failed)
      const deletedIds = targetIds.filter(id => !failed.has(id))
      queryClient.setQueryData(['library-groups'], (current: typeof library.data) => {
        if (!current) return current
        let removedSize = 0
        let removedFiles = 0
        const groups = current.groups
          .map(group => {
            const files = group.files.filter(file => {
              if (!deletedIds.includes(file.id)) return true
              removedSize += file.size
              removedFiles += 1
              return false
            })
            return {
              ...group,
              files,
              totalSize: files.reduce((sum, file) => sum + file.size, 0),
            }
          })
          .filter(group => group.files.length > 0)
        return {
          ...current,
          groups,
          filesCount: Math.max(0, current.filesCount - removedFiles),
          totalSize: Math.max(0, current.totalSize - removedSize),
        }
      })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      if (track?.source === 'library' && track.library && deletedIds.includes(track.library.id)) {
        deactivate()
      }
      setSelectedIds(current => new Set([...current].filter(id => !deletedIds.includes(id))))
      setDeleteTargets([])
      if (report.failed.length > 0) {
        addToast('warning', `Deleted ${report.deleted}; ${report.failed.length} failed`)
      } else {
        addToast(
          'success',
          targetIds.length === 1 ? 'File deleted' : `Deleted ${deletedIds.length} files`,
        )
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not delete that file')
    } finally {
      setDeleting(false)
    }
  }

  const toggleTransfer = async (download: DownloadSnapshot) => {
    const key = `toggle:${download.id}`
    if (transferBusy) return
    setTransferBusy(key)
    try {
      if (download.state === 'paused') await api.resumeDownload(download.id)
      else await api.pauseDownload(download.id)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not update transfer')
    } finally {
      setTransferBusy(null)
    }
  }

  const openTransfer = (download: DownloadSnapshot) => {
    navigate(`/player?download=${download.id}`, { state: { from: '/library' } })
  }

  const removeTransfer = async (deleteFiles: boolean) => {
    if (!removeTransferTarget || removeTransferBusy) return
    const target = removeTransferTarget
    setRemoveTransferBusy(true)
    try {
      await api.removeDownload(target.id, deleteFiles ? { deleteFiles: true } : undefined)
      removeDownload(target.id)
      setRemoveTransferTarget(null)
      addToast(
        'success',
        deleteFiles
          ? 'Removed transfer and deleted its files'
          : 'Removed transfer — files remain on disk',
      )
      if (deleteFiles) {
        void queryClient.invalidateQueries({ queryKey: ['library-groups'] })
        void queryClient.invalidateQueries({ queryKey: ['library'] })
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not remove transfer')
    } finally {
      setRemoveTransferBusy(false)
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Library"
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={refreshingThumbnails}
              onClick={() => void refreshThumbnails()}
            >
              <ImageIcon className="size-4" />
              Refresh thumbnails
            </Button>
            <Button variant="secondary" size="sm" loading={scanning} onClick={() => void rescan()}>
              <RefreshCw className={cn('size-4', scanning && 'animate-spin')} />
              Rescan
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Files
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{filesCount}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Total size
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">
            {formatBytes(totalSize)}
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Active transfers
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">
            {activeTransfers.length}
          </p>
          <p className="mt-1 font-mono text-[11px] tabular text-[var(--muted)]">
            {activeFailed > 0
              ? `${activeFailed} failed · ${formatSpeed(activeSpeed)}`
              : activeSpeed > 0
                ? formatSpeed(activeSpeed)
                : 'Idle'}
          </p>
        </div>
      </div>

      {activeTransfers.length > 0 && (
        <ActiveTransfers
          transfers={activeTransfers}
          totalSpeed={activeSpeed}
          busy={transferBusy}
          onToggle={download => void toggleTransfer(download)}
          onOpen={openTransfer}
          onRemove={setRemoveTransferTarget}
        />
      )}

      <div className="panel flex flex-wrap items-center gap-4 p-4">
        <SearchInput
          className="min-w-[240px] flex-1"
          value={query}
          onChange={setQuery}
          placeholder="Filter by title or folder…"
          ariaLabel="Filter local library"
        />
        <ToolbarSelect
          value={linkFilter}
          onChange={value => setLinkFilter(value as LinkFilter)}
          ariaLabel="Catalog link filter"
          options={[
            { value: 'all', label: 'All files' },
            { value: 'linked', label: 'Linked to catalog' },
            { value: 'unmatched', label: 'Unmatched' },
          ]}
        />
        <ToolbarSelect
          value={sort}
          onChange={value => setSort(value as typeof sort)}
          ariaLabel="Sort library"
          options={[
            { value: 'largest', label: 'Largest first' },
            { value: 'recent', label: 'Recently modified' },
            { value: 'name', label: 'Name A–Z' },
          ]}
        />
        <span className="text-xs text-[var(--muted)]">
          {filteredGroups.length} groups · {filteredFiles.length} files
        </span>
        <Button variant={selectMode ? 'primary' : 'secondary'} size="sm" onClick={toggleSelectMode}>
          {selectMode ? <X className="size-3.5" /> : <Check className="size-3.5" />}
          {selectMode ? 'Done' : 'Select'}
        </Button>
      </div>

      {selectMode && (
        <div className="panel flex flex-wrap items-center gap-3 px-4 py-3">
          <span className="text-[13px] font-medium text-[var(--fg)]">
            {selectedIds.size} selected
          </span>
          <Button variant="secondary" size="sm" onClick={toggleSelectAllFiltered}>
            {allFilteredSelected ? 'Clear shown' : 'Select all shown'}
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
            disabled={selectedEntries.length === 0}
            onClick={() => setDeleteTargets(selectedEntries)}
          >
            <Trash2 className="size-3.5" />
            Delete {selectedEntries.length > 0 ? selectedEntries.length : ''}
          </Button>
        </div>
      )}

      {library.isLoading && <SkeletonRows count={5} />}

      {library.isError && (
        <EmptyState
          icon={<LibraryBig className="size-6" />}
          title="Could not read the library"
          description={library.error instanceof Error ? library.error.message : 'Try rescanning.'}
          action={
            <Button variant="secondary" onClick={() => void rescan()}>
              Rescan
            </Button>
          }
        />
      )}

      {!library.isLoading && !library.isError && groups.length === 0 && (
        <EmptyState
          icon={<FolderOpen className="size-6" />}
          title="No local media"
          description="Completed downloads appear here."
        />
      )}

      {!library.isLoading &&
        !library.isError &&
        groups.length > 0 &&
        filteredGroups.length === 0 && (
          <EmptyState
            icon={<Search className="size-6" />}
            title="No matches"
            description="Try a different title or filter."
          />
        )}

      {!library.isLoading && !library.isError && filteredGroups.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {filteredGroups.map(group => (
            <LibraryGroupCard
              key={group.id}
              group={group}
              selectedIds={selectedIds}
              selectMode={selectMode}
              onToggleGroup={toggleGroupSelection}
              onPlay={playEntry}
              onDelete={entry => setDeleteTargets([entry])}
              onOpenGroup={setOpenGroup}
            />
          ))}
        </div>
      )}

      {scanning && (
        <p className="flex items-center gap-2 text-xs text-[var(--muted)]">
          <Loader2 className="size-3.5 animate-spin" />
          Scanning the downloads folder…
        </p>
      )}

      <Modal
        open={openGroup !== null}
        onOpenChange={open => {
          if (!open) setOpenGroup(null)
        }}
        title={openGroup?.title ?? ''}
        description={
          openGroup
            ? `${openGroup.year ? `${openGroup.year} · ` : ''}${openGroup.files.length} files · ${formatBytes(openGroup.totalSize)}`
            : undefined
        }
        maxWidth={620}
      >
        {openGroup ? (
          <div className="space-y-2">
            <div className="flex items-center gap-3 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-3">
              <span className="relative grid h-24 w-16 shrink-0 place-items-center overflow-hidden rounded-[8px] bg-[var(--surface-3)] text-[var(--accent)]">
                <LibraryPoster group={openGroup} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--fg)]">{openGroup.title}</p>
                {openGroup.description ? (
                  <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-[var(--muted)]">
                    {openGroup.description}
                  </p>
                ) : null}
                {openGroup.genres.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {openGroup.genres.map(genre => (
                      <Badge key={genre} tone="neutral">
                        {genre}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
            {openGroup.files.map(file => (
              <div
                key={file.id}
                className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[var(--border-soft)] px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-xs font-medium text-[var(--fg)]">
                      {file.displayTitle}
                    </p>
                    {file.resumePosition != null && file.resumePosition > 5 ? (
                      <span className="font-mono text-[10px] tabular text-[var(--faint)]">
                        Resume · {formatTime(file.resumePosition)}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">
                    {formatBytes(file.size)}
                    {file.modifiedMs ? ` · ${formatRelative(file.modifiedMs / 1000)}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setOpenGroup(null)
                      playEntry(file)
                    }}
                  >
                    {PLAY_ICON(file)}
                    {file.media.kind === 'book' ? 'Open' : 'Play'}
                  </Button>
                  <IconButton
                    label={`Delete ${file.name}`}
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setOpenGroup(null)
                      setDeleteTargets([file])
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={deleteTargets.length > 0}
        onOpenChange={open => {
          if (!open) setDeleteTargets([])
        }}
        title={
          deleteTargets.length === 1 ? 'Delete this file?' : `Delete ${deleteTargets.length} files?`
        }
        description="This removes the selected files from disk. It cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTargets([])}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={() => void remove()}>
              <Trash2 className="size-4" />
              {deleteTargets.length === 1 ? 'Delete file' : 'Delete files'}
            </Button>
          </>
        }
      >
        {deleteTargets.length === 1 ? (
          <p className="break-all font-mono text-xs text-[var(--fg)]">
            {deleteTargets[0]?.relativePath}
          </p>
        ) : (
          <ul className="max-h-64 space-y-1.5 overflow-y-auto font-mono text-xs text-[var(--muted)]">
            {deleteTargets.slice(0, 20).map(entry => (
              <li key={entry.id} className="truncate">
                {entry.relativePath}
              </li>
            ))}
            {deleteTargets.length > 20 && <li>+{deleteTargets.length - 20} more</li>}
          </ul>
        )}
      </Modal>

      <Modal
        open={removeTransferTarget !== null}
        onOpenChange={open => {
          if (!open && !removeTransferBusy) setRemoveTransferTarget(null)
        }}
        title="Remove transfer?"
        description="You can remove only the transfer entry or also delete the downloaded files from disk."
        footer={
          <>
            <Button
              variant="ghost"
              disabled={removeTransferBusy}
              onClick={() => setRemoveTransferTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="secondary"
              loading={removeTransferBusy}
              onClick={() => void removeTransfer(false)}
            >
              Keep files
            </Button>
            <Button
              variant="danger"
              loading={removeTransferBusy}
              onClick={() => void removeTransfer(true)}
            >
              <Trash2 className="size-4" />
              Delete files
            </Button>
          </>
        }
      >
        <p className="truncate text-sm font-medium text-[var(--fg)]">
          {removeTransferTarget?.label ?? ''}
        </p>
        {removeTransferTarget && (
          <p className="mt-1 truncate text-xs text-[var(--muted)]">
            {removeTransferTarget.torrentName} · {formatBytes(removeTransferTarget.totalSize)}
          </p>
        )}
      </Modal>
    </div>
  )
}
