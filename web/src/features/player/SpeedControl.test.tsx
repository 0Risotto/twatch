import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SpeedButton, SpeedHud } from './SpeedControl'

afterEach(cleanup)

describe('SpeedButton', () => {
  it('exposes all presets, pressed state, slider, and focus-managed dialog', () => {
    const onRate = vi.fn()
    render(<SpeedButton rate={1.5} onRate={onRate} />)
    const trigger = screen.getByRole('button', { name: 'Playback speed: 1.5×' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const dialog = screen.getByRole('dialog', { name: 'Playback speed' })
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id)
    for (const label of [
      '0.25×',
      '0.5×',
      '0.75×',
      '1× (normal)',
      '1.25×',
      '1.5×',
      '1.75×',
      '2×',
      '2.5×',
      '3×',
      '4×',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: '1.5×' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '1.5×' })).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: '2.5×' }))
    expect(onRate).toHaveBeenCalledWith(2.5)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    const slider = screen.getByRole('slider', { name: 'Fine playback speed' })
    expect(slider).toHaveAttribute('min', '0.25')
    expect(slider).toHaveAttribute('max', '4')
    expect(slider).toHaveAttribute('step', '0.25')
    expect(slider).toHaveAttribute('aria-valuetext', '1.5 times speed')
    fireEvent.change(slider, { target: { value: '4' } })
    expect(onRate).toHaveBeenLastCalledWith(4)

    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('resets to normal and notes watch-party sharing', () => {
    const onRate = vi.fn()
    render(<SpeedButton rate={2} onRate={onRate} partyActive />)
    fireEvent.click(screen.getByRole('button', { name: 'Playback speed: 2×' }))
    expect(
      screen.getByText('Speed changes apply to everyone in the watch party.'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to normal' }))
    expect(onRate).toHaveBeenCalledWith(1)
  })

  it('renders an always-mounted polite status region for HUD announcements', () => {
    const { rerender } = render(<SpeedHud message={null} />)
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(status).toHaveAttribute('aria-atomic', 'true')
    expect(status.textContent).toBe('')
    act(() => rerender(<SpeedHud message="Playback speed: 1.5×" />))
    expect(screen.getByRole('status').textContent).toBe('Playback speed: 1.5×')
  })
})
