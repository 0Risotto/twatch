import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react'

import { BookOpen, Disc3, Film, Gamepad2, Sparkles, Tv } from 'lucide-react'
import { m } from 'motion/react'

import type { CatalogItem, MediaType, PluginSummary } from '@/types/api'

import { cn } from '@/lib/cn'
import { riseItem, stagger } from '@/lib/motion'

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
          'relative overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)]',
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
    <m.button
      variants={riseItem}
      type="button"
      data-catalog-card
      onClick={() => onOpen(item)}
      className="group min-w-0 rounded-[10px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
    >
      <div className="transition-transform duration-200 group-hover:-translate-y-1">
        <CatalogPoster
          item={item}
          className="aspect-[2/3] w-full rounded-[10px] border-[var(--border-soft)] transition-colors group-hover:border-[var(--border-strong)]"
        />
      </div>
      <div className="mt-3 min-w-0 space-y-1.5 px-0.5">
        <p className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
          {item.title}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium text-[var(--muted)]">
          <span className="font-semibold text-[var(--accent)]">{typeLabel(item.type)}</span>
          {item.year && <span>{item.year}</span>}
          {creators && <span className="line-clamp-1 min-w-0">{creators}</span>}
        </div>
        {item.description && (
          <p className="line-clamp-2 text-xs leading-relaxed text-[var(--muted)]">
            {item.description}
          </p>
        )}
        <p className="pt-0.5 text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--faint)]">
          {pluginName(plugins, item.pluginId)}
        </p>
      </div>
    </m.button>
  )
}

export function CatalogResultGrid({
  items,
  plugins,
  onOpen,
}: {
  items: CatalogItem[]
  plugins: PluginSummary[] | undefined
  onOpen: (item: CatalogItem) => void
}) {
  const gridRef = useRef<HTMLDivElement>(null)
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null
    const card = target?.closest<HTMLElement>('[data-catalog-card]')
    const grid = gridRef.current
    if (!card || !grid) return
    const cards = [...grid.querySelectorAll<HTMLElement>('[data-catalog-card]')]
    const index = cards.indexOf(card)
    if (index < 0) return
    const columns = Math.max(
      1,
      getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length,
    )
    let next = -1
    if (event.key === 'ArrowRight') next = index + 1
    else if (event.key === 'ArrowLeft') next = index - 1
    else if (event.key === 'ArrowDown') next = index + columns
    else if (event.key === 'ArrowUp') next = index - columns
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = cards.length - 1
    if (next < 0 || next >= cards.length || next === index) return
    event.preventDefault()
    cards[next]?.focus()
  }
  return (
    <m.div
      ref={gridRef}
      onKeyDown={onKeyDown}
      variants={stagger}
      initial="initial"
      animate="animate"
      className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7"
    >
      {items.map(item => (
        <CatalogResultCard
          key={`${item.pluginId}:${item.id}`}
          item={item}
          plugins={plugins}
          onOpen={onOpen}
        />
      ))}
    </m.div>
  )
}
