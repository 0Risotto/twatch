import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { usePlayerShortcuts } from './usePlayerShortcuts'

const slider = document.createElement('div')
slider.setAttribute('role', 'slider')
slider.tabIndex = 0
document.body.appendChild(slider)

afterEach(() => {
  slider.remove()
  document.body.appendChild(slider)
  vi.clearAllMocks()
})

function setup() {
  const actions = {
    enabled: true,
    toggle: vi.fn(),
    seek: vi.fn(),
    seekToEnd: vi.fn(),
    skip: vi.fn(),
    setVolume: vi.fn(),
    volume: () => 1,
    toggleMute: vi.fn(),
    toggleFullscreen: vi.fn(),
    togglePip: vi.fn(),
    cycleSubtitles: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    setRate: vi.fn(),
    rate: () => 1,
  }
  renderHook(() => usePlayerShortcuts(actions))
  return actions
}

function press(key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  slider.dispatchEvent(event)
  return event
}

describe('usePlayerShortcuts', () => {
  it('keeps playback shortcuts working while the seekbar is focused', () => {
    const actions = setup()
    slider.focus()
    expect(press(' ').defaultPrevented).toBe(true)
    expect(actions.toggle).toHaveBeenCalledTimes(1)
    press('Home')
    expect(actions.seek).toHaveBeenCalledWith(0)
    press('End')
    expect(actions.seekToEnd).toHaveBeenCalledTimes(1)
  })
})
