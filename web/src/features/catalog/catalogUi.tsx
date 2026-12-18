import { useEffect, useState } from 'react'

import { BookOpen, Disc3, Film, Gamepad2, Sparkles, Tv } from 'lucide-react'
import { motion } from 'motion/react'

import type { CatalogItem, MediaType, PluginSummary } from '@/types/api'

import { cn } from '@/lib/cn'
import { riseItem } from '@/lib/motion'

import { Badge } from '@/components/ui/Badge'

import { CoverArt } from '@/components/CoverArt'

export const TYPE_FILTERS: Array<{ value: MediaType | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'movie', label: 'Movies' },
  { value: 'series', label: 'Shows' },
  { value: 'anime', label: 'Anime' },
  { value: 'book', label: 'Books' },
  { value: 'music', label: 'Music' },
  { value: 'game', label: 'Games' },
]

export const TYPE_ICONS: Record<MediaType, React.ReactNode> = {
  movie: <Film className="size-3" />,
  series: <Tv className="size-3" />,
  anime: <Sparkles className="size-3" />,
  book: <BookOpen className="size-3" />,
  music: <Disc3 className="size-3" />,
  game: <Gamepad2 className="size-3" />,
}

export function typeLabel(type: MediaType): string {
  return {
    movie: 'Movie',
    series: 'Show',
    anime: 'Anime',
    book: 'Book',
    music: 'Music',
    game: 'Game',
  }[type]
}

export function byline(item: CatalogItem): string | null {
  if (item.authors.length) return item.authors.join(', ')
  if (item.artists.length)
    return item.album ? `${item.artists.join(', ')} · ${item.album}` : item.artists.join(', ')
  return null
}

export function pluginName(plugins: PluginSummary[] | undefined, id: string): string {
  if (id === 'local') return 'Local library'
  return plugins?.find(plugin => plugin.id === id)?.name ?? id
}

export function CatalogPoster({ item, className }: { item: CatalogItem; className?: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [item.artwork.poster])
  if (item.artwork.poster && !failed) {
    return (
      <div
        className={cn(
          'relative overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface-2)]',
          className,
        )}
      >
        <img
          src={item.artwork.poster}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      </div>
    )
  }
  return <CoverArt title={item.title} kind={item.type} className={className} />
}

export function CatalogResultCard({
  item,
  plugins,
  onOpen,
}: {
  item: CatalogItem
  plugins: PluginSummary[] | undefined
  onOpen: (item: CatalogItem) => void
}) {
  const creators = byline(item)
  return (
    <motion.button
      variants={riseItem}
      type="button"
      onClick={() => onOpen(item)}
      className="panel panel-hover group flex min-w-0 gap-4 overflow-hidden p-4 text-left"
    >
      <CatalogPoster item={item} className="h-[150px] w-[102px] shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="mb-2.5 flex flex-wrap items-center gap-2">
          <Badge tone="accent">
            {TYPE_ICONS[item.type]}
            {typeLabel(item.type)}
          </Badge>
          {item.year && <span className="text-xs text-[var(--muted)]">{item.year}</span>}
        </div>
        <p className="line-clamp-2 text-[15px] font-semibold leading-snug text-[var(--fg)]">
          {item.title}
        </p>
        {creators && <p className="mt-1.5 line-clamp-1 text-xs text-[var(--muted)]">{creators}</p>}
        {item.description && (
          <p className="mt-2.5 line-clamp-3 text-xs leading-relaxed text-[var(--muted)]">
            {item.description}
          </p>
        )}
        <p className="mt-3 text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--faint)]">
          {pluginName(plugins, item.pluginId)}
        </p>
      </div>
    </motion.button>
  )
}
