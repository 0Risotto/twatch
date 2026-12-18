import { Link } from 'react-router-dom'

import { ArrowDownToLine, ArrowUpRight, Radio, Server, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'

import { formatBytes, formatEta, formatSpeed } from '@/lib/format'
import { drawerFromRight } from '@/lib/motion'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button, IconButton } from '@/components/ui/Button'
import { ProgressBar } from '@/components/ui/Progress'
import { StatusDot } from '@/components/ui/StatusDot'

import { CoverArt } from '@/components/CoverArt'

export function ActivityPanel() {
  const open = useUiStore(state => state.activityOpen)
  const setOpen = useUiStore(state => state.setActivityOpen)
  const downloads = useAppStore(state => state.downloads)
  const connected = useAppStore(state => state.connected)
  const bootstrap = useAppStore(state => state.bootstrap)

  const active = downloads
    .filter(download => ['starting', 'downloading', 'streaming', 'paused'].includes(download.state))
    .slice(0, 5)

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-[color-mix(in_srgb,var(--bg)_42%,transparent)] backdrop-blur-[2px]"
            onClick={() => setOpen(false)}
          />
          <motion.aside
            variants={drawerFromRight}
            initial="initial"
            animate="animate"
            exit="exit"
            className="fixed right-0 top-[72px] z-50 flex h-[calc(100vh-72px)] w-[min(400px,100vw)] flex-col border-l border-[var(--border-soft)] bg-[var(--surface)] shadow-[var(--shadow-float)]"
            aria-label="Activity and engine"
          >
            <header className="flex items-center justify-between border-b border-[var(--border-soft)] px-5 py-4">
              <div className="flex items-center gap-2">
                <Radio className="size-4 text-[var(--accent)]" />
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-[0.1em] text-[var(--muted-strong)]">
                    Activity
                  </h2>
                  <p className="mt-0.5 text-[10px] text-[var(--faint)]">
                    Transfers and engine status
                  </p>
                </div>
              </div>
              <IconButton label="Close activity" size="sm" onClick={() => setOpen(false)}>
                <X className="size-4" />
              </IconButton>
            </header>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              <section className="panel overflow-hidden">
                <header className="flex items-center justify-between border-b border-[var(--border-soft)] px-4 py-3">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--muted-strong)]">
                    Transfers
                  </span>
                  <Link
                    to="/downloads"
                    onClick={() => setOpen(false)}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)] transition hover:text-[var(--accent)]"
                  >
                    All
                    <ArrowUpRight className="size-3" />
                  </Link>
                </header>
                <div className="space-y-1 p-2">
                  {active.length === 0 && (
                    <div className="px-2 py-6 text-center">
                      <ArrowDownToLine className="mx-auto mb-2 size-5 text-[var(--faint)]" />
                      <p className="text-xs text-[var(--muted)]">Nothing downloading</p>
                      <Link
                        to="/search"
                        onClick={() => setOpen(false)}
                        className="mt-1 inline-block text-[11px] font-semibold text-[var(--accent)] hover:underline"
                      >
                        Find something to watch
                      </Link>
                    </div>
                  )}
                  {active.map(download => (
                    <Link
                      key={download.id}
                      to="/downloads"
                      onClick={() => setOpen(false)}
                      className="block rounded-[10px] px-3 py-2.5 transition hover:bg-[var(--hover)]"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium text-[var(--fg)]">
                          <CoverArt
                            title={download.torrentName}
                            className="h-8 w-[22px] shrink-0 rounded-[1px]"
                          />
                          <span className="truncate">{download.label}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] tabular text-[var(--muted)]">
                          {Math.round(download.progress * 100)}%
                        </span>
                      </div>
                      <ProgressBar
                        progress={download.progress}
                        height={4}
                        tone={
                          download.isStreaming
                            ? 'stream'
                            : download.state === 'completed'
                              ? 'success'
                              : 'accent'
                        }
                      />
                      <div className="mt-1 flex items-center justify-between font-mono text-[9px] tabular text-[var(--faint)]">
                        <span>{formatSpeed(download.speed)}</span>
                        <span>{formatEta(download.etaSeconds)}</span>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>

              <section className="panel overflow-hidden">
                <header className="flex items-center gap-2 border-b border-[var(--border-soft)] px-3 py-2.5">
                  <Server className="size-3.5 text-[var(--muted)]" />
                  <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--muted-strong)]">
                    Engine
                  </span>
                </header>
                <dl className="space-y-2 px-4 py-3 text-[11px]">
                  <div className="flex items-center justify-between">
                    <dt className="text-[var(--muted)]">Connection</dt>
                    <dd className="flex items-center gap-1.5 font-semibold text-[var(--fg)]">
                      <StatusDot tone={connected ? 'success' : 'danger'} pulse={connected} />
                      {connected ? 'Live' : 'Offline'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-[var(--muted)]">Downloads</dt>
                    <dd className="font-mono tabular text-[var(--fg)]">{downloads.length}</dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-[var(--muted)]">Engine used</dt>
                    <dd className="font-mono tabular text-[var(--fg)]">
                      {formatBytes(
                        downloads.reduce((sum, download) => sum + download.downloaded, 0),
                      )}
                    </dd>
                  </div>
                  {bootstrap && (
                    <div className="flex items-center justify-between">
                      <dt className="text-[var(--muted)]">Version</dt>
                      <dd className="font-mono tabular text-[var(--fg)]">{bootstrap.version}</dd>
                    </div>
                  )}
                </dl>
                <div className="border-t border-[var(--border-soft)] p-3">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={() => setOpen(false)}
                  >
                    Close panel
                  </Button>
                </div>
              </section>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  )
}
