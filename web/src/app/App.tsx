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
import { PartyJoinPage } from '@/pages/PartyJoinPage'
import { SearchPage } from '@/pages/SearchPage'

const BookPage = lazy(() =>
  import('@/pages/BookPage').then(module => ({ default: module.BookPage })),
)
const DownloadsPage = lazy(() =>
  import('@/pages/DownloadsPage').then(module => ({ default: module.DownloadsPage })),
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
const WatchlistPage = lazy(() =>
  import('@/pages/WatchlistPage').then(module => ({ default: module.WatchlistPage })),
)

function RouteFallback({ dark = false }: { dark?: boolean }) {
  if (dark) {
    return (
      <div className="grid min-h-dvh place-items-center bg-black text-[var(--muted)]" role="status">
        <Loader2 className="size-6 animate-spin" aria-label="Loading" />
      </div>
    )
  }
  return (
    <div className="space-y-5 py-2" role="status" aria-label="Loading">
      <div className="flex items-center gap-2.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--faint)]">
        <Loader2 className="size-3.5 animate-spin text-[var(--accent)]" />
        Loading
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, index) => (
          <div
            key={index}
            className="h-28 rounded-[var(--radius-lg)] border border-[var(--border-soft)] bg-[var(--surface-2)]"
          >
            <div className="shimmer h-full w-full rounded-[var(--radius-lg)] opacity-60" />
          </div>
        ))}
      </div>
    </div>
  )
}

function lazyPage(element: React.ReactNode) {
  return <Suspense fallback={<RouteFallback />}>{element}</Suspense>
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
            <Routes>
              <Route path="join/:code" element={<PartyJoinPage />} />
              <Route
                path="player"
                element={
                  <Suspense fallback={<RouteFallback dark />}>
                    <PlayerPage />
                  </Suspense>
                }
              />
              <Route element={<Shell />}>
                <Route index element={<HomePage />} />
                <Route path="catalog" element={<Navigate to="/" replace />} />
                <Route path="book" element={lazyPage(<BookPage />)} />
                <Route path="search" element={<SearchPage />} />
                <Route path="torrent" element={lazyPage(<TorrentPage />)} />
                <Route path="watchlist" element={lazyPage(<WatchlistPage />)} />
                <Route path="downloads" element={lazyPage(<DownloadsPage />)} />
                <Route path="library" element={lazyPage(<LibraryPage />)} />
                <Route path="history" element={<Navigate to="/library" replace />} />
                <Route path="settings" element={lazyPage(<SettingsPage />)} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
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
