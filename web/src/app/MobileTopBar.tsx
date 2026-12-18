import { useNavigate } from 'react-router-dom'

import { Command, Plus, Radio } from 'lucide-react'

import { useUiStore } from '@/store/ui'

import { Button, IconButton } from '@/components/ui/Button'

export function MobileTopBar() {
  const navigate = useNavigate()
  const setCommandOpen = useUiStore(state => state.setCommandOpen)
  const setActivityOpen = useUiStore(state => state.setActivityOpen)
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)
  const activityOpen = useUiStore(state => state.activityOpen)

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-[var(--border-soft)] bg-[var(--bg)] px-4 md:hidden">
      <button
        type="button"
        aria-label="twatch home"
        onClick={() => navigate('/')}
        className="flex items-center gap-2.5 rounded-[10px] text-left transition hover:opacity-80"
      >
        <img src="/tv_ghost_logo.svg" alt="" className="size-8 light:invert" />
        <span className="font-semibold tracking-[-0.03em]">twatch</span>
      </button>

      <div className="ml-auto flex items-center gap-1.5">
        <IconButton
          label={activityOpen ? 'Close activity' : 'Open activity'}
          aria-pressed={activityOpen}
          size="sm"
          onClick={() => setActivityOpen(!activityOpen)}
        >
          <Radio className="size-4" />
        </IconButton>
        <IconButton label="Open command palette" size="sm" onClick={() => setCommandOpen(true)}>
          <Command className="size-4" />
        </IconButton>
        <Button
          variant="primary"
          size="sm"
          aria-label="Add torrent"
          onClick={() => setAddTorrentOpen(true)}
          className="h-9 px-3"
        >
          <Plus className="size-4" />
        </Button>
      </div>
    </header>
  )
}
