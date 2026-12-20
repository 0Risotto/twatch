import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BootstrapSnapshot } from '@/types/api'

import { useAppStore } from '@/store/app'

import { UpdateNotice } from './UpdateNotice'

const bootstrap: BootstrapSnapshot = {
  version: '0.2.6',
  config: {
    theme: 'mono-dark',
    configDir: '/config/twatch',
    sessionDir: '/cache/twatch/session',
    downloadDir: '/downloads/twatch',
    pluginsDir: '/config/twatch/plugins',
    seedAfterCompletion: true,
    uploadLimitKib: 0,
    streamBufferMib: 64,
    seedRatioLimit: 0,
    watchPartyEnabled: false,
    publicPartyLinksEnabled: false,
    publicBaseUrl: '',
  },
  session: null,
  downloads: [],
  themes: [],
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  useAppStore.setState({ bootstrap: null })
})

describe('UpdateNotice', () => {
  it('shows a newer release with a link to GitHub', async () => {
    window.localStorage.clear()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          tag_name: 'v0.2.7',
          html_url: 'https://github.com/0Risotto/twatch/releases/tag/v0.2.7',
          name: 'twatch v0.2.7',
        }),
      }),
    )
    useAppStore.setState({ bootstrap })

    render(<UpdateNotice />)

    expect(await screen.findByText('twatch v0.2.7 is available')).toBeVisible()
    expect(screen.getByRole('link', { name: /view release/i })).toHaveAttribute(
      'href',
      'https://github.com/0Risotto/twatch/releases/tag/v0.2.7',
    )
  })

  it('does not show a notice for the installed release', async () => {
    window.localStorage.clear()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          tag_name: 'v0.2.6',
          html_url: 'https://github.com/0Risotto/twatch/releases/tag/v0.2.6',
          name: 'twatch v0.2.6',
        }),
      }),
    )
    useAppStore.setState({ bootstrap })

    render(<UpdateNotice />)

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen.queryByText(/is available/)).not.toBeInTheDocument()
  })
})
