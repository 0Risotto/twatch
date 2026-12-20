import { useCallback, useEffect, useRef } from 'react'

import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'

import type { ToastItem, ToastLevel } from '@/types/api'

import { springs } from '@/lib/motion'

import { useAppStore } from '@/store/app'

const icons: Record<ToastLevel, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
}

const accents: Record<ToastLevel, string> = {
  info: 'var(--badge-stream)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  error: 'var(--danger)',
}

function Toast({ toast }: { toast: ToastItem }) {
  const dismissToast = useAppStore(state => state.dismissToast)
  const Icon = icons[toast.level]
  const timer = useRef<number | undefined>(undefined)
  const duration = toast.level === 'error' ? 6500 : toast.action ? 6000 : 4200

  const armTimer = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => dismissToast(toast.id), duration)
  }, [dismissToast, duration, toast.id])

  const pauseTimer = useCallback(() => {
    if (timer.current) {
      window.clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [])

  useEffect(() => {
    armTimer()
    return () => {
      if (timer.current) window.clearTimeout(timer.current)
    }
  }, [armTimer])

  return (
    <m.div
      layout
      initial={{ opacity: 0, y: 14, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.12 } }}
      transition={springs.snappy}
      onPointerEnter={pauseTimer}
      onPointerLeave={armTimer}
      onFocusCapture={pauseTimer}
      onBlurCapture={armTimer}
      className="glass-strong pointer-events-auto flex w-[min(380px,calc(100vw-2rem))] items-start gap-3 rounded-[var(--radius-lg)] border-l-2 p-3.5"
      style={{ borderLeftColor: accents[toast.level] }}
    >
      <Icon
        className="mt-0.5 size-4 shrink-0"
        style={{ color: accents[toast.level] }}
        aria-hidden
      />
      <p className="min-w-0 flex-1 text-[13px] leading-snug text-[var(--fg)]">{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            const action = toast.action
            dismissToast(toast.id)
            action?.onClick()
          }}
          className="shrink-0 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2 py-1 text-[11px] font-semibold text-[var(--accent)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--hover)]"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        className="-m-1 rounded-md p-1 text-[var(--muted)] transition hover:bg-[var(--hover)] hover:text-[var(--fg)]"
        aria-label="Dismiss notification"
      >
        <X className="size-3.5" />
      </button>
    </m.div>
  )
}

export function ToastViewport() {
  const toasts = useAppStore(state => state.toasts)
  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      data-toast-viewport
      className="pointer-events-none fixed bottom-4 right-4 z-[70] flex flex-col items-end gap-2"
    >
      <AnimatePresence initial={false}>
        {toasts.map(toast => (
          <Toast key={toast.id} toast={toast} />
        ))}
      </AnimatePresence>
    </div>
  )
}
