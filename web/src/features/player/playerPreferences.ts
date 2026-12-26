import { STORAGE_KEYS } from '@/lib/config/storageKeys'
import { isRecord } from '@/lib/core/guards'

import { clampRate, DEFAULT_PLAYBACK_RATE, roundRate } from './playbackRate'

export interface PlaybackPreferences {
  volume?: number
  muted?: boolean
  rate?: number
}

const PLAYBACK_KEY = STORAGE_KEYS.playbackPreferences
const PLAYBACK_DEFAULTS_KEY = STORAGE_KEYS.playbackDefaults
const HLS_DEFAULTS_KEY = STORAGE_KEYS.hlsDefaults
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

type Store = Record<string, unknown>

function isSafeKey(key: string | undefined): key is string {
  return typeof key === 'string' && key.length > 0 && !RESERVED_KEYS.has(key)
}

function readStore(key: string): Store {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return Object.create(null)
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return Object.create(null)
    const store: Store = Object.create(null)
    for (const [entryKey, value] of Object.entries(parsed)) {
      if (entryKey === '__proto__' || entryKey === 'constructor' || entryKey === 'prototype') {
        continue
      }
      if (isRecord(value)) store[entryKey] = value
    }
    return store
  } catch {
    return Object.create(null)
  }
}

function writeStore(key: string, store: Store): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(store))
  } catch {
    // Preference persistence is best-effort.
  }
}

export function normalizePlaybackPreferences(raw: unknown): PlaybackPreferences {
  if (!isRecord(raw)) return {}
  const preferences: PlaybackPreferences = {}
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) {
    preferences.volume = Math.min(1, Math.max(0, raw.volume))
  }
  if (typeof raw.muted === 'boolean') preferences.muted = raw.muted
  if (typeof raw.rate === 'number' && Number.isFinite(raw.rate)) {
    preferences.rate = clampRate(raw.rate)
  }
  return preferences
}

function readSingleStore(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function writeSingleStore(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Preference persistence is best-effort.
  }
}

export function readPlaybackPreferences(key: string): PlaybackPreferences {
  if (!isSafeKey(key)) return {}
  return normalizePlaybackPreferences(readStore(PLAYBACK_KEY)[key])
}

export function readPlaybackDefaults(): PlaybackPreferences {
  return normalizePlaybackPreferences(readSingleStore(PLAYBACK_DEFAULTS_KEY))
}

export function writePlaybackDefaults(patch: PlaybackPreferences): void {
  const merged: PlaybackPreferences = { ...readPlaybackDefaults() }
  if (typeof patch.volume === 'number' && Number.isFinite(patch.volume)) {
    merged.volume = patch.volume
  }
  if (typeof patch.muted === 'boolean') merged.muted = patch.muted
  if (typeof patch.rate === 'number' && Number.isFinite(patch.rate)) {
    merged.rate = patch.rate
  }
  writeSingleStore(PLAYBACK_DEFAULTS_KEY, normalizePlaybackPreferences(merged))
}

export function writePlaybackPreferences(key: string, patch: PlaybackPreferences): void {
  if (!isSafeKey(key)) return
  const store = readStore(PLAYBACK_KEY)
  const current = normalizePlaybackPreferences(store[key])
  const next: PlaybackPreferences = { ...current }
  if (patch.volume !== undefined && Number.isFinite(patch.volume)) {
    next.volume = Math.min(1, Math.max(0, patch.volume))
  }
  if (patch.muted !== undefined) next.muted = patch.muted
  if (patch.rate !== undefined && Number.isFinite(patch.rate)) {
    next.rate = clampRate(patch.rate)
  }
  store[key] = next
  writeStore(PLAYBACK_KEY, store)
}

export interface HlsPreferences {
  audioName?: string
  audioLang?: string
  qualityHeight?: number | null
  qualityBitrate?: number | null
}

const HLS_KEY = STORAGE_KEYS.hlsPreferences

function normalizeHlsPreferences(raw: unknown): HlsPreferences {
  if (!isRecord(raw)) return {}
  const preferences: HlsPreferences = {}
  if (typeof raw.audioName === 'string' && raw.audioName.length > 0) {
    preferences.audioName = raw.audioName
  }
  if (typeof raw.audioLang === 'string' && raw.audioLang.length > 0) {
    preferences.audioLang = raw.audioLang
  }
  if (raw.qualityHeight === null) {
    preferences.qualityHeight = null
  } else if (typeof raw.qualityHeight === 'number' && Number.isFinite(raw.qualityHeight)) {
    preferences.qualityHeight = Math.round(raw.qualityHeight)
  }
  if (raw.qualityBitrate === null) {
    preferences.qualityBitrate = null
  } else if (typeof raw.qualityBitrate === 'number' && Number.isFinite(raw.qualityBitrate)) {
    preferences.qualityBitrate = Math.max(0, Math.round(raw.qualityBitrate))
  }
  return preferences
}

export function readHlsPreferences(key: string | undefined): HlsPreferences | null {
  if (!isSafeKey(key)) return null
  const raw = readStore(HLS_KEY)[key]
  return raw === undefined ? null : normalizeHlsPreferences(raw)
}

function applyHlsPatch(
  current: HlsPreferences,
  patch: Partial<HlsPreferences>,
): HlsPreferences {
  const next: HlsPreferences = { ...current }
  if (patch.audioName !== undefined) {
    if (typeof patch.audioName === 'string' && patch.audioName.length > 0) {
      next.audioName = patch.audioName
      if (typeof patch.audioLang === 'string' && patch.audioLang.length > 0) {
        next.audioLang = patch.audioLang
      } else {
        delete next.audioLang
      }
    } else {
      delete next.audioName
      delete next.audioLang
    }
  } else if (patch.audioLang !== undefined && typeof patch.audioLang === 'string') {
    if (patch.audioLang.length > 0) next.audioLang = patch.audioLang
    else delete next.audioLang
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'qualityHeight')) {
    next.qualityHeight =
      patch.qualityHeight === null
        ? null
        : typeof patch.qualityHeight === 'number' && Number.isFinite(patch.qualityHeight)
          ? Math.round(patch.qualityHeight)
          : null
    if (Object.prototype.hasOwnProperty.call(patch, 'qualityBitrate')) {
      next.qualityBitrate =
        patch.qualityBitrate === null
          ? null
          : typeof patch.qualityBitrate === 'number' && Number.isFinite(patch.qualityBitrate)
            ? Math.max(0, Math.round(patch.qualityBitrate))
            : null
    } else {
      delete next.qualityBitrate
    }
  }
  return next
}

export function writeHlsPreferences(key: string | undefined, patch: Partial<HlsPreferences>): void {
  if (!isSafeKey(key)) return
  const store = readStore(HLS_KEY)
  const current = normalizeHlsPreferences(store[key])
  store[key] = applyHlsPatch(current, patch)
  writeStore(HLS_KEY, store)
}

export function readHlsDefaults(): HlsPreferences {
  return normalizeHlsPreferences(readSingleStore(HLS_DEFAULTS_KEY))
}

export function writeHlsDefaults(patch: Partial<HlsPreferences>): void {
  const next = applyHlsPatch(readHlsDefaults(), patch)
  writeSingleStore(HLS_DEFAULTS_KEY, next)
}

/** Clamp a stored or user supplied speed before persisting; exported for callers. */
export function normalizeStoredRate(rate: unknown): number {
  return typeof rate === 'number' && Number.isFinite(rate)
    ? clampRate(roundRate(rate))
    : DEFAULT_PLAYBACK_RATE
}
