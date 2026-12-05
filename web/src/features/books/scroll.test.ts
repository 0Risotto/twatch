import { describe, expect, it } from 'vitest'

import { nextScrollGesture } from './scroll'

describe('nextScrollGesture', () => {
  it('starts with a quick base step', () => {
    const first = nextScrollGesture(null, 'down', 1_000)
    expect(first.delta).toBe(96)
  })

  it('accelerates while the key is held', () => {
    const first = nextScrollGesture(null, 'down', 1_000)
    const second = nextScrollGesture(first.gesture, 'down', 1_100)
    const third = nextScrollGesture(second.gesture, 'down', 1_200)

    expect(second.delta).toBeGreaterThan(first.delta)
    expect(third.delta).toBeGreaterThan(second.delta)
  })

  it('caps the held speed and resets on direction changes or gaps', () => {
    let gesture = nextScrollGesture(null, 'down', 1_000).gesture
    for (let now = 1_100; now <= 4_000; now += 100) {
      gesture = nextScrollGesture(gesture, 'down', now).gesture
    }
    expect(gesture.step).toBe(280)

    expect(nextScrollGesture(gesture, 'up', 4_100).delta).toBe(-96)
    expect(nextScrollGesture(null, 'down', 4_000).delta).toBe(96)
    expect(nextScrollGesture({ ...gesture, lastAt: 1_000 }, 'down', 2_000).delta).toBe(96)
  })
})
