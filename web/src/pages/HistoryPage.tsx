import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpRight,
  Check,
  Clock3,
  Download,
  MoreHorizontal,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { m } from 'motion/react'

import type { HistoryEntry, PlaybackProgress } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { displayName, formatDate, formatRelative, formatTime } from '@/lib/format'
import { springs } from '@/lib/motion'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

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

type StatusFilter = 'all' | 'in-progress' | 'finished' | 'watched' | 'saved'
type HistorySort = 'recent' | 'oldest' | 'progress' | 'name'

interface ResumePoint {
  name: string
  progress: PlaybackProgress
  fraction: number
}

interface HistoryRowData {
  entry: HistoryEntry
  point: ResumePoint | null
  fraction: number
  lastActivity: number
}

function resumePoint(entry: HistoryEntry): ResumePoint | null {
  const points = Object.entries(entry.progress ?? {}).filter(
    ([, progress]) => progress.position > 0 && progress.duration > 0,
  )
  if (points.length === 0) return null
  const [name, progress] = points.sort(([, left], [, right]) => right.updatedAt - left.updatedAt)[0]
  const fraction = progress.duration > 0 ? Math.min(1, progress.position / progress.duration) : 0
  return { name, progress, fraction }
}

function isFinished(fraction: number): boolean {
  return fraction >= 0.95
}

function isInProgress(point: ResumePoint | null): boolean {
  return Boolean(point && point.fraction > 0.01 && point.fraction < 0.95)
}

