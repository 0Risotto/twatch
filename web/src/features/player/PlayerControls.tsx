import { useEffect, useRef, useState } from 'react'

import {
  AudioLines,
  Captions,
  CaptionsOff,
  Gauge,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Upload,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'

import { cn } from '@/lib/cn'
import { formatPlaybackTimes, formatTime } from '@/lib/format'
import { subtitleLabel } from '@/lib/subtitles'
import type { HlsAudioController } from '@/lib/useHlsPlayback'

import { RangeSlider } from '@/components/ui/RangeSlider'

import type { PlayerClock } from './playerClock'
import { usePlayerClock } from './playerClock'
import { Seekbar } from './Seekbar'
import type { MediaChapter } from './useMediaChapters'
import type { MediaPlayerState } from './useMediaPlayer'
import type { SubtitleBackground, SubtitleSize, SubtitleSource } from './useSubtitleTracks'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]

interface PlayerControlsProps {
  state: MediaPlayerState
  clock: PlayerClock
  hasPrev: boolean
  hasNext: boolean
  tracks: SubtitleSource[]
  selectedSubtitle: string | null
  subtitleDelay: number
  subtitleSize: SubtitleSize
  subtitleBackground: SubtitleBackground
  subtitleOutline: boolean
  chapters: MediaChapter[]
  audio: HlsAudioController | null
  externalSubtitleName: string | null
  autoFullscreen: boolean
  allowPip?: boolean
  bufferingVisible?: boolean
  downloadId?: number | null
  fullyDownloaded?: boolean
  onMenuOpenChange?: (open: boolean) => void
  getThumbnail?: (time: number) => Promise<string | null>
  getCachedThumbnail?: (time: number) => string | null
  prefetchThumbnail?: (time: number) => void
  onToggle: () => void
  onSkip: (delta: number) => void
  onSeek: (time: number) => void
  onPrev: () => void
  onNext: () => void
  onVolume: (volume: number) => void
  onToggleMute: () => void
  onRate: (rate: number) => void
  onToggleFullscreen: () => void
  onTogglePip: () => void
  onToggleAutoFullscreen: () => void
  onLoadExternalSubtitle: (file: File) => void
  onRemoveExternalSubtitle: () => void
  onSelectSubtitle: (name: string | null) => void
  onSubtitleDelay: (delta: number) => void
  onResetSubtitleDelay: () => void
  onSubtitleSize: (size: SubtitleSize) => void
  onSubtitleBackground: (background: SubtitleBackground) => void
  onToggleSubtitleOutline: () => void
}

function iconButton(active = false) {
  return cn(
    'grid size-9 place-items-center rounded-[10px] text-white/80 transition-colors',
    'hover:bg-white/12 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60',
    'disabled:pointer-events-none disabled:opacity-30',
    active && 'bg-white/15 text-white',
  )
}

/** Prev/next live directly on the video: no button surface at all. */
function ghostIcon(className?: string) {
  return cn(
    'grid size-9 place-items-center rounded-[10px] text-white/75 transition-[color,transform,opacity]',
    'hover:bg-white/8 hover:text-white active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50',
    'disabled:pointer-events-none disabled:opacity-30',
    className,
  )
}

function PlayerClockReadout({ clock, duration }: { clock: PlayerClock; duration: number }) {
  const { currentTime } = usePlayerClock(clock)
  const { elapsed, remaining } = formatPlaybackTimes(currentTime, duration)
  return (
    <span
      className="ml-0.5 whitespace-nowrap font-mono text-[11px] tabular text-white/85 sm:ml-1 sm:text-[13px]"
      title={`${formatTime(duration)} total`}
    >
      {elapsed}
      <span className="text-white/45"> / {remaining}</span>
    </span>
  )
}

