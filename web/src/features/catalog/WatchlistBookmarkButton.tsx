import { useState } from 'react'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, Loader2 } from 'lucide-react'

import type { CatalogItem } from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { errorMessage } from '@/lib/errors'
import { queryKeys } from '@/lib/queryKeys'

import { useAppStore } from '@/store/app'

export function watchlistKey(item: Pick<CatalogItem, 'pluginId' | 'type' | 'id'>): string {
  return `${item.pluginId}:${item.type}:${item.id}`
}

export function useWatchlistToggle(item: CatalogItem) {
  const queryClient = useQueryClient()
  const addToast = useAppStore(state => state.addToast)
  const [busy, setBusy] = useState(false)
  const watchlist = useQuery({
    queryKey: queryKeys.watchlist,
    queryFn: () => api.watchlist(),
    staleTime: 30_000,
  })
  const key = watchlistKey(item)
  const saved = (watchlist.data ?? []).some(entry => watchlistKey(entry.item) === key)

  const toggle = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (saved) {
        await api.removeFromWatchlist({
          pluginId: item.pluginId,
          type: item.type,
          id: item.id,
        })
        addToast('success', `Removed ${item.title} from watchlist`)
      } else {
        await api.addToWatchlist(item)
        addToast('success', `Added ${item.title} to watchlist`)
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.watchlist })
    } catch (error) {
      addToast('error', errorMessage(error, 'Could not update your watchlist'))
    } finally {
      setBusy(false)
    }
  }

  return { saved, busy, toggle }
}

export function WatchlistBookmarkButton({
  item,
  className,
  label,
  alwaysVisible = false,
}: {
  item: CatalogItem
  className?: string
  label?: string
  alwaysVisible?: boolean
}) {
  const { saved, busy, toggle } = useWatchlistToggle(item)
  const accessibleLabel = label ?? (saved ? 'Remove from watchlist' : 'Add to watchlist')

  return (
    <button
      type="button"
      aria-label={accessibleLabel}
      title={accessibleLabel}
      aria-pressed={saved}
      disabled={busy}
      onClick={event => {
        event.preventDefault()
        event.stopPropagation()
        void toggle()
      }}
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-none border-0 bg-transparent p-0 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)] transition-[opacity,color,transform] hover:scale-105 hover:text-white active:scale-95 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-wait disabled:opacity-50',
        saved || alwaysVisible
          ? 'opacity-100'
          : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
        className,
      )}
    >
      {busy ? (
        <Loader2 className="size-[18px] animate-spin" />
      ) : (
        <Bookmark className="size-[18px]" fill={saved ? 'currentColor' : 'none'} strokeWidth={2} />
      )}
    </button>
  )
}
