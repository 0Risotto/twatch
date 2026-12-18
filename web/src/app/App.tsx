import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MotionConfig } from 'motion/react'

import { useUiStore } from '@/store/ui'

import { TooltipProvider } from '@/components/ui/Tooltip'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { BookPage } from '@/pages/BookPage'
import { DownloadsPage } from '@/pages/DownloadsPage'
import { HistoryPage } from '@/pages/HistoryPage'
import { HomePage } from '@/pages/HomePage'
import { LibraryPage } from '@/pages/LibraryPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { PlayerPage } from '@/pages/PlayerPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { TorrentPage } from '@/pages/TorrentPage'

import { Shell } from './Shell'
import { ToastViewport } from './ToastViewport'
import { useLive, useThemeSync } from './useLive'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
  },
})

function LegacySearchRedirect() {
  const location = useLocation()
  return <Navigate to={{ pathname: '/', search: location.search }} replace />
}

function AppShell() {
  useLive()
  useThemeSync()
  const motion = useUiStore(state => state.motion)

  return (
    <MotionConfig reducedMotion={motion === 'reduced' ? 'always' : 'user'}>
      <BrowserRouter>
        <PlaybackProvider>
          <Routes>
            <Route path="player" element={<PlayerPage />} />
            <Route element={<Shell />}>
              <Route index element={<HomePage />} />
              <Route path="catalog" element={<Navigate to="/" replace />} />
              <Route path="book" element={<BookPage />} />
              <Route path="search" element={<LegacySearchRedirect />} />
              <Route path="torrent" element={<TorrentPage />} />
              <Route path="downloads" element={<DownloadsPage />} />
              <Route path="library" element={<LibraryPage />} />
              <Route path="history" element={<HistoryPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </PlaybackProvider>
      </BrowserRouter>
      <ToastViewport />
    </MotionConfig>
  )
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={350}>
        <AppShell />
      </TooltipProvider>
    </QueryClientProvider>
  )
}
