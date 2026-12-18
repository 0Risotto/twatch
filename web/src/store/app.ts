import { create } from 'zustand'

import type {
  BootstrapSnapshot,
  ConfigView,
  DownloadSnapshot,
  PluginUiSlot,
  SessionSnapshot,
  ThemeSpec,
  ToastItem,
  ToastLevel,
  WsFrame,
} from '@/types/api'

interface AppState {
  booted: boolean
  bootstrap: BootstrapSnapshot | null
  session: SessionSnapshot | null
  downloads: DownloadSnapshot[]
  config: ConfigView | null
  themes: ThemeSpec[]
  searchConfigured: boolean
  connected: boolean
  revision: number
  toasts: ToastItem[]
  pluginSlots: PluginUiSlot[]

  applyBootstrap: (data: BootstrapSnapshot) => void
  applyFrame: (frame: WsFrame) => void
  setConnected: (connected: boolean) => void
  setSession: (session: SessionSnapshot | null) => void
  setDownloads: (downloads: DownloadSnapshot[]) => void
  setConfig: (config: ConfigView) => void
  setSearchConfigured: (configured: boolean) => void
  optimisticSelect: (indices: number[], selected: boolean) => void
  optimisticRemoveDownload: (id: number) => void
  optimisticRename: (index: number, name: string) => void
  addToast: (level: ToastLevel, message: string) => number
  dismissToast: (id: number) => void
}

let toastSeq = 0

function recomputeSelection(
  session: SessionSnapshot,
  indices: number[],
  selected: boolean,
): SessionSnapshot {
  const wanted = new Set(indices)
  const files = session.files.map(file => (wanted.has(file.index) ? { ...file, selected } : file))
  const selectedFiles = files.filter(file => file.selected)
  return {
    ...session,
    files,
    selectedCount: selectedFiles.length,
    selectedSize: selectedFiles.reduce((sum, file) => sum + file.size, 0),
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  booted: false,
  bootstrap: null,
  session: null,
  downloads: [],
  config: null,
  themes: [],
  searchConfigured: false,
  connected: false,
  revision: 0,
  toasts: [],
  pluginSlots: [],

  applyBootstrap: data =>
    set({
      booted: true,
      bootstrap: data,
      session: data.session,
      downloads: data.downloads,
      config: data.config,
      themes: data.themes,
      searchConfigured: data.searchConfigured,
      revision: 0,
    }),

  applyFrame: frame => {
    const state = get()
    if (frame.type === 'snapshot') {
      set({
        session: frame.session,
        downloads: frame.downloads,
        revision: frame.revision,
        connected: true,
      })
      return
    }
    if (frame.type === 'pluginUi') {
      set({ pluginSlots: frame.slots })
      return
    }
    if (frame.type === 'playbackCommands' || frame.type === 'playbackSeekDecision') return
    if (frame.revision <= state.revision) return
    switch (frame.type) {
      case 'session':
        set({ session: frame.session, revision: frame.revision })
        break
      case 'downloads':
        set({ downloads: frame.downloads, revision: frame.revision })
        break
      case 'toast':
        set({
          revision: frame.revision,
          toasts: [...state.toasts, { id: ++toastSeq, level: frame.level, message: frame.message }],
        })
        break
      case 'resync':
        set({ revision: frame.revision })
        break
    }
  },

  setConnected: connected => set({ connected }),
  setSession: session => set({ session }),
  setDownloads: downloads => set({ downloads }),
  setConfig: config => set({ config }),
  setSearchConfigured: configured => set({ searchConfigured: configured }),
  optimisticSelect: (indices, selected) => {
    const session = get().session
    if (!session) return
    set({ session: recomputeSelection(session, indices, selected) })
  },
  optimisticRemoveDownload: id =>
    set(state => ({ downloads: state.downloads.filter(download => download.id !== id) })),
  optimisticRename: (index, name) => {
    const session = get().session
    if (!session) return
    set({
      session: {
        ...session,
        files: session.files.map(file => (file.index === index ? { ...file, name } : file)),
      },
    })
  },
  addToast: (level, message) => {
    const id = ++toastSeq
    set(state => ({ toasts: [...state.toasts, { id, level, message }] }))
    return id
  },
  dismissToast: id => set(state => ({ toasts: state.toasts.filter(toast => toast.id !== id) })),
}))
