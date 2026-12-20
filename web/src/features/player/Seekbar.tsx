import { useEffect, useMemo, useRef, useState } from 'react'

import { Loader2 } from 'lucide-react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

import { cn } from '@/lib/cn'
import { formatTime } from '@/lib/format'

import { useAppStore } from '@/store/app'

import type { PlayerClock } from './playerClock'
import { usePlayerClock } from './playerClock'
import type { MediaChapter } from './useMediaChapters'

interface SeekbarProps {
  clock: PlayerClock
  duration: number
  chapters?: MediaChapter[]
  downloadId?: number | null
  fullyDownloaded?: boolean
  onSeek: (time: number) => void
  getThumbnail?: (time: number) => Promise<string | null>
  getCachedThumbnail?: (time: number) => string | null
  prefetchThumbnail?: (time: number) => void
}

export function Seekbar({
  clock,
  duration,
  chapters,
  downloadId = null,
  fullyDownloaded = true,
  onSeek,
  getThumbnail,
  getCachedThumbnail,
  prefetchThumbnail,
}: SeekbarProps) {
  const { currentTime, buffered } = usePlayerClock(clock)
  const liveDownloadProgress = useAppStore(state => {
    if (fullyDownloaded || downloadId == null) return 1
    const item = state.downloads.find(entry => entry.id === downloadId)
    if (!item) return 0
    return item.complete || item.state === 'completed' ? 1 : Math.max(0, Math.min(1, item.progress))
  })
  const downloadedFraction = fullyDownloaded ? 1 : liveDownloadProgress
  const seekLimited = downloadedFraction < 0.999
  const maxSeekPercent = seekLimited ? Math.max(0, downloadedFraction * 100) : 100
  const barRef = useRef<HTMLDivElement>(null)
  const request = useRef(0)
  const hoverFrame = useRef(0)
  const pendingHover = useRef<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [seeking, setSeeking] = useState(false)
  const [thumbnail, setThumbnail] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  const display = seeking && hover !== null ? hover : progress
  const hoverTime = hover !== null && duration > 0 ? (hover / 100) * duration : null

  const segments = useMemo(() => {
    if (duration <= 0) return []
    return buffered
      .map(range => ({
        left: Math.max(0, (range.start / duration) * 100),
        width: Math.max(0, ((range.end - range.start) / duration) * 100),
      }))
      .filter(segment => segment.width > 0)
  }, [buffered, duration])

  useEffect(
    () => () => {
      if (hoverFrame.current) window.cancelAnimationFrame(hoverFrame.current)
    },
    [],
  )

  // Latest-wins: the newest pointer position is requested immediately and
  // stale captures are ignored when they resolve.
  useEffect(() => {
    if (!getThumbnail || hover === null || duration <= 0) {
      setThumbnail(null)
      setLoading(false)
      return
    }
    const time = (hover / 100) * duration
    const cached = getCachedThumbnail?.(time)
    if (cached) {
      setThumbnail(cached)
      setLoading(false)
      return
    }

    const id = ++request.current
    let cancelled = false
    setLoading(true)
    void getThumbnail(time).then(url => {
      if (cancelled || request.current !== id) return
      setThumbnail(url)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [duration, getCachedThumbnail, getThumbnail, hover])

  const percentAt = (clientX: number) => {
    const element = barRef.current
    if (!element) return 0
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0) return 0
    return Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100))
  }

  const commitHover = (percent: number | null) => {
    if (hoverFrame.current) {
      window.cancelAnimationFrame(hoverFrame.current)
      hoverFrame.current = 0
    }
    pendingHover.current = null
    setHover(percent)
  }

  const scheduleHover = (percent: number) => {
    pendingHover.current = percent
    if (hoverFrame.current) return
    hoverFrame.current = window.requestAnimationFrame(() => {
      hoverFrame.current = 0
      if (pendingHover.current !== null) {
        setHover(pendingHover.current)
        pendingHover.current = null
      }
    })
  }

  const clampPercent = (percent: number) => Math.max(0, Math.min(maxSeekPercent, percent))

  const seekToPercent = (percent: number) => {
    if (duration <= 0) return
    onSeek((clampPercent(percent) / 100) * duration)
  }

  const prefetchAround = (percent: number) => {
    if (!prefetchThumbnail || duration <= 0) return
    const time = (percent / 100) * duration
    prefetchThumbnail(time + 5)
    prefetchThumbnail(time - 5)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    barRef.current?.setPointerCapture?.(event.pointerId)
    barRef.current?.focus({ preventScroll: true })
    const percent = clampPercent(percentAt(event.clientX))
    setSeeking(true)
    commitHover(percent)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    scheduleHover(clampPercent(percentAt(event.clientX)))
  }

  const stopSeeking = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!seeking) return
    try {
      barRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      // Pointer capture may already be released by the browser.
    }
    setSeeking(false)
    const percent = clampPercent(percentAt(event.clientX))
    seekToPercent(percent)
    prefetchAround(percent)
  }

  const cancelSeeking = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (seeking) {
      try {
        barRef.current?.releasePointerCapture(event.pointerId)
      } catch {
        // Pointer capture may already be released by the browser.
      }
      setSeeking(false)
    }
    commitHover(null)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 30 : 5
    const maxTime = duration * (maxSeekPercent / 100)
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      onSeek(
        Math.max(0, Math.min(maxTime, currentTime + (event.key === 'ArrowLeft' ? -step : step))),
      )
    } else if (event.key === 'Home') {
      event.preventDefault()
      onSeek(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      onSeek(maxTime)
    }
  }

  return (
    <div
      ref={barRef}
      role="slider"
      tabIndex={0}
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, Math.round(duration))}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}${seekLimited ? ` · ${Math.round(downloadedFraction * 100)}% downloaded` : ''}`}
      title={
        seekLimited
          ? `Seeking is available within the downloaded ${Math.round(downloadedFraction * 100)}%`
          : undefined
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stopSeeking}
      onPointerCancel={cancelSeeking}
      onPointerLeave={() => {
        if (!seeking) commitHover(null)
      }}
      onKeyDown={onKeyDown}
      className="group/seek relative flex h-6 w-full cursor-pointer touch-none items-center outline-none"
    >
      <div className="relative h-[3px] w-full overflow-hidden rounded-[2px] bg-white/20 transition-[height] duration-150 group-hover/seek:h-1.5 group-focus-visible/seek:h-1.5">
        {seekLimited && downloadedFraction > 0 && (
          <div
            className="absolute inset-y-0 left-0 bg-[var(--accent)]/25"
            style={{ width: `${maxSeekPercent}%` }}
          />
        )}
        {segments.map((segment, index) => (
          <div
            key={`${segment.left}-${index}`}
            className="absolute inset-y-0 bg-white/25"
            style={{ left: `${segment.left}%`, width: `${segment.width}%` }}
          />
        ))}
        {duration > 0 &&
          chapters
            ?.filter(chapter => chapter.start > 0 && chapter.start < duration)
            .map((chapter, index) => (
              <span
                key={`${chapter.start}-${index}`}
                title={chapter.title}
                className="pointer-events-none absolute top-1/2 h-3 w-[2px] -translate-y-1/2 bg-white/55"
                style={{ left: `${(chapter.start / duration) * 100}%` }}
              />
            ))}
        <div
          className="absolute inset-y-0 left-0 bg-[var(--accent)]"
          style={{ width: `${display}%` }}
        />
      </div>

      <div
        className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)] shadow-[0_0_0_2px_rgba(0,0,0,0.45)] transition-transform group-hover/seek:scale-110"
        style={{ left: `${display}%` }}
      />

      {hover !== null && hoverTime !== null && (
        <div
          className="pointer-events-none absolute bottom-full z-20 mb-0.5 flex w-40 -translate-x-1/2 flex-col items-center gap-1.5"
          style={{ left: `clamp(5rem, ${hover}%, calc(100% - 5rem))` }}
        >
          <div className="relative aspect-video w-full overflow-hidden rounded-[4px] border border-white/15 bg-[#07080a] shadow-[0_12px_40px_rgba(0,0,0,0.7)]">
            {thumbnail && (
              <img
                src={thumbnail}
                alt=""
                className={cn(
                  'block h-full w-full object-cover transition-opacity duration-150',
                  loading ? 'opacity-35' : 'opacity-100',
                )}
              />
            )}
            {(loading || !thumbnail) && (
              <div className="absolute inset-0 grid place-items-center">
                {loading ? (
                  <Loader2 className="size-4 animate-spin text-white/70" />
                ) : (
                  <span className="text-[9px] uppercase tracking-[0.16em] text-white/35">
                    no frame
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="rounded-[4px] border border-white/15 bg-black px-2 py-0.5 font-mono text-[10px] tabular text-white/90 shadow-[0_4px_16px_rgba(0,0,0,0.5)]">
            {formatTime(hoverTime)}
          </div>
        </div>
      )}
    </div>
  )
}
