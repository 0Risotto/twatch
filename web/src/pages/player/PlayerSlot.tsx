import { AlertTriangle, Copy, Eye, MonitorPlay, Music2, Play } from 'lucide-react'

import { type FileKind, FileTypeIcon, kindLabel } from '@/lib/fileIcons'
import { formatBytes, formatEta, formatPercent, formatSpeed } from '@/lib/format'

import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ProgressBar } from '@/components/ui/Progress'

import type { PlaybackTrack } from '@/features/player/playbackTrack'
import type { useMediaPlayer } from '@/features/player/useMediaPlayer'

type Player = ReturnType<typeof useMediaPlayer>

interface PlayerSlotProps {
  track: PlaybackTrack
  kind: FileKind
  streamUrl: string | null
  coverUrl: string | null
  audio: boolean
  image: boolean
  previewable: boolean
  dockActive: boolean
  preparing: boolean
  probingAudio: boolean
  waitingForPeers: boolean
  error: boolean
  fullPage?: boolean
  player: Player
  onRegisterSlot: (node: HTMLDivElement | null) => void
  onCopy: () => void
}

export function PlayerSlot({
  track,
  kind,
  streamUrl,
  coverUrl,
  audio,
  image,
  previewable,
  dockActive,
  preparing,
  probingAudio,
  waitingForPeers,
  error,
  fullPage = false,
  player,
  onRegisterSlot,
  onCopy,
}: PlayerSlotProps) {
  const download = track.download
  const PreparingIcon = audio ? Music2 : image ? MonitorPlay : Play

  return (
    <div
      className={
        fullPage ? 'relative h-dvh w-full overflow-hidden bg-black' : 'panel overflow-hidden'
      }
    >
      <div
        ref={onRegisterSlot}
        className={
          fullPage
            ? 'absolute inset-0 h-full w-full overflow-hidden bg-black'
            : 'relative aspect-video w-full overflow-hidden bg-black'
        }
        data-player-slot
      >
        {dockActive && coverUrl && (
          <img
            src={coverUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover opacity-20"
          />
        )}

        {streamUrl && !error && image && (
          <a
            href={streamUrl}
            target="_blank"
            rel="noreferrer"
            className="flex h-full items-center justify-center p-2"
            title="Open original image"
          >
            <img
              src={streamUrl}
              alt={track.title}
              className="max-h-full max-w-full object-contain"
            />
          </a>
        )}

        {streamUrl && !error && !previewable && !image && (
          <div className="flex h-full items-center justify-center p-5">
            <div className="player-overlay-card flex w-full max-w-[440px] flex-col items-center gap-3 rounded-[18px] px-6 py-7 text-center text-white">
              <span className="grid size-12 place-items-center rounded-[14px] border border-white/10 bg-white/5 text-white/60">
                <FileTypeIcon name={track.media.filename} className="size-6" />
              </span>
              <p className="text-sm font-semibold tracking-[-0.01em]">
                {kindLabel(kind)} preview is not available in the browser
              </p>
              <p className="max-w-sm text-xs leading-relaxed text-white/50">
                The stream is ready. Open it directly or copy the URL.
              </p>
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                <a
                  href={streamUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] transition-[filter,transform] hover:brightness-110 active:scale-[0.98]"
                >
                  <Eye className="size-4" />
                  Open file
                </a>
                <button
                  type="button"
                  onClick={onCopy}
                  className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-white/12 bg-white/5 px-4 text-[13px] font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Copy className="size-4" />
                  Copy stream URL
                </button>
              </div>
            </div>
          </div>
        )}

        {preparing && !streamUrl && (
          <div className="flex h-full items-center justify-center p-5">
            <div className="player-overlay-card flex w-full max-w-[420px] flex-col items-center gap-4 rounded-[18px] px-6 py-7 text-center text-white">
              <div className="relative grid size-16 place-items-center rounded-[18px] border border-[var(--accent)]/20 bg-[var(--accent-soft)]">
                <PreparingIcon className="size-7 text-[var(--accent)]" />
                <span className="absolute inset-0 animate-ping rounded-[18px] border border-[var(--accent)]/25" />
              </div>
              <div>
                <p className="text-sm font-semibold tracking-[-0.01em]">
                  Preparing {previewable ? kindLabel(kind).toLowerCase() : 'file'}…
                </p>
                <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-white/50">
                  {probingAudio
                    ? 'Checking the file for multiple audio tracks before playback starts.'
                    : download
                      ? waitingForPeers
                        ? 'Waiting for peers. The preview starts automatically once data starts moving.'
                        : 'Waiting for the first pieces from the swarm. The preview starts automatically once the first bytes are available.'
                      : 'Preparing local playback…'}
                </p>
              </div>
              {download && (
                <div className="w-full max-w-[240px]">
                  <ProgressBar progress={download.progress} tone="stream" />
                  <p className="mt-2 font-mono text-[10px] tabular text-white/45">
                    {formatPercent(download.progress)} · {formatSpeed(download.speed)} ·{' '}
                    {download.peers} peers · {formatEta(download.etaSeconds)} left
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {error && !dockActive && (
          <div className="flex h-full items-center justify-center p-5">
            <div className="player-overlay-card flex w-full max-w-[460px] flex-col items-center gap-3 rounded-[18px] px-6 py-7 text-center text-white">
              <span className="grid size-12 place-items-center rounded-full bg-[var(--warning-soft)] text-[var(--warning)]">
                <AlertTriangle className="size-5" />
              </span>
              <p className="text-sm font-semibold tracking-[-0.01em]">
                {image
                  ? 'Could not load this image'
                  : audio
                    ? 'This audio codec cannot play in the browser'
                    : 'This video container cannot play in the browser'}
              </p>
              <p className="max-w-sm text-xs leading-relaxed text-white/50">
                The stream is ready. Open the file directly, or copy the stream URL.
              </p>
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                {streamUrl && (
                  <button
                    type="button"
                    onClick={player.retry}
                    className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] transition-[filter,transform] hover:brightness-110 active:scale-[0.98]"
                  >
                    <Play className="size-4" />
                    Retry
                  </button>
                )}
                {streamUrl && (
                  <a
                    href={streamUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-white/12 bg-white/5 px-4 text-[13px] font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <Eye className="size-4" />
                    Open file
                  </a>
                )}
                <button
                  type="button"
                  onClick={onCopy}
                  className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-white/12 bg-white/5 px-4 text-[13px] font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Copy className="size-4" />
                  Copy stream URL
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {!fullPage && (
        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-soft)] px-4 py-3">
          {download ? (
            <>
              <Badge
                tone={download.complete || download.state === 'completed' ? 'success' : 'stream'}
                dot
              >
                {download.complete || download.state === 'completed' ? 'ready' : 'streaming'}
              </Badge>
              <span className="font-mono text-[11px] tabular text-[var(--muted)]">
                {Math.round(download.progress * 100)}% · {formatSpeed(download.speed)}
              </span>
            </>
          ) : (
            <>
              <Badge tone="neutral" dot>
                local
              </Badge>
              <span className="font-mono text-[11px] tabular text-[var(--muted)]">
                {formatBytes(track.size)}
              </span>
            </>
          )}
          {player.state.resumed && (
            <span className="rounded-full border border-[var(--border-soft)] bg-[var(--surface-2)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
              resumed
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onCopy}>
              <Copy className="size-3.5" />
              Copy URL
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
