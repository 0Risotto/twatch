import { useEffect, useRef, useState } from 'react'

import { TriangleAlert } from 'lucide-react'
import type { ReactNode, RefObject } from 'react'

import { cn } from '@/lib/cn'

import { type HlsAudioController, useHlsPlayback } from '@/features/player/useHlsPlayback'
import { useNativeAudioTracks } from '@/features/player/useNativeAudioTracks'

export interface VideoSurfaceError {
  title: string
  description: string
  retryLabel?: string
}

interface VideoSurfaceProps {
  source: string
  mediaRef?: RefObject<HTMLMediaElement | null>
  controls?: boolean
  autoPlay?: boolean
  poster?: string
  className?: string
  containerClassName?: string
  onClick?: () => void
  onDoubleClick?: () => void
  reloadOnRetry?: boolean
  errorCopy?: VideoSurfaceError | null
  onHlsAudioController?: (controller: HlsAudioController | null) => void
  preferenceKey?: string
  children?: ReactNode
}

/**
 * One video surface for direct and HLS playback. The player owns controls and
 * subtitles; smaller surfaces such as the local library can use native controls.
 */
export function VideoSurface({
  source,
  mediaRef,
  controls = false,
  autoPlay = false,
  poster,
  className,
  containerClassName,
  onClick,
  onDoubleClick,
  reloadOnRetry = false,
  errorCopy,
  onHlsAudioController,
  preferenceKey,
  children,
}: VideoSurfaceProps) {
  const localRef = useRef<HTMLVideoElement | null>(null)
  const [copiedDetails, setCopiedDetails] = useState(false)
  const resolvedRef = mediaRef ?? localRef
  const { attempt, hlsError, hlsErrorDetails, isHls, retry } = useHlsPlayback(source, resolvedRef, {
    onAudioController: onHlsAudioController,
    preferenceKey,
  })
  useNativeAudioTracks(resolvedRef, !isHls, onHlsAudioController, source)
  useEffect(() => {
    if (!autoPlay) return
    const media = resolvedRef.current
    if (!media) return
    let cancelled = false
    let started = false
    const detach = () => {
      media.removeEventListener('loadeddata', start)
      media.removeEventListener('canplay', start)
      media.removeEventListener('pause', stop)
      media.removeEventListener('twatch:userpause', stop)
    }
    const stop = () => {
      cancelled = true
      detach()
    }
    const start = () => {
      if (cancelled || started || media.ended) return
      started = true
      // Autoplay is one-shot for this source. Do not leave canplay listeners
      // attached or a later buffering recovery will restart a user-paused video.
      detach()
      const result = media.play?.()
      if (result && typeof result.catch === 'function') {
        void result.catch(() => {
          // Autoplay policy may require another user gesture; controls stay visible.
        })
      }
    }
    media.addEventListener('loadeddata', start)
    media.addEventListener('canplay', start)
    media.addEventListener('pause', stop)
    media.addEventListener('twatch:userpause', stop)
    if (media.readyState >= 2) start()
    return () => {
      cancelled = true
      detach()
    }
  }, [autoPlay, resolvedRef, source])

  const retryPlayback = () => {
    const media = resolvedRef.current
    const resumeAt = media?.currentTime ?? 0
    // Retry preserves the current playback intent: if the user paused before
    // or during the retry, do not start playing when metadata arrives.
    const shouldPlay = media ? !media.paused : false
    if (media) {
      let cancelled = false
      const cancel = () => {
        cancelled = true
        media.removeEventListener('loadedmetadata', restore)
        media.removeEventListener('pause', cancel)
        media.removeEventListener('twatch:userpause', cancel)
      }
      const restore = () => {
        if (cancelled) return
        cancel()
        if (resumeAt > 0.5) {
          try {
            media.currentTime = resumeAt
          } catch {
            // Metadata may still be settling; retry from the start.
          }
        }
        if (shouldPlay) {
          void media.play().catch(() => {
            // Autoplay policy may require a direct click; controls stay visible.
          })
        }
      }
      media.addEventListener('loadedmetadata', restore)
      media.addEventListener('pause', cancel)
      media.addEventListener('twatch:userpause', cancel)
    }
    retry()
  }

  const copyHlsDetails = () => {
    const details = JSON.stringify(
      {
        error: errorCopy?.title ?? 'HLS playback failed',
        description: errorCopy?.description ?? null,
        details: hlsErrorDetails,
        source,
      },
      null,
      2,
    )
    void navigator.clipboard
      ?.writeText(details)
      .then(() => {
        setCopiedDetails(true)
        window.setTimeout(() => setCopiedDetails(false), 1_500)
      })
      .catch(() => undefined)
  }

  return (
    <div className={cn('relative', containerClassName)}>
      <video
        key={reloadOnRetry ? `${source}:${attempt}` : source}
        ref={resolvedRef as RefObject<HTMLVideoElement | null>}
        src={isHls ? undefined : source}
        controls={controls}
        playsInline
        poster={poster}
        className={className}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {children}
      </video>

      {hlsError && errorCopy && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/85 px-6 text-center text-white">
          <TriangleAlert className="size-6 text-[var(--warning)]" />
          <p className="text-sm font-semibold">{errorCopy.title}</p>
          <p className="max-w-md text-xs leading-relaxed text-white/60">{errorCopy.description}</p>
          {hlsErrorDetails && (
            <p className="max-w-lg break-all font-mono text-[10px] leading-relaxed text-white/35">
              {hlsErrorDetails}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={retryPlayback}
              className="rounded-[10px] border border-white/20 bg-white/10 px-3 py-1 text-xs text-white hover:bg-white/20"
            >
              {errorCopy.retryLabel ?? 'Retry'}
            </button>
            <button
              type="button"
              onClick={copyHlsDetails}
              className="rounded-[10px] border border-white/20 px-3 py-1 text-xs text-white/75 hover:bg-white/10 hover:text-white"
            >
              {copiedDetails ? 'Copied' : 'Copy details'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
