import { useCallback, useEffect, useRef, useState } from 'react'

import type { TouchEvent as ReactTouchEvent } from 'react'

const DOUBLE_TAP_MS = 320
const SINGLE_TAP_MS = 340
const LONG_PRESS_MS = 500
const MOVE_THRESHOLD = 12

export interface TouchGestureActions {
  enabled: boolean
  toggle: () => void
  skip: (delta: number) => void
  getVolume: () => number
  setVolume: (volume: number) => void
  getRate: () => number
  setRate: (rate: number) => void
}

interface GestureState {
  startX: number
  startY: number
  startVolume: number
  startRate: number
  height: number
  vertical: boolean
  moved: boolean
  longPress: boolean
}

function isInteractive(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest('button, input, a, select, [role="slider"], [data-player-controls]'))
  )
}

/**
 * Mobile video gestures: single tap play/pause, double tap ±10s, vertical
 * swipe volume, and long press for temporary 2× playback.
 */
export function usePlayerTouchGestures(actions: TouchGestureActions) {
  const actionsRef = useRef(actions)
  actionsRef.current = actions
  const [feedback, setFeedback] = useState<string | null>(null)
  const feedbackTimer = useRef(0)
  const longPressTimer = useRef(0)
  const tapTimer = useRef(0)
  const gesture = useRef<GestureState | null>(null)
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null)

  const showFeedback = useCallback((text: string | null, duration = 700) => {
    window.clearTimeout(feedbackTimer.current)
    setFeedback(text)
    if (text && duration > 0) {
      feedbackTimer.current = window.setTimeout(() => setFeedback(null), duration)
    }
  }, [])

  const clearTimers = useCallback(() => {
    window.clearTimeout(longPressTimer.current)
    window.clearTimeout(tapTimer.current)
  }, [])

  useEffect(
    () => () => {
      clearTimers()
      window.clearTimeout(feedbackTimer.current)
    },
    [clearTimers],
  )

  const onTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    if (!actionsRef.current.enabled) return
    if (isInteractive(event.target)) {
      clearTimers()
      gesture.current = null
      return
    }
    const touch = event.touches[0]
    if (!touch) return
    const now = Date.now()
    const prior = lastTap.current
    if (
      prior &&
      now - prior.time <= DOUBLE_TAP_MS &&
      Math.hypot(touch.clientX - prior.x, touch.clientY - prior.y) < 44
    ) {
      clearTimers()
      gesture.current = null
      lastTap.current = null
      const rect = event.currentTarget.getBoundingClientRect()
      const forward = touch.clientX >= rect.left + rect.width / 2
      actionsRef.current.skip(forward ? 10 : -10)
      showFeedback(forward ? '+10s' : '−10s')
      return
    }

    window.clearTimeout(tapTimer.current)
    tapTimer.current = 0
    lastTap.current = { time: now, x: touch.clientX, y: touch.clientY }
    const rect = event.currentTarget.getBoundingClientRect()
    const next: GestureState = {
      startX: touch.clientX,
      startY: touch.clientY,
      startVolume: actionsRef.current.getVolume(),
      startRate: actionsRef.current.getRate(),
      height: Math.max(1, rect.height),
      vertical: false,
      moved: false,
      longPress: false,
    }
    gesture.current = next
    window.clearTimeout(longPressTimer.current)
    longPressTimer.current = window.setTimeout(() => {
      const active = gesture.current
      if (!active || active.moved || active.vertical) return
      active.longPress = true
      actionsRef.current.setRate(2)
      showFeedback('2× speed', 0)
    }, LONG_PRESS_MS)
  }

  const onTouchMove = (event: ReactTouchEvent<HTMLElement>) => {
    const active = gesture.current
    if (!active || active.longPress) return
    const touch = event.touches[0]
    if (!touch) return
    const deltaX = touch.clientX - active.startX
    const deltaY = touch.clientY - active.startY
    if (!active.moved && (Math.abs(deltaX) > MOVE_THRESHOLD || Math.abs(deltaY) > MOVE_THRESHOLD)) {
      active.moved = true
      window.clearTimeout(longPressTimer.current)
    }
    if (!active.moved) return
    if (Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 16) {
      active.vertical = true
      const next = Math.max(0, Math.min(1, active.startVolume - deltaY / (active.height * 0.85)))
      actionsRef.current.setVolume(next)
      showFeedback(`Volume ${Math.round(next * 100)}%`, 0)
      if (event.cancelable) event.preventDefault()
    }
  }

  const finish = () => {
    window.clearTimeout(longPressTimer.current)
    const active = gesture.current
    gesture.current = null
    if (!active) return
    if (active.longPress) {
      actionsRef.current.setRate(active.startRate)
      showFeedback(null, 0)
      return
    }
    if (active.vertical || active.moved) {
      showFeedback(null, 0)
      return
    }
    window.clearTimeout(tapTimer.current)
    tapTimer.current = window.setTimeout(() => {
      lastTap.current = null
      actionsRef.current.toggle()
    }, SINGLE_TAP_MS)
  }

  const onTouchCancel = () => {
    clearTimers()
    const active = gesture.current
    gesture.current = null
    if (active?.longPress) {
      actionsRef.current.setRate(active.startRate)
    }
    if (active) showFeedback(null, 0)
  }

  return {
    feedback,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd: finish,
      onTouchCancel,
    },
  }
}
