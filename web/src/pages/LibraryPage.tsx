import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Check,
  FolderOpen,
  LibraryBig,
  Link2,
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

function LibraryRow({
  entry,
  selected,
  selectMode,
  onToggleSelect,
  onPlay,
  onDelete,
}: {
  entry: LibraryEntry
  selected: boolean
  selectMode: boolean
  onToggleSelect: () => void
  onPlay: () => void
  onDelete: () => void
}) {
  return (
    <m.article
      layout
      transition={springs.smooth}
      className={cn('panel overflow-hidden', selected && 'ring-1 ring-[var(--accent)]')}
    >
      <div className="flex flex-wrap items-center gap-4 p-4 sm:flex-nowrap">
        {selectMode && (
          <SelectionCheckbox
            checked={selected}
            label={`Select ${entry.name}`}
            onChange={onToggleSelect}
          />
        )}
        <button
          type="button"
          onClick={selectMode ? onToggleSelect : onPlay}
          className="flex min-w-0 flex-1 items-center gap-4 text-left"
        >
          <LibraryThumbnail entry={entry} />
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold text-[var(--fg)]">
              {entry.name}
            </span>
            <span className="mt-1 block truncate font-mono text-[11px] text-[var(--muted)]">
              {entry.relativePath}
            </span>
            {(entry.catalogLink || (entry.resumePosition != null && entry.resumePosition > 5)) && (
              <span className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                {entry.catalogLink && (
                  <span className="inline-flex min-w-0 items-center gap-1.5 rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2 py-0.5 text-[var(--accent)]">
                    <Link2 className="size-3 shrink-0" />
                    <span className="truncate">
                      {entry.catalogLink.title}
                      {entry.catalogLink.year ? ` (${entry.catalogLink.year})` : ''}
                    </span>
                  </span>
                )}
                {entry.resumePosition != null && entry.resumePosition > 5 && (
                  <span className="font-mono tabular text-[var(--faint)]">
                    Resume · {formatTime(entry.resumePosition)}
                  </span>
                )}
              </span>
            )}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-3 pl-[60px] sm:pl-0">
          <span className="hidden font-mono text-xs tabular text-[var(--muted)] sm:inline">
            {formatBytes(entry.size)}
          </span>
          <span className="hidden w-24 text-right text-xs text-[var(--faint)] md:inline">
            {entry.modifiedMs ? formatRelative(entry.modifiedMs / 1000) : '—'}
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onPlay}>
            {entry.media.kind === 'book' ? (
              <BookOpen className="size-3.5" />
            ) : (
              <Play className="size-3.5" />
            )}
            {entry.media.kind === 'book' ? 'Open' : 'Play'}
          </Button>
          <IconButton label={`Delete ${entry.name}`} variant="danger" size="sm" onClick={onDelete}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      </div>
    </m.article>
  )
}

function FilmIcon({ entry }: { entry: LibraryEntry }) {
  return entry.media.playback === 'direct' ? <Play className="size-4" /> : <Tv className="size-4" />
}

function LibraryThumbnail({ entry }: { entry: LibraryEntry }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [entry.id, entry.modifiedMs, entry.size])
  const canPreview =
    entry.media.kind === 'video' || entry.media.kind === 'audio' || entry.media.kind === 'image'
  const version = entry.modifiedMs ?? entry.size
  const source =
    entry.media.kind === 'image'
      ? `${entry.streamPath}${entry.streamPath.includes('?') ? '&' : '?'}v=${version}`
      : `/api/library/${encodeURIComponent(entry.id)}/thumbnail?v=${version}`
  return (
    <span className="relative grid h-12 w-20 shrink-0 place-items-center overflow-hidden rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--accent)]">
      {canPreview && !failed ? (
        <img
          src={source}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : entry.media.kind === 'audio' ? (
        <Music className="size-[18px]" />
      ) : entry.media.kind === 'book' ? (
        <BookOpen className="size-[18px]" />
      ) : (
        <FilmIcon entry={entry} />
      )}
    </span>
  )
}

