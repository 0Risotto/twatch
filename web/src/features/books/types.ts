export interface TocEntry {
  id: string
  label: string
  depth: number
  locator: string
}

export interface ReaderAnnotation {
  id: string
  kind: 'highlight' | 'note'
  color: string
  locator: string
  chapter: string
  text: string
  note: string
  createdAt: number
}

export interface ReaderProgress {
  locator: string
  percent: number
  label: string
  href?: string
}

export interface ReaderSettings {
  fontSize: number
  spread: boolean
}

export interface ReaderSelection {
  locator: string
  text: string
  chapter: string
}

export interface ReaderHandle {
  goTo: (locator: string) => void
  next: () => void
  prev: () => void
  scrollBy: (delta: number) => void
  settleScroll: (direction: 'up' | 'down') => void
}
