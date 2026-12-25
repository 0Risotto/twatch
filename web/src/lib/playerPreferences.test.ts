import { afterEach, describe, expect, it } from 'vitest'

import {
  normalizePlaybackPreferences,
  normalizeStoredRate,
  readHlsPreferences,
  readPlaybackPreferences,
  writeHlsPreferences,
  writePlaybackPreferences,
} from './playerPreferences'

afterEach(() => {
  window.localStorage.clear()
})

describe('playerPreferences', () => {
  it('normalizes stored fields and rejects malformed values', () => {
    expect(normalizePlaybackPreferences({ volume: 2, muted: true, rate: 99 })).toEqual({
      volume: 1,
      muted: true,
      rate: 4,
    })
    expect(normalizePlaybackPreferences({ volume: 'loud', muted: 1, rate: 'fast' })).toEqual({})
    expect(normalizePlaybackPreferences([1, 2, 3])).toEqual({})
    expect(normalizeStoredRate(Number.NaN)).toBe(1)
    expect(normalizeStoredRate(0.1)).toBe(0.25)
  })

  it('survives malformed JSON and array roots without losing later writes', () => {
    window.localStorage.setItem('twatch.playback-preferences', '[]')
    writePlaybackPreferences('Torrent', { rate: 1.5 })
    expect(readPlaybackPreferences('Torrent')).toEqual({ rate: 1.5 })
    window.localStorage.setItem('twatch.playback-preferences', '{bad')
    expect(readPlaybackPreferences('Torrent')).toEqual({})
  })

  it('does not allow prototype keys to mutate the preference store', () => {
    writePlaybackPreferences('__proto__', { rate: 2 })
    expect(readPlaybackPreferences('__proto__')).toEqual({})
    expect(({} as Record<string, unknown>).rate).toBeUndefined()
  })

  it('round-trips HLS audio and fixed quality preferences including bitrate', () => {
    writeHlsPreferences('Show', { audioName: 'Japanese', audioLang: 'jpn' })
    writeHlsPreferences('Show', { qualityHeight: null, qualityBitrate: 900_000 })
    expect(readHlsPreferences('Show')).toEqual({
      audioName: 'Japanese',
      audioLang: 'jpn',
      qualityHeight: null,
      qualityBitrate: 900_000,
    })
    writeHlsPreferences('Show', { qualityHeight: null, qualityBitrate: null })
    expect(readHlsPreferences('Show')?.qualityBitrate).toBeNull()
  })
})
