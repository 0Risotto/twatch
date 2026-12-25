import { afterEach, describe, expect, it, vi } from 'vitest'

import { STORAGE_KEYS } from '@/lib/config/storageKeys'

async function loadUiStore() {
  vi.resetModules()
  return (await import('./ui')).useUiStore
}

afterEach(() => {
  localStorage.clear()
  vi.resetModules()
})

describe('ui store', () => {
  it('defaults motion to system without a saved preference', async () => {
    const store = await loadUiStore()
    expect(store.getState().motion).toBe('system')
  })

  it('restores valid saved motion preferences and rejects invalid ones', async () => {
    localStorage.setItem(STORAGE_KEYS.motion, 'reduced')
    expect((await loadUiStore()).getState().motion).toBe('reduced')

    localStorage.setItem(STORAGE_KEYS.motion, 'full')
    expect((await loadUiStore()).getState().motion).toBe('full')

    localStorage.setItem(STORAGE_KEYS.motion, 'invalid')
    expect((await loadUiStore()).getState().motion).toBe('system')
  })

  it('persists motion changes and updates dialog flags', async () => {
    const store = await loadUiStore()
    store.getState().setMotion('reduced')
    expect(store.getState().motion).toBe('reduced')
    expect(localStorage.getItem(STORAGE_KEYS.motion)).toBe('reduced')

    store.getState().setCommandOpen(true)
    store.getState().setShortcutsOpen(true)
    store.getState().setActivityOpen(true)
    store.getState().setAddTorrentOpen(true)
    store.getState().setPartyDialogOpen(true)
    expect(store.getState()).toMatchObject({
      commandOpen: true,
      shortcutsOpen: true,
      activityOpen: true,
      addTorrentOpen: true,
      partyDialogOpen: true,
    })
  })
})