function HistoryRow({
  entry,
  point,
  selected,
  selectMode,
  busy,
  onToggleSelect,
  onOpen,
  onResume,
  onResetProgress,
  onToggleWatched,
  onRename,
  onDelete,
}: {
  entry: HistoryEntry
  point: ResumePoint | null
  selected: boolean
  selectMode: boolean
  busy: string | null
  onToggleSelect: () => void
  onOpen: () => void
  onResume: () => void
  onResetProgress: () => void
  onToggleWatched: () => void
  onRename: () => void
  onDelete: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const openBusy = busy === `open:${entry.url}`
  const resumeBusy = busy === `resume:${entry.url}`
  const watchedBusy = busy === `watch:${entry.url}`
  const resetBusy = busy === `reset:${entry.url}`
  const rowBusy =
    openBusy || resumeBusy || watchedBusy || resetBusy || busy === 'delete' || busy === 'clear'
  const fraction = point?.fraction ?? 0
  const finished = Boolean(point && isFinished(fraction))
  const inProgress = isInProgress(point)
  const watchedCount = entry.watchedFiles.length || (entry.watched ? 1 : 0)
  const savedCount = entry.downloadedFiles.length || (entry.downloaded ? 1 : 0)
  const lastActivity = Math.max(
    entry.addedAt,
    ...Object.values(entry.progress ?? {}).map(progress => progress.updatedAt),
  )

  return (
    <m.article
      layout
      transition={springs.smooth}
      className={cn('panel relative', selected && 'ring-1 ring-[var(--accent)]')}
    >
      <div className="flex flex-wrap items-center gap-4 p-4 sm:flex-nowrap">
        {selectMode && (
          <SelectionCheckbox
            checked={selected}
            label={`Select ${displayName(entry)}`}
            onChange={onToggleSelect}
          />
        )}
        <CoverArt
          title={displayName(entry)}
          className="h-[96px] w-16 shrink-0 self-start rounded-[6px]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 truncate text-[15px] font-semibold text-[var(--fg)]">
              {displayName(entry)}
            </p>
            {inProgress && point && (
              <Badge tone="stream" dot>
                In progress · {Math.round(point.fraction * 100)}%
              </Badge>
            )}
            {finished && (
              <Badge tone="success" dot>
                Finished
              </Badge>
            )}
            {watchedCount > 0 && <Badge tone="stream">{watchedCount} watched</Badge>}
            {savedCount > 0 && <Badge tone="success">{savedCount} saved</Badge>}
          </div>
          {entry.customName && entry.torrentName && entry.customName !== entry.torrentName ? (
            <p className="mt-1 truncate text-[11px] text-[var(--muted)]" title={entry.torrentName}>
              {entry.torrentName}
            </p>
          ) : null}
          {point && (
            <div className="mt-3 max-w-lg">
              <div className="flex items-center justify-between gap-3 text-[11px] text-[var(--muted)]">
                <span className="truncate font-mono" title={point.name}>
                  {point.name}
                </span>
                <span className="shrink-0 font-mono tabular">
                  {formatTime(point.progress.position)} / {formatTime(point.progress.duration)}
                </span>
              </div>
              <div className="mt-1.5">
                <ProgressBar
                  progress={fraction}
                  tone={finished ? 'success' : 'stream'}
                  height={5}
                />
              </div>
            </div>
          )}
        </div>

        <div className="hidden shrink-0 text-right sm:block">
          <p className="text-xs text-[var(--muted)]">{formatRelative(lastActivity)}</p>
          <p className="mt-0.5 text-[11px] text-[var(--faint)]">{formatDate(entry.addedAt)}</p>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {point ? (
            <Button
              variant="primary"
              size="sm"
              loading={resumeBusy}
              disabled={rowBusy}
              onClick={onResume}
            >
              <Play className="size-3.5" />
              Resume
            </Button>
          ) : null}
          <Button
            variant={point ? 'secondary' : 'primary'}
            size="sm"
            loading={openBusy}
            disabled={rowBusy}
            onClick={onOpen}
          >
            Reopen
            <ArrowUpRight className="size-3.5" />
          </Button>
          <div className="relative">
            <IconButton
              label="More history actions"
              size="sm"
              onClick={() => setMenuOpen(open => !open)}
              disabled={rowBusy}
            >
              <MoreHorizontal className="size-3.5" />
            </IconButton>
            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-10 z-30 w-44 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-1)] p-1 shadow-2xl"
              >
                {point && (
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Reset progress"
                    disabled={rowBusy}
                    onClick={() => {
                      setMenuOpen(false)
                      onResetProgress()
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-xs text-[var(--fg)] hover:bg-[var(--surface-2)]"
                  >
                    <RotateCcw className="size-3.5" />
                    Reset progress
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  aria-label={
                    entry.watched || entry.watchedFiles.length > 0
                      ? 'Mark unwatched'
                      : 'Mark watched'
                  }
                  disabled={rowBusy}
                  onClick={() => {
                    setMenuOpen(false)
                    onToggleWatched()
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-xs text-[var(--fg)] hover:bg-[var(--surface-2)]"
                >
                  <Check className="size-3.5" />
                  {entry.watched || entry.watchedFiles.length > 0
                    ? 'Mark unwatched'
                    : 'Mark watched'}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-label="Rename history entry"
                  disabled={rowBusy}
                  onClick={() => {
                    setMenuOpen(false)
                    onRename()
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-xs text-[var(--fg)] hover:bg-[var(--surface-2)]"
                >
                  <Pencil className="size-3.5" />
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-label="Delete history entry"
                  disabled={rowBusy}
                  onClick={() => {
                    setMenuOpen(false)
                    onDelete()
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-xs text-[var(--danger)] hover:bg-[var(--danger)]/10"
                >
                  <Trash2 className="size-3.5" />
                  Delete
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </m.article>
  )
}

export function HistoryPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const addToast = useAppStore(state => state.addToast)
  const setSession = useAppStore(state => state.setSession)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)

  const history = useQuery({ queryKey: ['history'], queryFn: api.history })
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [sort, setSort] = useState<HistorySort>('recent')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(() => new Set())
  const [renameTarget, setRenameTarget] = useState<HistoryEntry | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteTargets, setDeleteTargets] = useState<HistoryEntry[]>([])
  const [clearOpen, setClearOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const rows = useMemo<HistoryRowData[]>(() => {
    const list = [...(history.data ?? [])].reverse()
    return list.map(entry => {
      const point = resumePoint(entry)
      const fraction = point?.fraction ?? 0
      const lastActivity = Math.max(
        entry.addedAt,
        ...Object.values(entry.progress ?? {}).map(progress => progress.updatedAt),
      )
      return { entry, point, fraction, lastActivity }
    })
  }, [history.data])

  const total = rows.length
  const inProgressCount = rows.filter(row => isInProgress(row.point)).length
  const watchedCount = rows.filter(
    row => row.entry.watched || row.entry.watchedFiles.length > 0,
  ).length
  const savedCount = rows.filter(
    row => row.entry.downloaded || row.entry.downloadedFiles.length > 0,
  ).length

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = rows.filter(({ entry, point, fraction }) => {
      if (status === 'in-progress' && !isInProgress(point)) return false
      if (status === 'finished' && !(point && isFinished(fraction))) return false
      if (status === 'watched' && !(entry.watched || entry.watchedFiles.length > 0)) {
        return false
      }
      if (status === 'saved' && !(entry.downloaded || entry.downloadedFiles.length > 0)) {
        return false
      }
      if (!needle) return true
      const haystack = [
        displayName(entry),
        entry.torrentName,
        entry.url,
        ...entry.watchedFiles,
        ...entry.downloadedFiles,
        ...Object.keys(entry.progress ?? {}),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
    return list.sort((left, right) => {
      if (sort === 'recent') return right.lastActivity - left.lastActivity
      if (sort === 'oldest') return left.lastActivity - right.lastActivity
      if (sort === 'progress') {
        return right.fraction - left.fraction || right.lastActivity - left.lastActivity
      }
      return displayName(left.entry).localeCompare(displayName(right.entry))
    })
  }, [query, rows, sort, status])

  const selectedEntries = useMemo(
    () => rows.map(row => row.entry).filter(entry => selectedUrls.has(entry.url)),
    [rows, selectedUrls],
  )
  const allVisibleSelected =
    visible.length > 0 && visible.every(({ entry }) => selectedUrls.has(entry.url))

  const toggleSelected = (url: string) => {
    setSelectedUrls(current => {
      const next = new Set(current)
      if (next.has(url)) next.delete(url)
      else next.add(url)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    setSelectedUrls(current => {
      const next = new Set(current)
      if (allVisibleSelected) {
        for (const { entry } of visible) next.delete(entry.url)
      } else {
        for (const { entry } of visible) next.add(entry.url)
      }
      return next
    })
  }

  const toggleSelectMode = () => {
    setSelectMode(current => {
      if (current) setSelectedUrls(new Set())
      return !current
    })
  }

  const open = async (entry: HistoryEntry) => {
    setBusy(`open:${entry.url}`)
    try {
      const session = await api.openHistory(entry.url)
      setSession(session)
      navigate('/torrent')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not open torrent')
    } finally {
      setBusy(null)
    }
  }

  const resume = async (entry: HistoryEntry) => {
    const point = resumePoint(entry)
    if (!point) return
    setBusy(`resume:${entry.url}`)
    try {
      const session = await api.openHistory(entry.url)
      setSession(session)
      const base = point.name.split(/[\\/]/).pop()
      const file =
        session.files.find(item => item.name === point.name) ??
        session.files.find(item => item.name.split(/[\\/]/).pop() === base)
      if (!file) {
        addToast('warning', 'That file is no longer in the torrent')
        navigate('/torrent')
        return
      }
      const download = await api.watchFile(file.index)
      navigate(`/player?download=${download.id}`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not resume playback')
    } finally {
      setBusy(null)
    }
  }

  const refreshProgressQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ['history'] })
    void queryClient.invalidateQueries({ queryKey: ['continue-watching'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }

  const resetProgress = async (entry: HistoryEntry) => {
    setBusy(`reset:${entry.url}`)
    try {
      const previousProgress = { ...entry.progress }
      await api.resetProgress({ source: 'history', url: entry.url })
      await history.refetch()
      refreshProgressQueries()
      addToast('success', 'Progress reset', {
        label: 'Undo',
        onClick: () => {
          void (async () => {
            for (const [file, point] of Object.entries(previousProgress)) {
              await api.saveProgress(entry.url, file, point.position, point.duration)
            }
            await history.refetch()
            refreshProgressQueries()
            addToast('success', 'Progress restored')
          })().catch(error =>
            addToast(
              'error',
              error instanceof Error ? error.message : 'Could not restore progress',
            ),
          )
        },
      })
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not reset progress')
    } finally {
      setBusy(null)
    }
  }

  const toggleWatched = async (entry: HistoryEntry) => {
    const wasWatched = entry.watched || entry.watchedFiles.length > 0
    const next = !wasWatched
    const previousProgress = { ...entry.progress }
    setBusy(`watch:${entry.url}`)
    try {
      await api.setHistoryWatched(entry.url, next)
      await history.refetch()
      refreshProgressQueries()
      addToast('success', next ? 'Marked as watched' : 'Marked as unwatched', {
        label: 'Undo',
        onClick: () => {
          void (async () => {
            await api.setHistoryWatched(entry.url, wasWatched)
            for (const [file, point] of Object.entries(previousProgress)) {
              await api.saveProgress(entry.url, file, point.position, point.duration)
            }
            await history.refetch()
            refreshProgressQueries()
            addToast('success', 'Watched state restored')
          })().catch(error =>
            addToast(
              'error',
              error instanceof Error ? error.message : 'Could not restore watched state',
            ),
          )
        },
      })
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not update watched state')
    } finally {
      setBusy(null)
    }
  }

  const saveRename = async () => {
    if (!renameTarget || !renameValue.trim()) return
    setBusy('rename')
    try {
      await api.renameHistory(renameTarget.url, renameValue.trim())
      await history.refetch()
      setRenameTarget(null)
      addToast('success', 'History entry renamed')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not rename entry')
    } finally {
      setBusy(null)
    }
  }

  const removeTargets = async () => {
    if (deleteTargets.length === 0) return
    setBusy('delete')
    try {
      const urls = deleteTargets.map(entry => entry.url)
      const report =
        urls.length === 1
          ? await api.deleteHistory(urls[0]).then(() => ({ deleted: 1, failed: [] as string[] }))
          : await api.deleteHistoryEntries(urls)
      await history.refetch()
      const failed = new Set(report.failed)
      setSelectedUrls(
        current => new Set([...current].filter(url => !urls.includes(url) || failed.has(url))),
      )
      setDeleteTargets([])
      if (report.failed.length > 0) {
        addToast('warning', `Removed ${report.deleted}; ${report.failed.length} failed`)
      } else {
        addToast(
          'success',
          urls.length === 1 ? 'Removed from history' : `Removed ${urls.length} entries`,
        )
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not delete entries')
    } finally {
      setBusy(null)
    }
  }

  const clearHistory = async () => {
    setBusy('clear')
    try {
      const report = await api.clearHistory()
      await history.refetch()
      setClearOpen(false)
      setSelectedUrls(new Set())
      if (report.failed.length > 0) {
        addToast('warning', `Cleared ${report.deleted}; ${report.failed.length} failed`)
      } else {
        addToast(
          'success',
          report.deleted === 1
            ? 'Cleared 1 history entry'
            : `Cleared ${report.deleted} history entries`,
        )
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not clear history')
    } finally {
      setBusy(null)
    }
  }

  const resetFilters = () => {
    setQuery('')
    setStatus('all')
    setSort('recent')
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="History"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={total === 0}
              onClick={() => setClearOpen(true)}
            >
              <Trash2 className="size-4" />
              Clear history
            </Button>
            <Button variant="primary" size="sm" onClick={() => setAddTorrentOpen(true)}>
              <Download className="size-4" />
              Add torrent
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Entries
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{total}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            In progress
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">
            {inProgressCount}
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Watched
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{watchedCount}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Saved
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--success)]">{savedCount}</p>
        </div>
      </div>

      <div className="panel flex flex-wrap items-center gap-4 p-4">
        <SearchInput
          className="min-w-[240px] flex-1"
          value={query}
          onChange={setQuery}
          placeholder="Filter by title or file…"
          ariaLabel="Filter history"
        />
        <ToolbarSelect
          value={status}
          onChange={value => setStatus(value as StatusFilter)}
          ariaLabel="Filter by status"
          options={[
            { value: 'all', label: 'All entries' },
            { value: 'in-progress', label: 'In progress' },
            { value: 'finished', label: 'Finished' },
            { value: 'watched', label: 'Watched' },
            { value: 'saved', label: 'Saved' },
          ]}
        />
        <ToolbarSelect
          value={sort}
          onChange={value => setSort(value as HistorySort)}
          ariaLabel="Sort history"
          options={[
            { value: 'recent', label: 'Recent activity' },
            { value: 'oldest', label: 'Oldest activity' },
            { value: 'progress', label: 'Progress' },
            { value: 'name', label: 'Name A–Z' },
          ]}
        />
        <span className="text-xs text-[var(--muted)]">{visible.length} shown</span>
        <Button variant={selectMode ? 'primary' : 'secondary'} size="sm" onClick={toggleSelectMode}>
          {selectMode ? <X className="size-3.5" /> : <Check className="size-3.5" />}
          {selectMode ? 'Done' : 'Select'}
        </Button>
      </div>

      {selectMode && (
        <div className="panel flex flex-wrap items-center gap-3 px-4 py-3">
          <span className="text-[13px] font-medium text-[var(--fg)]">
            {selectedUrls.size} selected
          </span>
          <Button variant="secondary" size="sm" onClick={toggleSelectAllVisible}>
            {allVisibleSelected ? 'Clear shown' : 'Select all shown'}
          </Button>
          {selectedUrls.size > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setSelectedUrls(new Set())}>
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

      {history.isLoading && <SkeletonRows count={5} />}

      {history.isError && (
        <EmptyState
          icon={<Clock3 className="size-6" />}
          title="Could not read history"
          description={
            history.error instanceof Error ? history.error.message : 'The daemon did not respond.'
          }
          action={
            <Button variant="secondary" onClick={() => void history.refetch()}>
              Try again
            </Button>
          }
        />
      )}

      {!history.isLoading && !history.isError && total === 0 && (
        <EmptyState
          icon={<Clock3 className="size-6" />}
          title="No history"
          description="Opened torrents appear here."
          action={
            <Button variant="secondary" onClick={() => setAddTorrentOpen(true)}>
              Add torrent
            </Button>
          }
        />
      )}

      {!history.isLoading && !history.isError && total > 0 && visible.length === 0 && (
        <EmptyState
          icon={<Search className="size-6" />}
          title="No matching history"
          description="Try a different search or status filter."
          action={
            <Button variant="secondary" onClick={resetFilters}>
              Clear filters
            </Button>
          }
        />
      )}

      {visible.length > 0 && (
        <div className="space-y-3">
          {visible.map(({ entry, point }) => (
            <HistoryRow
              key={entry.url}
              entry={entry}
              point={point}
              selected={selectedUrls.has(entry.url)}
              selectMode={selectMode}
              busy={busy}
              onToggleSelect={() => toggleSelected(entry.url)}
              onOpen={() => void open(entry)}
              onResume={() => void resume(entry)}
              onResetProgress={() => void resetProgress(entry)}
              onToggleWatched={() => void toggleWatched(entry)}
              onRename={() => {
                setRenameTarget(entry)
                setRenameValue(displayName(entry))
              }}
              onDelete={() => setDeleteTargets([entry])}
            />
          ))}
        </div>
      )}

      <Modal
        open={renameTarget !== null}
        onOpenChange={open => {
          if (!open) setRenameTarget(null)
        }}
        title="Rename history entry"
        description="This only changes the display name in twatch. The torrent URL is untouched."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy === 'rename'} onClick={() => void saveRename()}>
              Save name
            </Button>
          </>
        }
      >
        <input
          value={renameValue}
          onChange={event => setRenameValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') void saveRename()
          }}
          autoFocus
          className="input"
          aria-label="History display name"
        />
      </Modal>

      <Modal
        open={deleteTargets.length > 0}
        onOpenChange={open => {
          if (!open) setDeleteTargets([])
        }}
        title={
          deleteTargets.length === 1
            ? 'Remove from history?'
            : `Remove ${deleteTargets.length} entries from history?`
        }
        description="The files on disk are not touched. You can add the torrent again later with its magnet."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTargets([])}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy === 'delete'}
              onClick={() => void removeTargets()}
            >
              <Trash2 className="size-4" />
              {deleteTargets.length === 1 ? 'Remove entry' : 'Remove entries'}
            </Button>
          </>
        }
      >
        {deleteTargets.length === 1 ? (
          <p className="truncate text-sm text-[var(--fg)]">
            {deleteTargets[0] ? displayName(deleteTargets[0]) : ''}
          </p>
        ) : (
          <ul className="max-h-64 space-y-1.5 overflow-y-auto text-xs text-[var(--muted)]">
            {deleteTargets.slice(0, 20).map(entry => (
              <li key={entry.url} className="truncate">
                {displayName(entry)}
              </li>
            ))}
            {deleteTargets.length > 20 && <li>+{deleteTargets.length - 20} more</li>}
          </ul>
        )}
      </Modal>

      <Modal
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="Clear all history?"
        description="This removes all history entries and resume points. Files on disk are not touched."
        footer={
          <>
            <Button variant="ghost" onClick={() => setClearOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy === 'clear'} onClick={() => void clearHistory()}>
              <Trash2 className="size-4" />
              Clear history
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--fg)]">
          This will remove {total} {total === 1 ? 'entry' : 'entries'} from history.
        </p>
      </Modal>
    </div>
  )
}
