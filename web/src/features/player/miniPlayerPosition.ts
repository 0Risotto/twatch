import { STORAGE_KEYS } from '@/lib/config/storageKeys'

const MINI_WIDTH = 340

export function miniWidth(): number {
  return Math.min(MINI_WIDTH, Math.max(200, window.innerWidth - 32))
}

export function clampMiniPosition(x: number, y: number): { x: number; y: number } {
  const width = miniWidth()
  const height = (width * 9) / 16
  const maxX = Math.max(8, window.innerWidth - width - 8)
  const maxY = Math.max(8, window.innerHeight - height - 8)
  return {
    x: Math.min(Math.max(8, x), maxX),
    y: Math.min(Math.max(8, y), maxY),
  }
}

/** Snap a dragged mini player to a nearby viewport edge. */
export function snapMiniPosition(position: { x: number; y: number }): { x: number; y: number } {
  const width = miniWidth()
  const height = (width * 9) / 16
  const margin = 8
  const threshold = 48
  const right = Math.max(margin, window.innerWidth - width - margin)
  const bottom = Math.max(margin, window.innerHeight - height - margin)
  let x = position.x
  let y = position.y
  if (Math.abs(x - margin) <= threshold) x = margin
  else if (Math.abs(x - right) <= threshold) x = right
  if (Math.abs(y - margin) <= threshold) y = margin
  else if (Math.abs(y - bottom) <= threshold) y = bottom
  return clampMiniPosition(x, y)
}

/** Default to the bottom-right corner, above mobile navigation when present. */
export function defaultMiniPosition(): { x: number; y: number } {
  const width = miniWidth()
  const height = (width * 9) / 16
  const bottom = window.innerWidth < 640 ? 80 : 16
  return clampMiniPosition(window.innerWidth - width - 16, window.innerHeight - height - bottom)
}

export function readStoredMiniPosition(): {
  stored: boolean
  position: { x: number; y: number }
} {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.miniPlayerPosition)
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: number; y?: number }
      if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
        return {
          stored: true,
          position: clampMiniPosition(parsed.x as number, parsed.y as number),
        }
      }
    }
  } catch {
    // Fall back to the default corner.
  }
  return { stored: false, position: defaultMiniPosition() }
}
