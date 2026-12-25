import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SpeedHud, SpeedSlider } from './SpeedControl'

afterEach(cleanup)

describe('SpeedSlider', () => {
  it('renders a bounded 0.25-step slider with accessible value text', () => {
    const onRate = vi.fn()
    render(<SpeedSlider rate={1.5} onRate={onRate} />)

    expect(screen.getByText('Playback speed')).toBeInTheDocument()
    expect(screen.getByText('1.5×')).toBeInTheDocument()
    const slider = screen.getByRole('slider', { name: 'Playback speed' })
    expect(slider).toHaveAttribute('min', '0.25')
    expect(slider).toHaveAttribute('max', '4')
    expect(slider).toHaveAttribute('step', '0.25')
    expect(slider).toHaveAttribute('aria-valuetext', '1.5 times speed')

    fireEvent.change(slider, { target: { value: '2.5' } })
    expect(onRate).toHaveBeenLastCalledWith(2.5)
  })

  it('clamps out-of-range values to the shared playback bounds', () => {
    const onRate = vi.fn()
    render(<SpeedSlider rate={1} onRate={onRate} />)
    const slider = screen.getByRole('slider', { name: 'Playback speed' })
    fireEvent.change(slider, { target: { value: '9' } })
    expect(onRate).toHaveBeenLastCalledWith(4)
    fireEvent.change(slider, { target: { value: '0' } })
    expect(onRate).toHaveBeenLastCalledWith(0.25)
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
