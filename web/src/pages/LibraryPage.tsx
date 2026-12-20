import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Check,
  Clock3,
  FolderOpen,
  Image as ImageIcon,
  LibraryBig,
  Link2,
  ListVideo,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { m } from 'motion/react'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'
import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes, formatRelative, formatTime } from '@/lib/format'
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
type SourceFilter = 'all' | 'local' | 'watching' | 'history' | 'watched'
type LibrarySort = 'recent' | 'largest' | 'name'

const LIBRARY_KIND_ORDER = ['movie', 'series', 'anime', 'book', 'music', 'game'] as const

function libraryKindRowLabel(kind: string): string {
  switch (kind) {
    case 'movie':
      return 'Movies'
    case 'series':
      return 'TV Shows'
    case 'anime':
      return 'Anime'
    case 'book':
      return 'Books'
    case 'music':
      return 'Music'
    case 'game':
      return 'Games'
    default:
      return kind ? groupKindLabel(kind) : 'Other'
  }
}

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

function streamStatusLabel(status: string, progress: number): string {
  const pct = Math.round(Math.max(0, Math.min(1, progress)) * 100)
  switch (status) {
    case 'starting':
      return 'Preparing'
    case 'streaming':
      return pct > 0 ? `Streaming ${pct}%` : 'Streaming'
    case 'paused':
      return pct > 0 ? `Paused ${pct}%` : 'Paused'
    case 'downloading':
      return pct > 0 ? `Downloading ${pct}%` : 'Downloading'
    case 'failed':
      return 'Failed'
    case 'ready':
      return 'Downloaded'
    default:
      return status
  }
}

function withLiveDownload(
  file: LibraryFileView,
  downloadsById: Map<number, DownloadSnapshot>,
): LibraryFileView {
  const live = file.downloadId != null ? downloadsById.get(file.downloadId) : undefined
  if (!live) return file
  const complete = live.complete || live.state === 'completed'
  return {
    ...file,
    status: complete ? 'ready' : live.state,
    progress: complete ? 1 : live.progress,
    resumePosition: live.resumePosition ?? file.resumePosition,
  }
}

function historyResumeFraction(file: LibraryFileView): number | null {
  if (file.historyProgress != null && file.historyProgress > 0.01 && file.historyProgress < 0.95) {
    return Math.min(1, Math.max(0, file.historyProgress))
  }
  return null
}

function LibraryPoster({ group, files }: { group: LibraryGroupView; files: LibraryFileView[] }) {
  const representative =
    files.find(file => file.source === 'local' && file.media.kind === 'video') ??
    files.find(file => file.source === 'local') ??
    files.find(file => file.media.kind === 'video') ??
    files[0] ??
    null
  const canLocalThumbnail = Boolean(
    representative && representative.source === 'local' && representative.size > 0,
  )
  const [stage, setStage] = useState<'catalog' | 'local' | 'failed'>(() =>
    group.poster ? 'catalog' : canLocalThumbnail ? 'local' : 'failed',
  )
  useEffect(() => {
    setStage(group.poster ? 'catalog' : canLocalThumbnail ? 'local' : 'failed')
  }, [group.id, group.poster, group.thumbnailVersion, canLocalThumbnail])

  if (stage !== 'failed' && representative) {
    const version = `${representative.modifiedMs ?? representative.size}-${group.thumbnailVersion}`
    const localSource = `/api/library/${encodeURIComponent(representative.id)}/thumbnail?v=${version}`
    if (stage === 'catalog' && group.poster) {
      return (
        <img
          src={group.poster}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setStage(canLocalThumbnail ? 'local' : 'failed')}
          className="h-full w-full object-cover"
        />
      )
    }
    if (stage === 'local' && canLocalThumbnail) {
      return (
        <img
          src={localSource}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setStage('failed')}
          className="h-full w-full object-cover"
        />
      )
    }
  }

  return <CoverArt title={group.title} className="h-full w-full" />
}

