import type { WsFrame } from '@/types/api'

type LiveFrameListener = (frame: WsFrame) => void

let activeSocket: WebSocket | null = null
const listeners = new Set<LiveFrameListener>()

export function setLiveSocket(socket: WebSocket | null): void {
  activeSocket = socket
}

export function clearLiveSocket(socket: WebSocket): void {
  if (activeSocket === socket) activeSocket = null
}

export function sendLiveMessage(message: unknown): boolean {
  if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return false
  try {
    activeSocket.send(JSON.stringify(message))
    return true
  } catch {
    return false
  }
}

export function onLiveFrame(listener: LiveFrameListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyLiveFrame(frame: WsFrame): void {
  for (const listener of listeners) listener(frame)
}
