import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Check,
  Download,
  FolderOpen,
  HardDrive,
  LibraryBig,
  Link2,
  Loader2,
  Music,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Tv,
  X,
} from 'lucide-react'
import { motion } from 'motion/react'

import type { LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes, formatRelative, formatTime } from '@/lib/format'
import { springs } from '@/lib/motion'

import { useAppStore } from '@/store/app'

import { Badge } from '@/components/ui/Badge'
import { Button, IconButton } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/PageHeader'

import { usePlayback } from '@/features/player/playbackContext'

type RootFilter = 'all' | 'cache' | 'downloads'
type LinkFilter = 'all' | 'linked' | 'unmatched'

const ROOT_LABEL = { cache: 'Cache', downloads: 'Downloads' } as const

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
    <motion.article
      layout
      transition={springs.smooth}
      className={cn('panel overflow-hidden', selected && 'ring-1 ring-[var(--accent)]')}
    >
      <div className="flex flex-wrap items-center gap-4 p-4 sm:flex-nowrap">
        {selectMode && (
          <button
            type="button"
            role="checkbox"
            aria-checked={selected}
            aria-label={`Select ${entry.name}`}
            onClick={onToggleSelect}
            className={cn(
              'grid size-5 shrink-0 place-items-center rounded-[4px] border transition-colors',
              selected
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-transparent hover:border-[var(--accent)]',
            )}
          >
            <Check className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={selectMode ? onToggleSelect : onPlay}
          className="flex min-w-0 flex-1 items-center gap-4 text-left"
        >
          <span className="grid size-11 shrink-0 place-items-center rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] text-[var(--accent)]">
            {entry.media.kind === 'audio' ? (
              <Music className="size-[18px]" />
            ) : entry.media.kind === 'book' ? (
              <BookOpen className="size-[18px]" />
            ) : (
              <FilmIcon entry={entry} />
            )}
          </span>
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
          <Badge tone={entry.root === 'cache' ? 'folder' : 'accent'}>
            {entry.root === 'cache' ? (
              <HardDrive className="size-3" />
            ) : (
              <Download className="size-3" />
            )}
            {ROOT_LABEL[entry.root]}
          </Badge>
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
    </motion.article>
  )
}

function FilmIcon({ entry }: { entry: LibraryEntry }) {
  return entry.media.playback === 'direct' ? <Play className="size-4" /> : <Tv className="size-4" />
}

export function LibraryPage() {
  const navigate = useNavigate()
  const addToast = useAppStore(state => state.addToast)
  const { track, deactivate } = usePlayback()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [root, setRoot] = useState<RootFilter>('all')
  const [linkFilter, setLinkFilter] = useState<LinkFilter>('all')
  const [sort, setSort] = useState<'largest' | 'recent' | 'name'>('largest')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [scanning, setScanning] = useState(false)
  const [deleteTargets, setDeleteTargets] = useState<LibraryEntry[]>([])
  const [deleting, setDeleting] = useState(false)
  const library = useQuery({ queryKey: ['library'], queryFn: api.library, staleTime: 30_000 })

  const entries = useMemo(() => library.data ?? [], [library.data])
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = entries.filter(entry => {
      if (root !== 'all' && entry.root !== root) return false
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
  }, [entries, linkFilter, query, root, sort])

  const selectedEntries = useMemo(
    () => entries.filter(entry => selectedIds.has(entry.id)),
    [entries, selectedIds],
  )
  const allFilteredSelected =
    filtered.length > 0 && filtered.every(entry => selectedIds.has(entry.id))
  const totalSize = entries.reduce((sum, entry) => sum + entry.size, 0)
  const cacheEntries = entries.filter(entry => entry.root === 'cache')
  const downloadEntries = entries.filter(entry => entry.root === 'downloads')
  const cacheSize = cacheEntries.reduce((sum, entry) => sum + entry.size, 0)
  const downloadSize = downloadEntries.reduce((sum, entry) => sum + entry.size, 0)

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

  return (
    <div className="space-y-8">
      <PageHeader
        title="Library"
        actions={
          <Button variant="secondary" loading={scanning} onClick={() => void rescan()}>
            <RefreshCw className={cn('size-4', scanning && 'animate-spin')} />
            Rescan
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Files
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{entries.length}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Cache
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--folder)]">
            {cacheEntries.length} · {formatBytes(cacheSize)}
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Downloads
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">
            {downloadEntries.length} · {formatBytes(downloadSize)}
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
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--muted)]" />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Filter by title or folder…"
            aria-label="Filter local library"
            className="h-11 w-full rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] pl-10 pr-4 text-[13px] text-[var(--fg)] outline-none placeholder:text-[var(--faint)] focus:border-[var(--accent)]"
          />
        </div>
        <div className="flex items-center gap-1 rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-1">
          {(['all', 'cache', 'downloads'] as const).map(value => (
            <button
              key={value}
              type="button"
              onClick={() => setRoot(value)}
              className={cn(
                'h-9 rounded-[8px] px-4 text-[13px] font-semibold transition-colors',
                root === value
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-[var(--shadow-sm)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]',
              )}
            >
              {value === 'all' ? 'All' : ROOT_LABEL[value]}
            </button>
          ))}
        </div>
        <select
          value={linkFilter}
          onChange={event => setLinkFilter(event.target.value as LinkFilter)}
          aria-label="Catalog link filter"
          className="h-9 rounded-[8px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 text-[12px] font-medium text-[var(--fg)] outline-none focus:border-[var(--accent)]"
        >
          <option value="all">All files</option>
          <option value="linked">Linked to catalog</option>
          <option value="unmatched">Unmatched</option>
        </select>
        <select
          value={sort}
          onChange={event => setSort(event.target.value as typeof sort)}
          aria-label="Sort library"
          className="h-9 rounded-[8px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 text-[12px] font-medium text-[var(--fg)] outline-none focus:border-[var(--accent)]"
        >
          <option value="largest">Largest first</option>
          <option value="recent">Recently modified</option>
          <option value="name">Name A–Z</option>
        </select>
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
          description="Downloaded and cached files appear here."
        />
      )}

      {!library.isLoading && !library.isError && entries.length > 0 && filtered.length === 0 && (
        <EmptyState
          icon={<Search className="size-6" />}
          title="No matches"
          description="Try a different title or root filter."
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
          Scanning the cache and downloads folder…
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
    </div>
  )
}
