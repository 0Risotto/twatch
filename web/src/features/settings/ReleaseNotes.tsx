import { useState } from 'react'

import { currentReleaseVersion, RELEASE_NOTES } from '@/lib/releases'

import { ReleaseCard } from './ReleaseCard'

export function ReleaseNotes({ currentVersion }: { currentVersion?: string | null }) {
  const current = currentReleaseVersion(currentVersion)
  const initial = RELEASE_NOTES.some(note => note.version === current)
    ? current
    : (RELEASE_NOTES[0]?.version ?? null)
  const [openVersion, setOpenVersion] = useState<string | null>(initial)
  const latest = RELEASE_NOTES[0]?.version ?? null

  if (RELEASE_NOTES.length === 0) {
    return (
      <p className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-3.5 py-4 text-xs text-[var(--muted)]">
        No release notes are bundled with this build.
      </p>
    )
  }

  return (
    <div className="space-y-2">
      {RELEASE_NOTES.map(note => (
        <ReleaseCard
          key={note.version}
          note={note}
          open={openVersion === note.version}
          current={note.version === current}
          latest={note.version === latest}
          onToggle={() => setOpenVersion(note.version)}
        />
      ))}
    </div>
  )
}