export function PlayerControls({
  state,
  clock,
  hasPrev,
  hasNext,
  tracks,
  selectedSubtitle,
  subtitleDelay,
  subtitleSize,
  subtitleBackground,
  subtitleOutline,
  chapters,
  audio,
  externalSubtitleName,
  autoFullscreen,
  allowPip = true,
  bufferingVisible = false,
  downloadId = null,
  fullyDownloaded = true,
  onMenuOpenChange,
  getThumbnail,
  getCachedThumbnail,
  prefetchThumbnail,
  onToggle,
  onSkip,
  onSeek,
  onPrev,
  onNext,
  onVolume,
  onToggleMute,
  onRate,
  onToggleFullscreen,
  onTogglePip,
  onToggleAutoFullscreen,
  onLoadExternalSubtitle,
  onRemoveExternalSubtitle,
  onSelectSubtitle,
  onSubtitleDelay,
  onResetSubtitleDelay,
  onSubtitleSize,
  onSubtitleBackground,
  onToggleSubtitleOutline,
}: PlayerControlsProps) {
  const [menu, setMenu] = useState<'captions' | 'settings' | 'audio' | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const subtitleInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    onMenuOpenChange?.(menu !== null)
  }, [menu, onMenuOpenChange])

  useEffect(() => () => onMenuOpenChange?.(false), [onMenuOpenChange])

  useEffect(() => {
    if (!menu) return
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [menu])

  const selectedTrack = tracks.find(track => track.name === selectedSubtitle) ?? null
  const currentSpeed = state.rate
  const volumeIcon =
    state.muted || state.volume === 0 ? VolumeX : state.volume < 0.5 ? Volume1 : Volume2

  return (
    <div
      data-player-controls
      className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-4 pb-4 pt-20 text-white sm:px-6 sm:pb-5"
    >
      <Seekbar
        clock={clock}
        duration={state.duration}
        chapters={chapters}
        downloadId={downloadId}
        fullyDownloaded={fullyDownloaded}
        onSeek={onSeek}
        getThumbnail={getThumbnail}
        getCachedThumbnail={getCachedThumbnail}
        prefetchThumbnail={prefetchThumbnail}
      />

      <div className="mt-2 flex items-center gap-1 sm:gap-2.5">
        <button
          type="button"
          className={ghostIcon()}
          onClick={onToggle}
          aria-label={state.paused ? 'Play' : 'Pause'}
          title={state.paused ? 'Play (K)' : 'Pause (K)'}
        >
          {state.paused ? (
            <Play className="ml-0.5 size-5 fill-current" />
          ) : (
            <Pause className="size-5 fill-current" />
          )}
        </button>
        <button
          type="button"
          className={ghostIcon()}
          onClick={() => onSkip(-10)}
          aria-label="Back 10 seconds"
          title="Back 10s (J)"
        >
          <span className="relative grid place-items-center">
            <RotateCcw className="size-5" />
            <span className="absolute text-[7px] font-bold tracking-[-0.02em]">10</span>
          </span>
        </button>
        <button
          type="button"
          className={ghostIcon()}
          onClick={() => onSkip(10)}
          aria-label="Forward 10 seconds"
          title="Forward 10s (L)"
        >
          <span className="relative grid place-items-center">
            <RotateCw className="size-5" />
            <span className="absolute text-[7px] font-bold tracking-[-0.02em]">10</span>
          </span>
        </button>
        <button
          type="button"
          className={ghostIcon('hidden sm:grid')}
          onClick={onPrev}
          disabled={!hasPrev}
          aria-label="Previous file"
          title="Previous file (B)"
        >
          <SkipBack className="size-5" />
        </button>
        <button
          type="button"
          className={ghostIcon('hidden sm:grid')}
          onClick={onNext}
          disabled={!hasNext}
          aria-label="Next file"
          title="Next file (N)"
        >
          <SkipForward className="size-5" />
        </button>

        <div className="ml-1 hidden items-center gap-1 sm:flex">
          <button
            type="button"
            className={iconButton()}
            onClick={onToggleMute}
            aria-label={state.muted ? 'Unmute' : 'Mute'}
            title="Mute (M)"
          >
            {(() => {
              const Icon = volumeIcon
              return <Icon className="size-5" />
            })()}
          </button>
          <RangeSlider
            min={0}
            max={1}
            step={0.01}
            value={state.muted ? 0 : state.volume}
            onChange={onVolume}
            ariaLabel="Volume"
            className="hidden w-24 sm:block"
          />
        </div>

        <PlayerClockReadout clock={clock} duration={state.duration} />

        <div className="ml-auto flex items-center gap-1" ref={menuRef}>
          {bufferingVisible && (
            <span
              role="status"
              aria-label="Buffering"
              title="Buffering"
              className="grid size-5 shrink-0 place-items-center text-white/60"
            >
              <span className="size-3 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
            </span>
          )}
          <div className="relative">
            <button
              type="button"
              className={iconButton(menu === 'captions' || selectedTrack !== null)}
              onClick={() => setMenu(menu === 'captions' ? null : 'captions')}
              aria-label="Subtitles"
              title={tracks.length === 0 ? 'Subtitles' : 'Subtitles'}
            >
              {selectedTrack ? <Captions className="size-5" /> : <CaptionsOff className="size-5" />}
            </button>
            {menu === 'captions' && (
              <div className="absolute bottom-12 right-0 max-h-[min(70vh,560px)] w-72 overflow-y-auto rounded-[10px] border border-white/15 bg-black p-3 shadow-2xl">
                <p className="px-3 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-white/50">
                  Subtitles
                </p>
                <button
                  type="button"
                  onClick={() => onSelectSubtitle(null)}
                  className={cn(
                    'flex w-full items-center rounded-[8px] px-3 py-2.5 text-left text-[13px] hover:bg-white/10',
                    selectedSubtitle === null && 'text-[var(--accent)]',
                  )}
                >
                  Off
                </button>
                <div className="max-h-56 overflow-y-auto">
                  {tracks.map(track => (
                    <button
                      key={`${track.embedded ? 'embedded' : track.external ? 'external' : 'torrent'}:${track.index}:${track.name}`}
                      type="button"
                      onClick={() => onSelectSubtitle(track.name)}
                      className={cn(
                        'flex w-full items-center rounded-[8px] px-3 py-2.5 text-left text-[13px] hover:bg-white/10',
                        selectedSubtitle === track.name && 'text-[var(--accent)]',
                      )}
                    >
                      {subtitleLabel(track)}
                    </button>
                  ))}
                </div>
                <div className="mt-2 border-t border-white/10 pt-2">
                  <button
                    type="button"
                    onClick={() => subtitleInputRef.current?.click()}
                    className="flex w-full items-center gap-2.5 rounded-[8px] px-3 py-2.5 text-left text-[13px] text-white/70 hover:bg-white/10 hover:text-white"
                  >
                    <Upload className="size-4" />
                    Load subtitle file
                  </button>
                  {externalSubtitleName && (
                    <button
                      type="button"
                      onClick={() => {
                        onRemoveExternalSubtitle()
                        onSelectSubtitle(null)
                      }}
                      className="flex w-full items-center gap-2.5 rounded-[8px] px-3 py-2.5 text-left text-[13px] text-white/55 hover:bg-white/10 hover:text-white"
                    >
                      <X className="size-3.5" />
                      Remove {externalSubtitleName}
                    </button>
                  )}
                  <input
                    ref={subtitleInputRef}
                    type="file"
                    accept=".srt,.vtt,.ass,.ssa"
                    className="hidden"
                    onChange={event => {
                      const file = event.target.files?.[0]
                      event.target.value = ''
                      if (file) onLoadExternalSubtitle(file)
                    }}
                  />
                </div>
                <p className="mt-2 border-t border-white/10 px-3 pb-1 pt-3 text-[11px] leading-relaxed text-white/40">
                  Size and delay are in playback settings.
                </p>
              </div>
            )}
          </div>

          {audio && audio.tracks.length > 1 && (
            <>
              <span className="mx-1 h-5 w-px bg-white/15" aria-hidden="true" />
              <div className="relative">
                <button
                  type="button"
                  className={iconButton(menu === 'audio')}
                  onClick={() => setMenu(menu === 'audio' ? null : 'audio')}
                  aria-label="Audio output"
                  title="Audio output"
                >
                  <AudioLines className="size-5" />
                </button>
                {menu === 'audio' && (
                  <div className="absolute bottom-11 right-0 max-h-[min(70vh,560px)] w-56 overflow-y-auto rounded-[10px] border border-white/15 bg-black p-2 shadow-2xl">
                    <p className="flex items-center gap-1.5 px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">
                      <AudioLines className="size-3" />
                      Audio
                    </p>
                    <div className="max-h-48 overflow-y-auto">
                      {audio.tracks.map(track => (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => {
                            audio.select(track.id)
                            setMenu(null)
                          }}
                          aria-label={`Audio track ${track.name}`}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-[1px] px-2 py-1.5 text-left text-xs hover:bg-white/10',
                            audio.selected === track.id && 'text-[var(--accent)]',
                          )}
                        >
                          <Volume2 className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{track.name}</span>
                          {track.lang && (
                            <span className="shrink-0 text-[9px] uppercase text-white/40">
                              {track.lang}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          <div className="relative">
            <button
              type="button"
              className={iconButton(menu === 'settings')}
              onClick={() => setMenu(menu === 'settings' ? null : 'settings')}
              aria-label="Playback settings"
              title="Playback settings"
            >
              <Gauge className="size-5" />
            </button>
            {menu === 'settings' && (
              <div className="absolute bottom-11 right-0 max-h-[min(70vh,560px)] w-64 overflow-y-auto rounded-[10px] border border-white/15 bg-black p-2 shadow-2xl">
                {audio?.qualities && audio.qualities.length > 1 && audio.selectQuality && (
                  <>
                    <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">
                      Quality
                    </p>
                    <div className="max-h-40 overflow-y-auto px-1">
                      <button
                        type="button"
                        onClick={() => {
                          audio.selectQuality?.(null)
                          setMenu(null)
                        }}
                        aria-label="Quality Auto"
                        className={cn(
                          'flex w-full items-center gap-2 rounded-[1px] px-2 py-1.5 text-left text-xs hover:bg-white/10',
                          audio.selectedQuality == null && 'text-[var(--accent)]',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">Auto</span>
                      </button>
                      {[...audio.qualities]
                        .sort(
                          (left, right) =>
                            (right.height ?? 0) - (left.height ?? 0) ||
                            right.bitrate - left.bitrate,
                        )
                        .map(level => (
                          <button
                            key={level.id}
                            type="button"
                            onClick={() => {
                              audio.selectQuality?.(level.id)
                              setMenu(null)
                            }}
                            aria-label={`Quality ${level.label}`}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-[1px] px-2 py-1.5 text-left text-xs hover:bg-white/10',
                              audio.selectedQuality === level.id && 'text-[var(--accent)]',
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate">{level.label}</span>
                          </button>
                        ))}
                    </div>
                    <div className="my-2 border-t border-white/10" />
                  </>
                )}
                {audio && audio.tracks.length > 1 && (
                  <>
                    <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">
                      Audio
                    </p>
                    <div className="max-h-36 overflow-y-auto px-1">
                      {audio.tracks.map(track => (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => {
                            audio.select(track.id)
                            setMenu(null)
                          }}
                          aria-label={`Audio track ${track.name}`}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-[1px] px-2 py-1.5 text-left text-xs hover:bg-white/10',
                            audio.selected === track.id && 'text-[var(--accent)]',
                          )}
                        >
                          <Volume2 className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{track.name}</span>
                          {track.lang && (
                            <span className="shrink-0 text-[9px] uppercase text-white/40">
                              {track.lang}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                    <div className="my-2 border-t border-white/10" />
                  </>
                )}
                {tracks.length > 0 && (
                  <>
                    <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">
                      Subtitles
                    </p>
                    <div className="flex items-center justify-between gap-1 px-1 pb-1">
                      <span className="text-[10px] uppercase tracking-[0.1em] text-white/45">
                        Size
                      </span>
                      <div className="flex items-center gap-0.5">
                        {(['sm', 'md', 'lg'] as SubtitleSize[]).map(value => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => onSubtitleSize(value)}
                            className={cn(
                              'rounded-[1px] px-1.5 py-0.5 text-[11px] uppercase hover:bg-white/10',
                              subtitleSize === value
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                : 'text-white/55',
                            )}
                          >
                            {value === 'sm' ? 'S' : value === 'md' ? 'M' : 'L'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1 px-1 pb-2">
                      <span className="text-[10px] uppercase tracking-[0.1em] text-white/45">
                        Delay
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="rounded-[1px] px-1.5 py-0.5 text-xs hover:bg-white/10"
                          onClick={() => onSubtitleDelay(-0.1)}
                          aria-label="Subtitle delay -0.1 seconds"
                        >
                          −.1
                        </button>
                        <button
                          type="button"
                          className="min-w-12 rounded-[1px] px-1 py-0.5 font-mono text-[11px] text-white/75 hover:bg-white/10"
                          onClick={onResetSubtitleDelay}
                          title="Reset subtitle delay"
                        >
                          {subtitleDelay > 0 ? '+' : ''}
                          {subtitleDelay.toFixed(1)}s
                        </button>
                        <button
                          type="button"
                          className="rounded-[1px] px-1.5 py-0.5 text-xs hover:bg-white/10"
                          onClick={() => onSubtitleDelay(0.1)}
                          aria-label="Subtitle delay +0.1 seconds"
                        >
                          +.1
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1 px-1 pb-2">
                      <span className="text-[10px] uppercase tracking-[0.1em] text-white/45">
                        Background
                      </span>
                      <div className="flex items-center gap-0.5">
                        {(['soft', 'solid', 'none'] as SubtitleBackground[]).map(value => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => onSubtitleBackground(value)}
                            aria-pressed={subtitleBackground === value}
                            className={cn(
                              'rounded-[1px] px-1.5 py-0.5 text-[10px] uppercase hover:bg-white/10',
                              subtitleBackground === value
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                : 'text-white/55',
                            )}
                          >
                            {value === 'soft' ? 'Soft' : value === 'solid' ? 'Solid' : 'None'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1 px-1 pb-2">
                      <span className="text-[10px] uppercase tracking-[0.1em] text-white/45">
                        Outline
                      </span>
                      <button
                        type="button"
                        onClick={onToggleSubtitleOutline}
                        aria-pressed={subtitleOutline}
                        className={cn(
                          'rounded-[1px] px-2 py-0.5 text-[10px] uppercase hover:bg-white/10',
                          subtitleOutline
                            ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                            : 'text-white/55',
                        )}
                      >
                        {subtitleOutline ? 'On' : 'Off'}
                      </button>
                    </div>
                    <div className="my-1 border-t border-white/10" />
                  </>
                )}
                {chapters.length > 1 && (
                  <>
                    <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">
                      Chapters
                    </p>
                    <div className="max-h-40 overflow-y-auto px-1">
                      {chapters.map((chapter, index) => (
                        <button
                          key={`${chapter.start}-${index}`}
                          type="button"
                          onClick={() => {
                            onSeek(chapter.start)
                            setMenu(null)
                          }}
                          aria-label={`Chapter ${chapter.title}`}
                          className="flex w-full items-center gap-2 rounded-[1px] px-2 py-1.5 text-left text-xs hover:bg-white/10"
                        >
                          <span className="w-10 shrink-0 font-mono text-[10px] text-white/40">
                            {formatTime(chapter.start)}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
                        </button>
                      ))}
                    </div>
                    <div className="my-2 border-t border-white/10" />
                  </>
                )}
                <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">
                  Speed
                </p>
                <div className="flex flex-wrap gap-1 px-1">
                  {SPEEDS.map(speed => (
                    <button
                      key={speed}
                      type="button"
                      onClick={() => {
                        onRate(speed)
                        setMenu(null)
                      }}
                      className={cn(
                        'rounded-[1px] px-2 py-1 text-xs hover:bg-white/10',
                        Math.abs(currentSpeed - speed) < 0.01
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-white/65',
                      )}
                    >
                      {speed}×
                    </button>
                  ))}
                </div>
                <div className="mt-2 border-t border-white/10 pt-2">
                  {allowPip && (
                    <button
                      type="button"
                      onClick={() => {
                        onTogglePip()
                        setMenu(null)
                      }}
                      className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-xs text-white/80 hover:bg-white/10"
                    >
                      <PictureInPicture2 className="size-4" />
                      Picture in picture
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onToggleAutoFullscreen}
                    aria-pressed={autoFullscreen}
                    className="flex w-full items-center justify-between gap-2 rounded-[1px] px-2 py-1.5 text-left text-xs text-white/80 hover:bg-white/10"
                  >
                    <span className="flex items-center gap-2">
                      <Maximize className="size-4" />
                      Auto fullscreen
                    </span>
                    <span
                      className={cn(
                        'rounded-[1px] px-1.5 py-0.5 text-[10px] uppercase',
                        autoFullscreen
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-white/40',
                      )}
                    >
                      {autoFullscreen ? 'On' : 'Off'}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className={iconButton()}
            onClick={onToggleFullscreen}
            aria-label={state.fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            title="Fullscreen (F)"
          >
            {state.fullscreen ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
          </button>
        </div>
      </div>
    </div>
  )
}
