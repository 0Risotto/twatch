import { useEffect, useRef } from 'react'

import {
  DEFAULT_PLAYBACK_RATE,
  isNormalRate,
  LOCAL_RATE_BOUNDS,
  type RateBounds,
  stepRate,
} from '@/features/player/playbackRate'

interface ShortcutActions {
  enabled: boolean
  toggle: () => void
  seek: (time: number) => void
  seekToEnd: () => void
  skip: (delta: number) => void
  setVolume: (volume: number) => void
  volume: () => number
  toggleMute: () => void
  toggleFullscreen: () => void
  togglePip: () => void
  cycleSubtitles: () => void
  next: () => void
  prev: () => void
  setRate: (rate: number) => void
  rate: () => number
  rateBounds?: RateBounds
  rateRepeat?: boolean
  onRateLimit?: (direction: 1 | -1, bounds: RateBounds) => void
}

const ALT_GRAPH_KEYS: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
}

function isInteractive(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(
    target.closest(
      'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="tab"]',
    ),
  )
}

/**
 * Player-scoped keyboard controls.
 *
 * Capture phase + `stopPropagation` keeps the global `g`/`?` bindings from
 * firing while the player is focused.
 */
export function usePlayerShortcuts(actions: ShortcutActions): void {
  const actionsRef = useRef(actions)
  actionsRef.current = actions
  const enabled = actions.enabled

  useEffect(() => {
    if (!enabled) return

    const onKeyDown = (event: KeyboardEvent) => {
      const altGraph = Boolean(event.getModifierState?.('AltGraph'))
      // AltGr reports ctrlKey+altKey on Windows/Linux; keep bracket shortcuts
      // usable on layouts where AltGr+8/9/ß produces [ ] \.
      if (event.metaKey || (event.ctrlKey && !altGraph) || (event.altKey && !altGraph)) return
      if (isInteractive(event.target)) return
      const current = actionsRef.current

      const key = altGraph ? (ALT_GRAPH_KEYS[event.code] ?? event.key) : event.key
      if (event.repeat) {
        const repeatable = new Set([
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown',
          'j',
          'J',
          'l',
          'L',
          '[',
          ']',
        ])
        if (!repeatable.has(key)) return
        if (current.rateRepeat === false && (key === '[' || key === ']')) return
      }
      let handled = false

      switch (key) {
        case ' ':
        case 'k':
        case 'K':
          current.toggle()
          handled = true
          break
        case 'ArrowLeft':
          current.skip(event.shiftKey ? -30 : -5)
          handled = true
          break
        case 'ArrowRight':
          current.skip(event.shiftKey ? 30 : 5)
          handled = true
          break
        case 'ArrowUp':
          current.setVolume(current.volume() + 0.05)
          handled = true
          break
        case 'ArrowDown':
          current.setVolume(current.volume() - 0.05)
          handled = true
          break
        case 'j':
        case 'J':
          current.skip(-10)
          handled = true
          break
        case 'l':
        case 'L':
          current.skip(10)
          handled = true
          break
        case 's':
        case 'S':
          current.skip(85)
          handled = true
          break
        case 'r':
        case 'R':
          current.skip(-10)
          handled = true
          break
        case 'm':
        case 'M':
          current.toggleMute()
          handled = true
          break
        case 'f':
        case 'F':
          current.toggleFullscreen()
          handled = true
          break
        case 'p':
        case 'P':
          current.togglePip()
          handled = true
          break
        case 'c':
        case 'C':
          current.cycleSubtitles()
          handled = true
          break
        case 'n':
        case 'N':
          current.next()
          handled = true
          break
        case 'b':
        case 'B':
          current.prev()
          handled = true
          break
        case '[':
        case ']': {
          const direction: 1 | -1 = key === ']' ? 1 : -1
          const bounds = current.rateBounds ?? LOCAL_RATE_BOUNDS
          const result = stepRate(current.rate(), direction, bounds)
          if (result.changed) current.setRate(result.rate)
          else if (!event.repeat) current.onRateLimit?.(direction, bounds)
          handled = true
          break
        }
        case '\\':
          if (!isNormalRate(current.rate())) current.setRate(DEFAULT_PLAYBACK_RATE)
          handled = true
          break
        case 'Home':
          current.seek(0)
          handled = true
          break
        case 'End':
          current.seekToEnd()
          handled = true
          break
        default:
          break
      }

      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [enabled])
}
