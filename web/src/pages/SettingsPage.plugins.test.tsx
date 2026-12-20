import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PluginSettingsView, PluginSummary, RepositoryPreview } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { SettingsPage } from './SettingsPage'

vi.mock('@/lib/api', () => ({
  api: {
    plugins: vi.fn(),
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
  },
}))

const plugin: PluginSummary = {
  id: 'repo.demo',
  name: 'Repository demo',
  version: '1.0.0',
  description: 'A repository plugin',
  types: ['movie'],
  resources: ['search'],
  catalogs: [],
  releaseSources: ['torrent'],
  permissions: ['network'],
  settings: [],
  enabled: true,
  error: null,
}

const preview: RepositoryPreview = {
  source: '/repo',
  plugins: [{ plugin, installed: false, error: null }],
  failures: [],
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/settings#plugins']}>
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

describe('Settings plugin repositories', () => {
  it('previews and installs selected repository plugins', async () => {
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.previewPluginRepository).mockResolvedValue(preview)
    vi.mocked(api.installPlugins).mockResolvedValue({
      installed: [plugin],
      failures: [],
    })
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

    renderPage()

    fireEvent.change(await screen.findByLabelText('Plugin repository URL'), {
      target: { value: '/repo' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))

    expect(await screen.findByText('Repository demo')).toBeInTheDocument()
    expect(screen.getAllByText('torrent').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Install selected (1)' }))

    await waitFor(() => expect(api.installPlugins).toHaveBeenCalledWith('/repo', ['repo.demo']))
  })

  it('renders plugins from servers without release sources', async () => {
    const legacy = { ...plugin, releaseSources: undefined } as unknown as PluginSummary
    vi.mocked(api.plugins).mockResolvedValue([legacy])

    renderPage()

    expect(await screen.findByText('Repository demo')).toBeInTheDocument()
  })

  it('edits plugin settings', async () => {
    const configured: PluginSummary = {
      ...plugin,
      settings: [
        {
          type: 'text',
          key: 'apiKey',
          label: 'API key',
          description: null,
          secret: true,
          required: false,
          default: null,
          placeholder: null,
        },
      ],
    }
    const view: PluginSettingsView = {
      settings: configured.settings,
      values: { apiKey: '' },
    }
    vi.mocked(api.plugins).mockResolvedValue([configured])
    vi.mocked(api.getPluginSettings).mockResolvedValue(view)
    vi.mocked(api.putPluginSettings).mockResolvedValue({ ...view, values: { apiKey: 'secret' } })

    renderPage()

    fireEvent.click(await screen.findByLabelText('Configure Repository demo'))
    const input = await screen.findByLabelText('API key')
    fireEvent.change(input, { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))

    await waitFor(() =>
      expect(api.putPluginSettings).toHaveBeenCalledWith('repo.demo', { apiKey: 'secret' }),
    )
  })

  it('disables and removes an installed plugin', async () => {
    let current = plugin
    vi.mocked(api.plugins).mockImplementation(async () => [current])
    vi.mocked(api.setPluginEnabled).mockImplementation(async (_id, enabled) => {
      current = { ...current, enabled }
      return current
    })
    vi.mocked(api.removePlugin).mockImplementation(async () => {
      current = { ...current, enabled: false }
      return { ok: true }
    })

    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(api.setPluginEnabled).toHaveBeenCalledWith('repo.demo', false))
    expect(await screen.findByRole('button', { name: 'Enable' })).toBeInTheDocument()
    expect(screen.getByText('Disabled')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Remove Repository demo'))
    expect(await screen.findByRole('heading', { name: 'Remove this plugin?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove plugin' }))
    await waitFor(() => expect(api.removePlugin).toHaveBeenCalledWith('repo.demo'))
  })
})
