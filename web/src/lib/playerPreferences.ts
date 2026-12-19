export interface PlaybackPreferences {
  volume?: number
  muted?: boolean
  rate?: number
}

const PLAYBACK_KEY = 'twatch.playback-preferences'

function readStore<T>(key: string): Record<string, T> {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, T>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeStore<T>(key: string, store: Record<string, T>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(store))
  } catch {
    // Preference persistence is best-effort.
  }
}

export function readPlaybackPreferences(key: string): PlaybackPreferences {
  if (!key) return {}
  return readStore<PlaybackPreferences>(PLAYBACK_KEY)[key] ?? {}
}

export function writePlaybackPreferences(key: string, patch: PlaybackPreferences): void {
  if (!key) return
  const store = readStore<PlaybackPreferences>(PLAYBACK_KEY)
  store[key] = { ...store[key], ...patch }
  writeStore(PLAYBACK_KEY, store)
}

export interface HlsPreferences {
  audioName?: string
  audioLang?: string
  qualityHeight?: number | null
}

const HLS_KEY = 'twatch.hls-preferences'

export function readHlsPreferences(key: string | undefined): HlsPreferences | null {
  if (!key) return null
  return readStore<HlsPreferences>(HLS_KEY)[key] ?? null
}

export function writeHlsPreferences(key: string | undefined, patch: Partial<HlsPreferences>): void {
  if (!key) return
  const store = readStore<HlsPreferences>(HLS_KEY)
  store[key] = { ...store[key], ...patch }
  writeStore(HLS_KEY, store)
}
