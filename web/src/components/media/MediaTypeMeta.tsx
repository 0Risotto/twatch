import { BookOpen, Disc3, Film, Gamepad2, Sparkles, Tv } from 'lucide-react'

import type { MediaType } from '@/types/api'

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
