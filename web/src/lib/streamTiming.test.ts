import { describe, expect, it } from 'vitest'

import { preparePollDelay } from './streamTiming'

describe('preparePollDelay', () => {
  it('keeps early polls fast then backs off with jitter', () => {
    expect(preparePollDelay(0, 0.5)).toBe(150)
    expect(preparePollDelay(4, 0.5)).toBe(250)
    expect(preparePollDelay(100, 0.5)).toBe(1_500)
    expect(preparePollDelay(0, 0)).toBe(128)
    expect(preparePollDelay(0, 1)).toBe(173)
  })

  it('reduces a 30s prepare wait from ~81 polls to under 30', () => {
    let elapsed = 0
    let attempts = 0
    while (elapsed < 30_000) {
      elapsed += preparePollDelay(attempts, 0.5)
      attempts += 1
    }
    expect(attempts).toBeLessThanOrEqual(30)
  })
})
