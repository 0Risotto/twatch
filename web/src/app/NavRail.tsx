import { NavLink, useLocation } from 'react-router-dom'

import {
  ArrowDownToLine,
  Clock3,
  Command,
  Home,
  LibraryBig,
  Play,
  Plus,
  Radio,
  Search,
  Settings,
} from 'lucide-react'
import { motion } from 'motion/react'

import { cn } from '@/lib/cn'
import { springs } from '@/lib/motion'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { IconButton } from '@/components/ui/Button'
import { Tooltip } from '@/components/ui/Tooltip'

export const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: Home, match: (path: string) => path === '/' },
  {
    to: '/search',
    label: 'Search',
    icon: Search,
    match: (path: string) => path.startsWith('/search'),
  },
  {
    to: '/downloads',
    label: 'Downloads',
    icon: ArrowDownToLine,
    match: (path: string) => path.startsWith('/downloads'),
  },
  {
    to: '/library',
    label: 'Library',
    icon: LibraryBig,
    match: (path: string) => path.startsWith('/library'),
  },
  {
    to: '/player',
    label: 'Player',
    icon: Play,
    match: (path: string) => path.startsWith('/player'),
  },
  {
    to: '/history',
    label: 'History',
    icon: Clock3,
    match: (path: string) => path.startsWith('/history'),
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: Settings,
    match: (path: string) => path.startsWith('/settings'),
  },
] as const

function Brand() {
  // Raw supplied mark: no tile, gradient, border, or shadow around it.
  return <img src="/tv_ghost_logo.svg" alt="twatch" className="size-11 light:invert" />
}

export function NavRail() {
  const location = useLocation()
  const activeDownloads = useAppStore(
    state =>
      state.downloads.filter(
        download => download.state !== 'completed' && download.state !== 'failed',
      ).length,
  )
  const setAddTorrentOpen = useUiStore(state => state.setAddTorrentOpen)
  const setCommandOpen = useUiStore(state => state.setCommandOpen)
  const setActivityOpen = useUiStore(state => state.setActivityOpen)
  const activityOpen = useUiStore(state => state.activityOpen)

  return (
    <aside className="sticky top-0 z-20 hidden h-screen w-[96px] shrink-0 self-start flex-col items-center border-r border-[var(--border-soft)] bg-[var(--bg)] py-5 md:flex">
      <NavLink to="/" aria-label="twatch home" className="mb-5">
        <Brand />
      </NavLink>

      <Tooltip content="Add torrent" side="right">
        <button
          type="button"
          aria-label="Add torrent"
          onClick={() => setAddTorrentOpen(true)}
          className="mb-4 flex h-[62px] w-[72px] shrink-0 flex-col items-center justify-center gap-1.5 rounded-[16px] bg-[var(--accent)] text-[11px] font-semibold text-[var(--accent-fg)] shadow-[var(--shadow-sm)] transition-[filter,transform] hover:brightness-110 active:scale-[0.98]"
        >
          <Plus className="size-5" strokeWidth={2.2} />
          <span>Add</span>
        </button>
      </Tooltip>

      <nav
        className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto px-2 py-1"
        aria-label="Main navigation"
      >
        {NAV_ITEMS.map(item => {
          const active = item.match(location.pathname)
          const Icon = item.icon
          const showCount = item.to === '/downloads' && activeDownloads > 0
          return (
            <Tooltip key={item.to} content={item.label} side="right">
              <NavLink
                to={item.to}
                className={cn(
                  'relative flex h-[62px] w-[72px] shrink-0 flex-col items-center justify-center gap-1.5 rounded-[16px] text-[11px] font-semibold tracking-wide transition-colors',
                  active ? 'text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg)]',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="nav-active"
                    className="absolute inset-0 rounded-[16px] border border-[var(--border-soft)] bg-[var(--surface-2)] shadow-[var(--shadow-sm)]"
                    transition={springs.layout}
                  />
                )}
                <span className="relative z-10 grid place-items-center">
                  <Icon className="size-5" strokeWidth={active ? 2.2 : 1.8} />
                  {showCount && (
                    <span className="absolute -right-3 -top-2 grid size-4 place-items-center rounded-full bg-[var(--accent)] text-[9px] font-bold text-[var(--accent-fg)]">
                      {activeDownloads > 9 ? '9+' : activeDownloads}
                    </span>
                  )}
                </span>
                <span className="relative z-10">{item.label}</span>
              </NavLink>
            </Tooltip>
          )
        })}
      </nav>

      <div className="flex flex-col items-center gap-2 pt-3">
        <div className="flex items-center gap-1.5">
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
        </div>
        <span className="font-mono text-[10px] text-[var(--faint)]">v0.1</span>
      </div>
    </aside>
  )
}

export function MobileNav() {
  const location = useLocation()
  const activeDownloads = useAppStore(
    state =>
      state.downloads.filter(
        download => download.state !== 'completed' && download.state !== 'failed',
      ).length,
  )
  return (
    <nav
      className="fixed inset-x-3 bottom-3 z-40 flex items-center justify-around rounded-[18px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-2 shadow-[var(--shadow-lg)] md:hidden"
      aria-label="Main navigation"
    >
      {NAV_ITEMS.map(item => {
        const active = item.match(location.pathname)
        const Icon = item.icon
        return (
          <NavLink
            key={item.to}
            to={item.to}
            className={cn(
              'relative flex h-12 min-w-10 flex-col items-center justify-center gap-1 rounded-[12px] px-1 text-[10px] font-semibold',
              active ? 'text-[var(--fg)]' : 'text-[var(--muted)]',
            )}
          >
            {active && (
              <motion.span
                layoutId="mobile-nav-active"
                className="absolute inset-0 rounded-[12px] bg-[var(--surface-2)]"
                transition={springs.layout}
              />
            )}
            <Icon className="relative z-10 size-5" />
            <span className="relative z-10">{item.label}</span>
            {item.to === '/downloads' && activeDownloads > 0 && (
              <span className="absolute right-1.5 top-1 size-1.5 rounded-full bg-[var(--accent)]" />
            )}
          </NavLink>
        )
      })}
    </nav>
  )
}
