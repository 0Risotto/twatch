import { afterEach, describe, expect, it } from 'vitest'

import { STORAGE_KEYS } from '@/lib/config/storageKeys'

import {
  clampMiniPosition,
  defaultMiniPosition,
  miniWidth,
  readStoredMiniPosition,
  snapMiniPosition,
} from './miniPlayerPosition'

afterEach(() => {
  window.localStorage.clear()
})

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

describe('mini player position', () => {
  it('defaults to the bottom-right corner on desktop', () => {
    setViewport(1280, 720)
    expect(miniWidth()).toBe(340)
    expect(defaultMiniPosition()).toEqual({ x: 924, y: 512.75 })
  })

  it('leaves room for mobile navigation', () => {
    setViewport(390, 844)
    expect(defaultMiniPosition()).toEqual({ x: 34, y: 572.75 })
  })

  it('clamps dragged positions inside the viewport', () => {
    setViewport(1280, 720)
    expect(clampMiniPosition(-500, -500)).toEqual({ x: 8, y: 8 })
    expect(clampMiniPosition(2000, 2000)).toEqual({ x: 932, y: 520.75 })
  })

  it('snaps near viewport edges', () => {
    setViewport(1280, 720)
    expect(snapMiniPosition({ x: 40, y: 500 })).toEqual({ x: 8, y: 520.75 })
    expect(snapMiniPosition({ x: 900, y: 40 })).toEqual({ x: 932, y: 8 })
    expect(snapMiniPosition({ x: 500, y: 300 })).toEqual({ x: 500, y: 300 })
  })

  it('reads a stored position once and clamps it to the viewport', () => {
    setViewport(1280, 720)
    window.localStorage.setItem(
      STORAGE_KEYS.miniPlayerPosition,
      JSON.stringify({ x: 2000, y: -50 }),
    )
    expect(readStoredMiniPosition()).toEqual({
      stored: true,
      position: { x: 932, y: 8 },
    })
  })

  it('falls back to the default corner for missing or invalid stored positions', () => {
    setViewport(1280, 720)
    expect(readStoredMiniPosition()).toEqual({
      stored: false,
      position: { x: 924, y: 512.75 },
    })
    window.localStorage.setItem(STORAGE_KEYS.miniPlayerPosition, '{not-json')
    expect(readStoredMiniPosition()).toEqual({
      stored: false,
      position: { x: 924, y: 512.75 },
    })
    window.localStorage.setItem(
      STORAGE_KEYS.miniPlayerPosition,
      JSON.stringify({ x: 20, y: 'bad' }),
    )
    expect(readStoredMiniPosition()).toEqual({
      stored: false,
      position: { x: 924, y: 512.75 },
    })
  })
})
