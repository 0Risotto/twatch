import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { LazyMotion, MotionConfig } from 'motion/react'

import { useUiStore } from '@/store/ui'

import { TooltipProvider } from '@/components/ui/Tooltip'

import { PlaybackProvider } from '@/features/player/PlaybackProvider'

import { HomePage } from '@/pages/HomePage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { SearchPage } from '@/pages/SearchPage'

const BookPage = lazy(() =>
  import('@/pages/BookPage').then(module => ({ default: module.BookPage })),
)
const DownloadsPage = lazy(() =>
  import('@/pages/DownloadsPage').then(module => ({ default: module.DownloadsPage })),
)
const HistoryPage = lazy(() =>
  import('@/pages/HistoryPage').then(module => ({ default: module.HistoryPage })),
)
const LibraryPage = lazy(() =>
  import('@/pages/LibraryPage').then(module => ({ default: module.LibraryPage })),
)
const PlayerPage = lazy(() =>
  import('@/pages/PlayerPage').then(module => ({ default: module.PlayerPage })),
)
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then(module => ({ default: module.SettingsPage })),
)
const TorrentPage = lazy(() =>
  import('@/pages/TorrentPage').then(module => ({ default: module.TorrentPage })),
)

function RouteFallback() {
  return (
    <div className="grid min-h-[60vh] place-items-center text-[var(--muted)]" role="status">
      <Loader2 className="size-6 animate-spin" aria-label="Loading" />
    </div>
  )
}

import { Shell } from './Shell'
import { ToastViewport } from './ToastViewport'
import { useLive, useThemeSync } from './useLive'

const loadMotionFeatures = () => import('./motionFeatures').then(module => module.default)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      gcTime: 30 * 60_000,
    },
  },
})

function AppShell() {
  useLive()
  useThemeSync()
  const motion = useUiStore(state => state.motion)

  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <MotionConfig reducedMotion={motion === 'reduced' ? 'always' : 'user'}>
        <BrowserRouter>
          <PlaybackProvider>
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="player" element={<PlayerPage />} />
                <Route element={<Shell />}>
                  <Route index element={<HomePage />} />
                  <Route path="catalog" element={<Navigate to="/" replace />} />
                  <Route path="book" element={<BookPage />} />
                  <Route path="search" element={<SearchPage />} />
                  <Route path="torrent" element={<TorrentPage />} />
                  <Route path="downloads" element={<DownloadsPage />} />
                  <Route path="library" element={<LibraryPage />} />
                  <Route path="history" element={<HistoryPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Routes>
            </Suspense>
          </PlaybackProvider>
        </BrowserRouter>
        <ToastViewport />
      </MotionConfig>
    </LazyMotion>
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
