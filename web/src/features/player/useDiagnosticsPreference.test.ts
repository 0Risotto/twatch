import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { STORAGE_KEYS } from '@/lib/config/storageKeys'

import {
  canToggleDiagnostics,
  readDiagnosticsPreference,
  useDiagnosticsPreference,
} from './useDiagnosticsPreference'

afterEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('diagnostics preference', () => {
  it('defaults to off without a query or stored preference', () => {
    expect(readDiagnosticsPreference()).toBe(false)
  })

  it('enables diagnostics from the query parameter', () => {
    window.history.replaceState(null, '', '/player?download=1&diagnostics=1')
    expect(readDiagnosticsPreference()).toBe(true)
  })

  it('reads the stored preference and toggles it', () => {
    window.localStorage.setItem(STORAGE_KEYS.playerDiagnostics, '1')
    expect(readDiagnosticsPreference()).toBe(true)

    const { result } = renderHook(() => useDiagnosticsPreference())
    expect(result.current.diagnosticsOpen).toBe(true)
    act(() => result.current.setDiagnosticsOpen(open => !open))
    expect(result.current.diagnosticsOpen).toBe(false)
    expect(canToggleDiagnostics()).toBe(true)
  })
})
