import { useCallback, useEffect, useState } from 'react'

import type { StoredReaderState } from './readerStorage'
import { emptyReaderState, loadReaderState, saveReaderState } from './readerStorage'
import type { ReaderAnnotation, ReaderBookmark, ReaderProgress, ReaderSettings } from './types'

function identifier() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `annotation-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function useReaderState(bookId: string | null) {
  const [state, setState] = useState<StoredReaderState>(() =>
    bookId ? loadReaderState(bookId) : emptyReaderState(),
  )

  useEffect(() => {
    if (bookId) setState(loadReaderState(bookId))
  }, [bookId])

  useEffect(() => {
    if (!bookId) return
    saveReaderState(bookId, state)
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
