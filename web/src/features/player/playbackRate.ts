export const MIN_PLAYBACK_RATE = 0.25
export const MAX_PLAYBACK_RATE = 4
export const DEFAULT_PLAYBACK_RATE = 1
export const PLAYBACK_RATE_STEP = 0.25
export const HOLD_PLAYBACK_RATE = 2

/** Every preset reachable from the UI; shortcuts and the fine slider use 0.25 steps. */
export const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const

export interface RateBounds {
  min: number
  max: number
}

export const LOCAL_RATE_BOUNDS: RateBounds = {
  min: MIN_PLAYBACK_RATE,
  max: MAX_PLAYBACK_RATE,
}

/** Watch-party rooms accept the same range as the local player. */
export const PARTY_RATE_BOUNDS: RateBounds = LOCAL_RATE_BOUNDS

const MAX_TRANSIENT_RATE = 16
const MIN_TRANSIENT_RATE = 0.0625
const TRANSIENT_RESTORE_MS = 450

export function roundRate(rate: number): number {
  return Math.round(rate * 10_000) / 10_000
}

export function sanitizeRate(
  value: unknown,
  fallback = DEFAULT_PLAYBACK_RATE,
  bounds: RateBounds = LOCAL_RATE_BOUNDS,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return roundRate(Math.min(bounds.max, Math.max(bounds.min, value)))
}

export function clampRate(rate: number, bounds: RateBounds = LOCAL_RATE_BOUNDS): number {
  return sanitizeRate(rate, DEFAULT_PLAYBACK_RATE, bounds)
}

export function stepRate(
  current: number,
  direction: 1 | -1,
  bounds: RateBounds = LOCAL_RATE_BOUNDS,
  step = PLAYBACK_RATE_STEP,
): { rate: number; changed: boolean; atLimit: boolean } {
  const base = clampRate(current, bounds)
  const index = (base - bounds.min) / step
  const epsilon = 1e-4
  const nextIndex = direction > 0 ? Math.floor(index + epsilon) + 1 : Math.ceil(index - epsilon) - 1
  const next = clampRate(roundRate(bounds.min + nextIndex * step), bounds)
  const changed = Math.abs(next - base) > 0.0001
  return { rate: next, changed, atLimit: !changed }
}

export function formatRate(rate: number): string {
  const safe = clampRate(rate)
  return `${Number(safe.toFixed(2))}×`
}

export function isNormalRate(rate: number): boolean {
  return Math.abs(clampRate(rate) - 1) < 0.005
}

export function isPresetActive(rate: number, preset: number): boolean {
  return Math.abs(clampRate(rate) - preset) < 0.005
}

/** Stable accessible label; does not change when the preset becomes selected. */
export function rateButtonLabel(rate: number): string {
  return isNormalRate(rate) ? '1× (normal)' : formatRate(rate)
}

export function rateValueText(rate: number): string {
  if (!Number.isFinite(rate)) return 'Normal speed'
  if (isNormalRate(rate)) return 'Normal speed, 1 time'
  return `${Number(clampRate(rate).toFixed(2))} times speed`
}

export function rateStatusText(rate: number, bounds: RateBounds = LOCAL_RATE_BOUNDS): string {
  const safe = clampRate(rate, bounds)
  if (isNormalRate(safe)) return 'Playback speed: normal, 1×'
  if (safe <= bounds.min + 0.0001) return `Playback speed: ${formatRate(safe)} (minimum)`
  if (safe >= bounds.max - 0.0001) return `Playback speed: ${formatRate(safe)} (maximum)`
  return `Playback speed: ${formatRate(safe)}`
}

export function rateLimitText(direction: 1 | -1, bounds: RateBounds = LOCAL_RATE_BOUNDS): string {
  return direction > 0
    ? `Playback speed: ${formatRate(bounds.max)} (maximum)`
    : `Playback speed: ${formatRate(bounds.min)} (minimum)`
}

export function presetsForBounds(bounds: RateBounds = LOCAL_RATE_BOUNDS): number[] {
  return SPEED_PRESETS.filter(rate => rate >= bounds.min && rate <= bounds.max)
}

export const PLAYER_HUD_EVENT = 'twatch:player-hud'

