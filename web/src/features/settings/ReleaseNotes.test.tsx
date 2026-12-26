import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { RELEASE_NOTES } from '@/lib/releases'

import { ReleaseNotes } from './ReleaseNotes'

afterEach(cleanup)

describe('ReleaseNotes', () => {
  it('sorts bundled notes newest first and includes the current release', () => {
    expect(RELEASE_NOTES.length).toBeGreaterThan(1)
    expect(RELEASE_NOTES[0]?.version).toBe('0.5.4')
    expect(RELEASE_NOTES.some(note => note.version === '0.5.4')).toBe(true)
    const versions = RELEASE_NOTES.map(note => note.version)
    expect(versions).toEqual(
      [...versions].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
    )
  })

  it('expands the installed release by default and toggles older releases', () => {
    render(<ReleaseNotes currentVersion="0.5.4" />)

    const current = screen.getByRole('button', { name: /v0\.5\.4/ })
    expect(current).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Installed')).toBeInTheDocument()
    expect(
      screen.getByText(/This release hardens the new download-folder layout/),
    ).toBeInTheDocument()
    expect(document.querySelector('strong')?.textContent).toBe('Consistent torrent folders')

    const previous = screen.getByRole('button', { name: /v0\.5\.3/ })
    expect(previous).toHaveAttribute('aria-expanded', 'false')
    expect(
      screen.queryByText(/This release makes download deletion safer and adds quick watchlist/),
    ).not.toBeInTheDocument()

    fireEvent.click(previous)
    expect(previous).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.getByText(/This release makes download deletion safer and adds quick watchlist/),
    ).toBeInTheDocument()
    expect(current).toHaveAttribute('aria-expanded', 'false')
  })

  it('renders links as safe external links without raw markdown', () => {
    render(<ReleaseNotes currentVersion="0.5.4" />)

    const links = screen.getAllByRole('link')
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank')
      expect(link.getAttribute('href')).toMatch(/^https:\/\//)
    }
    expect(screen.queryByText(/\*\*/)).not.toBeInTheDocument()
  })
})
