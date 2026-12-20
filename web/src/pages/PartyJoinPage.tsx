import { useLocation, useNavigate } from 'react-router-dom'

import { Copy, ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/Button'

export function PartyJoinPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const inviteLink =
    typeof window === 'undefined'
      ? ''
      : `${window.location.origin}${location.pathname}${location.search}`

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--bg)] p-6 text-[var(--fg)]">
      <section className="w-full max-w-lg rounded-[16px] border border-[var(--border-strong)] bg-[var(--surface-1)] p-6 shadow-2xl">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">
          twatch watch party
        </p>
        <h1 className="mt-2 text-2xl font-semibold">Open this invite in your twatch app</h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--muted)]">
          This party is app-to-app. Copy the invite link below and paste it into{' '}
          <strong className="text-[var(--fg)]">Watch party → Join with an invite link</strong> in
          your installed twatch app. Your app will resolve the media locally and sync playback time
          through the host’s tiny party channel.
        </p>
        <div className="mt-4 break-all rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 py-2.5 font-mono text-[11px]">
          {inviteLink}
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            onClick={() => void navigator.clipboard.writeText(inviteLink).catch(() => {})}
          >
            <Copy className="size-4" /> Copy invite link
          </Button>
          <Button variant="secondary" onClick={() => navigate('/')}>
            <ExternalLink className="size-4" /> Open local twatch
          </Button>
        </div>
        <p className="mt-4 text-[11px] leading-relaxed text-[var(--muted)]">
          Already inside twatch on this device? Paste this link into the Watch party dialog.
        </p>
      </section>
    </main>
  )
}
