import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TwatchUpdaterBridge, UpdaterState } from '@/lib/updater'

import { UpdaterStatus } from './UpdaterStatus'

function updaterState(overrides: Partial<UpdaterState> = {}): UpdaterState {
  return {
    status: 'idle',
    reason: null,
    managedBy: null,
    currentVersion: '0.4.3',
    version: null,
    progress: null,
    bytesPerSecond: null,
    transferred: null,
    total: null,
    message: null,
    checkedAt: null,
    canCheck: true,
    canDownload: false,
    canInstall: false,
    ...overrides,
  }
}

function installBridge(state: UpdaterState, nextState?: UpdaterState) {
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

afterEach(() => {
  cleanup()
  delete window.twatchUpdater
  vi.clearAllMocks()
})

describe('UpdaterStatus', () => {
  it('explains when self-update is unavailable in the browser build', () => {
    render(<UpdaterStatus />)
    expect(screen.getByText('Updates')).toBeInTheDocument()
    expect(
      screen.getByText('Automatic updates are available in the packaged desktop app.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument()
  })

  it('shows managed messaging without update controls for NixOS builds', async () => {
    installBridge(
      updaterState({
        status: 'disabled',
        reason: 'managed',
        managedBy: 'NixOS',
        canCheck: false,
      }),
    )
    render(<UpdaterStatus />)
    expect(await screen.findByText(/Updates are managed by NixOS/)).toBeInTheDocument()
    expect(
      screen.getByText(/NixOS and package-manager installs stay immutable/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Check for updates/ })).not.toBeInTheDocument()
  })

  it('downloads an available update and shows download progress', async () => {
    const downloading = updaterState({
      status: 'downloading',
      version: '0.4.4',
      progress: 42,
      bytesPerSecond: 1024 * 1024,
      transferred: 420,
      total: 1000,
      canCheck: false,
    })
    const bridge = installBridge(
      updaterState({ status: 'available', version: '0.4.4', canDownload: true }),
      downloading,
    )
    render(<UpdaterStatus />)
    expect(await screen.findByText('twatch v0.4.4')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Download update' }))
    await waitFor(() => expect(bridge.download).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('42% downloaded')).toBeInTheDocument()
    expect(screen.getByText(/1.0 MB/)).toBeInTheDocument()
    expect(screen.getByText(/1.0 MB\/s/)).toBeInTheDocument()
  })

  it('offers restart-to-update after download completes', async () => {
    const bridge = installBridge(
      updaterState({ status: 'downloaded', version: '0.4.4', canInstall: true, progress: 100 }),
    )
    render(<UpdaterStatus />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }))
    await waitFor(() => expect(bridge.install).toHaveBeenCalledTimes(1))
  })

  it('shows errors and lets the user retry checks', async () => {
    const checked = updaterState({ status: 'not-available', checkedAt: Date.now() })
    const bridge = installBridge(
      updaterState({ status: 'error', message: 'network offline' }),
      checked,
    )
    render(<UpdaterStatus />)
    expect(await screen.findByText('network offline')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(bridge.check).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/You’re up to date/)).toBeInTheDocument()
  })
})