function primaryLabel(file: LibraryFileView): string {
  if (file.source === 'stream' && file.status !== 'ready') {
    return file.status === 'paused' ? 'Resume' : 'Watch'
  }
  if (file.source === 'history') {
    return historyResumeFraction(file) != null ? 'Resume' : file.watched ? 'Replay' : 'Open'
  }
  return file.media.kind === 'book' ? 'Open' : 'Play'
}

function primaryIcon(file: LibraryFileView) {
  if (file.media.kind === 'book') return <BookOpen className="size-3.5" />
  if (file.status === 'paused' && file.source === 'stream')
    return <RotateCcw className="size-3.5" />
  return <Play className="size-3.5" />
}

function LibraryGroupCard({
  group,
  files,
  selectedIds,
  selectMode,
  onToggleGroup,
  onPrimary,
  onDelete,
  onOpenGroup,
}: {
  group: LibraryGroupView
  files: LibraryFileView[]
  selectedIds: Set<string>
  selectMode: boolean
  onToggleGroup: (group: LibraryGroupView) => void
  onPrimary: (file: LibraryFileView) => void
  onDelete: (file: LibraryFileView) => void
  onOpenGroup: (group: LibraryGroupView) => void
}) {
  const singleFile = files.length === 1 ? files[0] : null
  const allSelected = files.length > 0 && files.every(file => selectedIds.has(file.id))
  const activeStream = files.find(file => file.source === 'stream' && file.status !== 'ready')
  const progressFile = files.find(file => historyResumeFraction(file) != null)
  const historyOnly = files.length > 0 && files.every(file => file.source === 'history')
  const watched = group.watched || files.some(file => file.watched)
  const historyProgress = progressFile?.historyProgress ?? null
  const progressValue = activeStream
    ? activeStream.progress
    : historyProgress != null && historyProgress > 0.005
      ? historyProgress
      : watched
        ? 1
        : 0
  const lastActivity = group.lastActivityMs ?? group.updatedMs ?? null
  const statusBadge = activeStream
    ? streamStatusLabel(activeStream.status, activeStream.progress)
    : progressValue > 0.005
      ? `${Math.round(Math.min(1, progressValue) * 100)}%`
      : historyOnly || group.hasHistory
        ? 'History'
        : null
  const statusTone = activeStream
    ? 'text-[var(--accent)]'
    : progressValue >= 0.999
      ? 'text-[var(--success)]'
      : progressValue > 0.005
        ? 'text-[var(--badge-stream)]'
        : 'text-[var(--muted)]'

  const openPrimary = () => {
    if (selectMode) {
      onToggleGroup(group)
      return
    }
    if (singleFile && !historyOnly) {
      onPrimary(singleFile)
      return
    }
    onOpenGroup(group)
  }

  return (
    <m.article layout transition={springs.smooth} className="group flex min-w-0 flex-col">
      <div
        className={cn(
          'relative aspect-[2/3] w-full overflow-hidden rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] transition-[transform,border-color] duration-200 group-hover:-translate-y-1 group-hover:border-[var(--border-strong)]',
          allSelected &&
            selectMode &&
            'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg)]',
        )}
      >
        <button
          type="button"
          onClick={openPrimary}
          aria-label={singleFile && !historyOnly ? `Play ${group.title}` : `Open ${group.title}`}
          className="block h-full w-full text-left"
        >
          <LibraryPoster group={group} files={files} />
        </button>
        {progressValue > 0.005 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-black/70">
            <div
              className={cn(
                'h-full',
                progressValue >= 0.999 ? 'bg-[var(--success)]' : 'bg-[var(--accent)]',
              )}
              style={{ width: `${Math.max(2, Math.round(Math.min(1, progressValue) * 100))}%` }}
            />
          </div>
        )}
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
          {statusBadge ? (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] shadow-sm',
                statusTone,
              )}
            >
              {statusBadge === 'History' ? <Clock3 className="size-3" /> : null}
              {statusBadge}
            </span>
          ) : null}
          {group.linked ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--success)] shadow-sm">
              <Link2 className="size-3" />
              Linked
            </span>
          ) : null}
          {files.length > 1 ? (
            <span className="inline-flex items-center rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--accent)] shadow-sm">
              {files.length} files
            </span>
          ) : null}
        </div>
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-1.5 px-0.5">
        <div className="min-w-0">
          <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
            {group.title}
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium text-[var(--muted)]">
            {group.year ? <span>{group.year}</span> : null}
            {group.totalSize > 0 ? <span>{formatBytes(group.totalSize)}</span> : null}
            {lastActivity ? <span>{formatRelative(lastActivity / 1000)}</span> : null}
          </div>
        </div>
        {group.genres.length > 0 ? (
          <p className="truncate text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--faint)]">
            {group.genres.slice(0, 3).join(' · ')}
          </p>
        ) : null}
        {singleFile && singleFile.displayTitle !== group.title ? (
          <p className="truncate text-xs text-[var(--muted)]">{singleFile.displayTitle}</p>
        ) : singleFile?.historyProgress != null && singleFile.historyProgress > 0.01 ? (
          <p className="truncate text-xs text-[var(--muted)]">
            {formatTime(singleFile.resumePosition ?? 0)}
            {singleFile.duration ? ` / ${formatTime(singleFile.duration)}` : ''}
          </p>
        ) : null}
        {singleFile &&
        singleFile.resumePosition != null &&
        singleFile.resumePosition > 5 &&
        singleFile.historyProgress == null ? (
          <p className="font-mono text-[10px] tabular text-[var(--faint)]">
            Resume · {formatTime(singleFile.resumePosition)}
          </p>
        ) : null}
        <div className="mt-auto flex items-center gap-1.5 pt-1">
          {singleFile ? (
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 flex-1"
              onClick={() => (selectMode ? onToggleGroup(group) : onPrimary(singleFile))}
            >
              {primaryIcon(singleFile)}
              {primaryLabel(singleFile)}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 flex-1"
              onClick={() => (selectMode ? onToggleGroup(group) : onOpenGroup(group))}
            >
              <ListVideo className="size-3.5" />
              {files.length} files
            </Button>
          )}
          {singleFile && !selectMode && singleFile.source !== 'stream' ? (
            <IconButton
              label={
                singleFile.source === 'history'
                  ? `Remove ${singleFile.name} from history`
                  : `Delete ${singleFile.name}`
              }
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

export function LibraryPage() {
  const navigate = useNavigate()
  const addToast = useAppStore(state => state.addToast)
  const setSession = useAppStore(state => state.setSession)
  const downloads = useAppStore(state => state.downloads)
  const { track, deactivate } = usePlayback()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [genreFilter, setGenreFilter] = useState('all')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [linkFilter, setLinkFilter] = useState<LinkFilter>('all')
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [scanning, setScanning] = useState(false)
  const [refreshingThumbnails, setRefreshingThumbnails] = useState(false)
  const [deleteTargets, setDeleteTargets] = useState<LibraryFileView[]>([])
  const [deleting, setDeleting] = useState(false)
  const [historyBusy, setHistoryBusy] = useState<string | null>(null)
  const [openGroup, setOpenGroup] = useState<LibraryGroupView | null>(null)
  const [clearHistoryOpen, setClearHistoryOpen] = useState(false)
  const [clearingHistory, setClearingHistory] = useState(false)
  const downloadSignatureRef = useRef('')
  const library = useQuery({
    queryKey: ['library-groups'],
    queryFn: api.libraryGroups,
    staleTime: 0,
  })

  const downloadsById = useMemo(
    () => new Map(downloads.map(download => [download.id, download])),
    [downloads],
  )
  const downloadSignature = useMemo(
    () =>
      downloads
        .map(download => `${download.id}:${download.state}:${download.complete ? 1 : 0}`)
        .join('|'),
    [downloads],
  )

  useEffect(() => {
    if (!downloadSignatureRef.current) {
      downloadSignatureRef.current = downloadSignature
      return
    }
    if (downloadSignatureRef.current === downloadSignature) return
    downloadSignatureRef.current = downloadSignature
    void queryClient.invalidateQueries({ queryKey: ['library-groups'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
    void queryClient.invalidateQueries({ queryKey: ['history'] })
    void queryClient.invalidateQueries({ queryKey: ['continue-watching'] })
  }, [downloadSignature, queryClient])

  const groups = useMemo(() => library.data?.groups ?? [], [library.data])
  const filesForGroup = (group: LibraryGroupView) =>
    group.files.map(file => withLiveDownload(file, downloadsById))
  const genres = useMemo(
    () =>
      [...new Set(groups.flatMap(group => group.genres))].sort((left, right) =>
        left.localeCompare(right),
      ),
    [groups],
  )
  const activeGenre = genreFilter !== 'all' && genres.includes(genreFilter) ? genreFilter : 'all'

  const filteredGroups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = groups.filter(group => {
      const files = group.files.map(file => withLiveDownload(file, downloadsById))
      if (linkFilter === 'linked' && !group.linked) return false
      if (linkFilter === 'unmatched' && group.linked) return false
      if (activeGenre !== 'all' && !group.genres.includes(activeGenre)) return false
      if (sourceFilter === 'local' && !files.some(file => file.source === 'local')) return false
      if (
        sourceFilter === 'watching' &&
        !files.some(file => file.source === 'stream' && file.status !== 'ready')
      ) {
        return false
      }
      if (sourceFilter === 'history' && !group.hasHistory) return false
      if (sourceFilter === 'watched' && !group.watched && !files.some(file => file.watched)) {
        return false
      }
      if (!needle) return true
      if (group.title.toLowerCase().includes(needle)) return true
      if (group.description?.toLowerCase().includes(needle)) return true
      if (group.genres.some(genre => genre.toLowerCase().includes(needle))) return true
      return files.some(
        file =>
          file.displayTitle.toLowerCase().includes(needle) ||
          file.name.toLowerCase().includes(needle) ||
          file.relativePath.toLowerCase().includes(needle),
      )
    })
    const activity = (group: LibraryGroupView) => group.lastActivityMs ?? group.updatedMs ?? 0
    return list.sort((left, right) => {
      if (sort === 'largest') {
        return right.totalSize - left.totalSize || left.title.localeCompare(right.title)
      }
      if (sort === 'recent') {
        return activity(right) - activity(left) || left.title.localeCompare(right.title)
      }
      return left.title.localeCompare(right.title)
    })
  }, [activeGenre, downloadsById, groups, linkFilter, query, sort, sourceFilter])

  const groupedRows = useMemo(() => {
    const extraKinds = [...new Set(filteredGroups.map(group => group.kind))].filter(
      kind => !(LIBRARY_KIND_ORDER as readonly string[]).includes(kind),
    )
    return [...LIBRARY_KIND_ORDER, ...extraKinds]
      .map(kind => ({
        kind,
        label: libraryKindRowLabel(kind),
        groups: filteredGroups.filter(group => group.kind === kind),
      }))
      .filter(row => row.groups.length > 0)
  }, [filteredGroups])

  const filteredFiles = useMemo(
    () =>
      filteredGroups.flatMap(group =>
        group.files.map(file => withLiveDownload(file, downloadsById)),
      ),
    [downloadsById, filteredGroups],
  )
  const allFiles = useMemo(
    () => groups.flatMap(group => group.files.map(file => withLiveDownload(file, downloadsById))),
    [downloadsById, groups],
  )
  const selectedEntries = useMemo(
    () => allFiles.filter(entry => selectedIds.has(entry.id)),
    [allFiles, selectedIds],
  )
  const allFilteredSelected =
    filteredFiles.length > 0 && filteredFiles.every(entry => selectedIds.has(entry.id))
  const filesCount = library.data?.filesCount ?? 0
  const totalSize = library.data?.totalSize ?? 0
  const historyGroups = groups.filter(group => group.hasHistory).length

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

  const playStream = (file: LibraryFileView) => {
    if (file.downloadId == null) return
    navigate(`/player?download=${file.downloadId}`, { state: { from: '/library' } })
  }

  const playHistory = async (file: LibraryFileView) => {
    if (!file.historyUrl) return
    const key = `play:${file.id}`
    if (historyBusy) return
    setHistoryBusy(key)
    try {
      const session = await api.openHistory(file.historyUrl)
      setSession(session)
      const base = file.name.toLowerCase()
      const b = file.name.split(/[\\/]/).pop()?.toLowerCase() ?? base
      const target =
        session.files.find(item => item.name.toLowerCase() === file.relativePath.toLowerCase()) ??
        session.files.find(item => item.name.toLowerCase() === base) ??
        session.files.find(item => (item.name.split(/[\\/]/).pop() ?? '').toLowerCase() === b) ??
        session.files[0]
      if (!target) {
        addToast('warning', 'That file is no longer in the torrent')
        navigate('/torrent')
        return
      }
      const download = await api.watchFile(target.index)
      const current = useAppStore.getState().downloads
      if (!current.some(item => item.id === download.id)) {
        useAppStore.getState().setDownloads([download, ...current])
      }
      navigate(`/player?download=${download.id}`, { state: { from: '/library' } })
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not resume playback')
    } finally {
      setHistoryBusy(null)
    }
  }

  const primaryAction = (file: LibraryFileView) => {
    if (file.source === 'local') {
      playEntry(file)
      return
    }
    if (file.source === 'stream') {
      playStream(file)
      return
    }
    void playHistory(file)
  }

  const refreshHistoryQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ['library-groups'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
    void queryClient.invalidateQueries({ queryKey: ['history'] })
    void queryClient.invalidateQueries({ queryKey: ['continue-watching'] })
  }

  const toggleWatched = async (file: LibraryFileView) => {
    if (!file.historyUrl || historyBusy) return
    const next = !file.watched
    setHistoryBusy(`watch:${file.id}`)
    try {
      await api.setHistoryWatched(file.historyUrl, next)
      refreshHistoryQueries()
      addToast('success', next ? 'Marked as watched' : 'Marked as unwatched')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not update watched state')
    } finally {
      setHistoryBusy(null)
    }
  }

  const resetProgress = async (file: LibraryFileView) => {
    if (historyBusy) return
    setHistoryBusy(`reset:${file.id}`)
    try {
      if (file.source === 'local') {
        await api.resetProgress({ source: 'library', libraryId: file.id })
      } else if (file.historyUrl) {
        await api.resetProgress({ source: 'history', url: file.historyUrl })
      }
      refreshHistoryQueries()
      addToast('success', 'Progress reset')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not reset progress')
    } finally {
      setHistoryBusy(null)
    }
  }

  const clearHistory = async () => {
    if (clearingHistory) return
    setClearingHistory(true)
    try {
      const report = await api.clearHistory()
      setClearHistoryOpen(false)
      refreshHistoryQueries()
      addToast(
        'success',
        report.deleted === 0
          ? 'History is already clear'
          : report.deleted === 1
            ? 'Cleared 1 history entry'
            : `Cleared ${report.deleted} history entries`,
      )
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not clear history')
    } finally {
      setClearingHistory(false)
    }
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
      const localTargets = deleteTargets.filter(entry => entry.source === 'local')
      const historyTargets = deleteTargets.filter(
        entry => entry.source === 'history' && entry.historyUrl,
      )
      const streamTargets = deleteTargets.filter(entry => entry.source === 'stream')
      const deletedIds: string[] = []
      const failedIds: string[] = []
      const removedHistoryUrls: string[] = []
      const failedHistoryUrls: string[] = []

      if (localTargets.length > 0) {
        const localIds = localTargets.map(entry => entry.id)
        const report =
          localIds.length === 1
            ? await api.deleteLibraryFile(localIds[0])
            : await api.deleteLibraryFiles(localIds)
        const failed = new Set(report.failed)
        deletedIds.push(...localIds.filter(id => !failed.has(id)))
        failedIds.push(...failed)
      }
      if (historyTargets.length > 0) {
        const urls = historyTargets.map(entry => entry.historyUrl!).filter(Boolean)
        const report =
          urls.length === 1
            ? await api.deleteHistory(urls[0]).then(() => ({ deleted: 1, failed: [] as string[] }))
            : await api.deleteHistoryEntries(urls)
        const failed = new Set(report.failed)
        removedHistoryUrls.push(...urls.filter(url => !failed.has(url)))
        failedHistoryUrls.push(...failed)
        deletedIds.push(
          ...historyTargets
            .filter(entry => entry.historyUrl && removedHistoryUrls.includes(entry.historyUrl))
            .map(entry => entry.id),
        )
      }

      if (streamTargets.length > 0) {
        addToast('info', 'Active transfers are managed from the Downloads tab')
      }

      if (deletedIds.length > 0) {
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
                watched: files.some(file => file.watched),
                hasHistory: files.some(file => file.historyUrl || file.source === 'history'),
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
      }
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      void queryClient.invalidateQueries({ queryKey: ['history'] })
      void queryClient.invalidateQueries({ queryKey: ['continue-watching'] })
      if (track?.source === 'library' && track.library && deletedIds.includes(track.library.id)) {
        deactivate()
      }
      setSelectedIds(current => new Set([...current].filter(id => !deletedIds.includes(id))))
      setDeleteTargets([])
      if (failedIds.length > 0 || failedHistoryUrls.length > 0) {
        addToast(
          'warning',
          `Removed ${deletedIds.length}; ${failedIds.length + failedHistoryUrls.length} failed`,
        )
      } else if (deletedIds.length > 0) {
        const historyOnly = localTargets.length === 0 && historyTargets.length === deletedIds.length
        addToast(
          'success',
          historyOnly
            ? deletedIds.length === 1
              ? 'Removed from history'
              : `Removed ${deletedIds.length} history entries`
            : deletedIds.length === 1
              ? 'File deleted'
              : `Deleted ${deletedIds.length} files`,
        )
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not remove items')
    } finally {
      setDeleting(false)
    }
  }

  const allDeleteTargetsHistoryOnly =
    deleteTargets.length > 0 && deleteTargets.every(entry => entry.source === 'history')
  const hasLocalDeleteTargets = deleteTargets.some(entry => entry.source === 'local')

  return (
    <div className="space-y-8">
      <PageHeader
        title="Library"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={historyGroups === 0}
              onClick={() => setClearHistoryOpen(true)}
            >
              <Trash2 className="size-4" />
              Clear history
            </Button>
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

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Titles
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{groups.length}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Files
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{filesCount}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            History
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">{historyGroups}</p>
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
        <SearchInput
          className="min-w-[220px] flex-1"
          value={query}
          onChange={setQuery}
          placeholder="Filter by title, episode, or history…"
          ariaLabel="Filter local library"
        />
        <ToolbarSelect
          value={sourceFilter}
          onChange={value => setSourceFilter(value as SourceFilter)}
          ariaLabel="Library source filter"
          options={[
            { value: 'all', label: 'All titles' },
            { value: 'local', label: 'Local files' },
            { value: 'watching', label: 'Watching' },
            { value: 'history', label: 'History' },
            { value: 'watched', label: 'Finished' },
          ]}
        />
        <ToolbarSelect
          value={linkFilter}
          onChange={value => setLinkFilter(value as LinkFilter)}
          ariaLabel="Catalog link filter"
          options={[
            { value: 'all', label: 'All links' },
            { value: 'linked', label: 'Linked to catalog' },
            { value: 'unmatched', label: 'Unmatched' },
          ]}
        />
        <ToolbarSelect
          value={sort}
          onChange={value => setSort(value as LibrarySort)}
          ariaLabel="Sort library"
          options={[
            { value: 'recent', label: 'Recent activity' },
            { value: 'largest', label: 'Largest first' },
            { value: 'name', label: 'Name A–Z' },
          ]}
        />
        <span className="text-xs text-[var(--muted)]">
          {filteredGroups.length} titles · {filteredFiles.length} files
        </span>
        <Button variant={selectMode ? 'primary' : 'secondary'} size="sm" onClick={toggleSelectMode}>
          {selectMode ? <X className="size-3.5" /> : <Check className="size-3.5" />}
          {selectMode ? 'Done' : 'Select'}
        </Button>
        {genres.length > 0 && (
          <div className="flex w-full flex-wrap items-center gap-2 border-t border-[var(--border-soft)] pt-3">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--faint)]">
              Genres
            </span>
            <button
              type="button"
              onClick={() => setGenreFilter('all')}
              className={cn(
                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                activeGenre === 'all'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]',
              )}
            >
              All genres
            </button>
            {genres.slice(0, 14).map(genre => (
              <button
                key={genre}
                type="button"
                onClick={() => setGenreFilter(genre)}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                  activeGenre === genre
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]',
                )}
              >
                {genre}
              </button>
            ))}
          </div>
        )}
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
            Remove {selectedEntries.length > 0 ? selectedEntries.length : ''}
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
          title="Nothing in your library yet"
          description="Watched and downloaded media appears here."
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

      {!library.isLoading && !library.isError && groupedRows.length > 0 && (
        <div className="space-y-10">
          {groupedRows.map(row => (
            <section key={row.kind} aria-label={`${row.label} library row`}>
              <div className="mb-3 flex items-baseline justify-between gap-4">
                <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">
                  {row.label}
                </h2>
                <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--faint)]">
                  {row.groups.length} {row.groups.length === 1 ? 'title' : 'titles'}
                </span>
              </div>
              <div className="-mx-2 overflow-x-auto pb-2">
                <div className="flex gap-4 px-2">
                  {row.groups.map(group => (
                    <div key={group.id} className="w-[184px] shrink-0">
                      <LibraryGroupCard
                        group={group}
                        files={filesForGroup(group)}
                        selectedIds={selectedIds}
                        selectMode={selectMode}
                        onToggleGroup={toggleGroupSelection}
                        onPrimary={primaryAction}
                        onDelete={entry => setDeleteTargets([entry])}
                        onOpenGroup={setOpenGroup}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </section>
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
            ? `${openGroup.year ? `${openGroup.year} · ` : ''}${openGroup.files.length} files${openGroup.totalSize > 0 ? ` · ${formatBytes(openGroup.totalSize)}` : ''}`
            : undefined
        }
        maxWidth={640}
      >
        {openGroup ? (
          <div className="space-y-2">
            <div className="flex items-center gap-3 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-3">
              <span className="relative grid h-24 w-16 shrink-0 place-items-center overflow-hidden rounded-[8px] bg-[var(--surface-3)] text-[var(--accent)]">
                <LibraryPoster group={openGroup} files={filesForGroup(openGroup)} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--fg)]">{openGroup.title}</p>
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
            {filesForGroup(openGroup).map(file => {
              const progress = historyResumeFraction(file)
              const streamProgress =
                file.source === 'stream' && file.status !== 'ready' ? file.progress : null
              const rowProgress =
                streamProgress ?? progress ?? (file.watched || openGroup.watched ? 1 : null)
              return (
                <div
                  key={file.id}
                  className="rounded-[10px] border border-[var(--border-soft)] px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-xs font-medium text-[var(--fg)]">
                          {file.displayTitle}
                        </p>
                        {file.source === 'stream' && file.status !== 'ready' ? (
                          <Badge
                            tone={file.status === 'paused' ? 'warning' : 'stream'}
                            className="shrink-0"
                          >
                            {streamStatusLabel(file.status, file.progress)}
                          </Badge>
                        ) : null}
                        {rowProgress != null ? (
                          <Badge
                            tone={rowProgress >= 0.999 ? 'success' : 'stream'}
                            className="shrink-0"
                          >
                            {Math.round(Math.min(1, rowProgress) * 100)}%
                          </Badge>
                        ) : null}
                        {file.source === 'history' && rowProgress == null ? (
                          <Badge tone="neutral" className="shrink-0">
                            History
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">
                        {file.size > 0 ? `${formatBytes(file.size)} · ` : ''}
                        {file.lastActivityMs
                          ? formatRelative(file.lastActivityMs / 1000)
                          : file.modifiedMs
                            ? formatRelative(file.modifiedMs / 1000)
                            : file.source === 'history'
                              ? 'History entry'
                              : ''}
                      </p>
                      {rowProgress != null && (
                        <div className="mt-2 flex max-w-sm items-center gap-2">
                          <ProgressBar
                            progress={rowProgress}
                            tone={
                              rowProgress >= 0.999
                                ? 'success'
                                : streamProgress != null
                                  ? 'stream'
                                  : 'accent'
                            }
                            height={4}
                          />
                          {file.duration && progress != null ? (
                            <span className="shrink-0 font-mono text-[10px] tabular text-[var(--muted)]">
                              {formatTime(file.resumePosition ?? 0)} / {formatTime(file.duration)}
                            </span>
                          ) : null}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={historyBusy === `play:${file.id}`}
                        onClick={() => {
                          if (file.source === 'history' || openGroup) setOpenGroup(null)
                          primaryAction(file)
                        }}
                      >
                        {primaryIcon(file)}
                        {primaryLabel(file)}
                      </Button>
                      {file.historyUrl ? (
                        <>
                          <IconButton
                            label={
                              file.watched
                                ? 'Mark history entry unwatched'
                                : 'Mark history entry watched'
                            }
                            size="sm"
                            onClick={() => void toggleWatched(file)}
                          >
                            <Check className="size-3.5" />
                          </IconButton>
                        </>
                      ) : null}
                      {file.historyUrl ||
                      (file.source === 'local' && (file.resumePosition ?? 0) > 5) ? (
                        <IconButton
                          label="Reset progress"
                          size="sm"
                          onClick={() => void resetProgress(file)}
                        >
                          <RotateCcw className="size-3.5" />
                        </IconButton>
                      ) : null}
                      {file.source === 'local' ? (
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
                      ) : file.source === 'history' ? (
                        <IconButton
                          label={`Remove ${file.name} from history`}
                          variant="danger"
                          size="sm"
                          onClick={() => {
                            setOpenGroup(null)
                            setDeleteTargets([file])
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </IconButton>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={clearHistoryOpen}
        onOpenChange={open => {
          if (!open && !clearingHistory) setClearHistoryOpen(false)
        }}
        title="Clear watch history?"
        description="Removes watch-history records and progress links. Local files on disk are untouched."
        footer={
          <>
            <Button
              variant="ghost"
              disabled={clearingHistory}
              onClick={() => setClearHistoryOpen(false)}
            >
              Cancel
            </Button>
            <Button variant="danger" loading={clearingHistory} onClick={() => void clearHistory()}>
              <Trash2 className="size-4" />
              Clear history
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-[var(--muted)]">
          {historyGroups === 1
            ? '1 title has watch-history data.'
            : `${historyGroups} titles have watch-history data.`}{' '}
          History-only cards disappear; downloaded files stay in Library.
        </p>
      </Modal>

      <Modal
        open={deleteTargets.length > 0}
        onOpenChange={open => {
          if (!open) setDeleteTargets([])
        }}
        title={
          allDeleteTargetsHistoryOnly
            ? deleteTargets.length === 1
              ? 'Remove from history?'
              : `Remove ${deleteTargets.length} history entries?`
            : deleteTargets.length === 1
              ? 'Delete this file?'
              : `Delete ${deleteTargets.length} files?`
        }
        description={
          allDeleteTargetsHistoryOnly
            ? 'This removes the watch history record. Files on disk are untouched.'
            : hasLocalDeleteTargets
              ? 'This removes the selected files from disk. It cannot be undone.'
              : 'This removes the selected items.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTargets([])}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={() => void remove()}>
              <Trash2 className="size-4" />
              {allDeleteTargetsHistoryOnly
                ? deleteTargets.length === 1
                  ? 'Remove entry'
                  : 'Remove entries'
                : deleteTargets.length === 1
                  ? 'Delete file'
                  : 'Delete files'}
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
    </div>
  )
}
