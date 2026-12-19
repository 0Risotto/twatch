import { describe, expect, it, vi } from 'vitest'

import { PlayerClock } from './playerClock'

describe('PlayerClock', () => {
  it('notifies subscribers only when time or buffered state changes', () => {
    const clock = new PlayerClock()
    const listener = vi.fn()
    const unsubscribe = clock.subscribe(listener)

    clock.setTime(10)
    clock.setTime(10.0001)
    clock.setBuffered([{ start: 0, end: 12 }])
    clock.setBuffered([{ start: 0, end: 12 }])
    clock.reset()

    expect(listener).toHaveBeenCalledTimes(3)
    expect(clock.getSnapshot()).toEqual({ currentTime: 0, buffered: [] })
    unsubscribe()
    clock.setTime(2)
    expect(listener).toHaveBeenCalledTimes(3)
  })
})
