import { useEffect, useState } from 'react'

import { ArrowUpRight, Download, RotateCw, X } from 'lucide-react'

import { releaseUrl, type UpdaterController, useUpdater } from '@/lib/updater'

import { Button } from '@/components/ui/Button'

import { useUpdateNotice } from './useUpdateNotice'

const DISMISS_KEY = 'twatch.update-dismissed'

function readDismissed(version: string): boolean {
  try {
    return window.localStorage.getItem(`${DISMISS_KEY}:${version}`) === '1'
  } catch {
    return false
  }
}

function BrowserUpdateNotice() {
  const { release, dismiss } = useUpdateNotice()
  if (!release) return null

  return (
    <div className="relative z-10 flex flex-wrap items-center gap-2 border-b border-[var(--border-soft)] bg-[color-mix(in_srgb,var(--accent)_8%,var(--surface))] px-4 py-2 text-xs sm:px-6 lg:px-8">
      <Download className="size-3.5 text-[var(--accent)]" />
      <span className="font-semibold text-[var(--fg)]">twatch v{release.version} is available</span>
      <a
        href={release.url}
        target="_blank"
        rel="noreferrer"
        className="ml-auto inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
      >
        View release
        <ArrowUpRight className="size-3.5" />
      </a>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss update notice"
        className="rounded-[2px] p-1 text-[var(--muted)] transition hover:bg-[var(--hover)] hover:text-[var(--fg)]"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

function ElectronUpdateNotice({ updater }: { updater: UpdaterController }) {
  const { state } = updater
  const version = state?.version ?? null
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)

  useEffect(() => {
    if (version && readDismissed(version)) setDismissedVersion(version)
  }, [version])

  if (!state || !version) return null
  if (!['available', 'downloading', 'downloaded', 'installing'].includes(state.status)) return null
  if (dismissedVersion === version) return null

  const dismiss = () => {
    try {
      window.localStorage.setItem(`${DISMISS_KEY}:${version}`, '1')
    } catch {
      // Best-effort dismissal.
    }
    setDismissedVersion(version)
  }
  const downloading = state.status === 'downloading'
  const downloaded = state.status === 'downloaded' || state.status === 'installing'
  const installing = state.status === 'installing'

  return (
    <div className="relative z-10 flex flex-wrap items-center gap-2 border-b border-[var(--border-soft)] bg-[color-mix(in_srgb,var(--accent)_8%,var(--surface))] px-4 py-2 text-xs sm:px-6 lg:px-8">
      {downloaded ? (
        <RotateCw className="size-3.5 text-[var(--accent)]" />
      ) : (
        <Download className="size-3.5 text-[var(--accent)]" />
      )}
      <span className="font-semibold text-[var(--fg)]">
        {state.status === 'available' && `twatch v${version} is available`}
        {downloading && `Downloading twatch v${version} · ${Math.round(state.progress ?? 0)}%`}
        {downloaded && `twatch v${version} is ready to install`}
      </span>
      <div className="ml-auto flex items-center gap-2">
        {state.status === 'available' && (
          <>
            <a
              href={releaseUrl(version)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
            >
              Release notes
              <ArrowUpRight className="size-3.5" />
            </a>
            <Button variant="primary" size="sm" onClick={() => void updater.download()}>
              Download update
            </Button>
          </>
        )}
        {downloaded && (
          <Button
            variant="primary"
            size="sm"
            loading={installing}
            disabled={installing}
            onClick={() => void updater.install()}
          >
            {installing ? 'Restarting…' : 'Restart to update'}
          </Button>
        )}
        {!installing && (
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss update notice"
            className="rounded-[2px] p-1 text-[var(--muted)] transition hover:bg-[var(--hover)] hover:text-[var(--fg)]"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}

export function UpdateNotice() {
  const updater = useUpdater()
  if (!updater.supported) return <BrowserUpdateNotice />
  if (!updater.state) return null
  if (updater.state.status === 'disabled') return <BrowserUpdateNotice />
  return <ElectronUpdateNotice updater={updater} />
}
