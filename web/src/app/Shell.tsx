import { Outlet, useLocation } from 'react-router-dom'

import { AnimatePresence, motion } from 'motion/react'

import { pageVariants } from '@/lib/motion'

import { ErrorBoundary } from '@/components/ErrorBoundary'

import { AddTorrentDialog } from '@/features/torrent/AddTorrentDialog'

import { ActivityPanel } from './ActivityPanel'
import { CommandPalette } from './CommandPalette'
import { MobileTopBar } from './MobileTopBar'
import { MobileNav, NavRail } from './NavRail'
import { ShortcutsHelp } from './ShortcutsHelp'
import { UpdateNotice } from './UpdateNotice'
import { useGlobalShortcuts } from './useGlobalShortcuts'

export function Shell() {
  const location = useLocation()
  useGlobalShortcuts()

  return (
    <div className="relative flex min-h-screen">
      <NavRail />
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <MobileTopBar />
        <UpdateNotice />
        <div className="mx-auto flex w-full max-w-[1600px] flex-1 gap-6 px-5 pb-32 pt-6 sm:px-8 lg:px-12 lg:pb-16 lg:pt-8">
          <main className="min-w-0 flex-1">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={location.pathname}
                variants={pageVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                className="min-h-full"
              >
                <ErrorBoundary key={location.pathname}>
                  <Outlet />
                </ErrorBoundary>
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        <MobileNav />
      </div>
      <ActivityPanel />
      <AddTorrentDialog />
      <CommandPalette />
      <ShortcutsHelp />
    </div>
  )
}
