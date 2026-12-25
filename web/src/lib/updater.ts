import { useCallback, useEffect, useState } from 'react'

import { GITHUB_RELEASES_URL, releaseTagUrl } from '@/lib/config/links'

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'not-available'
  | 'error'
  | 'disabled'

export interface UpdaterState {
  status: UpdaterStatus
  reason: string | null
  managedBy: string | null
  currentVersion: string
  version: string | null
  progress: number | null
  bytesPerSecond: number | null
  transferred: number | null
  total: number | null
  message: string | null
  checkedAt: number | null
  canCheck: boolean
  canDownload: boolean
  canInstall: boolean
}

export interface TwatchUpdaterBridge {
  getState: () => Promise<UpdaterState>
  check: () => Promise<UpdaterState>
  download: () => Promise<UpdaterState>
  install: () => Promise<UpdaterState>
  onState: (listener: (state: UpdaterState) => void) => () => void
}

declare global {
  interface Window {
    twatchUpdater?: TwatchUpdaterBridge
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Update action failed'
}

export interface UpdaterController {
  supported: boolean
  state: UpdaterState | null
  actionError: string | null
  check: () => Promise<void>
  download: () => Promise<void>
  install: () => Promise<void>
}

export function useUpdater(): UpdaterController {
  const [bridge] = useState<TwatchUpdaterBridge | undefined>(() =>
    typeof window === 'undefined' ? undefined : window.twatchUpdater,
  )
  const [state, setState] = useState<UpdaterState | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (!bridge) return
    let active = true
    const unsubscribe = bridge.onState(next => {
      if (active) setState(next)
    })
    void bridge
      .getState()
      .then(next => {
        if (active) setState(next)
      })
      .catch(error => {
        if (active) setActionError(errorMessage(error))
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [bridge])

  const run = useCallback(
    async (action: 'check' | 'download' | 'install') => {
      if (!bridge) return
      setActionError(null)
      try {
        const next = await bridge[action]()
        if (next) setState(next)
      } catch (error) {
        setActionError(errorMessage(error))
      }
    },
    [bridge],
  )

  return {
    supported: Boolean(bridge),
    state,
    actionError,
    check: () => run('check'),
    download: () => run('download'),
    install: () => run('install'),
  }
}

export function releaseUrl(version?: string | null): string {
  return version ? releaseTagUrl(version) : GITHUB_RELEASES_URL
}
