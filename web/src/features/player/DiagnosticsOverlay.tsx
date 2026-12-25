import { useEffect, useState } from 'react'

import type { RefObject } from 'react'

import { formatSpeed } from '@/lib/format'
import { measureBufferAhead } from '@/lib/media/buffer'

import { useAppStore } from '@/store/app'

import type { PlaybackTrack } from './playbackTrack'
import type { useMediaPlayer } from './useMediaPlayer'

type Player = ReturnType<typeof useMediaPlayer>

export function DiagnosticsOverlay({
  player,
  mediaRef,
  track,
}: {
  player: Player
  mediaRef: RefObject<HTMLMediaElement | null>
  track: PlaybackTrack
}) {
  const [droppedFrames, setDroppedFrames] = useState(0)
  const [bufferAhead, setBufferAhead] = useState(0)
  const liveDownload = useAppStore(state =>
    track.download ? (state.downloads.find(item => item.id === track.download?.id) ?? null) : null,
  )
  useEffect(() => {
    const read = () => {
      const media = mediaRef.current as
        | (HTMLMediaElement & {
            getVideoPlaybackQuality?: () => { droppedVideoFrames?: number }
            webkitDroppedFrameCount?: number
          })
        | null
      const quality = media?.getVideoPlaybackQuality?.()
      setDroppedFrames(quality?.droppedVideoFrames ?? media?.webkitDroppedFrameCount ?? 0)
      setBufferAhead(measureBufferAhead(media))
    }
    read()
    const timer = window.setInterval(read, 500)
    return () => window.clearInterval(timer)
  }, [mediaRef])
  const diagnostics = player.diagnostics
  const rows: Array<[string, string]> = [
    [
      'first frame',
      diagnostics.timeToFirstFrameMs == null ? '—' : `${diagnostics.timeToFirstFrameMs} ms`,
    ],
    ['rebuffers', String(diagnostics.rebufferCount)],
    [
      'last seek',
      diagnostics.lastSeekLatencyMs == null ? '—' : `${diagnostics.lastSeekLatencyMs} ms`,
    ],
    ['buffer ahead', `${bufferAhead.toFixed(1)} s`],
    ['dropped frames', String(droppedFrames)],
    ['mode', track.media.playback],
    [
      'download',
      liveDownload ? `${formatSpeed(liveDownload.speed)} · ${liveDownload.peers} peers` : '—',
    ],
    [
      'torrent',
      liveDownload
        ? `${Math.round(liveDownload.progress * 100)}% · ratio ${liveDownload.ratio.toFixed(2)}`
        : '—',
    ],
  ]
  return (
    <div
      role="status"
      aria-label="Playback diagnostics"
      className="pointer-events-none absolute left-3 top-20 z-30 w-60 rounded-[12px] border border-white/15 bg-black/85 p-3 font-mono text-[10px] text-white/80 shadow-xl"
    >
      <p className="mb-2 text-[9px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
        Playback diagnostics
      </p>
      <dl className="space-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3">
            <dt className="text-white/45">{label}</dt>
            <dd className="tabular text-white/90">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
