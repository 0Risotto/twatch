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

function setup(
  overrides: Partial<{
    rate: () => number
    rateRepeat: boolean
    onRateLimit: (direction: 1 | -1) => void
  }> = {},
) {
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
    rate: overrides.rate ?? (() => 1),
    rateRepeat: overrides.rateRepeat,
    onRateLimit: overrides.onRateLimit,
  }
  renderHook(() => usePlayerShortcuts(actions))
  return actions
}

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })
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

  it('snaps speed to the 0.25 grid and clamps with limit feedback', () => {
    const onRateLimit = vi.fn()
    const actions = setup({ rate: () => 1.03, onRateLimit })
    press(']')
    expect(actions.setRate).toHaveBeenLastCalledWith(1.25)
    actions.rate = () => 4
    press(']')
    expect(actions.setRate).toHaveBeenCalledTimes(1)
    expect(onRateLimit).toHaveBeenLastCalledWith(1, expect.objectContaining({ min: 0.25, max: 4 }))
    actions.rate = () => 0.25
    press('[')
    expect(actions.setRate).toHaveBeenCalledTimes(1)
    expect(onRateLimit).toHaveBeenLastCalledWith(-1, expect.objectContaining({ min: 0.25, max: 4 }))
    press('\\')
    expect(actions.setRate).toHaveBeenLastCalledWith(1)
  })

  it('supports AltGr bracket layouts and disables repeat in parties', () => {
    const actions = setup({ rate: () => 1, rateRepeat: false })
    press(']', { code: 'BracketRight' })
    expect(actions.setRate).toHaveBeenLastCalledWith(1.25)
    actions.setRate.mockClear()
    const repeat = new KeyboardEvent('keydown', {
      key: ']',
      code: 'BracketRight',
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    slider.dispatchEvent(repeat)
    expect(actions.setRate).not.toHaveBeenCalled()
    const altGraph = new KeyboardEvent('keydown', {
      key: 'Unidentified',
      code: 'BracketRight',
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(altGraph, 'getModifierState', { value: () => true })
    slider.dispatchEvent(altGraph)
    expect(actions.setRate).toHaveBeenLastCalledWith(1.25)
  })
})
