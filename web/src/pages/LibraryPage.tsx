import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  FolderOpen,
  Image as ImageIcon,
  LibraryBig,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { m } from 'motion/react'

import type { DownloadSnapshot, LibraryEntry } from '@/types/api'
import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { springs } from '@/lib/motion'
import { queryKeys } from '@/lib/queryKeys'

import { useAppStore } from '@/store/app'

import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { SearchInput } from '@/components/ui/SearchInput'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { ToolbarSelect } from '@/components/ui/ToolbarSelect'

import { PageHeader } from '@/components/layout/PageHeader'

import { LibraryItemDialog } from '@/features/library/LibraryItemDialog'
import { LibraryPoster } from '@/features/library/LibraryPoster'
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

function LibraryGroupCard({
  group,
  files,
  selectedIds,
  selectMode,
  onToggleGroup,
  onOpenGroup,
}: {
  group: LibraryGroupView
  files: LibraryFileView[]
  selectedIds: Set<string>
  selectMode: boolean
  onToggleGroup: (group: LibraryGroupView) => void
  onOpenGroup: (group: LibraryGroupView) => void
}) {
  const allSelected = files.length > 0 && files.every(file => selectedIds.has(file.id))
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
          onClick={() => (selectMode ? onToggleGroup(group) : onOpenGroup(group))}
          aria-label={`Open ${group.title}`}
          className="block h-full w-full text-left"
        >
          <LibraryPoster group={group} files={files} />
        </button>
        {selectMode && (
          <div className="absolute left-2 top-2 rounded-[6px] bg-[var(--surface)]/90 p-1 shadow">
            <SelectionCheckbox
              checked={allSelected}
              label={`Select ${group.title}`}
              onChange={() => onToggleGroup(group)}
            />
          </div>
        )}
      </div>
      <p
        className="mt-2.5 line-clamp-2 text-[13px] font-medium leading-snug text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]"
        title={group.title}
      >
        {group.title}
      </p>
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
    queryKey: queryKeys.libraryGroups,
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
    void queryClient.invalidateQueries({ queryKey: queryKeys.libraryGroups })
    void queryClient.invalidateQueries({ queryKey: queryKeys.library })
    void queryClient.invalidateQueries({ queryKey: queryKeys.history })
    void queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching })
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
      addToast('error', errorMessage(error, 'Could not resume playback'))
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
    void queryClient.invalidateQueries({ queryKey: queryKeys.libraryGroups })
    void queryClient.invalidateQueries({ queryKey: queryKeys.library })
    void queryClient.invalidateQueries({ queryKey: queryKeys.history })
    void queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching })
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
      addToast('error', errorMessage(error, 'Could not clear history'))
    } finally {
      setClearingHistory(false)
    }
  }

  const rescan = async () => {
    if (scanning) return
    setScanning(true)
    try {
      const data = await api.rescanLibrary()
      await queryClient.invalidateQueries({ queryKey: queryKeys.libraryGroups })
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalogSearchRoot })
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalogItemRoot })
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalogReleasesRoot })
      addToast('success', `Library refreshed · ${data.length} files`)
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not scan the library'))
    } finally {
      setScanning(false)
    }
  }

  const refreshThumbnails = async () => {
    if (refreshingThumbnails) return
    setRefreshingThumbnails(true)
    try {
      await api.refreshLibraryThumbnails()
      await queryClient.invalidateQueries({ queryKey: queryKeys.libraryGroups })
      addToast('success', 'Thumbnails refreshed')
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not refresh thumbnails'))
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
        queryClient.setQueryData(queryKeys.libraryGroups, (current: typeof library.data) => {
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
      void queryClient.invalidateQueries({ queryKey: queryKeys.library })
      void queryClient.invalidateQueries({ queryKey: queryKeys.history })
      void queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching })
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalogSearchRoot })
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalogItemRoot })
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalogReleasesRoot })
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
      addToast('error', errorMessage(error, 'Could not remove items'))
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
          description={errorMessage(library.error, 'Try rescanning.')}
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

      <LibraryItemDialog
        group={openGroup}
        files={openGroup ? filesForGroup(openGroup) : []}
        onClose={() => setOpenGroup(null)}
        onPlay={file => {
          setOpenGroup(null)
          primaryAction(file)
        }}
        onDelete={file => {
          setOpenGroup(null)
          setDeleteTargets([file])
        }}
      />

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
