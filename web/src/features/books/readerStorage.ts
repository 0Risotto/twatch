import { readerBookKey } from '@/lib/config/storageKeys'

import { DEFAULT_PROGRESS, DEFAULT_READER_SETTINGS } from './readerConstants'
import type { ReaderAnnotation, ReaderBookmark, ReaderProgress, ReaderSettings } from './types'

export interface StoredReaderState {
  progress: ReaderProgress
  settings: ReaderSettings
  annotations: ReaderAnnotation[]
  bookmarks: ReaderBookmark[]
}

export function emptyReaderState(): StoredReaderState {
  return {
    progress: DEFAULT_PROGRESS,
    settings: DEFAULT_READER_SETTINGS,
    annotations: [],
    bookmarks: [],
  }
}

export function loadReaderState(bookId: string): StoredReaderState {
  try {
    const raw = window.localStorage.getItem(readerBookKey(bookId))
    if (!raw) throw new Error('no saved state')
    const parsed = JSON.parse(raw) as Partial<StoredReaderState>
    return {
      progress: { ...DEFAULT_PROGRESS, ...(parsed.progress ?? {}) },
      settings: { ...DEFAULT_READER_SETTINGS, ...(parsed.settings ?? {}) },
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
    }
  } catch {
    return emptyReaderState()
  }
}

export function saveReaderState(bookId: string, state: StoredReaderState): void {
  try {
    window.localStorage.setItem(readerBookKey(bookId), JSON.stringify(state))
  } catch {
    // Reading state is best-effort when storage is unavailable.
  }
}
