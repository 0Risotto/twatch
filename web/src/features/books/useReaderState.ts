import { useCallback, useEffect, useState } from 'react'

import { readerBookKey } from '@/lib/config/storageKeys'

import type { ReaderAnnotation, ReaderBookmark, ReaderProgress, ReaderSettings } from './types'

interface StoredReaderState {
  progress: ReaderProgress
  settings: ReaderSettings
  annotations: ReaderAnnotation[]
  bookmarks: ReaderBookmark[]
}

const DEFAULT_PROGRESS: ReaderProgress = { locator: '', percent: 0, label: 'Not started' }
const DEFAULT_SETTINGS: ReaderSettings = { fontSize: 100, spread: false }

function key(bookId: string) {
  return readerBookKey(bookId)
}

function load(bookId: string): StoredReaderState {
  try {
    const raw = window.localStorage.getItem(key(bookId))
    if (!raw) throw new Error('no saved state')
    const parsed = JSON.parse(raw) as Partial<StoredReaderState>
    return {
      progress: { ...DEFAULT_PROGRESS, ...(parsed.progress ?? {}) },
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
    }
  } catch {
    return {
      progress: DEFAULT_PROGRESS,
      settings: DEFAULT_SETTINGS,
      annotations: [],
      bookmarks: [],
    }
  }
}

function identifier() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `annotation-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function useReaderState(bookId: string | null) {
  const [state, setState] = useState<StoredReaderState>(() =>
    bookId
      ? load(bookId)
      : {
          progress: DEFAULT_PROGRESS,
          settings: DEFAULT_SETTINGS,
          annotations: [],
          bookmarks: [],
        },
  )

  useEffect(() => {
    if (bookId) setState(load(bookId))
  }, [bookId])

  useEffect(() => {
    if (!bookId) return
    try {
      window.localStorage.setItem(key(bookId), JSON.stringify(state))
    } catch {
      // Reading state is best-effort when storage is unavailable.
    }
  }, [bookId, state])

  const setProgress = useCallback((progress: ReaderProgress) => {
    setState(current => ({ ...current, progress }))
  }, [])

  const setSettings = useCallback((settings: ReaderSettings) => {
    setState(current => ({ ...current, settings }))
  }, [])

  const addAnnotation = useCallback((annotation: Omit<ReaderAnnotation, 'id' | 'createdAt'>) => {
    const next: ReaderAnnotation = {
      ...annotation,
      id: identifier(),
      createdAt: Date.now(),
    }
    setState(current => ({ ...current, annotations: [...current.annotations, next] }))
    return next
  }, [])

  const removeAnnotation = useCallback((id: string) => {
    setState(current => ({
      ...current,
      annotations: current.annotations.filter(annotation => annotation.id !== id),
    }))
  }, [])

  const addBookmark = useCallback((bookmark: Omit<ReaderBookmark, 'id' | 'createdAt'>) => {
    if (!bookmark.locator) return
    setState(current => {
      if (current.bookmarks.some(item => item.locator === bookmark.locator)) {
        return current
      }
      return {
        ...current,
        bookmarks: [...current.bookmarks, { ...bookmark, id: identifier(), createdAt: Date.now() }],
      }
    })
  }, [])

  const removeBookmark = useCallback((id: string) => {
    setState(current => ({
      ...current,
      bookmarks: current.bookmarks.filter(bookmark => bookmark.id !== id),
    }))
  }, [])

  return {
    state,
    setProgress,
    setSettings,
    addAnnotation,
    removeAnnotation,
    addBookmark,
    removeBookmark,
  }
}
