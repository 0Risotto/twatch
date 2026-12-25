import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  applyPreservePitch,
  applyRate,
  applyTransientRate,
  clampRate,
  formatRate,
  holdRateFor,
  isNormalRate,
  isPresetActive,
  isTransientRate,
  LOCAL_RATE_BOUNDS,
  PLAYBACK_RATE_STEP,
  presetsForBounds,
  rateButtonLabel,
  rateStatusText,
  rateValueText,
  SPEED_PRESETS,
  stepRate,
} from './playbackRate'

function mediaWithPitch() {
  const media = document.createElement('video')
  let rate = 1
  let defaultRate = 1
  const pitch: Record<string, boolean> = { preservesPitch: true }
  Object.defineProperty(media, 'playbackRate', {
    configurable: true,
    get: () => rate,
    set: value => {
      rate = value
    },
  })
  Object.defineProperty(media, 'defaultPlaybackRate', {
    configurable: true,
    get: () => defaultRate,
    set: value => {
      defaultRate = value
    },
  })
  for (const prop of ['preservesPitch', 'mozPreservesPitch', 'webkitPreservesPitch']) {
    Object.defineProperty(media, prop, {
      configurable: true,
      get: () => pitch[prop] ?? false,
      set: value => {
        pitch[prop] = value
      },
    })
  }
  return { media: media as HTMLMediaElement, pitch }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('playbackRate helpers', () => {
  it('keeps one preset set covering menu, slider, and shortcuts', () => {
    expect(SPEED_PRESETS).toEqual([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4])
    expect(PLAYBACK_RATE_STEP).toBe(0.25)
    expect(presetsForBounds(LOCAL_RATE_BOUNDS)).toEqual([...SPEED_PRESETS])
  })

  it('clamps and rounds without floating point tails or non-finite poisoning', () => {
    expect(clampRate(Number.NaN)).toBe(1)
    expect(clampRate(Number.POSITIVE_INFINITY)).toBe(1)
    expect(clampRate(99)).toBe(4)
    expect(clampRate(0)).toBe(0.25)
    expect(clampRate(1.1 + 0.2)).toBe(1.3)
  })

  it('snaps off-grid rates while stepping and reports limit state', () => {
    expect(stepRate(1, 1)).toEqual({ rate: 1.25, changed: true, atLimit: false })
    expect(stepRate(1.1, 1)).toEqual({ rate: 1.25, changed: true, atLimit: false })
    expect(stepRate(1.1, -1)).toEqual({ rate: 1, changed: true, atLimit: false })
    expect(stepRate(1.03, 1).rate).toBe(1.25)
    expect(stepRate(4, 1)).toEqual({ rate: 4, changed: false, atLimit: true })
    expect(stepRate(0.25, -1)).toEqual({ rate: 0.25, changed: false, atLimit: true })
  })

  it('formats labels, slider copy, and status announcements', () => {
    expect(formatRate(1)).toBe('1×')
    expect(formatRate(1.5)).toBe('1.5×')
    expect(formatRate(3.0000000000000004)).toBe('3×')
    expect(rateButtonLabel(1)).toBe('1× (normal)')
    expect(rateButtonLabel(1.25)).toBe('1.25×')
    expect(rateValueText(1)).toBe('Normal speed, 1 time')
    expect(rateValueText(1.5)).toBe('1.5 times speed')
    expect(rateStatusText(1)).toBe('Playback speed: normal, 1×')
    expect(rateStatusText(4)).toBe('Playback speed: 4× (maximum)')
    expect(rateStatusText(0.25)).toBe('Playback speed: 0.25× (minimum)')
    expect(isNormalRate(1)).toBe(true)
    expect(isPresetActive(1.5, 1.5)).toBe(true)
    expect(isPresetActive(1.4, 1.5)).toBe(false)
  })

  it('hold-for-speed never lowers an already faster rate', () => {
    expect(holdRateFor(1)).toBe(2)
    expect(holdRateFor(1.25)).toBe(2)
    expect(holdRateFor(2)).toBe(2)
    expect(holdRateFor(3)).toBe(3)
    expect(holdRateFor(4)).toBe(4)
  })

  it('applies canonical rate to both playbackRate and defaultPlaybackRate with pitch preserved', () => {
    const { media, pitch } = mediaWithPitch()
    pitch.preservesPitch = false
    expect(applyRate(media, 1.5)).toBe(1.5)
    expect(media.playbackRate).toBe(1.5)
    expect(media.defaultPlaybackRate).toBe(1.5)
    expect(pitch.preservesPitch).toBe(true)
    applyPreservePitch(media, false)
    expect(pitch.preservesPitch).toBe(false)
  })

  it('marks transient nudges and restores the base rate after the timeout', () => {
    vi.useFakeTimers()
    const { media } = mediaWithPitch()
    applyRate(media, 1.5)
    applyTransientRate(media, 1.5 * 1.03, { restoreRate: 1.5, durationMs: 400 })
    expect(media.playbackRate).toBeCloseTo(1.545, 3)
    expect(media.defaultPlaybackRate).toBe(1.5)
    expect(isTransientRate(media)).toBe(true)
    vi.advanceTimersByTime(450)
    expect(isTransientRate(media)).toBe(false)
    expect(media.playbackRate).toBe(1.5)
  })
})
