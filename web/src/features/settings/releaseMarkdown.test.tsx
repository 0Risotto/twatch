import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { renderMarkdown } from './releaseMarkdown'

function renderMarkdownToContainer(markdown: string): HTMLElement {
  const { container } = render(<div>{renderMarkdown(markdown)}</div>)
  return container
}

afterEach(cleanup)

describe('release markdown renderer', () => {
  it('skips level 1 and 2 headings and renders lower headings', () => {
    const container = renderMarkdownToContainer(
      '# Title\n## Section\n### Details\n#### Smaller\nBody',
    )
    expect(container.querySelector('h1')).toBeNull()
    expect(container.querySelector('h2')).toBeNull()
    expect([...container.querySelectorAll('h3')].map(node => node.textContent)).toEqual([
      'Details',
      'Smaller',
    ])
    expect(container.querySelector('p')?.textContent).toBe('Body')
  })

  it('joins paragraph lines and preserves nested list depth via inline margin', () => {
    const container = renderMarkdownToContainer(
      'Line one\nline two\n\n- first\n  - nested\n    - deeper\n- second',
    )
    expect(container.querySelector('p')?.textContent).toBe('Line one line two')
    const items = [...container.querySelectorAll('li')]
    expect(items.map(item => item.textContent)).toEqual(['first', 'nested', 'deeper', 'second'])
    expect(items.map(item => item.style.marginLeft)).toEqual(['', '18px', '36px', ''])
  })

  it('renders safe inline links, bold, code, and autolinks without raw markdown', () => {
    const container = renderMarkdownToContainer(
      '**Bold** and `code` and [site](https://example.com/x) and https://example.com/auto and [bad](javascript:alert)',
    )
    expect(container.querySelector('strong')?.textContent).toBe('Bold')
    expect(container.querySelector('strong')?.className).toContain('font-semibold')
    expect(container.querySelector('code')?.textContent).toBe('code')
    const links = [...container.querySelectorAll('a')]
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      'https://example.com/x',
      'https://example.com/auto',
    ])
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noreferrer')
    }
    expect(container.textContent).toContain('[bad](javascript:alert)')
    expect(container.textContent).not.toContain('**')
  })
})
