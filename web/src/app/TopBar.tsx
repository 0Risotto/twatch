import { useMemo } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { Command, Plus, Radio, Search } from 'lucide-react'

import { commandKeyLabel } from '@/lib/platform'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button, IconButton } from '@/components/ui/Button'

export function TopBar() {
  const location = useLocation()
  const navigate = useNavigate()
  const downloads = useAppStore(state => state.downloads)
  const session = useAppStore(state => state.session)
  const setCommandOpen = useUiStore(state => state.setCommandOpen)
  const setActivityOpen = useUiStore(state => state.setActivityOpen)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)
  const activityOpen = useUiStore(state => state.activityOpen)

  const totalSpeed = useMemo(
    () =>
      downloads
        .filter(download => download.state === 'downloading' || download.state === 'streaming')
        .reduce((sum, download) => sum + download.speed, 0),
    [downloads],
  )

  return (
    <header className="glass sticky top-0 z-30 flex h-[72px] items-center gap-3 border-x-0 border-t-0 px-5 sm:px-8 lg:px-12">
      <button
        type="button"
        aria-label="twatch home"
        onClick={() => navigate('/')}
        className="flex items-center gap-2.5 rounded-[10px] text-left transition hover:opacity-80 md:hidden"
      >
        <img src="/tv_ghost_logo.svg" alt="" className="size-9 light:invert" />
        <span className="font-semibold tracking-[-0.03em]">twatch</span>
      </button>

      {session && location.pathname === '/torrent' && (
        <span className="hidden min-w-0 max-w-[340px] truncate text-[13px] text-[var(--muted)] lg:inline">
          {session.name}
        </span>
      )}

      <div className="ml-auto flex items-center gap-2.5">
        {totalSpeed > 0 && (
          <span className="hidden font-mono text-xs tabular text-[var(--muted)] lg:inline">
            ↓ {formatSpeed(totalSpeed)}
          </span>
        )}

        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className="group hidden h-10 w-[260px] items-center gap-2.5 rounded-[10px] border border-[var(--border-soft)] bg-[color-mix(in_srgb,var(--surface)_55%,transparent)] px-3.5 text-left text-[13px] text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--fg)] sm:flex lg:w-[320px]"
        >
          <Search className="size-4" />
          <span className="flex-1">Jump to…</span>
          <span className="kbd">{commandKeyLabel}</span>
        </button>
        <IconButton
          label={activityOpen ? 'Close activity' : 'Open activity'}
          aria-pressed={activityOpen}
          onClick={() => setActivityOpen(!activityOpen)}
        >
          <Radio className="size-[18px]" />
        </IconButton>
        <IconButton
          label="Open command palette"
          onClick={() => setCommandOpen(true)}
          className="sm:hidden"
        >
          <Command className="size-[18px]" />
        </IconButton>
        <Button
          variant="primary"
          size="sm"
          aria-label="Add torrent"
          onClick={() => setAddTorrentOpen(true)}
          className="gap-1.5"
        >
          <Plus className="size-4" />
          <span className="hidden sm:inline">Add torrent</span>
        </Button>
      </div>
    </header>
  )
}

import { formatSpeed } from '@/lib/format'
