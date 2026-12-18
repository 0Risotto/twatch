import { cn } from '@/lib/cn'

import { useAppStore } from '@/store/app'

interface OverlayValue {
  text?: unknown
  tone?: unknown
}

const toneClass: Record<string, string> = {
  info: 'border-white/15 bg-black text-white/85',
  success: 'border-[var(--success)] bg-black text-[var(--success)]',
  warning: 'border-[var(--warning)] bg-black text-[var(--warning)]',
  danger: 'border-[var(--danger)] bg-black text-[var(--danger)]',
}

export function PluginOverlay({ compact = false }: { compact?: boolean }) {
  const slots = useAppStore(state => state.pluginSlots)
  const overlays = slots.filter(slot => slot.slot === 'player.overlay')
  if (overlays.length === 0) return null

  return (
    <div
      className={cn(
        'pointer-events-none absolute z-20 flex max-w-[min(24rem,calc(100vw-2rem))] flex-col gap-2',
        compact ? 'left-2 top-2' : 'left-4 top-20',
      )}
    >
      {overlays.map(slot => {
        const value = slot.value as OverlayValue | null
        if (!value || typeof value.text !== 'string') return null
        const tone = typeof value.tone === 'string' ? value.tone : 'info'
        return (
          <div
            key={`${slot.pluginId}:${slot.slot}`}
            className={cn(
              'truncate rounded-[4px] border px-2.5 py-1 text-[11px] font-medium shadow-lg',
              toneClass[tone] ?? toneClass.info,
            )}
          >
            {value.text}
          </div>
        )
      })}
    </div>
  )
}
