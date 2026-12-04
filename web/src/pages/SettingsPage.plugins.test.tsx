import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PluginSummary, RepositoryPreview } from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { SettingsPage } from './SettingsPage'

vi.mock('@/lib/api', () => ({
  api: {
    getSearchConfig: vi.fn(),
    plugins: vi.fn(),
    previewPluginRepository: vi.fn(),
    installPlugins: vi.fn(),
    rescanPlugins: vi.fn(),
    setPluginEnabled: vi.fn(),
    removePlugin: vi.fn(),
    patchConfig: vi.fn(),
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
  permissions: ['network'],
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
      <MemoryRouter initialEntries={['/settings']}>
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
    vi.mocked(api.getSearchConfig).mockResolvedValue({
      url: '',
      headers: {},
      fieldMap: {
        name: 'name',
        infoHash: 'info_hash',
        seeders: 'seeders',
        leechers: 'leechers',
        size: 'size',
        username: 'username',
        category: 'category',
      },
      blockedCategories: [],
    })
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.previewPluginRepository).mockResolvedValue(preview)
    vi.mocked(api.installPlugins).mockResolvedValue({
      installed: [plugin],
      failures: [],
    })
    useAppStore.setState({
      config: {
        theme: 'mono-dark',
        downloadDir: '/downloads/twatch',
        pluginsDir: '/config/twatch/plugins',
      },
    })

    renderPage()

    fireEvent.change(await screen.findByLabelText('Plugin repository URL'), {
      target: { value: '/repo' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))

    expect(await screen.findByText('Repository demo')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Install selected (1)' }))

    await waitFor(() => expect(api.installPlugins).toHaveBeenCalledWith('/repo', ['repo.demo']))
  })

  it('disables and removes an installed plugin', async () => {
    vi.mocked(api.getSearchConfig).mockResolvedValue({
      url: '',
      headers: {},
      fieldMap: {
        name: 'name',
        infoHash: 'info_hash',
        seeders: 'seeders',
        leechers: 'leechers',
        size: 'size',
        username: 'username',
        category: 'category',
      },
      blockedCategories: [],
    })
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.setPluginEnabled).mockResolvedValue({ ...plugin, enabled: false })
    vi.mocked(api.removePlugin).mockResolvedValue({ ok: true })

    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(api.setPluginEnabled).toHaveBeenCalledWith('repo.demo', false))

    fireEvent.click(screen.getByLabelText('Remove Repository demo'))
    expect(await screen.findByRole('heading', { name: 'Remove this plugin?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove plugin' }))
    await waitFor(() => expect(api.removePlugin).toHaveBeenCalledWith('repo.demo'))
  })
})
