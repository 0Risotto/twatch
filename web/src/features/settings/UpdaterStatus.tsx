import {
  CheckCircle2,
  CircleAlert,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { formatBytes, formatSpeed } from '@/lib/format'
import { releaseUrl, useUpdater } from '@/lib/updater'

import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ProgressBar } from '@/components/ui/ProgressBar'

import { SettingsSection } from './SettingsSection'

function ReleaseLink({ version }: { version?: string | null }) {
  return (
    <a
      href={releaseUrl(version)}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
    >
      View release
      <ExternalLink className="size-3" />
    </a>
  )
}

function lastChecked(checkedAt: number | null): string | null {
  if (!checkedAt) return null
  return `Last checked ${new Date(checkedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`
}

export function UpdaterStatus() {
  const updater = useUpdater()
  const { state, actionError } = updater

  let content: ReactNode
  if (!updater.supported) {
    content = (
      <div className="space-y-2 text-xs leading-relaxed text-[var(--muted)]">
        <p>Automatic updates are available in the packaged desktop app.</p>
        <ReleaseLink />
      </div>
    )
  } else if (!state) {
    content = <p className="text-xs text-[var(--muted)]">Loading update status…</p>
  } else if (state.status === 'disabled') {
    const message =
      state.reason === 'managed'
        ? `Updates are managed by ${state.managedBy ?? 'your system package manager'}. Update through your package manager or flake input.`
        : state.reason === 'development'
          ? 'Automatic updates are disabled in development builds.'
          : state.reason === 'portable'
            ? 'This portable build updates manually. Download new releases from GitHub.'
            : state.reason === 'unavailable'
              ? 'The update service could not start in this build.'
              : 'Self-update is not available for this build. Download new releases from GitHub.'
    content = (
      <div className="space-y-2 text-xs leading-relaxed text-[var(--muted)]">
        <p>{message}</p>
        {state.reason === 'managed' && (
          <p className="text-[11px] text-[var(--faint)]">
            NixOS and package-manager installs stay immutable and are not replaced by twatch.
          </p>
        )}
        {state.reason === 'unavailable' && state.message && (
          <p className="text-[var(--danger)]">{state.message}</p>
        )}
        <ReleaseLink />
      </div>
    )
  } else if (state.status === 'available' || state.status === 'downloading') {
    const downloading = state.status === 'downloading'
    content = (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">Update available</Badge>
          <span className="text-sm font-semibold text-[var(--fg)]">twatch v{state.version}</span>
          <div className="ml-auto">
            <ReleaseLink version={state.version} />
          </div>
        </div>
        {downloading ? (
          <div className="space-y-2">
            <ProgressBar
              progress={Math.min(1, Math.max(0, (state.progress ?? 0) / 100))}
              height={7}
              tone="accent"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
              <span>{Math.round(state.progress ?? 0)}% downloaded</span>
              <span>
                {state.transferred != null && state.total != null
                  ? `${formatBytes(state.transferred)} / ${formatBytes(state.total)}`
                  : ''}
                {state.bytesPerSecond != null && state.bytesPerSecond > 0
                  ? ` · ${formatSpeed(state.bytesPerSecond)}`
                  : ''}
              </span>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" onClick={() => void updater.download()}>
              <Download className="size-3.5" />
              Download update
            </Button>
            <span className="text-[11px] text-[var(--muted)]">
              Download runs in the background; you choose when to restart.
            </span>
          </div>
        )}
      </div>
    )
  } else if (state.status === 'downloaded' || state.status === 'installing') {
    const installing = state.status === 'installing'
    content = (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="success">Ready to install</Badge>
          <span className="text-sm font-semibold text-[var(--fg)]">twatch v{state.version}</span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--muted)]">
          Restart twatch to finish updating. The update also installs when you quit the app
          normally.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            loading={installing}
            disabled={installing}
            onClick={() => void updater.install()}
          >
            <RotateCw className="size-3.5" />
            {installing ? 'Restarting…' : 'Restart to update'}
          </Button>
          <ReleaseLink version={state.version} />
        </div>
      </div>
    )
  } else if (state.status === 'checking') {
    content = (
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
        <RefreshCw className="size-4 animate-spin text-[var(--accent)]" />
        Checking for updates…
      </div>
    )
  } else if (state.status === 'not-available') {
    content = (
      <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
        <CheckCircle2 className="size-4 text-[var(--success)]" />
        <span>You’re up to date.</span>
      </div>
    )
  } else if (state.status === 'error') {
    content = (
      <div className="flex items-start gap-2 rounded-[9px] border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2.5 text-xs text-[var(--danger)]">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span>{state.message ?? 'Could not check for updates.'}</span>
      </div>
    )
  } else {
    content = <p className="text-xs text-[var(--muted)]">You’re on v{state.currentVersion}.</p>
  }

  return (
    <SettingsSection
      id="updates"
      icon={<RefreshCw className="size-4" />}
      title="Updates"
      description="Desktop app updates."
      action={
        state && state.status !== 'disabled' ? (
          <Badge
            tone={
              state.status === 'error'
                ? 'danger'
                : state.status === 'downloaded'
                  ? 'success'
                  : 'neutral'
            }
          >
            {state.status === 'not-available'
              ? 'Up to date'
              : state.status === 'downloaded' || state.status === 'installing'
                ? 'Ready'
                : state.status === 'error'
                  ? 'Error'
                  : 'Automatic'}
          </Badge>
        ) : undefined
      }
    >
      <div className="space-y-3">
        {content}
        {actionError && (
          <p className="rounded-[9px] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
            {actionError}
          </p>
        )}
        {state &&
          state.status !== 'disabled' &&
          state.canCheck &&
          !['available', 'downloading', 'downloaded', 'installing'].includes(state.status) && (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-soft)] pt-3">
              <span className="text-[11px] text-[var(--faint)]">
                {lastChecked(state.checkedAt) ?? 'Updates are checked automatically.'}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={!state.canCheck}
                onClick={() => void updater.check()}
              >
                <RefreshCw className="size-3.5" />
                {state.status === 'not-available' || state.status === 'error'
                  ? 'Check again'
                  : 'Check for updates'}
              </Button>
            </div>
          )}
      </div>
    </SettingsSection>
  )
}
