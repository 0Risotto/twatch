import { X } from 'lucide-react'

const PLAYER_SHORTCUTS: Array<[string, string]> = [
  ['Space / K', 'Play or pause'],
  ['J / L', 'Seek −10s / +10s'],
  ['← / →', 'Seek −5s / +5s'],
  ['Shift + ←/→', 'Seek −30s / +30s'],
  ['↑ / ↓', 'Volume up / down'],
  ['M', 'Mute'],
  ['F', 'Fullscreen'],
  ['P', 'Picture in picture'],
  ['C', 'Cycle subtitles'],
  ['N / B', 'Next / previous file'],
  ['[ / ]', 'Speed − / + 0.25× (0.25×–4×)'],
  ['\\', 'Reset speed to 1×'],
  ['Home / End', 'Start / end of video'],
  ['D', 'Toggle diagnostics (dev)'],
  ['?', 'Toggle this help'],
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <div
      data-player-controls
      className="absolute inset-0 z-50 grid place-items-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="player-shortcuts-title"
        className="w-full max-w-[560px] rounded-[14px] border border-white/15 bg-[#0b0c0f] p-5 text-white shadow-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 id="player-shortcuts-title" className="text-lg font-semibold tracking-[-0.02em]">
              Player shortcuts
            </h3>
            <p className="mt-0.5 text-xs text-white/45">Press Esc or ? to close</p>
          </div>
          <button
            type="button"
            aria-label="Close shortcuts"
            onClick={onClose}
            className="grid size-8 place-items-center rounded-[10px] text-white/60 hover:bg-white/10 hover:text-white"
          >
            <X className="size-4" />
          </button>
        </div>
        <dl className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {PLAYER_SHORTCUTS.map(([keys, label]) => (
            <div
              key={keys}
              className="flex items-center justify-between gap-3 border-b border-white/8 py-1.5 last:border-0"
            >
              <dt className="text-[12px] text-white/75">{label}</dt>
              <dd className="whitespace-nowrap rounded-[8px] border border-white/15 bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-white/85">
                {keys}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
