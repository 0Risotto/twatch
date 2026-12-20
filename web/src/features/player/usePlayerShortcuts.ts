import { useEffect, useRef } from 'react'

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
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isInteractive(event.target)) return
      const current = actionsRef.current

      const key = event.key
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
          's',
          'S',
          'r',
          'R',
          '[',
          ']',
        ])
        if (!repeatable.has(key)) return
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
          current.setRate(current.rate() - 0.25)
          handled = true
          break
        case ']':
          current.setRate(current.rate() + 0.25)
          handled = true
          break
        case '\\':
          current.setRate(1)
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
