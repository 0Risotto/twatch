import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '@/store/app'

import { ToastViewport } from './ToastViewport'

afterEach(() => {
  cleanup()
  useAppStore.setState({ toasts: [] })
})

describe('ToastViewport', () => {
  it('renders an action and runs it before dismissing', () => {
    const action = vi.fn()
    render(<ToastViewport />)
    act(() => {
      useAppStore
        .getState()
        .addToast('success', 'Progress cleared', { label: 'Undo', onClick: action })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(action).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Progress cleared')).not.toBeInTheDocument()
  })
})
