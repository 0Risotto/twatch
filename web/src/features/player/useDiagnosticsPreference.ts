import { useState } from 'react'

import { STORAGE_KEYS } from '@/lib/config/storageKeys'

export function readDiagnosticsPreference(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get('diagnostics') === '1') return true
    return window.localStorage.getItem(STORAGE_KEYS.playerDiagnostics) === '1'
  } catch {
    return false
  }
}

export function canToggleDiagnostics(): boolean {
  if (import.meta.env.DEV) return true
  try {
    return (
      new URLSearchParams(window.location.search).has('diagnostics') ||
      window.localStorage.getItem(STORAGE_KEYS.playerDiagnostics) === '1'
    )
  } catch {
    return false
  }
}

export function useDiagnosticsPreference() {
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(readDiagnosticsPreference)
  return { diagnosticsOpen, setDiagnosticsOpen }
}
