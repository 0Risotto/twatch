import { useEffect } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import type { WsFrame } from '@/types/api'

import { api } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/config/storageKeys'
import { apiPaths } from '@/lib/endpoints'
import { errorMessage } from '@/lib/errors'
import { clearLiveSocket, notifyLiveFrame, setLiveSocket } from '@/lib/liveSocket'
import { queryKeys } from '@/lib/queryKeys'
import { readStorageItem } from '@/lib/storage/jsonStore'
import { applyTheme, DEFAULT_THEME, isKnownTheme } from '@/lib/themes'

import { useAppStore } from '@/store/app'

const MAX_RETRY_MS = 5000

/** Bootstrap the SPA and keep it in sync over the WebSocket. */
export function useLive(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    let cancelled = false
    let socket: WebSocket | null = null
    let timer: number | undefined
    let attempts = 0

    // The invite landing page is static and needs no local session.
    if (window.location.pathname.startsWith('/join/')) return

    const connect = async () => {
      try {
        const data = await api.bootstrap()
        if (cancelled) return
        useAppStore.getState().applyBootstrap(data)
      } catch (error) {
        if (cancelled) return
        useAppStore.getState().addToast('error', errorMessage(error, 'Could not reach twatchd'))
      }
      if (cancelled) return

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const current = new WebSocket(`${protocol}//${window.location.host}${apiPaths.ws}`)
      socket = current
      setLiveSocket(current)

      current.onopen = () => {
        attempts = 0
        useAppStore.getState().setConnected(true)
        if (timer) window.clearTimeout(timer)
      }
      current.onmessage = event => {
        try {
          const frame = JSON.parse(event.data as string) as WsFrame
          useAppStore.getState().applyFrame(frame)
          if (frame.type === 'plugins') {
            queryClient.setQueryData(queryKeys.plugins, frame.plugins)
            for (const queryKey of [
              queryKeys.catalogRows,
              queryKeys.catalogRowRoot,
              queryKeys.catalogSearchRoot,
              queryKeys.catalogItemRoot,
              queryKeys.catalogReleasesRoot,
            ]) {
              void queryClient.invalidateQueries({ queryKey })
            }
          }
          notifyLiveFrame(frame)
        } catch {
          // Ignore malformed frames.
        }
      }
      current.onerror = () => current.close()
      current.onclose = () => {
        clearLiveSocket(current)
        useAppStore.getState().setConnected(false)
        if (cancelled) return
        attempts += 1
        const delay = Math.min(MAX_RETRY_MS, 350 * 2 ** Math.min(attempts, 4))
        timer = window.setTimeout(connect, delay)
      }
    }

    void connect()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
      if (socket) clearLiveSocket(socket)
      socket?.close()
    }
  }, [queryClient])
}

/** Apply the active theme from config/themes as CSS custom properties. */
export function useThemeSync(): void {
  const config = useAppStore(state => state.config)

  useEffect(() => {
    const stored = readStorageItem(STORAGE_KEYS.theme) ?? undefined
    const candidate = config?.theme ?? stored ?? DEFAULT_THEME
    applyTheme(isKnownTheme(candidate) ? candidate : DEFAULT_THEME)
  }, [config?.theme])
}