export function emitPlayerHud(message: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<string>(PLAYER_HUD_EVENT, { detail: message }))
}

/** Holding the stage never slows an already-fast video. */
export function holdRateFor(current: number, bounds: RateBounds = LOCAL_RATE_BOUNDS): number {
  const base = clampRate(current, bounds)
  return Math.min(bounds.max, Math.max(base, HOLD_PLAYBACK_RATE))
}

type PitchCapableMedia = HTMLMediaElement & {
  mozPreservesPitch?: boolean
  webkitPreservesPitch?: boolean
}

export function applyPreservePitch(media: HTMLMediaElement, preserve = true): void {
  const target = media as PitchCapableMedia
  for (const prop of ['preservesPitch', 'mozPreservesPitch', 'webkitPreservesPitch'] as const) {
    if (!(prop in target)) continue
    try {
      target[prop] = preserve
    } catch {
      // Older engines may expose read-only or throwing setters.
    }
  }
}

const transientRates = new WeakSet<HTMLMediaElement>()
const transientTimers = new WeakMap<HTMLMediaElement, ReturnType<typeof setTimeout>>()

export interface ApplyRateOptions {
  bounds?: RateBounds
  preservePitch?: boolean
}

/**
 * Apply the canonical playback rate to an element. Sets `defaultPlaybackRate`
 * so a spec media `load()`/HLS `attachMedia()` resets to the same rate instead
 * of 1×. Also clears any transient drift/preview marker.
 */
export function applyRate(
  media: HTMLMediaElement | null,
  rate: number,
  options: ApplyRateOptions = {},
): number {
  const next = clampRate(rate, options.bounds ?? LOCAL_RATE_BOUNDS)
  if (!media) return next
  clearTransientRate(media)
  try {
    if (media.defaultPlaybackRate !== next) media.defaultPlaybackRate = next
  } catch {
    // Some media stubs/browsers may reject defaultPlaybackRate writes.
  }
  try {
    if (Math.abs(media.playbackRate - next) > 0.0001) media.playbackRate = next
  } catch {
    // Invalid state (no source, detached element) is handled by the next load.
  }
  if (options.preservePitch !== false) applyPreservePitch(media, true)
  return next
}

export interface TransientRateOptions {
  bounds?: RateBounds
  /** Base room rate restored when no regular apply arrives in time. */
  restoreRate?: number
  /** Set to null to keep the transient rate until explicitly cleared. */
  durationMs?: number | null
}

/**
 * Apply a short-lived rate correction (watch-party drift nudge) or hold
 * preview. The media `ratechange` event caused by this write is ignored by
 * `useMediaPlayer`, so it cannot overwrite UI state or saved preferences.
 */
export function applyTransientRate(
  media: HTMLMediaElement | null,
  rate: number,
  options: TransientRateOptions = {},
): number {
  const next = Number.isFinite(rate)
    ? roundRate(Math.min(MAX_TRANSIENT_RATE, Math.max(MIN_TRANSIENT_RATE, rate)))
    : DEFAULT_PLAYBACK_RATE
  if (!media) return next
  const existingTimer = transientTimers.get(media)
  if (existingTimer) {
    clearTimeout(existingTimer)
    transientTimers.delete(media)
  }
  transientRates.add(media)
  try {
    if (Math.abs(media.playbackRate - next) > 0.0001) media.playbackRate = next
  } catch {
    // Ignore invalid media state.
  }
  const restoreRate = options.restoreRate
  const durationMs = options.durationMs === undefined ? TRANSIENT_RESTORE_MS : options.durationMs
  if (durationMs !== null) {
    const timer = setTimeout(() => {
      transientTimers.delete(media)
      if (!transientRates.has(media)) return
      transientRates.delete(media)
      if (restoreRate != null) {
        applyRate(media, restoreRate, { bounds: options.bounds })
      }
    }, durationMs)
    transientTimers.set(media, timer)
  }
  return next
}

export function isTransientRate(media: HTMLMediaElement | null): boolean {
  return Boolean(media && transientRates.has(media))
}

export function clearTransientRate(media: HTMLMediaElement | null): void {
  if (!media) return
  const timer = transientTimers.get(media)
  if (timer) {
    clearTimeout(timer)
    transientTimers.delete(media)
  }
  transientRates.delete(media)
}
