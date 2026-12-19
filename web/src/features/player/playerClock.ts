import { useSyncExternalStore } from 'react'

export interface BufferedRange {
  start: number
  end: number
}

export interface PlayerClockSnapshot {
  currentTime: number
  buffered: BufferedRange[]
}

const EMPTY_SNAPSHOT: PlayerClockSnapshot = { currentTime: 0, buffered: [] }

function rangesEqual(left: BufferedRange[], right: BufferedRange[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].start !== right[index].start || left[index].end !== right[index].end) {
      return false
    }
  }
  return true
}

/**
 * Tiny external store for high-frequency playback values. Components that do
 * not display time or progress never subscribe, so `timeupdate` ticks cannot
 * rerender the whole player.
 */
export class PlayerClock {
  private listeners = new Set<() => void>()
  private snapshot: PlayerClockSnapshot = EMPTY_SNAPSHOT

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): PlayerClockSnapshot => this.snapshot

  setTime(time: number): void {
    if (!Number.isFinite(time)) return
    const next = Math.max(0, time)
    if (Math.abs(next - this.snapshot.currentTime) < 0.001) return
    this.snapshot = { ...this.snapshot, currentTime: next }
    this.notify()
  }

  setBuffered(buffered: BufferedRange[]): void {
    if (rangesEqual(buffered, this.snapshot.buffered)) return
    this.snapshot = { ...this.snapshot, buffered }
    this.notify()
  }

  reset(): void {
    if (this.snapshot.currentTime === 0 && this.snapshot.buffered.length === 0) return
    this.snapshot = EMPTY_SNAPSHOT
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}

function subscribeNoop(): () => void {
  return () => undefined
}

function getEmptySnapshot(): PlayerClockSnapshot {
  return EMPTY_SNAPSHOT
}

export function usePlayerClock(clock: PlayerClock | null | undefined): PlayerClockSnapshot {
  return useSyncExternalStore(
    clock ? clock.subscribe : subscribeNoop,
    clock ? clock.getSnapshot : getEmptySnapshot,
    clock ? clock.getSnapshot : getEmptySnapshot,
  )
}
