import { create } from 'zustand'

import { STORAGE_KEYS } from '@/lib/config/storageKeys'
import { readStorageItem, writeStorageItem } from '@/lib/storage/jsonStore'

export type MotionPreference = 'system' | 'full' | 'reduced'

interface UiState {
  commandOpen: boolean
  shortcutsOpen: boolean
  motion: MotionPreference
  activityOpen: boolean
  addTorrentOpen: boolean
  partyDialogOpen: boolean
  setCommandOpen: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  setMotion: (motion: MotionPreference) => void
  setActivityOpen: (open: boolean) => void
  setAddTorrentOpen: (open: boolean) => void
  setPartyDialogOpen: (open: boolean) => void
}

function readMotion(): MotionPreference {
  const saved = readStorageItem(STORAGE_KEYS.motion)
  return saved === 'full' || saved === 'reduced' || saved === 'system' ? saved : 'system'
}

export const useUiStore = create<UiState>(set => ({
  commandOpen: false,
  shortcutsOpen: false,
  motion: readMotion(),
  activityOpen: false,
  addTorrentOpen: false,
  partyDialogOpen: false,
  setCommandOpen: commandOpen => set({ commandOpen }),
  setShortcutsOpen: shortcutsOpen => set({ shortcutsOpen }),
  setMotion: motion => {
    writeStorageItem(STORAGE_KEYS.motion, motion)
    set({ motion })
  },
  setActivityOpen: activityOpen => set({ activityOpen }),
  setAddTorrentOpen: addTorrentOpen => set({ addTorrentOpen }),
  setPartyDialogOpen: partyDialogOpen => set({ partyDialogOpen }),
}))
