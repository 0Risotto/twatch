import { afterEach, describe, expect, it, vi } from 'vitest'

import { emptyReaderState, loadReaderState, saveReaderState } from './readerStorage'

afterEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('reader storage', () => {
  it('returns empty defaults when no state is stored', () => {
    expect(loadReaderState('book-1')).toEqual({
      progress: { locator: '', percent: 0, label: 'Not started' },
      settings: { fontSize: 100, spread: false },
      annotations: [],
      bookmarks: [],
    })
  })

  it('returns fresh annotation and bookmark arrays for empty states', () => {
    const first = emptyReaderState()
    const second = emptyReaderState()
    expect(first.annotations).not.toBe(second.annotations)
    expect(first.bookmarks).not.toBe(second.bookmarks)
    expect(first.progress).toEqual({ locator: '', percent: 0, label: 'Not started' })
    expect(first.settings).toEqual({ fontSize: 100, spread: false })
  })

  it('reads partial saved state under twatch.reader.<bookId> and merges defaults', () => {
    window.localStorage.setItem(
      'twatch.reader.book-2',
      JSON.stringify({
        progress: { locator: 'page:4', percent: 20 },
        settings: { spread: true },
        annotations: [{ id: 'a1' }],
        bookmarks: 'not-an-array',
      }),
    )
    expect(loadReaderState('book-2')).toEqual({
      progress: { locator: 'page:4', percent: 20, label: 'Not started' },
      settings: { fontSize: 100, spread: true },
      annotations: [{ id: 'a1' }],
      bookmarks: [],
    })
  })

  it('falls back to empty state for malformed or non-object storage values', () => {
    window.localStorage.setItem('twatch.reader.book-3', '{not-json')
    expect(loadReaderState('book-3')).toEqual(emptyReaderState())

    window.localStorage.setItem('twatch.reader.book-4', 'null')
    expect(loadReaderState('book-4')).toEqual(emptyReaderState())
  })

  it('saves state under the canonical key without throwing', () => {
    const state = {
      progress: { locator: 'epubcfi(/6/2)', percent: 35.5, label: 'Reading' },
      settings: { fontSize: 120, spread: false },
      annotations: [],
      bookmarks: [],
    }
    saveReaderState('book-5', state)
    expect(window.localStorage.getItem('twatch.reader.book-5')).toBe(JSON.stringify(state))

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => saveReaderState('book-6', state)).not.toThrow()
  })
})
