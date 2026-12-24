import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BootstrapSnapshot } from '@/types/api'

import type { TwatchUpdaterBridge, UpdaterState } from '@/lib/updater'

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
  delete window.twatchUpdater
  vi.unstubAllGlobals()
  window.localStorage.clear()
  useAppStore.setState({ bootstrap: null })
})

function updaterState(overrides: Partial<UpdaterState> = {}): UpdaterState {
  return {
    status: 'available',
    reason: null,
    managedBy: null,
    currentVersion: '0.4.3',
    version: '0.4.4',
    progress: null,
    bytesPerSecond: null,
    transferred: null,
    total: null,
    message: null,
    checkedAt: Date.now(),
    canCheck: true,
    canDownload: true,
    canInstall: false,
    ...overrides,
  }
}

function installUpdaterBridge(state: UpdaterState, nextState?: UpdaterState) {
  const bridge: TwatchUpdaterBridge = {
    getState: vi.fn(async () => state),
    check: vi.fn(async () => nextState ?? state),
    download: vi.fn(async () => nextState ?? state),
    install: vi.fn(async () => nextState ?? state),
    onState: vi.fn(() => () => {}),
  }
  window.twatchUpdater = bridge
  return bridge
}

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

  it('uses the desktop updater state instead of the GitHub API when available', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const bridge = installUpdaterBridge(
      updaterState({ status: 'available', version: '0.4.4', canDownload: true }),
    )

    render(<UpdateNotice />)

    expect(await screen.findByText('twatch v0.4.4 is available')).toBeVisible()
    expect(screen.getByRole('link', { name: /release notes/i })).toHaveAttribute(
      'href',
      'https://github.com/0Risotto/twatch/releases/tag/v0.4.4',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Download update' }))
    await waitFor(() => expect(bridge.download).toHaveBeenCalledTimes(1))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('offers restart-to-update from the desktop updater banner', async () => {
    const bridge = installUpdaterBridge(
      updaterState({ status: 'downloaded', version: '0.4.4', canInstall: true, progress: 100 }),
    )

    render(<UpdateNotice />)

    expect(await screen.findByText('twatch v0.4.4 is ready to install')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Restart to update' }))
    await waitFor(() => expect(bridge.install).toHaveBeenCalledTimes(1))
  })
})
