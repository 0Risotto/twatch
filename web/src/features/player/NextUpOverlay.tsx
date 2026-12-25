import { useEffect, useState } from 'react'

import { ListVideo, Play } from 'lucide-react'
import { m } from 'motion/react'

import type { QueueFile } from '@/types/api'

import { NEXT_UP_SECONDS } from './playbackContext'
import type { PlaybackQueueDetail } from './playbackTrack'

export function NextUpOverlay({
  file,
  detail,
  onPlayNow,
  onCancel,
}: {
  file: QueueFile
  detail: PlaybackQueueDetail | undefined
  onPlayNow: () => void
  onCancel: () => void
}) {
  const [remaining, setRemaining] = useState(NEXT_UP_SECONDS)
  useEffect(() => {
    setRemaining(NEXT_UP_SECONDS)
    const timer = window.setInterval(() => {
      setRemaining(value => Math.max(0, value - 1))
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [file.index])
  const label = detail
    ? detail.code
      ? `${detail.code} · ${detail.title}`
      : detail.title
    : file.name
  return (
    <m.div
      data-player-controls
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18 }}
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm sm:p-6"
    >
      <m.div
        initial={{ opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 460, damping: 34, mass: 0.8 }}
        className="w-full max-w-[460px] overflow-hidden rounded-[14px] border border-white/15 bg-[#0b0c0f] text-white shadow-2xl"
      >
        {detail?.thumbnail ? (
          <div className="relative aspect-video w-full overflow-hidden bg-black">
            <img
              src={detail.thumbnail}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
          </div>
        ) : (
          <div className="grid aspect-video w-full place-items-center bg-white/5 text-white/25">
            <ListVideo className="size-8" />
          </div>
        )}
        <div className="h-[3px] w-full bg-white/10">
          <div
            className="h-full bg-[var(--accent)] transition-[width] duration-1000 ease-linear"
            style={{ width: `${(remaining / NEXT_UP_SECONDS) * 100}%` }}
          />
        </div>
        <div className="space-y-3 p-5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
            Up next · playing in {remaining}s
          </p>
          <h3 className="text-[19px] font-semibold leading-tight tracking-[-0.02em]">{label}</h3>
          {detail?.description && (
            <p className="line-clamp-3 text-[13px] leading-relaxed text-white/55">
              {detail.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onPlayNow}
              className="inline-flex h-9 items-center gap-2 rounded-[10px] bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
            >
              <Play className="size-3.5 fill-current" />
              Play now
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex h-9 items-center rounded-[10px] border border-white/15 px-4 text-[13px] text-white/70 transition hover:bg-white/10 hover:text-white"
            >
              Cancel
            </button>
          </div>
        </div>
      </m.div>
    </m.div>
  )
}
