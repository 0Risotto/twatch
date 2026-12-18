import { type ReactNode, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import {
  ArrowDownToLine,
  Captions,
  Copy,
  Eye,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react'
import { motion } from 'motion/react'

import type { DownloadSnapshot } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fileKind, FileTypeIcon, previewLabel } from '@/lib/fileIcons'
import { formatBytes, formatEta, formatPercent, formatSpeed, pluralize } from '@/lib/format'
import { springs } from '@/lib/motion'

import { useAppStore } from '@/store/app'

import { Badge } from '@/components/ui/Badge'
import { Button, IconButton } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ProgressBar } from '@/components/ui/Progress'
import { SegmentedControl } from '@/components/ui/SegmentedControl'

import { CoverArt } from '@/components/CoverArt'
import { PageHeader, SectionHeader } from '@/components/PageHeader'

type Tab = 'active' | 'completed' | 'failed'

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

function DownloadCard({ download }: { download: DownloadSnapshot }) {
  const addToast = useAppStore(state => state.addToast)
  const removeDownload = useAppStore(state => state.optimisticRemoveDownload)
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const kind = fileKind(download.fileNames[0] ?? download.label)
  const previewable =
    download.media.kind === 'video' ||
    download.media.kind === 'audio' ||
    download.media.kind === 'image'
  const streamUrl = download.media.streamPath
  const PreviewIcon = download.media.kind === 'image' ? Eye : Play

  const call = async (name: string, action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(name)
    try {
      await action()
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Action failed')
    } finally {
      setBusy(null)
    }
  }

  const pause = () =>
    void call(download.state === 'paused' ? 'resume' : 'pause', () =>
      download.state === 'paused'
        ? api.resumeDownload(download.id)
        : api.pauseDownload(download.id),
    )

  const remove = () =>
    void call('remove', async () => {
      await api.removeDownload(download.id)
      removeDownload(download.id)
      addToast('success', 'Removed from activity')
    })

  const copyStream = async () => {
    if (!streamUrl) return
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${streamUrl}`)
      addToast('success', 'Stream URL copied')
    } catch {
      addToast('warning', 'Clipboard is unavailable')
    }
  }

  const eta =
    download.state === 'completed'
      ? 'Done'
      : download.state === 'paused'
        ? 'Paused'
        : download.state === 'failed'
          ? '—'
          : formatEta(download.etaSeconds)

  return (
    <motion.article
      layout
      transition={springs.smooth}
      className="panel overflow-hidden"
      data-download-id={download.id}
    >
      <div className="flex flex-col gap-5 p-5 sm:flex-row">
        <CoverArt
          title={download.torrentName}
          className="h-[156px] w-[104px] shrink-0 self-start sm:h-[192px] sm:w-32"
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold text-[var(--fg)]">
                <FileTypeIcon
                  name={download.fileNames[0] ?? download.label}
                  className="size-4 shrink-0 text-[var(--muted)]"
                />
                <span className="truncate">{download.label}</span>
              </h3>
              <p className="mt-1 truncate text-xs text-[var(--muted)]">{download.torrentName}</p>
            </div>
            {(download.subtitles?.length ?? 0) > 0 && (
              <Badge tone="neutral" className="shrink-0">
                <Captions className="size-3" />
                {download.subtitles?.length ?? 0} CC
              </Badge>
            )}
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

          <div className="mt-4 grid grid-cols-3 gap-4 border-t border-[var(--border-soft)] pt-4">
            <Metric
              label="Speed"
              value={formatSpeed(download.speed)}
              detail={pluralize(download.peers, 'peer')}
              valueClassName={download.speed > 0 ? 'text-[var(--success)]' : undefined}
            />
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
        <IconButton label="Remove from activity" size="sm" onClick={remove} className="ml-auto">
          <Trash2 className="size-3.5" />
        </IconButton>
      </div>
    </motion.article>
  )
}

export function DownloadsPage() {
  const downloads = useAppStore(state => state.downloads)
  const [tab, setTab] = useState<Tab>('active')

  const active = downloads.filter(download =>
    ['starting', 'downloading', 'streaming', 'paused'].includes(download.state),
  )
  const completed = downloads.filter(download => download.state === 'completed')
  const failed = downloads.filter(download => download.state === 'failed')
  const totalSpeed = active.reduce((sum, download) => sum + download.speed, 0)
  const visible = tab === 'active' ? active : tab === 'completed' ? completed : failed

  return (
    <div className="space-y-8">
      <PageHeader
        title="Downloads"
        actions={
          <Link to="/search" className="btn btn-primary">
            <Search className="size-4" />
            Search
          </Link>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Down speed
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--success)]">
            {formatSpeed(totalSpeed)}
          </p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Active
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--accent)]">{active.length}</p>
        </div>
        <div className="panel px-5 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
            Completed
          </p>
          <p className="mt-1.5 font-mono text-base tabular text-[var(--fg)]">{completed.length}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <SegmentedControl
          options={[
            { value: 'active', label: `Active ${active.length}` },
            { value: 'completed', label: `Completed ${completed.length}` },
            { value: 'failed', label: `Failed ${failed.length}` },
          ]}
          value={tab}
          onChange={value => setTab(value as Tab)}
        />
        <span className="text-xs text-[var(--muted)]">
          {active.length ? `${formatSpeed(totalSpeed)} total` : 'Idle'}
        </span>
      </div>

      <SectionHeader
        title={tab === 'active' ? 'Active transfers' : tab === 'completed' ? 'Completed' : 'Failed'}
        hint={
          tab === 'active'
            ? 'Pause, resume, or open files while downloading.'
            : tab === 'completed'
              ? 'Completed files stay on disk.'
              : 'Failed downloads can be removed.'
        }
      />

      {visible.length === 0 ? (
        <EmptyState
          icon={<ArrowDownToLine className="size-6" />}
          title={
            tab === 'active'
              ? 'No active downloads'
              : tab === 'completed'
                ? 'No completed downloads'
                : 'No failed downloads'
          }
          description={
            tab === 'active'
              ? 'Downloading and streaming files appear here.'
              : tab === 'completed'
                ? 'Completed downloads appear here.'
                : 'Failed downloads appear here.'
          }
          action={
            <Link to="/search" className="btn btn-secondary">
              <Search className="size-4" />
              Search
            </Link>
          }
        />
      ) : (
        <motion.div layout className={cn('grid gap-4', tab === 'active' && 'xl:grid-cols-2')}>
          {visible.map(download => (
            <DownloadCard key={download.id} download={download} />
          ))}
        </motion.div>
      )}
    </div>
  )
}
