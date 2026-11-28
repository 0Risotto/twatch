import { describe, expect, it } from 'vitest'

import { isNewerVersion, parseVersion } from './updates'

describe('update version checks', () => {
  it('parses release tags with or without a v prefix', () => {
    expect(parseVersion('v0.2.7')).toEqual([0, 2, 7])
    expect(parseVersion('0.2.6')).toEqual([0, 2, 6])
    expect(parseVersion('dev')).toBeNull()
  })

  it('compares semantic versions numerically', () => {
    expect(isNewerVersion('0.2.7', '0.2.6')).toBe(true)
    expect(isNewerVersion('v0.3.0', '0.2.9')).toBe(true)
    expect(isNewerVersion('0.2.6', '0.2.6')).toBe(false)
    expect(isNewerVersion('0.2.5', '0.2.6')).toBe(false)
    expect(isNewerVersion('0.10.0', '0.9.9')).toBe(true)
    expect(isNewerVersion('not-a-version', '0.2.6')).toBe(false)
  })
})
