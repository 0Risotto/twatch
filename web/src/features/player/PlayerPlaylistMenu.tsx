import { useMemo } from 'react'

import { ListVideo } from 'lucide-react'

import type { QueueFile } from '@/types/api'

import { cn } from '@/lib/cn'
import { formatBytes } from '@/lib/format'

import type { PlaybackQueueDetail } from './playbackTrack'

export function PlayerPlaylistMenu({
  open,
  onToggle,
  onClose,
  queue,
  queueDetails,
  queueIndex,
  onSwitch,
}: {
  open: boolean
  onToggle: () => void
  onClose: () => void
  queue: QueueFile[]
  queueDetails: PlaybackQueueDetail[]
  queueIndex: number
  onSwitch: (index: number) => void
}) {
  const detailByIndex = useMemo(
    () => new Map(queueDetails.map(detail => [detail.index, detail])),
    [queueDetails],
  )
  return (
    <>
      {open && (
        <button
          type="button"
          aria-label="Close playlist"
          className="absolute inset-0 z-20 cursor-default bg-transparent"
          onClick={onClose}
        />
      )}
      <div
        className="absolute right-4 top-[72px] z-30 sm:right-7 sm:top-[84px]"
        data-player-controls
      >
        <button
          type="button"
          aria-label="Playlist"
          aria-expanded={open}
          onClick={onToggle}
          className="flex items-center gap-2 rounded-[10px] border border-white/15 bg-black/70 px-3.5 py-2 text-[13px] font-medium text-white/85 shadow-lg backdrop-blur transition-colors hover:bg-black/90 hover:text-white"
        >
          <ListVideo className="size-4 text-[var(--accent)]" />
          <span>Episodes</span>
          <span className="font-mono text-[11px] text-white/45">
            {Math.max(1, queueIndex + 1)} / {queue.length}
          </span>
        </button>
        {open && (
          <div className="absolute right-0 mt-3 w-[380px] max-w-[calc(100vw-1.5rem)] rounded-[14px] border border-white/15 bg-black p-2.5 shadow-2xl">
            <div className="flex items-center justify-between px-2.5 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-white/50">
              <span>Episodes</span>
              <span>
                {Math.max(1, queueIndex + 1)} / {queue.length}
              </span>
            </div>
            <div className="max-h-[420px] overflow-y-auto">
              {queue.map((file, index) => {
                const detail = detailByIndex.get(file.index)
                const label = detail
                  ? detail.code
                    ? `${detail.code} · ${detail.title}`
                    : detail.title
                  : file.name
                const showSubtitle = Boolean(detail && detail.subtitle !== label)
                return (
                  <button
                    key={file.index}
                    type="button"
                    onClick={() => {
                      onSwitch(file.index)
                      onClose()
                    }}
                    aria-current={index === queueIndex ? 'true' : undefined}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-[10px] p-2.5 text-left transition-colors hover:bg-white/10',
                      index === queueIndex
                        ? 'bg-[var(--accent-soft)] text-[var(--fg)]'
                        : 'text-white/70 hover:text-white',
                    )}
                  >
                    <span className="relative aspect-video w-[86px] shrink-0 overflow-hidden rounded-[8px] border border-white/10 bg-white/5">
                      {detail?.thumbnail ? (
                        <img
                          src={detail.thumbnail}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="grid h-full w-full place-items-center text-white/25">
                          <ListVideo className="size-4" />
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1 py-0.5">
                      <span className="block truncate text-[12.5px] font-semibold leading-snug">
                        {label}
                      </span>
                      {showSubtitle && detail && (
                        <span className="mt-1 block truncate font-mono text-[10px] text-white/40">
                          {detail.subtitle}
                        </span>
                      )}
                      {detail?.description && (
                        <span className="mt-1 line-clamp-2 block text-[10px] leading-relaxed text-white/35">
                          {detail.description}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 pt-0.5 font-mono text-[10px] tabular text-white/35">
                      {formatBytes(file.size)}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
