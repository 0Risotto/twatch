import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Database,
  ExternalLink,
  FolderOpen,
  Gauge,
  Info,
  Palette,
  Power,
  RefreshCw,
  ScrollText,
  Server,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react'

import type {
  PluginSetting,
  PluginSettingsView,
  PluginSummary,
  RepositoryPreview,
  ThemeMode,
} from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { GITHUB_REPO_URL } from '@/lib/config/links'
import { applyTheme, splitTheme, THEME_BASES, themeLabel, themeName } from '@/lib/themes'

import { useAppStore } from '@/store/app'
import { type MotionPreference, useUiStore } from '@/store/ui'

import { Badge } from '@/components/ui/Badge'
import { Button, IconButton } from '@/components/ui/Button'
import { Field, Label, Select, Switch, TextInput } from '@/components/ui/Field'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/PageHeader'

import { ReleaseNotes } from '@/features/settings/ReleaseNotes'
import { SettingsSection } from '@/features/settings/SettingsSection'
import { ThemeCard } from '@/features/settings/ThemeCard'
import { UpdaterStatus } from '@/features/settings/UpdaterStatus'

const SETTINGS_TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'plugins', label: 'Plugins', icon: Sparkles },
  { id: 'system', label: 'System', icon: Server },
  { id: 'watch-parties', label: 'Watch parties', icon: Users },
  { id: 'about', label: 'About', icon: Info },
] as const

type SettingsTab = (typeof SETTINGS_TABS)[number]['id']

function tabForHash(hash: string): SettingsTab | null {
  switch (hash) {
    case '#appearance':
      return 'appearance'
    case '#plugins':
      return 'plugins'
    case '#system':
      return 'system'
    case '#watch-parties':
      return 'watch-parties'
    case '#about':
      return 'about'
    default:
      return null
  }
}