const ACTIVE_TRANSFER_STATES = ['starting', 'downloading', 'streaming', 'paused', 'failed'] as const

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
  const [deleteTargets, setDeleteTargets] = useState<LibraryEntry[]>([])
  const [deleting, setDeleting] = useState(false)
  const [transferBusy, setTransferBusy] = useState<string | null>(null)
  const [removeTransferTarget, setRemoveTransferTarget] = useState<DownloadSnapshot | null>(null)
  const [removeTransferBusy, setRemoveTransferBusy] = useState(false)
  const completedCountRef = useRef(0)
  const library = useQuery({ queryKey: ['library'], queryFn: api.library, staleTime: 30_000 })

  const entries = useMemo(() => library.data ?? [], [library.data])
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = entries.filter(entry => {
      if (linkFilter === 'linked' && !entry.catalogLink) return false
      if (linkFilter === 'unmatched' && entry.catalogLink) return false
      if (!needle) return true
      const catalog = entry.catalogLink?.title?.toLowerCase() ?? ''
      return (
        entry.name.toLowerCase().includes(needle) ||
        entry.relativePath.toLowerCase().includes(needle) ||
        catalog.includes(needle)
      )
    })
    return list.sort((left, right) => {
      if (sort === 'largest') return right.size - left.size || left.name.localeCompare(right.name)
      if (sort === 'recent') {
        return (
          (right.modifiedMs ?? 0) - (left.modifiedMs ?? 0) || left.name.localeCompare(right.name)
        )
      }
      return left.name.localeCompare(right.name)
    })
  }, [entries, linkFilter, query, sort])

  const selectedEntries = useMemo(
    () => entries.filter(entry => selectedIds.has(entry.id)),
    [entries, selectedIds],
  )
  const allFilteredSelected =
    filtered.length > 0 && filtered.every(entry => selectedIds.has(entry.id))
  const totalSize = entries.reduce((sum, entry) => sum + entry.size, 0)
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
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    }
  }, [downloads, queryClient])

  const toggleSelected = (id: string) => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllFiltered = () => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (allFilteredSelected) {
        for (const entry of filtered) next.delete(entry.id)
      } else {
        for (const entry of filtered) next.add(entry.id)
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

  const rescan = async () => {
    if (scanning) return
    setScanning(true)
    try {
      const data = await api.rescanLibrary()
      queryClient.setQueryData(['library'], data)
      addToast('success', `Library refreshed · ${data.length} files`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not scan the library')
    } finally {
      setScanning(false)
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
      queryClient.setQueryData<LibraryEntry[]>(['library'], current =>
        (current ?? []).filter(entry => !deletedIds.includes(entry.id)),
      )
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
      if (deleteFiles) void queryClient.invalidateQueries({ queryKey: ['library'] })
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
          <Button variant="secondary" size="sm" loading={scanning} onClick={() => void rescan()}>
            <RefreshCw className={cn('size-4', scanning && 'animate-spin')} />
            Rescan
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Files
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{entries.length}</p>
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
        <span className="text-xs text-[var(--muted)]">{filtered.length} shown</span>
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

      {!library.isLoading && !library.isError && entries.length === 0 && (
        <EmptyState
          icon={<FolderOpen className="size-6" />}
          title="No local media"
          description="Completed downloads appear here."
        />
      )}

      {!library.isLoading && !library.isError && entries.length > 0 && filtered.length === 0 && (
        <EmptyState
          icon={<Search className="size-6" />}
          title="No matches"
          description="Try a different title or filter."
        />
      )}

      {!library.isLoading && !library.isError && filtered.length > 0 && (
        <div className="space-y-3">
          {filtered.map(entry => (
            <LibraryRow
              key={entry.id}
              entry={entry}
              selected={selectedIds.has(entry.id)}
              selectMode={selectMode}
              onToggleSelect={() => toggleSelected(entry.id)}
              onPlay={() =>
                navigate(
                  entry.media.kind === 'book'
                    ? `/book?library=${encodeURIComponent(entry.id)}`
                    : `/player?library=${encodeURIComponent(entry.id)}`,
                  { state: { from: '/library' } },
                )
              }
              onDelete={() => setDeleteTargets([entry])}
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
