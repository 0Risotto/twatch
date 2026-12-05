import { describe, expect, it } from 'vitest'

import { readerKeyAction } from './keyboard'

function action(key: string, init: KeyboardEventInit = {}) {
  return readerKeyAction(new KeyboardEvent('keydown', { key, ...init }))
}

describe('readerKeyAction', () => {
  it('maps scroll and page keys', () => {
    expect(action('ArrowDown')).toBe('down')
    expect(action('ArrowUp')).toBe('up')
    expect(action('j')).toBe('down')
    expect(action('K')).toBe('up')
    expect(action('PageDown')).toBe('next')
    expect(action('PageUp')).toBe('prev')
    expect(action('n')).toBe('next')
    expect(action('P')).toBe('prev')
    expect(action(' ')).toBe('next')
    expect(action(' ', { shiftKey: true })).toBe('prev')
  })

  it('maps book boundaries', () => {
    expect(action('Home')).toBe('first')
    expect(action('End')).toBe('last')
  })

  it('ignores modified shortcuts', () => {
    expect(action('ArrowDown', { metaKey: true })).toBeNull()
    expect(action('ArrowDown', { ctrlKey: true })).toBeNull()
    expect(action('ArrowDown', { altKey: true })).toBeNull()
    expect(action('ArrowDown', { shiftKey: true })).toBeNull()
  })
})