function Highlight({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-[4px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-1 py-0.5 font-mono text-[11px] text-[var(--fg)]">
      {children}
    </span>
  )
}

export function SettingsPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const config = useAppStore(state => state.config)
  const bootstrap = useAppStore(state => state.bootstrap)
  const connected = useAppStore(state => state.connected)
  const setConfig = useAppStore(state => state.setConfig)
  const addToast = useAppStore(state => state.addToast)
  const motion = useUiStore(state => state.motion)
  const setMotion = useUiStore(state => state.setMotion)

  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins })
  const tunnel = useQuery({
    queryKey: ['tunnel-status'],
    queryFn: api.tunnelStatus,
    refetchInterval: 2_000,
  })
  const invalidatePluginCatalogQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['catalog-rows'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog-row'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog-search'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog-item'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog-releases'] }),
    ])
  }
  const refreshPlugins = async () => {
    await plugins.refetch()
    await invalidatePluginCatalogQueries()
  }
  const [rescanningPlugins, setRescanningPlugins] = useState(false)
  const [togglingPlugin, setTogglingPlugin] = useState<string | null>(null)
  const [removePluginTarget, setRemovePluginTarget] = useState<PluginSummary | null>(null)
  const [removingPlugin, setRemovingPlugin] = useState(false)
  const [settingsTarget, setSettingsTarget] = useState<PluginSummary | null>(null)
  const [settingsView, setSettingsView] = useState<PluginSettingsView | null>(null)
  const [settingsValues, setSettingsValues] = useState<Record<string, unknown>>({})
  const [loadingSettings, setLoadingSettings] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [repositoryUrl, setRepositoryUrl] = useState('')
  const [repositoryPreview, setRepositoryPreview] = useState<RepositoryPreview | null>(null)
  const [selectedRepositoryPlugins, setSelectedRepositoryPlugins] = useState<string[]>([])
  const [previewingRepository, setPreviewingRepository] = useState(false)
  const [installingRepository, setInstallingRepository] = useState(false)
  const [savingTheme, setSavingTheme] = useState<string | null>(null)
  const [savingSeeding, setSavingSeeding] = useState(false)
  const [savingUploadLimit, setSavingUploadLimit] = useState(false)
  const [savingStreamBuffer, setSavingStreamBuffer] = useState(false)
  const [savingRatioLimit, setSavingRatioLimit] = useState(false)
  const [savingParty, setSavingParty] = useState(false)
  const [savingPublicLinks, setSavingPublicLinks] = useState(false)
  const [publicBaseUrl, setPublicBaseUrl] = useState(() => config?.publicBaseUrl ?? '')
  const [selectedAdapter, setSelectedAdapter] = useState('')
  const [tunnelFields, setTunnelFields] = useState<Record<string, string>>({})
  const [tunnelBusy, setTunnelBusy] = useState(false)
  const [uploadLimit, setUploadLimit] = useState(() => String(config?.uploadLimitKib ?? 0))
  const [streamBuffer, setStreamBuffer] = useState(() => String(config?.streamBufferMib ?? 64))
  const [ratioLimit, setRatioLimit] = useState(() => String(config?.seedRatioLimit ?? 0))
  const [mode, setMode] = useState<ThemeMode>(() => splitTheme(config?.theme ?? 'mono-dark').mode)
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    () => tabForHash(location.hash) ?? 'appearance',
  )
  const currentBase = splitTheme(config?.theme ?? 'mono-dark').base
  const uploadLimitKib = config?.uploadLimitKib
  const streamBufferMib = config?.streamBufferMib
  const seedRatioLimit = config?.seedRatioLimit
  const configuredPublicBaseUrl = config?.publicBaseUrl

  useEffect(() => {
    if (config?.theme) setMode(splitTheme(config.theme).mode)
  }, [config?.theme])

  useEffect(() => {
    if (uploadLimitKib !== undefined) setUploadLimit(String(uploadLimitKib))
  }, [uploadLimitKib])

  useEffect(() => {
    if (streamBufferMib !== undefined) setStreamBuffer(String(streamBufferMib))
  }, [streamBufferMib])

  useEffect(() => {
    if (seedRatioLimit !== undefined) setRatioLimit(String(seedRatioLimit))
  }, [seedRatioLimit])

  useEffect(() => {
    if (configuredPublicBaseUrl !== undefined) setPublicBaseUrl(configuredPublicBaseUrl)
  }, [configuredPublicBaseUrl])

  useEffect(() => {
    const adapters = tunnel.data?.adapters ?? []
    if (selectedAdapter && adapters.some(adapter => adapter.id === selectedAdapter)) return
    const saved = tunnel.data?.savedAdapter
    const next = adapters.find(adapter => adapter.id === saved) ?? adapters[0]
    if (next) setSelectedAdapter(next.id)
  }, [selectedAdapter, tunnel.data?.adapters, tunnel.data?.savedAdapter])

  useEffect(() => {
    const tab = tabForHash(location.hash)
    if (tab) setActiveTab(tab)
  }, [location.hash])

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab)
    navigate(
      {
        pathname: location.pathname,
        search: location.search,
        hash: tab === 'appearance' ? '' : `#${tab}`,
      },
      { replace: true },
    )
  }

  const chooseTheme = async (base: string, nextMode: ThemeMode) => {
    const name = themeName(base, nextMode)
    applyTheme(name)
    setSavingTheme(name)
    try {
      const next = await api.patchConfig({ theme: name })
      setConfig(next)
      addToast('success', `Theme set to ${themeLabel(base)} ${nextMode}`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save theme')
    } finally {
      setSavingTheme(null)
    }
  }

  const saveSeedSettings = async (seedAfterCompletion: boolean) => {
    setSavingSeeding(true)
    try {
      const next = await api.patchConfig({ seedAfterCompletion })
      setConfig(next)
      addToast(
        'success',
        seedAfterCompletion
          ? 'Seeding after completion enabled'
          : 'Seeding after completion disabled',
      )
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save seeding setting')
    } finally {
      setSavingSeeding(false)
    }
  }

  const saveUploadLimit = async () => {
    const parsed = Number.parseInt(uploadLimit, 10)
    if (!Number.isFinite(parsed) || parsed < 0) {
      addToast('error', 'Upload limit must be zero or a positive number of KiB/s')
      return
    }
    if (parsed === (config?.uploadLimitKib ?? 0)) return
    setSavingUploadLimit(true)
    try {
      const next = await api.patchConfig({ uploadLimitKib: parsed })
      setConfig(next)
      addToast(
        'success',
        parsed === 0 ? 'Upload speed unlimited' : `Upload capped at ${parsed} KiB/s`,
      )
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save upload limit')
    } finally {
      setSavingUploadLimit(false)
    }
  }

  const saveWatchParty = async (enabled: boolean) => {
    setSavingParty(true)
    try {
      const next = await api.patchConfig({ watchPartyEnabled: enabled })
      setConfig(next)
      addToast('success', enabled ? 'Watch parties enabled' : 'Watch parties disabled')
    } catch (error) {
      addToast(
        'error',
        error instanceof Error ? error.message : 'Could not save watch party setting',
      )
    } finally {
      setSavingParty(false)
    }
  }

  const savePublicLinks = async (enabled: boolean) => {
    if (enabled && !/^https:\/\/[^/?#]+$/i.test(publicBaseUrl.trim())) {
      addToast('error', 'Public base URL must be https://host without a path')
      return
    }
    setSavingPublicLinks(true)
    try {
      const next = await api.patchConfig({
        publicPartyLinksEnabled: enabled,
        publicBaseUrl: publicBaseUrl.trim(),
      })
      setConfig(next)
      addToast('success', enabled ? 'Public invite links enabled' : 'Public invite links disabled')
    } catch (error) {
      addToast(
        'error',
        error instanceof Error ? error.message : 'Could not save public link setting',
      )
    } finally {
      setSavingPublicLinks(false)
    }
  }

  const openFolder = async (target: 'downloads' | 'config' | 'plugins' | 'tunnels' | 'session') => {
    try {
      await api.openFolder(target)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not open folder')
    }
  }

  const startSelectedTunnel = async () => {
    if (!selectedAdapter) return
    setTunnelBusy(true)
    try {
      const status = await api.startTunnel({ adapter: selectedAdapter, fields: tunnelFields })
      queryClient.setQueryData(['tunnel-status'], status)
      addToast(
        'success',
        status.publicUrl ? `Tunnel live at ${status.publicUrl}` : 'Tunnel started',
      )
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not start tunnel')
      void tunnel.refetch()
    } finally {
      setTunnelBusy(false)
    }
  }

  const stopSelectedTunnel = async () => {
    setTunnelBusy(true)
    try {
      const status = await api.stopTunnel()
      queryClient.setQueryData(['tunnel-status'], status)
      addToast('success', 'Public sharing stopped')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not stop tunnel')
    } finally {
      setTunnelBusy(false)
    }
  }

  const saveStreamBuffer = async () => {
    const parsed = Number.parseInt(streamBuffer, 10)
    if (!Number.isFinite(parsed) || parsed < 8 || parsed > 2048) {
      addToast('error', 'Stream buffer target must be between 8 and 2048 MiB')
      return
    }
    if (parsed === (config?.streamBufferMib ?? 64)) return
    setSavingStreamBuffer(true)
    try {
      const next = await api.patchConfig({ streamBufferMib: parsed })
      setConfig(next)
      addToast('success', `Stream buffer target set to ${parsed} MiB`)
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save stream buffer')
    } finally {
      setSavingStreamBuffer(false)
    }
  }

  const saveRatioLimit = async () => {
    const parsed = Number.parseFloat(ratioLimit)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000) {
      addToast('error', 'Ratio limit must be between 0 and 1000')
      return
    }
    if (parsed === (config?.seedRatioLimit ?? 0)) return
    setSavingRatioLimit(true)
    try {
      const next = await api.patchConfig({ seedRatioLimit: parsed })
      setConfig(next)
      addToast(
        'success',
        parsed === 0 ? 'No seeding ratio limit' : `Seeding stops at ratio ${parsed.toFixed(2)}`,
      )
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save ratio limit')
    } finally {
      setSavingRatioLimit(false)
    }
  }

  const rescanPlugins = async () => {
    setRescanningPlugins(true)
    try {
      await api.rescanPlugins()
      await refreshPlugins()
      addToast('success', 'Plugin directory rescanned')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not rescan plugins')
    } finally {
      setRescanningPlugins(false)
    }
  }

  const togglePlugin = async (plugin: PluginSummary) => {
    setTogglingPlugin(plugin.id)
    try {
      await api.setPluginEnabled(plugin.id, !plugin.enabled)
      await refreshPlugins()
      addToast('success', plugin.enabled ? 'Plugin disabled' : 'Plugin enabled')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not update plugin')
    } finally {
      setTogglingPlugin(null)
    }
  }

  const removePlugin = async () => {
    if (!removePluginTarget) return
    setRemovingPlugin(true)
    try {
      await api.removePlugin(removePluginTarget.id)
      await refreshPlugins()
      setRemovePluginTarget(null)
      addToast('success', 'Plugin removed')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not remove plugin')
    } finally {
      setRemovingPlugin(false)
    }
  }

  const openPluginSettings = async (plugin: PluginSummary) => {
    setSettingsTarget(plugin)
    setSettingsView(null)
    setSettingsValues({})
    setLoadingSettings(true)
    try {
      const view = await api.getPluginSettings(plugin.id)
      setSettingsView(view)
      setSettingsValues({ ...view.values })
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not load plugin settings')
    } finally {
      setLoadingSettings(false)
    }
  }

  const savePluginSettings = async () => {
    if (!settingsTarget) return
    setSavingSettings(true)
    try {
      const view = await api.putPluginSettings(settingsTarget.id, settingsValues)
      setSettingsView(view)
      setSettingsValues({ ...view.values })
      setSettingsTarget(null)
      await invalidatePluginCatalogQueries()
      addToast('success', 'Plugin settings saved')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save plugin settings')
    } finally {
      setSavingSettings(false)
    }
  }

  const toggleRepositoryPlugin = (id: string) => {
    setSelectedRepositoryPlugins(current =>
      current.includes(id) ? current.filter(item => item !== id) : [...current, id],
    )
  }

  const previewRepository = async () => {
    const url = repositoryUrl.trim()
    if (!url) {
      addToast('info', 'Enter a repository directory or index URL')
      return
    }
    setPreviewingRepository(true)
    try {
      const preview = await api.previewPluginRepository(url)
      setRepositoryPreview(preview)
      setSelectedRepositoryPlugins(
        preview.plugins
          .filter(plugin => !plugin.installed && !plugin.error)
          .map(plugin => plugin.plugin.id),
      )
      if (preview.failures.length) {
        addToast('warning', `Repository preview had ${preview.failures.length} issue(s)`)
      } else if (preview.plugins.length === 0) {
        addToast('warning', 'Repository did not declare any plugins')
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not preview repository')
    } finally {
      setPreviewingRepository(false)
    }
  }

  const installSelectedPlugins = async () => {
    const url = repositoryUrl.trim()
    if (!url || selectedRepositoryPlugins.length === 0) {
      addToast('info', 'Select at least one plugin to install')
      return
    }
    setInstallingRepository(true)
    try {
      const result = await api.installPlugins(url, selectedRepositoryPlugins)
      await refreshPlugins()
      if (result.installed.length) {
        setRepositoryPreview(null)
        setSelectedRepositoryPlugins([])
        addToast(
          'success',
          `Installed ${result.installed.length} plugin${result.installed.length === 1 ? '' : 's'}`,
        )
      }
      if (result.failures.length) {
        addToast('warning', `${result.failures.length} plugin(s) could not be installed`)
      }
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not install plugins')
    } finally {
      setInstallingRepository(false)
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader title="Settings" />

      <div className="overflow-x-auto pb-1">
        <SegmentedControl
          ariaLabel="Settings sections"
          options={SETTINGS_TABS.map(tab => {
            const Icon = tab.icon
            return {
              value: tab.id,
              label: tab.label,
              icon: <Icon className="hidden size-4 sm:block" />,
            }
          })}
          value={activeTab}
          onChange={value => selectTab(value as SettingsTab)}
        />
      </div>

      {activeTab === 'appearance' && (
        <div className="space-y-6">
          <SettingsSection
            id="appearance"
            icon={<Palette className="size-4" />}
            title="Appearance"
            description="Theme."
            collapsible
            defaultOpen={false}
            action={
              <div className="flex items-center gap-2">
                <div
                  className="hidden items-center gap-0.5 sm:flex"
                  aria-hidden
                  title={config?.theme ?? 'mono-dark'}
                >
                  {[
                    'var(--card)',
                    'var(--accent)',
                    'var(--ok)',
                    'var(--warn)',
                    'var(--danger)',
                    'var(--info)',
                  ].map(color => (
                    <span
                      key={color}
                      className="size-2.5 rounded-[1px] border border-[color-mix(in_srgb,var(--border)_65%,transparent)]"
                      style={{ background: color }}
                    />
                  ))}
                </div>
                <span className="text-xs text-[var(--muted)]">
                  {savingTheme ? 'Saving…' : `${themeLabel(currentBase)} · ${mode}`}
                </span>
              </div>
            }
          >
            <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
              <p className="text-xs text-[var(--muted)]">
                {THEME_BASES.length} built-in palettes · each has a dark and light variant
              </p>
              <SegmentedControl
                options={[
                  { value: 'dark', label: 'Dark' },
                  { value: 'light', label: 'Light' },
                ]}
                value={mode}
                onChange={value => {
                  const nextMode = value as ThemeMode
                  setMode(nextMode)
                  void chooseTheme(currentBase, nextMode)
                }}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {THEME_BASES.map(theme => (
                <ThemeCard
                  key={theme.value}
                  base={theme.value}
                  label={theme.label}
                  emoji={theme.emoji}
                  mode={mode}
                  active={config?.theme === `${theme.value}-${mode}`}
                  onSelect={() => void chooseTheme(theme.value, mode)}
                />
              ))}
            </div>
          </SettingsSection>

          <div className="max-w-2xl">
            <SettingsSection
              icon={<Sparkles className="size-4" />}
              title="Motion"
              description="Animation."
            >
              <SegmentedControl
                options={[
                  { value: 'system', label: 'System' },
                  { value: 'full', label: 'Full' },
                  { value: 'reduced', label: 'Reduced' },
                ]}
                value={motion}
                onChange={value => setMotion(value as MotionPreference)}
              />
            </SettingsSection>
          </div>
        </div>
      )}

      {activeTab === 'plugins' && (
        <SettingsSection
          id="plugins"
          icon={<Sparkles className="size-4" />}
          title="Plugins"
          description="Catalog plugins."
          action={
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => void openFolder('plugins')}>
                <FolderOpen className="size-3.5" />
                Open folder
              </Button>
              <Button
                variant="ghost"
                size="sm"
                loading={rescanningPlugins}
                onClick={() => void rescanPlugins()}
              >
                <RefreshCw className="size-3.5" />
                Rescan
              </Button>
            </div>
          }
        >
          <div className="mb-5 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-4">
            <p className="text-sm font-semibold text-[var(--fg)]">Install from repository</p>
            <p className="mt-1 text-xs text-[var(--muted)]">
              Local path or HTTPS <Highlight>index.json</Highlight>.
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <TextInput
                aria-label="Plugin repository URL"
                value={repositoryUrl}
                onChange={event => setRepositoryUrl(event.target.value)}
                placeholder="/path/to/repository or https://example.com/plugins/index.json"
                icon={<ExternalLink className="size-4" />}
                className="font-mono text-xs"
              />
              <Button
                variant="secondary"
                size="sm"
                loading={previewingRepository}
                onClick={() => void previewRepository()}
                className="shrink-0"
              >
                Preview
              </Button>
            </div>
            {repositoryPreview && (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-[var(--muted)]">
                    {repositoryPreview.plugins.length} plugin
                    {repositoryPreview.plugins.length === 1 ? '' : 's'} found
                  </span>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={installingRepository}
                    disabled={selectedRepositoryPlugins.length === 0}
                    onClick={() => void installSelectedPlugins()}
                  >
                    Install selected ({selectedRepositoryPlugins.length})
                  </Button>
                </div>
                {repositoryPreview.plugins.map(entry => (
                  <div
                    key={entry.plugin.id}
                    className="flex gap-3 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface)] px-3.5 py-3"
                  >
                    <SelectionCheckbox
                      className="mt-0.5"
                      checked={selectedRepositoryPlugins.includes(entry.plugin.id)}
                      disabled={entry.installed || Boolean(entry.error)}
                      label={`Select ${entry.plugin.name}`}
                      onChange={() => toggleRepositoryPlugin(entry.plugin.id)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-[var(--fg)]">
                          {entry.plugin.name}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--faint)]">
                          {entry.plugin.id} · v{entry.plugin.version}
                        </span>
                        {entry.installed && (
                          <Badge tone="success" className="px-2 py-0.5 text-[9px]">
                            installed
                          </Badge>
                        )}
                      </div>
                      {entry.plugin.description && (
                        <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                          {entry.plugin.description}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {entry.plugin.types.map(type => (
                          <Badge key={type} tone="neutral" className="px-2 py-0.5 text-[9px]">
                            {type}
                          </Badge>
                        ))}
                        {(entry.plugin.releaseSources ?? []).map(source => (
                          <Badge key={source} tone="success" className="px-2 py-0.5 text-[9px]">
                            {source}
                          </Badge>
                        ))}
                        {entry.plugin.permissions.map(permission => (
                          <Badge key={permission} tone="warning" className="px-2 py-0.5 text-[9px]">
                            {permission}
                          </Badge>
                        ))}
                      </div>
                      {entry.error && (
                        <p className="mt-1 text-[11px] text-[var(--danger)]">{entry.error}</p>
                      )}
                    </div>
                  </div>
                ))}
                {repositoryPreview.failures.map(failure => (
                  <p key={failure.reference} className="text-[11px] text-[var(--danger)]">
                    {failure.reference}: {failure.message}
                  </p>
                ))}
              </div>
            )}
          </div>
          {plugins.isLoading ? (
            <SkeletonRows count={2} />
          ) : plugins.data?.length ? (
            <div className="space-y-3">
              {plugins.data.map(plugin => (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  busy={togglingPlugin === plugin.id}
                  onToggle={() => void togglePlugin(plugin)}
                  onConfigure={() => void openPluginSettings(plugin)}
                  onRemove={() => setRemovePluginTarget(plugin)}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-4 py-5 text-xs text-[var(--muted)]">
              No plugins. Add one in{' '}
              <span className="break-all">
                <Highlight>{config?.pluginsDir ?? 'config/plugins'}</Highlight>
              </span>
              .
            </div>
          )}
        </SettingsSection>
      )}

      {activeTab === 'system' && (
        <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-6">
          <div className="space-y-3">
            <p className="px-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--muted)]">
              Local
            </p>
            <div className="space-y-6">
              <SettingsSection icon={<Server className="size-4" />} title="Engine">
                <dl className="grid gap-4 text-[13px] sm:grid-cols-3">
                  <div className="space-y-1">
                    <dt className="text-[var(--muted)]">Connection</dt>
                    <dd className="font-mono text-[var(--success)]">
                      {connected ? 'live' : 'offline'}
                    </dd>
                  </div>
                  <div className="space-y-1">
                    <dt className="text-[var(--muted)]">Version</dt>
                    <dd>
                      <button
                        type="button"
                        onClick={() => selectTab('about')}
                        className="font-mono text-[var(--fg)] underline decoration-[var(--border-strong)] underline-offset-2 transition-colors hover:text-[var(--accent)] hover:decoration-[var(--accent)]/50"
                      >
                        {bootstrap?.version ?? '—'}
                      </button>
                    </dd>
                  </div>
                  <div className="min-w-0 space-y-1">
                    <dt className="text-[var(--muted)]">Download dir</dt>
                    <dd
                      className="truncate font-mono text-[11px] text-[var(--fg)]"
                      title={config?.downloadDir ?? undefined}
                    >
                      {config?.downloadDir ?? '—'}
                    </dd>
                  </div>
                </dl>
              </SettingsSection>
              <SettingsSection icon={<Database className="size-4" />} title="Local data">
                <div className="grid gap-2 sm:grid-cols-2">
                  {[
                    {
                      label: 'Downloads',
                      target: 'downloads' as const,
                      path: config?.downloadDir,
                    },
                    {
                      label: 'Config & tokens',
                      target: 'config' as const,
                      path: config?.configDir,
                    },
                    { label: 'Plugins', target: 'plugins' as const, path: config?.pluginsDir },
                    {
                      label: 'Tunnel adapters',
                      target: 'tunnels' as const,
                      path:
                        tunnel.data?.adaptersDir ??
                        (config?.configDir ? `${config.configDir}/tunnels` : undefined),
                    },
                    {
                      label: 'Torrent session',
                      target: 'session' as const,
                      path: config?.sessionDir,
                    },
                  ].map(item => (
                    <div
                      key={item.target}
                      className="flex h-full min-h-[58px] items-center justify-between gap-2 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-[var(--fg)]">{item.label}</p>
                        <p
                          className="mt-0.5 truncate font-mono text-[10px] text-[var(--muted)]"
                          title={item.path ?? undefined}
                        >
                          {item.path ?? '—'}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void openFolder(item.target)}
                      >
                        <FolderOpen className="size-3.5" />
                        Open
                      </Button>
                    </div>
                  ))}
                </div>
              </SettingsSection>
            </div>
          </div>
          <div className="space-y-3">
            <p className="px-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--muted)]">
              Playback
            </p>
            <div className="space-y-6">
              <SettingsSection icon={<Gauge className="size-4" />} title="Streaming buffer">
                <Field label="Buffer target (MiB)" hint="8–2048 MiB." className="max-w-md">
                  <div className="flex items-center gap-2">
                    <TextInput
                      aria-label="Stream buffer target in MiB"
                      type="number"
                      min={8}
                      max={2048}
                      step={8}
                      value={streamBuffer}
                      onChange={event => setStreamBuffer(event.target.value)}
                    />
                    <Button
                      variant="secondary"
                      loading={savingStreamBuffer}
                      onClick={() => void saveStreamBuffer()}
                    >
                      Apply
                    </Button>
                  </div>
                </Field>
              </SettingsSection>
              <SettingsSection
                icon={<SlidersHorizontal className="size-4" />}
                title="Torrent uploads"
              >
                <div className="space-y-5">
                  <Switch
                    checked={config?.seedAfterCompletion ?? true}
                    disabled={savingSeeding}
                    onChange={checked => void saveSeedSettings(checked)}
                    label="Seed completed downloads"
                    description="Keep seeding after completion."
                  />
                  <div className="grid gap-5 md:grid-cols-2">
                    <Field label="Upload limit (KiB/s)" hint="0 = unlimited.">
                      <div className="flex items-center gap-2">
                        <TextInput
                          aria-label="Upload limit in KiB per second"
                          type="number"
                          min={0}
                          step={64}
                          value={uploadLimit}
                          onChange={event => setUploadLimit(event.target.value)}
                        />
                        <Button
                          variant="secondary"
                          loading={savingUploadLimit}
                          onClick={() => void saveUploadLimit()}
                        >
                          Apply
                        </Button>
                      </div>
                    </Field>
                    <Field label="Stop seeding at ratio" hint="0 = off.">
                      <div className="flex items-center gap-2">
                        <TextInput
                          aria-label="Stop seeding at ratio"
                          type="number"
                          min={0}
                          max={1000}
                          step={0.1}
                          value={ratioLimit}
                          onChange={event => setRatioLimit(event.target.value)}
                        />
                        <Button
                          variant="secondary"
                          loading={savingRatioLimit}
                          onClick={() => void saveRatioLimit()}
                        >
                          Apply
                        </Button>
                      </div>
                    </Field>
                  </div>
                </div>
              </SettingsSection>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'watch-parties' && (
        <div className="space-y-6">
          <SettingsSection
            icon={<Users className="size-4" />}
            title="Watch parties"
            description="Local playback sync."
          >
            <Switch
              checked={config?.watchPartyEnabled ?? false}
              disabled={savingParty}
              onChange={checked => void saveWatchParty(checked)}
              label="Enable watch parties"
              description="Enable, then start sharing below."
            />
          </SettingsSection>
          <div className="grid items-stretch gap-6 lg:grid-cols-2">
            <SettingsSection
              icon={<Server className="size-4" />}
              title="Public tunnels"
              description="Start sharing to create public invite links."
              action={
                <Button variant="ghost" size="sm" onClick={() => void openFolder('tunnels')}>
                  <FolderOpen className="size-3.5" />
                  Open folder
                </Button>
              }
            >
              <div className="space-y-4">
                {(tunnel.data?.adapters.length ?? 0) === 0 ? (
                  <p className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-3.5 py-4 text-xs text-[var(--muted)]">
                    No adapters in{' '}
                    <span className="break-all">
                      <Highlight>{tunnel.data?.adaptersDir ?? 'config/tunnels'}</Highlight>
                    </span>
                    .
                  </p>
                ) : (
                  <>
                    <select
                      aria-label="Tunnel adapter"
                      className="input w-full text-xs"
                      value={selectedAdapter}
                      onChange={event => {
                        setSelectedAdapter(event.target.value)
                        setTunnelFields({})
                      }}
                    >
                      {(tunnel.data?.adapters ?? []).map(adapter => (
                        <option key={adapter.id} value={adapter.id}>
                          {adapter.name}
                        </option>
                      ))}
                    </select>
                    {(() => {
                      const adapter = tunnel.data?.adapters.find(
                        item => item.id === selectedAdapter,
                      )
                      if (!adapter) return null
                      return (
                        <>
                          {adapter.fields.map(field => (
                            <Field
                              key={field.key}
                              label={`${field.label}${field.required ? ' *' : ''}`}
                            >
                              <TextInput
                                aria-label={field.label}
                                type={field.secret ? 'password' : 'text'}
                                autoComplete="off"
                                value={tunnelFields[field.key] ?? ''}
                                placeholder={
                                  tunnel.data?.savedAdapter === adapter.id &&
                                  tunnel.data?.savedKeys.includes(field.key)
                                    ? 'Saved — leave blank to reuse'
                                    : (field.placeholder ?? '')
                                }
                                onChange={event =>
                                  setTunnelFields(current => ({
                                    ...current,
                                    [field.key]: event.target.value,
                                  }))
                                }
                              />
                            </Field>
                          ))}
                        </>
                      )
                    })()}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        loading={tunnelBusy || tunnel.data?.state === 'starting'}
                        disabled={!config?.watchPartyEnabled || !selectedAdapter}
                        onClick={() => void startSelectedTunnel()}
                      >
                        {tunnel.data?.savedAdapter === selectedAdapter &&
                        (tunnel.data?.savedKeys.length ?? 0) > 0 &&
                        Object.values(tunnelFields).every(value => !value.trim())
                          ? 'Start with saved config'
                          : 'Start sharing'}
                      </Button>
                      {tunnel.data?.state === 'live' ||
                      tunnel.data?.state === 'starting' ||
                      tunnel.data?.state === 'error' ? (
                        <Button
                          variant="ghost"
                          loading={tunnelBusy}
                          onClick={() => void stopSelectedTunnel()}
                        >
                          Stop sharing
                        </Button>
                      ) : null}
                    </div>
                    <div className="rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3.5 py-3 text-xs">
                      <p className="flex items-center gap-2 font-mono">
                        <span
                          className={cn(
                            'size-2 rounded-full',
                            tunnel.data?.state === 'live'
                              ? 'bg-[var(--success)]'
                              : tunnel.data?.state === 'error'
                                ? 'bg-[var(--danger)]'
                                : tunnel.data?.state === 'starting'
                                  ? 'bg-[var(--warning)] animate-pulse'
                                  : 'bg-[var(--faint)]',
                          )}
                        />
                        {tunnel.data?.state === 'live' && tunnel.data.publicUrl ? (
                          <>
                            Live at{' '}
                            <a
                              href={tunnel.data.publicUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="break-all font-mono text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
                            >
                              {tunnel.data.publicUrl}
                            </a>
                          </>
                        ) : tunnel.data?.state === 'starting' ? (
                          'Starting tunnel…'
                        ) : tunnel.data?.state === 'error' ? (
                          (tunnel.data.message ?? 'Tunnel error')
                        ) : (
                          'Stopped'
                        )}
                      </p>
                    </div>
                    {!config?.watchPartyEnabled && (
                      <p className="text-[11px] text-[var(--muted)]">Enable watch parties first.</p>
                    )}
                  </>
                )}
              </div>
            </SettingsSection>
            <SettingsSection
              icon={<ExternalLink className="size-4" />}
              title="Public invite links"
              description="Fallback URL."
            >
              <div className="space-y-4">
                <Switch
                  checked={config?.publicPartyLinksEnabled ?? false}
                  disabled={savingPublicLinks}
                  onChange={checked => void savePublicLinks(checked)}
                  label="Use public invite links"
                  description="Use fallback base URL."
                />
                <Field
                  label="Public base URL"
                  hint={
                    <>
                      <Highlight>https://host</Highlight> · no path
                    </>
                  }
                >
                  <div className="flex items-center gap-2">
                    <TextInput
                      aria-label="Public base URL"
                      value={publicBaseUrl}
                      onChange={event => setPublicBaseUrl(event.target.value)}
                      placeholder="https://party.example.com"
                      className="font-mono text-xs"
                    />
                    <Button
                      variant="secondary"
                      loading={savingPublicLinks}
                      onClick={() => void savePublicLinks(config?.publicPartyLinksEnabled ?? false)}
                    >
                      Apply
                    </Button>
                  </div>
                </Field>
              </div>
            </SettingsSection>
          </div>{' '}
        </div>
      )}

      {activeTab === 'about' && (
        <div className="space-y-6">
          <SettingsSection
            id="about"
            icon={<Info className="size-4" />}
            title="About"
            description="Installed version and links."
          >
            <dl className="grid gap-4 text-[13px] sm:grid-cols-3">
              <div className="space-y-1">
                <dt className="text-[var(--muted)]">Version</dt>
                <dd className="font-mono text-[var(--fg)]">{bootstrap?.version ?? '—'}</dd>
              </div>
              <div className="space-y-1">
                <dt className="text-[var(--muted)]">Connection</dt>
                <dd className="font-mono text-[var(--success)]">
                  {connected ? 'live' : 'offline'}
                </dd>
              </div>
              <div className="min-w-0 space-y-1">
                <dt className="text-[var(--muted)]">Project</dt>
                <dd>
                  <a
                    href={GITHUB_REPO_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
                  >
                    GitHub
                    <ExternalLink className="size-3" />
                  </a>
                </dd>
              </div>
            </dl>
          </SettingsSection>
          <UpdaterStatus />
          <SettingsSection
            icon={<ScrollText className="size-4" />}
            title="Release notes"
            description="What changed in each version."
          >
            <ReleaseNotes currentVersion={bootstrap?.version} />
          </SettingsSection>
        </div>
      )}

      <Modal
        open={settingsTarget !== null}
        onOpenChange={open => {
          if (!open) {
            setSettingsTarget(null)
            setSettingsView(null)
          }
        }}
        title={`Configure ${settingsTarget?.name ?? 'plugin'}`}
        description="Values are stored locally in plugins-state.json and passed to the plugin at runtime."
        maxWidth={600}
        footer={
          <>
            <Button variant="ghost" onClick={() => setSettingsTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={savingSettings}
              disabled={!settingsView || loadingSettings}
              onClick={() => void savePluginSettings()}
            >
              Save settings
            </Button>
          </>
        }
      >
        {loadingSettings ? (
          <SkeletonRows count={3} />
        ) : settingsView ? (
          <div className="space-y-4">
            {settingsView.settings.map(setting => (
              <PluginSettingField
                key={setting.key}
                setting={setting}
                value={settingsValues[setting.key]}
                onChange={value =>
                  setSettingsValues(current => ({ ...current, [setting.key]: value }))
                }
              />
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--muted)]">Could not load settings for this plugin.</p>
        )}
      </Modal>

      <Modal
        open={removePluginTarget !== null}
        onOpenChange={open => {
          if (!open) setRemovePluginTarget(null)
        }}
        title="Remove this plugin?"
        description="This deletes the installed plugin folder from twatch. It does not affect files outside the plugin directory."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemovePluginTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={removingPlugin} onClick={() => void removePlugin()}>
              <Trash2 className="size-4" />
              Remove plugin
            </Button>
          </>
        }
      >
        <p className="break-all font-mono text-xs text-[var(--fg)]">{removePluginTarget?.id}</p>
      </Modal>
    </div>
  )
}

function PluginRow({
  plugin,
  busy,
  onToggle,
  onConfigure,
  onRemove,
}: {
  plugin: PluginSummary
  busy: boolean
  onToggle: () => void
  onConfigure: () => void
  onRemove: () => void
}) {
  return (
    <div
      className={`rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-4 ${
        plugin.enabled ? '' : 'opacity-70'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[15px] font-medium text-[var(--fg)]">{plugin.name}</p>
            {!plugin.enabled && (
              <Badge tone="neutral" className="px-2 py-0.5 text-[9px]">
                Disabled
              </Badge>
            )}
          </div>
          <p className="mt-1 font-mono text-[11px] text-[var(--faint)]">
            {plugin.id} · v{plugin.version}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {plugin.settings.length > 0 && (
            <IconButton
              label={`Configure ${plugin.name}`}
              variant="ghost"
              size="sm"
              onClick={onConfigure}
            >
              <SlidersHorizontal className="size-3.5" />
            </IconButton>
          )}
          <Button variant="ghost" size="sm" loading={busy} onClick={onToggle}>
            <Power className="size-3" />
            {plugin.enabled ? 'Disable' : 'Enable'}
          </Button>
          <IconButton label={`Remove ${plugin.name}`} variant="danger" size="sm" onClick={onRemove}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {plugin.description && (
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--muted)]">{plugin.description}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {plugin.types.map(type => (
          <Badge key={type} tone="neutral" className="px-2 py-0.5 text-[10px]">
            {type}
          </Badge>
        ))}
        {plugin.resources.map(resource => (
          <Badge key={resource} tone="accent" className="px-2 py-0.5 text-[10px]">
            {resource}
          </Badge>
        ))}
        {(plugin.releaseSources ?? []).map(source => (
          <Badge key={source} tone="success" className="px-2 py-0.5 text-[10px]">
            {source}
          </Badge>
        ))}
      </div>
      {plugin.error && <p className="mt-2.5 text-xs text-[var(--danger)]">{plugin.error}</p>}
    </div>
  )
}

function PluginSettingField({
  setting,
  value,
  onChange,
}: {
  setting: PluginSetting
  value: unknown
  onChange: (value: unknown) => void
}) {
  if (setting.type === 'text') {
    return (
      <Field
        label={setting.label}
        hint={setting.description ?? (setting.required ? 'Required' : undefined)}
      >
        <TextInput
          aria-label={setting.label}
          type={setting.secret ? 'password' : 'text'}
          autoComplete="off"
          value={typeof value === 'string' ? value : (setting.default ?? '')}
          placeholder={setting.placeholder ?? undefined}
          onChange={event => onChange(event.target.value)}
        />
      </Field>
    )
  }
  if (setting.type === 'toggle') {
    return (
      <Switch
        checked={typeof value === 'boolean' ? value : (setting.default ?? false)}
        onChange={onChange}
        label={setting.label}
        description={setting.description ?? undefined}
      />
    )
  }
  if (setting.type === 'select') {
    return (
      <Field label={setting.label} hint={setting.description ?? undefined}>
        <Select
          ariaLabel={setting.label}
          value={typeof value === 'string' ? value : (setting.default ?? '')}
          onChange={onChange}
          options={setting.options.map(option => ({
            value: option.value,
            label: option.label,
          }))}
        />
      </Field>
    )
  }
  const selected = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : setting.default
  return (
    <div>
      <Label>{setting.label}</Label>
      {setting.description && (
        <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">{setting.description}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {setting.options.map(option => (
          <label
            key={option.value}
            className="flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--muted)]"
          >
            <input
              type="checkbox"
              className="size-3.5 accent-[var(--accent)]"
              checked={selected.includes(option.value)}
              onChange={event =>
                onChange(
                  event.target.checked
                    ? [...selected, option.value]
                    : selected.filter(value => value !== option.value),
                )
              }
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  )
}
