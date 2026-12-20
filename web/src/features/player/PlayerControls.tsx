import { useEffect, useRef, useState } from 'react'

import {
  AudioLines,
  Captions,
  CaptionsOff,
  Check,
  Gauge,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  SkipBack,
  SkipForward,
  Upload,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { ButtonHTMLAttributes } from 'react'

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

function iconButton(active = false, className?: string) {
  return cn(
    'grid size-9 shrink-0 place-items-center rounded-[10px] text-white/70 transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)]',
    'hover:bg-white/10 hover:text-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/70',
    'disabled:pointer-events-none disabled:opacity-30',
    active && 'bg-white/12 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]',
    className,
  )
}

function ghostIcon(className?: string) {
  return cn(
    'grid size-9 shrink-0 place-items-center rounded-[10px] text-white/65 transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)]',
    'hover:bg-white/8 hover:text-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/70',
    'disabled:pointer-events-none disabled:opacity-25',
    className,
  )
}

function ControlButton({
  active = false,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return <button type="button" {...props} className={iconButton(active, className)} />
}

function PlayerClockReadout({ clock, duration }: { clock: PlayerClock; duration: number }) {
  const { currentTime } = usePlayerClock(clock)
  const { elapsed, remaining } = formatPlaybackTimes(currentTime, duration)
  return (
    <span
      className="ml-1 whitespace-nowrap font-mono text-[11px] tabular text-white/80 sm:ml-1.5 sm:text-xs"
      title={`${formatTime(duration)} total`}
    >
      {elapsed}
      <span className="text-white/35"> / {remaining}</span>
    </span>
  )
}

function MenuCheck({ active }: { active: boolean }) {
  return (
    <span className="grid size-4 shrink-0 place-items-center">
      {active && <Check className="player-menu-check size-3.5 text-[var(--accent)]" />}
    </span>
  )
}

function OptionPill({
  active,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'rounded-[7px] px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.04em] transition-colors duration-150',
        active
          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
          : 'text-white/50 hover:bg-white/8 hover:text-white',
      )}
    >
      {children}
    </button>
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMenu(null)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [menu])

  const selectedTrack = tracks.find(track => track.name === selectedSubtitle) ?? null
  const currentSpeed = state.rate
  const volumeIcon =
    state.muted || state.volume === 0 ? VolumeX : state.volume < 0.5 ? Volume1 : Volume2
  const volumeValue = state.muted ? 0 : state.volume

  return (
    <div
      data-player-controls
      className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/78 via-black/28 to-transparent px-2.5 pb-3 pt-20 text-white sm:px-5 sm:pb-5 sm:pt-24"
    >
      <div className="player-surface player-dock-surface mx-auto w-full max-w-[1240px] rounded-[18px] px-2.5 pb-2.5 pt-3 sm:px-3.5 sm:pb-3">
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

        <div className="mt-1.5 flex min-w-0 items-center gap-0.5 sm:mt-2 sm:gap-1.5">
          <button
            type="button"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-[0_8px_24px_color-mix(in_srgb,var(--accent)_34%,transparent)] transition-[transform,filter] duration-150 hover:brightness-110 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:size-11"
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
            className={ghostIcon('hidden sm:grid')}
            onClick={onPrev}
            disabled={!hasPrev}
            aria-label="Previous file"
            title="Previous file (B)"
          >
            <SkipBack className="size-[19px]" />
          </button>
          <button
            type="button"
            className={ghostIcon('hidden sm:grid')}
            onClick={onNext}
            disabled={!hasNext}
            aria-label="Next file"
            title="Next file (N)"
          >
            <SkipForward className="size-[19px]" />
          </button>

          <span className="mx-0.5 hidden h-5 w-px bg-white/10 sm:block" aria-hidden="true" />

          <div className="hidden items-center gap-0.5 sm:flex">
            <ControlButton
              onClick={onToggleMute}
              aria-label={state.muted ? 'Unmute' : 'Mute'}
              title="Mute (M)"
            >
              {(() => {
                const Icon = volumeIcon
                return <Icon className="size-[19px]" />
              })()}
            </ControlButton>
            <RangeSlider
              min={0}
              max={1}
              step={0.01}
              value={volumeValue}
              onChange={onVolume}
              ariaLabel="Volume"
              className="hidden w-20 lg:block"
            />
          </div>

          <PlayerClockReadout clock={clock} duration={state.duration} />

          {bufferingVisible && (
            <span className="ml-2 hidden items-center gap-1.5 rounded-full border border-[var(--warning)]/25 bg-[var(--warning-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--warning)] md:inline-flex">
              <span className="size-1.5 animate-pulse rounded-full bg-[var(--warning)]" />
              Buffering
            </span>
          )}

          <div
            className="ml-auto flex shrink-0 items-center gap-0.5 rounded-[12px] border border-white/8 bg-black/15 p-0.5"
            ref={menuRef}
          >
            <div className="relative">
              <ControlButton
                active={menu === 'captions' || selectedTrack !== null}
                onClick={() => setMenu(menu === 'captions' ? null : 'captions')}
                aria-label="Subtitles"
                title={tracks.length === 0 ? 'Subtitles' : 'Subtitles'}
              >
                {selectedTrack ? (
                  <Captions className="size-[19px]" />
                ) : (
                  <CaptionsOff className="size-[19px]" />
                )}
              </ControlButton>
              {menu === 'captions' && (
                <div className="player-popover absolute bottom-[calc(100%+62px)] right-0 w-[min(19rem,calc(100vw-1.5rem))] overflow-hidden rounded-[14px] text-white">
                  <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-white/45">
                      Subtitles
                    </span>
                    <span className="font-mono text-[10px] tabular text-white/35">
                      {tracks.length}
                    </span>
                  </div>
                  <div className="max-h-[min(48vh,340px)] overflow-y-auto p-1.5 pt-0.5">
                    <button
                      type="button"
                      data-active={selectedSubtitle === null}
                      onClick={() => onSelectSubtitle(null)}
                      className="player-menu-row"
                    >
                      <MenuCheck active={selectedSubtitle === null} />
                      <span className="min-w-0 flex-1 truncate">Off</span>
                    </button>
                    {tracks.map(track => (
                      <button
                        key={`${track.embedded ? 'embedded' : track.external ? 'external' : 'torrent'}:${track.index}:${track.name}`}
                        type="button"
                        data-active={selectedSubtitle === track.name}
                        onClick={() => onSelectSubtitle(track.name)}
                        className="player-menu-row"
                      >
                        <MenuCheck active={selectedSubtitle === track.name} />
                        <span className="min-w-0 flex-1 truncate">{subtitleLabel(track)}</span>
                        <span className="shrink-0 rounded-[5px] border border-white/8 bg-white/5 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-[0.08em] text-white/35">
                          {track.external ? 'File' : track.embedded ? 'Embedded' : 'Sidecar'}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="border-t border-white/8 p-1.5">
                    <button
                      type="button"
                      onClick={() => subtitleInputRef.current?.click()}
                      className="player-menu-row"
                    >
                      <span className="grid size-4 place-items-center text-white/45">
                        <Upload className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate">Load subtitle file</span>
                    </button>
                    {externalSubtitleName && (
                      <button
                        type="button"
                        onClick={() => {
                          onRemoveExternalSubtitle()
                          onSelectSubtitle(null)
                        }}
                        className="player-menu-row text-white/55"
                      >
                        <span className="grid size-4 place-items-center">
                          <X className="size-3.5" />
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          Remove {externalSubtitleName}
                        </span>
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
                  <p className="border-t border-white/8 px-3 pb-2.5 pt-2 text-[10px] leading-relaxed text-white/35">
                    Size and delay are in playback settings.
                  </p>
                </div>
              )}
            </div>

            {audio && audio.tracks.length > 1 && (
              <div className="relative">
                <ControlButton
                  active={menu === 'audio'}
                  onClick={() => setMenu(menu === 'audio' ? null : 'audio')}
                  aria-label="Audio output"
                  title="Audio output"
                >
                  <AudioLines className="size-[19px]" />
                </ControlButton>
                {menu === 'audio' && (
                  <div className="player-popover absolute bottom-[calc(100%+62px)] right-0 w-[min(16rem,calc(100vw-1.5rem))] overflow-hidden rounded-[14px] text-white">
                    <div className="player-popover-label flex items-center gap-1.5">
                      <AudioLines className="size-3" />
                      Audio
                    </div>
                    <div className="max-h-[min(48vh,320px)] overflow-y-auto p-1.5 pt-0.5">
                      {audio.tracks.map(track => (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => {
                            audio.select(track.id)
                            setMenu(null)
                          }}
                          aria-label={`Audio track ${track.name}`}
                          data-active={audio.selected === track.id}
                          className="player-menu-row"
                        >
                          <MenuCheck active={audio.selected === track.id} />
                          <span className="min-w-0 flex-1 truncate">{track.name}</span>
                          {track.lang && (
                            <span className="shrink-0 font-mono text-[9px] uppercase text-white/35">
                              {track.lang}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="relative">
              <ControlButton
                active={menu === 'settings'}
                onClick={() => setMenu(menu === 'settings' ? null : 'settings')}
                aria-label="Playback settings"
                title="Playback settings"
              >
                <Gauge className="size-[19px]" />
              </ControlButton>
              {menu === 'settings' && (
                <div className="player-popover absolute bottom-[calc(100%+62px)] right-0 max-h-[min(72vh,600px)] w-[min(19.5rem,calc(100vw-1.5rem))] overflow-y-auto rounded-[14px] p-1.5 text-white">
                  {audio?.qualities && audio.qualities.length > 1 && audio.selectQuality && (
                    <>
                      <div className="player-popover-label">Quality</div>
                      <div className="pb-1">
                        <button
                          type="button"
                          onClick={() => {
                            audio.selectQuality?.(null)
                            setMenu(null)
                          }}
                          aria-label="Quality Auto"
                          data-active={audio.selectedQuality == null}
                          className="player-menu-row"
                        >
                          <MenuCheck active={audio.selectedQuality == null} />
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
                              data-active={audio.selectedQuality === level.id}
                              className="player-menu-row"
                            >
                              <MenuCheck active={audio.selectedQuality === level.id} />
                              <span className="min-w-0 flex-1 truncate">{level.label}</span>
                            </button>
                          ))}
                      </div>
                    </>
                  )}
                  {audio && audio.tracks.length > 1 && (
                    <>
                      <div className="my-1 border-t border-white/8" />
                      <div className="player-popover-label">Audio</div>
                      <div className="pb-1">
                        {audio.tracks.map(track => (
                          <button
                            key={track.id}
                            type="button"
                            onClick={() => {
                              audio.select(track.id)
                              setMenu(null)
                            }}
                            aria-label={`Audio track ${track.name}`}
                            data-active={audio.selected === track.id}
                            className="player-menu-row"
                          >
                            <MenuCheck active={audio.selected === track.id} />
                            <span className="min-w-0 flex-1 truncate">{track.name}</span>
                            {track.lang && (
                              <span className="shrink-0 font-mono text-[9px] uppercase text-white/35">
                                {track.lang}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {tracks.length > 0 && (
                    <>
                      <div className="my-1 border-t border-white/8" />
                      <div className="player-popover-label">Subtitles</div>
                      <div className="mx-1 mb-1 space-y-1.5 rounded-[10px] border border-white/8 bg-white/[0.025] p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-[0.1em] text-white/40">
                            Size
                          </span>
                          <div className="flex items-center gap-0.5 rounded-[7px] bg-black/20 p-0.5">
                            {(['sm', 'md', 'lg'] as SubtitleSize[]).map(value => (
                              <OptionPill
                                key={value}
                                active={subtitleSize === value}
                                onClick={() => onSubtitleSize(value)}
                              >
                                {value === 'sm' ? 'S' : value === 'md' ? 'M' : 'L'}
                              </OptionPill>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-[0.1em] text-white/40">
                            Delay
                          </span>
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              className="rounded-[6px] px-1.5 py-1 text-xs text-white/60 hover:bg-white/8 hover:text-white"
                              onClick={() => onSubtitleDelay(-0.1)}
                              aria-label="Subtitle delay -0.1 seconds"
                            >
                              −.1
                            </button>
                            <button
                              type="button"
                              className="min-w-12 rounded-[6px] px-1 py-1 font-mono text-[10px] tabular text-white/75 hover:bg-white/8"
                              onClick={onResetSubtitleDelay}
                              title="Reset subtitle delay"
                            >
                              {subtitleDelay > 0 ? '+' : ''}
                              {subtitleDelay.toFixed(1)}s
                            </button>
                            <button
                              type="button"
                              className="rounded-[6px] px-1.5 py-1 text-xs text-white/60 hover:bg-white/8 hover:text-white"
                              onClick={() => onSubtitleDelay(0.1)}
                              aria-label="Subtitle delay +0.1 seconds"
                            >
                              +.1
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-[0.1em] text-white/40">
                            Background
                          </span>
                          <div className="flex items-center gap-0.5 rounded-[7px] bg-black/20 p-0.5">
                            {(['soft', 'solid', 'none'] as SubtitleBackground[]).map(value => (
                              <OptionPill
                                key={value}
                                active={subtitleBackground === value}
                                onClick={() => onSubtitleBackground(value)}
                                aria-pressed={subtitleBackground === value}
                              >
                                {value === 'soft' ? 'Soft' : value === 'solid' ? 'Solid' : 'None'}
                              </OptionPill>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-[0.1em] text-white/40">
                            Outline
                          </span>
                          <div className="flex items-center gap-0.5 rounded-[7px] bg-black/20 p-0.5">
                            {[true, false].map(value => (
                              <OptionPill
                                key={String(value)}
                                active={subtitleOutline === value}
                                onClick={() => {
                                  if (subtitleOutline !== value) onToggleSubtitleOutline()
                                }}
                                aria-pressed={subtitleOutline === value}
                              >
                                {value ? 'On' : 'Off'}
                              </OptionPill>
                            ))}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                  {chapters.length > 1 && (
                    <>
                      <div className="my-1 border-t border-white/8" />
                      <div className="player-popover-label">Chapters</div>
                      <div className="max-h-40 overflow-y-auto pb-1">
                        {chapters.map((chapter, index) => (
                          <button
                            key={`${chapter.start}-${index}`}
                            type="button"
                            onClick={() => {
                              onSeek(chapter.start)
                              setMenu(null)
                            }}
                            aria-label={`Chapter ${chapter.title}`}
                            className="player-menu-row"
                          >
                            <span className="w-10 shrink-0 font-mono text-[10px] tabular text-white/35">
                              {formatTime(chapter.start)}
                            </span>
                            <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <div className="my-1 border-t border-white/8" />
                  <div className="player-popover-label">Speed</div>
                  <div className="grid grid-cols-3 gap-1 px-1 pb-1.5">
                    {SPEEDS.map(speed => (
                      <button
                        key={speed}
                        type="button"
                        onClick={() => {
                          onRate(speed)
                          setMenu(null)
                        }}
                        className={cn(
                          'rounded-[8px] border px-2 py-1.5 text-xs font-medium tabular transition-colors duration-150',
                          Math.abs(currentSpeed - speed) < 0.01
                            ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] text-white'
                            : 'border-white/8 text-white/55 hover:border-white/15 hover:bg-white/8 hover:text-white',
                        )}
                      >
                        {speed}×
                      </button>
                    ))}
                  </div>
                  <div className="my-1 border-t border-white/8" />
                  <div className="pb-0.5">
                    {allowPip && (
                      <button
                        type="button"
                        onClick={() => {
                          onTogglePip()
                          setMenu(null)
                        }}
                        className="player-menu-row"
                      >
                        <span className="grid size-4 place-items-center text-white/45">
                          <PictureInPicture2 className="size-3.5" />
                        </span>
                        <span className="min-w-0 flex-1 truncate">Picture in picture</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onToggleAutoFullscreen}
                      aria-pressed={autoFullscreen}
                      className="player-menu-row"
                    >
                      <span className="grid size-4 place-items-center text-white/45">
                        <Maximize className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate">Auto fullscreen</span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em]',
                          autoFullscreen
                            ? 'bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] text-[var(--accent)]'
                            : 'bg-white/6 text-white/35',
                        )}
                      >
                        {autoFullscreen ? 'On' : 'Off'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <ControlButton
              onClick={onToggleFullscreen}
              aria-label={state.fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              title="Fullscreen (F)"
            >
              {state.fullscreen ? (
                <Minimize className="size-[19px]" />
              ) : (
                <Maximize className="size-[19px]" />
              )}
            </ControlButton>
          </div>
        </div>
      </div>
    </div>
  )
}
