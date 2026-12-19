import { useState } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ToolbarSelect } from './ToolbarSelect'

const options = [
  { value: 'all', label: 'All entries' },
  { value: 'recent', label: 'Recent activity' },
  { value: 'name', label: 'Name A–Z' },
]

function Harness() {
  const [value, setValue] = useState('all')
  return <ToolbarSelect ariaLabel="Sort demo" value={value} onChange={setValue} options={options} />
}

afterEach(cleanup)

describe('ToolbarSelect', () => {
  it('opens a styled listbox and selects an option by click', () => {
    render(<Harness />)
    const trigger = screen.getByRole('combobox', { name: 'Sort demo' })
    expect(trigger).toHaveTextContent('All entries')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listbox', { name: 'Sort demo' })).toBeInTheDocument()
    expect(screen.getByRole('listbox').parentElement).toHaveClass('pointer-events-auto')

    fireEvent.click(screen.getByRole('option', { name: 'Recent activity' }))
    expect(trigger).toHaveTextContent('Recent activity')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('supports keyboard navigation, selection, and escape', () => {
    render(<Harness />)
    const trigger = screen.getByRole('combobox', { name: 'Sort demo' })
    trigger.focus()

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(trigger).toHaveTextContent('Recent activity')

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})
