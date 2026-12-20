import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { SettingsPage } from './SettingsPage'

vi.mock('@/lib/api', () => ({
  api: {
    plugins: vi.fn().mockResolvedValue([]),
    previewPluginRepository: vi.fn(),
    installPlugins: vi.fn(),
    rescanPlugins: vi.fn(),
    setPluginEnabled: vi.fn(),
    removePlugin: vi.fn(),
    getPluginSettings: vi.fn(),
    putPluginSettings: vi.fn(),
    patchConfig: vi.fn(),
    tunnelStatus: vi.fn().mockResolvedValue({
      state: 'stopped',
      adapter: null,
      publicUrl: null,
      message: null,
      adapters: [],
      savedAdapter: null,
      savedKeys: [],
      adaptersDir: '/config/twatch/tunnels',
    }),
    startTunnel: vi.fn(),
    stopTunnel: vi.fn(),
    openFolder: vi.fn().mockResolvedValue({ ok: true }),
  },
}))

function renderPage(entry: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ config: null })
})

describe('Settings layout', () => {
  it('keeps the theme picker collapsed until its header is opened', () => {
    renderPage('/settings')
    expect(screen.queryByText(/built-in palettes/)).not.toBeInTheDocument()
    const header = screen.getByRole('button', { name: /Appearance/ })
    expect(header).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(header)
    expect(screen.getByText(/built-in palettes/)).toBeInTheDocument()
    expect(header).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(header)
    expect(screen.queryByText(/built-in palettes/)).not.toBeInTheDocument()
  })

  it('splits watch-party sharing into its own tab', async () => {
    useAppStore.setState({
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
        watchPartyEnabled: true,
        publicPartyLinksEnabled: false,
        publicBaseUrl: '',
      },
    })
    renderPage('/settings#system')
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Appearance',
      'Plugins',
      'System',
      'Watch parties',
    ])
    expect(await screen.findByText('Engine')).toBeInTheDocument()
    expect(screen.queryByText('Public tunnels')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Watch parties' }))
    expect(await screen.findByText('Watch parties', { selector: 'h2' })).toBeInTheDocument()
    const titles = screen
      .getAllByRole('heading', { level: 2 })
      .map(heading => heading.textContent)
      .filter(Boolean)
    expect(titles).toEqual(['Watch parties', 'Public tunnels', 'Public invite links'])
  })

  it('orders system sections alphabetically by title', async () => {
    useAppStore.setState({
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
    })
    renderPage('/settings#system')
    expect(await screen.findByText('Engine')).toBeInTheDocument()
    const titles = screen
      .getAllByRole('heading', { level: 2 })
      .map(heading => heading.textContent)
      .filter(Boolean)
    expect(titles).toEqual(['Engine', 'Local data', 'Streaming buffer', 'Torrent uploads'])
    expect(screen.getByText('Local')).toBeInTheDocument()
    expect(screen.getByText('Playback')).toBeInTheDocument()
    expect(screen.queryByText('Public tunnels')).not.toBeInTheDocument()
    expect(screen.queryByText(/Local Rust daemon/)).not.toBeInTheDocument()
    expect(screen.queryByText(/loopback-first/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: /^Open$/ })[0])
    await screen.findByText('Engine')
    expect(api.openFolder).toHaveBeenCalledWith('downloads')
  })
})
