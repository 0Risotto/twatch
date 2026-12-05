const settleTimers = new WeakMap<Element, number>()

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

export interface ScrollGesture {
  direction: 'up' | 'down'
  startedAt: number
  lastAt: number
  step: number
}

const BASE_SCROLL_STEP = 96
const MAX_SCROLL_STEP = 280
const GESTURE_GAP_MS = 180

/**
 * Return the next accelerated scroll amount for a held arrow key.
 * A new press starts at 96px; holding adds speed over time.
 */
export function nextScrollGesture(
  current: ScrollGesture | null,
  direction: 'up' | 'down',
  now = performance.now(),
): { gesture: ScrollGesture; delta: number } {
  const continuing =
    current !== null && current.direction === direction && now - current.lastAt < GESTURE_GAP_MS

  const gesture = continuing
    ? {
        ...current,
        lastAt: now,
        step: Math.min(MAX_SCROLL_STEP, BASE_SCROLL_STEP + (now - current.startedAt) * 0.16),
      }
    : {
        direction,
        startedAt: now,
        lastAt: now,
        step: BASE_SCROLL_STEP,
      }

  return {
    gesture,
    delta: direction === 'down' ? gesture.step : -gesture.step,
  }
}

export function scrollElementBy(node: Element | null, delta: number): void {
  if (!node) return
  if (!(node instanceof HTMLElement) && !(node instanceof SVGElement)) return
  const max = node.scrollHeight - node.clientHeight
  node.scrollTo({
    top: clamp(node.scrollTop + delta, 0, Math.max(0, max)),
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
}

/** A tiny overshoot and settle, used when a held scroll key is released. */
export function settleElementScroll(node: Element | null, direction: 'up' | 'down'): void {
  if (!node || prefersReducedMotion()) return
  if (!(node instanceof HTMLElement) && !(node instanceof SVGElement)) return
  const max = Math.max(0, node.scrollHeight - node.clientHeight)
  const current = node.scrollTop
  const overshoot = direction === 'down' ? 10 : -10
  const settle = direction === 'down' ? -3 : 3
  const previous = settleTimers.get(node)
  if (previous) window.clearTimeout(previous)

  node.scrollTo({ top: clamp(current + overshoot, 0, max), behavior: 'smooth' })
  const timer = window.setTimeout(() => {
    node.scrollTo({ top: clamp(current + settle, 0, max), behavior: 'smooth' })
    settleTimers.delete(node)
  }, 85)
  settleTimers.set(node, timer)
}
