import { act, renderHook } from '@testing-library/react'
import type { TouchEvent as ReactTouchEvent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { usePlayerTouchGestures } from './usePlayerTouchGestures'

function touchEvent(x: number, y: number, target: EventTarget = document.body) {
  return {
    touches: [{ clientX: x, clientY: y }],
    currentTarget: {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    },
    target,
    cancelable: true,
    preventDefault: vi.fn(),
  } as unknown as ReactTouchEvent<HTMLElement>
}

function setup(
  overrides: {
    getRate?: () => number
    canHold?: boolean
    previewRate?: (rate: number) => void
    endPreview?: () => void
  } = {},
) {
  const actions = {
    enabled: true,
    toggle: vi.fn(),
    skip: vi.fn(),
    getVolume: vi.fn(() => 0.5),
    setVolume: vi.fn(),
    getRate: overrides.getRate ?? vi.fn(() => 1),
    setRate: vi.fn(),
    previewRate: overrides.previewRate,
    endPreview: overrides.endPreview,
    canHold: overrides.canHold,
  }
  return { actions, ...renderHook(() => usePlayerTouchGestures(actions)) }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('usePlayerTouchGestures', () => {
  it('double taps to seek forward and backward', () => {
    const { actions, result } = setup()
    const right = touchEvent(320, 150)
    const left = touchEvent(80, 150)

    act(() => {
      result.current.handlers.onTouchStart(right)
      result.current.handlers.onTouchEnd()
      result.current.handlers.onTouchStart(right)
    })
    expect(actions.skip).toHaveBeenLastCalledWith(10)
    expect(result.current.feedback).toBe('+10s')

    act(() => {
      result.current.handlers.onTouchEnd()
      result.current.handlers.onTouchStart(left)
      result.current.handlers.onTouchEnd()
      result.current.handlers.onTouchStart(left)
    })
    expect(actions.skip).toHaveBeenLastCalledWith(-10)
    expect(result.current.feedback).toBe('−10s')
  })

  it('swipes vertically to change volume without toggling playback', () => {
    const { actions, result } = setup()
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 200))
      result.current.handlers.onTouchMove(touchEvent(200, 100))
      result.current.handlers.onTouchEnd()
    })
    expect(actions.setVolume).toHaveBeenCalledTimes(1)
    const volume = actions.setVolume.mock.calls[0][0] as number
    expect(volume).toBeGreaterThan(0.85)
    expect(volume).toBeLessThan(0.95)
    expect(result.current.feedback).toBeNull()
    expect(actions.toggle).not.toHaveBeenCalled()
  })

  it('clears volume feedback when a touch gesture is cancelled', () => {
    const { actions, result } = setup()
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 200))
      result.current.handlers.onTouchMove(touchEvent(200, 100))
    })
    expect(result.current.feedback).toMatch(/^Volume /)
    act(() => result.current.handlers.onTouchCancel())
    expect(result.current.feedback).toBeNull()
    expect(actions.toggle).not.toHaveBeenCalled()
  })

  it('toggles playback after a short single tap delay', () => {
    vi.useFakeTimers()
    const { actions, result } = setup()
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 150))
      result.current.handlers.onTouchEnd()
    })
    expect(actions.toggle).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(actions.toggle).toHaveBeenCalledTimes(1)
  })

  it('holds for temporary 2x playback and restores the previous rate', () => {
    vi.useFakeTimers()
    const { actions, result } = setup({ getRate: vi.fn(() => 1.25) })
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    expect(actions.setRate).toHaveBeenCalledWith(2)
    expect(result.current.feedback).toBe('2× speed')
    act(() => result.current.handlers.onTouchEnd())
    expect(actions.setRate).toHaveBeenLastCalledWith(1.25)
    expect(actions.toggle).not.toHaveBeenCalled()
  })

  it('ignores touches that start on controls', () => {
    const { actions, result } = setup()
    const button = document.createElement('button')
    document.body.appendChild(button)
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 150, button))
      result.current.handlers.onTouchEnd()
    })
    expect(actions.toggle).not.toHaveBeenCalled()
    button.remove()
  })

  it('uses preview callbacks for a hold without persisting it', () => {
    vi.useFakeTimers()
    const previewRate = vi.fn()
    const endPreview = vi.fn()
    const { actions, result } = setup({
      getRate: () => 1.25,
      previewRate,
      endPreview,
    })
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    expect(previewRate).toHaveBeenCalledWith(2)
    expect(actions.setRate).not.toHaveBeenCalled()
    act(() => result.current.handlers.onTouchEnd())
    expect(endPreview).toHaveBeenCalledTimes(1)
    expect(actions.toggle).not.toHaveBeenCalled()
  })

  it('never lowers an already faster rate on long press', () => {
    vi.useFakeTimers()
    const previewRate = vi.fn()
    const endPreview = vi.fn()
    const { result } = setup({
      getRate: () => 3,
      previewRate,
      endPreview,
    })
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    expect(previewRate).not.toHaveBeenCalled()
    expect(result.current.feedback).toBe('3× speed')
    act(() => result.current.handlers.onTouchEnd())
    expect(endPreview).not.toHaveBeenCalled()
  })

  it('restores a hold on blur, multi-touch, and unmount', () => {
    vi.useFakeTimers()
    const first = setup({
      getRate: () => 1.5,
      previewRate: vi.fn(),
      endPreview: vi.fn(),
    })
    act(() => {
      first.result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    act(() => window.dispatchEvent(new Event('blur')))
    expect(first.actions.endPreview).toHaveBeenCalledTimes(1)

    const second = setup({
      getRate: () => 1.5,
      previewRate: vi.fn(),
      endPreview: vi.fn(),
    })
    act(() => {
      second.result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    const multi = {
      ...touchEvent(210, 160),
      touches: [
        { clientX: 200, clientY: 150 },
        { clientX: 240, clientY: 190 },
      ],
    } as unknown as ReactTouchEvent<HTMLElement>
    act(() => second.result.current.handlers.onTouchStart(multi))
    expect(second.actions.endPreview).toHaveBeenCalledTimes(1)

    const third = setup({
      getRate: () => 1.5,
      previewRate: vi.fn(),
      endPreview: vi.fn(),
    })
    act(() => {
      third.result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    third.unmount()
    expect(third.actions.endPreview).toHaveBeenCalledTimes(1)
  })

  it('blocks hold when the watch party controls speed', () => {
    vi.useFakeTimers()
    const previewRate = vi.fn()
    const { actions, result } = setup({ canHold: false, previewRate })
    act(() => {
      result.current.handlers.onTouchStart(touchEvent(200, 150))
      vi.advanceTimersByTime(520)
    })
    expect(previewRate).not.toHaveBeenCalled()
    expect(result.current.feedback).toBe('Watch party controls speed')
    act(() => result.current.handlers.onTouchEnd())
    expect(actions.toggle).not.toHaveBeenCalled()
  })
})
