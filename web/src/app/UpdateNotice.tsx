import { ArrowUpRight, Download, X } from 'lucide-react'

import { useUpdateNotice } from './useUpdateNotice'

export function UpdateNotice() {
  const { release, dismiss } = useUpdateNotice()
  if (!release) return null

  return (
    <div className="relative z-10 flex flex-wrap items-center gap-2 border-b border-[var(--border-soft)] bg-[color-mix(in_srgb,var(--accent)_8%,var(--surface))] px-4 py-2 text-xs sm:px-6 lg:px-8">
      <Download className="size-3.5 text-[var(--accent)]" />
      <span className="font-semibold text-[var(--fg)]">twatch v{release.version} is available</span>
      <span className="hidden text-[var(--muted)] sm:inline">A newer release is ready.</span>
      <a
        href={release.url}
        target="_blank"
        rel="noreferrer"
        className="ml-auto inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
      >
        View release
        <ArrowUpRight className="size-3.5" />
      </a>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss update notice"
        className="rounded-[2px] p-1 text-[var(--muted)] transition hover:bg-[var(--hover)] hover:text-[var(--fg)]"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
