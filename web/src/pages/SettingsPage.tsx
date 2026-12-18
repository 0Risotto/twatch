import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import {
  Database,
  ExternalLink,
  Monitor,
  Palette,
  Power,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react'

import type {
  FieldMap,
  PluginSetting,
  PluginSettingsView,
  PluginSummary,
  RepositoryPreview,
  SearchConfig,
  ThemeMode,
} from '@/types/api'

import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { applyTheme, splitTheme, THEME_BASES, themeLabel, themeName } from '@/lib/themes'

import { useAppStore } from '@/store/app'
import { type MotionPreference, useUiStore } from '@/store/ui'

import { Button, IconButton } from '@/components/ui/Button'
import { Field, Label, Select, Switch, TextInput } from '@/components/ui/Field'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'

import { PageHeader } from '@/components/PageHeader'

import { BlockedCategoriesEditor } from '@/features/settings/BlockedCategoriesEditor'
import { SettingsSection } from '@/features/settings/SettingsSection'
import { ThemeCard } from '@/features/settings/ThemeCard'

const defaultFieldMap: FieldMap = {
  name: 'name',
  infoHash: 'info_hash',
  seeders: 'seeders',
  leechers: 'leechers',
  size: 'size',
  username: 'username',
  category: 'category',
}

const SETTINGS_TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'plugins', label: 'Plugins', icon: Sparkles },
  { id: 'search-api', label: 'Search API', icon: Search },
  { id: 'system', label: 'System', icon: Server },
] as const

type SettingsTab = (typeof SETTINGS_TABS)[number]['id']

function tabForHash(hash: string): SettingsTab | null {
  switch (hash) {
    case '#appearance':
      return 'appearance'
    case '#plugins':
      return 'plugins'
    case '#search-api':
      return 'search-api'
    case '#system':
      return 'system'
    default:
      return null
  }
}

export function SettingsPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const config = useAppStore(state => state.config)
  const bootstrap = useAppStore(state => state.bootstrap)
  const connected = useAppStore(state => state.connected)
  const setConfig = useAppStore(state => state.setConfig)
  const setSearchConfigured = useAppStore(state => state.setSearchConfigured)
  const addToast = useAppStore(state => state.addToast)
  const motion = useUiStore(state => state.motion)
  const setMotion = useUiStore(state => state.setMotion)

  const searchConfig = useQuery({ queryKey: ['searchConfig'], queryFn: api.getSearchConfig })
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins })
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
  const [searchUrl, setSearchUrl] = useState('')
  const [headersText, setHeadersText] = useState('{}')
  const [fieldMap, setFieldMap] = useState<FieldMap>(defaultFieldMap)
  const [blockedCategories, setBlockedCategories] = useState<string[]>([])
  const [savingSearch, setSavingSearch] = useState(false)
  const [testingSearch, setTestingSearch] = useState(false)
  const [savingTheme, setSavingTheme] = useState<string | null>(null)
  const [mode, setMode] = useState<ThemeMode>(() => splitTheme(config?.theme ?? 'mono-dark').mode)
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    () => tabForHash(location.hash) ?? 'appearance',
  )
  const currentBase = splitTheme(config?.theme ?? 'mono-dark').base

  useEffect(() => {
    if (config?.theme) setMode(splitTheme(config.theme).mode)
  }, [config?.theme])

  useEffect(() => {
    if (!searchConfig.data) return
    setSearchUrl(searchConfig.data.url)
    setHeadersText(JSON.stringify(searchConfig.data.headers, null, 2))
    setFieldMap({ ...defaultFieldMap, ...searchConfig.data.fieldMap })
    setBlockedCategories(searchConfig.data.blockedCategories ?? [])
  }, [searchConfig.data])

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

  const saveSearch = async () => {
    setSavingSearch(true)
    try {
      let headers: Record<string, string> = {}
      if (headersText.trim()) {
        let parsed: unknown
        try {
          parsed = JSON.parse(headersText)
        } catch {
          throw new Error('Headers must be valid JSON')
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('Headers must be a JSON object')
        }
        headers = Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
            key,
            String(value),
          ]),
        )
      }
      const next: SearchConfig = {
        url: searchUrl.trim(),
        headers,
        fieldMap,
        blockedCategories,
      }
      await api.putSearchConfig(next)
      setSearchConfigured(Boolean(next.url))
      await searchConfig.refetch()
      addToast('success', next.url ? 'Search API saved' : 'Search API cleared')
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Could not save search API')
    } finally {
      setSavingSearch(false)
    }
  }

  const testSearch = async () => {
    setTestingSearch(true)
    try {
      const results = await api.search('ubuntu', 0)
      addToast(
        results.length ? 'success' : 'warning',
        results.length
          ? `Search API returned ${results.length} results`
          : 'Search API responded with no results',
      )
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'Search request failed')
    } finally {
      setTestingSearch(false)
    }
  }

  const rescanPlugins = async () => {
    setRescanningPlugins(true)
    try {
      await api.rescanPlugins()
      await plugins.refetch()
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
      await plugins.refetch()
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
      await plugins.refetch()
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
      await plugins.refetch()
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
      <PageHeader
        eyebrow="Preferences"
        title="Shape your console"
        description="Themes, motion, plugins, search, and local engine settings. Everything is stored locally."
      />

      <div
        className="panel flex flex-wrap items-center gap-1.5 p-1.5"
        role="tablist"
        aria-label="Settings sections"
      >
        {SETTINGS_TABS.map(tab => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(tab.id)}
              className={cn(
                'inline-flex h-10 items-center gap-2 rounded-[10px] px-4 text-[13px] font-semibold transition-colors',
                active
                  ? 'bg-[var(--surface-2)] text-[var(--fg)] shadow-[var(--shadow-sm)]'
                  : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]',
              )}
            >
              <Icon className="size-4" />
              {tab.label}
            </button>
          )
        })}
      </div>

      {activeTab === 'appearance' && (
        <div className="space-y-6">
          <SettingsSection
            id="appearance"
            icon={<Palette className="size-4" />}
            title="Appearance"
            description="Built-in palettes, each with matching dark and light tokens."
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
              description="System respects prefers-reduced-motion. Reduced disables ambient and page motion."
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
              <p className="mt-4 text-xs leading-relaxed text-[var(--muted)]">
                Motion is intentionally short: 120–320 ms, springs for panels and selection, fades
                for pages. Active transfers pulse ambiently only while the tab is visible.
              </p>
            </SettingsSection>
          </div>
        </div>
      )}

      {activeTab === 'plugins' && (
        <SettingsSection
          id="plugins"
          icon={<Sparkles className="size-4" />}
          title="Plugins"
          description="Local JavaScript sources for the catalog. Install from a repository or place a plugin folder in the config directory. Nothing is bundled with twatch."
          action={
            <Button
              variant="ghost"
              size="sm"
              loading={rescanningPlugins}
              onClick={() => void rescanPlugins()}
            >
              <RefreshCw className="size-3.5" />
              Rescan
            </Button>
          }
        >
          <div className="mb-5 rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-4">
            <p className="text-sm font-semibold text-[var(--fg)]">Install from repository</p>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
              Use a local repository directory or an HTTPS{' '}
              <span className="font-mono">index.json</span>. HTTP is allowed only on localhost.
              Preview before installing.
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
                  <label
                    key={entry.plugin.id}
                    className="flex cursor-pointer gap-3 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface)] px-3.5 py-3"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
                      checked={selectedRepositoryPlugins.includes(entry.plugin.id)}
                      disabled={entry.installed || Boolean(entry.error)}
                      onChange={() => toggleRepositoryPlugin(entry.plugin.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-[var(--fg)]">
                          {entry.plugin.name}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--faint)]">
                          {entry.plugin.id} · v{entry.plugin.version}
                        </span>
                        {entry.installed && (
                          <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--success)]">
                            installed
                          </span>
                        )}
                      </span>
                      {entry.plugin.description && (
                        <span className="mt-1 block text-xs leading-relaxed text-[var(--muted)]">
                          {entry.plugin.description}
                        </span>
                      )}
                      <span className="mt-2 flex flex-wrap gap-1.5">
                        {entry.plugin.types.map(type => (
                          <span
                            key={type}
                            className="rounded-full border border-[var(--border-soft)] px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-[0.05em] text-[var(--muted)]"
                          >
                            {type}
                          </span>
                        ))}
                        {(entry.plugin.releaseSources ?? []).map(source => (
                          <span
                            key={source}
                            className="rounded-full bg-[var(--success-soft)] px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-[0.05em] text-[var(--success)]"
                          >
                            {source}
                          </span>
                        ))}
                        {entry.plugin.permissions.map(permission => (
                          <span
                            key={permission}
                            className="rounded-full bg-[var(--warning-soft)] px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-[0.05em] text-[var(--warning)]"
                          >
                            {permission}
                          </span>
                        ))}
                      </span>
                      {entry.error && (
                        <span className="mt-1 block text-[11px] text-[var(--danger)]">
                          {entry.error}
                        </span>
                      )}
                    </span>
                  </label>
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
            <div className="rounded-[12px] border border-dashed border-[var(--border-strong)] px-4 py-6 text-[13px] leading-relaxed text-[var(--muted)]">
              No plugins installed. Add a plugin folder under{' '}
              <span className="break-all font-mono text-[var(--fg)]">
                {config?.pluginsDir ?? 'the twatch config directory'}
              </span>{' '}
              and press Rescan.
            </div>
          )}
        </SettingsSection>
      )}

      {activeTab === 'search-api' && (
        <SettingsSection
          id="search-api"
          icon={<Search className="size-4" />}
          title="Search API"
          description="Any JSON endpoint returning an array works. Use {query} and {page} placeholders in the URL."
          action={
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                loading={testingSearch}
                title="Test the saved search API configuration"
                onClick={() => void testSearch()}
              >
                <RefreshCw className="size-3.5" />
                Test saved
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={savingSearch}
                onClick={() => void saveSearch()}
              >
                Save
              </Button>
            </div>
          }
        >
          {searchConfig.isLoading ? (
            <SkeletonRows count={2} />
          ) : (
            <div className="space-y-5">
              <Field
                label="Endpoint URL template"
                hint="Example: https://api.example.com/search?q={query}&page={page}"
              >
                <TextInput
                  aria-label="Endpoint URL template"
                  value={searchUrl}
                  onChange={event => setSearchUrl(event.target.value)}
                  placeholder="https://api.example.com/search?q={query}"
                  icon={<ExternalLink className="size-4" />}
                />
              </Field>
              <Field
                label="Headers (JSON)"
                hint="Optional. API keys are stored in search.json with 0600 permissions."
              >
                <textarea
                  aria-label="Headers JSON"
                  value={headersText}
                  onChange={event => setHeadersText(event.target.value)}
                  rows={4}
                  spellCheck={false}
                  className="input h-auto min-h-[96px] resize-y py-2.5 font-mono text-xs leading-relaxed"
                />
              </Field>
              <div>
                <Label>Field map</Label>
                <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {(Object.keys(fieldMap) as Array<keyof FieldMap>).map(key => (
                    <Field key={key} label={key}>
                      <TextInput
                        aria-label={`Field map: ${key}`}
                        value={fieldMap[key]}
                        onChange={event =>
                          setFieldMap(current => ({ ...current, [key]: event.target.value }))
                        }
                        className="font-mono text-xs"
                      />
                    </Field>
                  ))}
                </div>
              </div>
              <Field
                label="Blocked categories"
                hint="Add category values, ranges, or words to match against the category field."
              >
                <BlockedCategoriesEditor
                  value={blockedCategories}
                  onChange={setBlockedCategories}
                />
              </Field>
            </div>
          )}
        </SettingsSection>
      )}

      {activeTab === 'system' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <SettingsSection
            icon={<Server className="size-4" />}
            title="Engine"
            description="The daemon is a local Rust process. No Node server runs at runtime."
          >
            <dl className="space-y-3 text-[13px]">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Connection</dt>
                <dd className="font-mono text-[var(--success)]">
                  {connected ? 'live' : 'offline'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Version</dt>
                <dd className="font-mono text-[var(--fg)]">{bootstrap?.version ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="shrink-0 text-[var(--muted)]">Download dir</dt>
                <dd className="break-all text-right font-mono text-[var(--fg)]">
                  {config?.downloadDir ?? '—'}
                </dd>
              </div>
            </dl>
          </SettingsSection>

          <SettingsSection
            icon={<Database className="size-4" />}
            title="Local data"
            description="History, config, and the torrent session never leave this machine unless you open a remote bind."
          >
            <div className="flex flex-wrap gap-2">
              {[
                'history.json',
                'search.json',
                'plugins-state.json',
                'server-token',
                'librqbit session',
              ].map(name => (
                <span
                  key={name}
                  className="rounded-full border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 py-1.5 text-[11px] font-medium text-[var(--muted)]"
                >
                  {name}
                </span>
              ))}
            </div>
            <p className="mt-4 flex items-center gap-2 text-xs text-[var(--muted)]">
              <Monitor className="size-4" />
              Single-user, loopback-first. Remote mode requires an explicit token.
            </p>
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
      className={`rounded-[12px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-3.5 ${
        plugin.enabled ? '' : 'opacity-70'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-[var(--fg)]">{plugin.name}</p>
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
          <span
            key={type}
            className="rounded-full border border-[var(--border-soft)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--muted)]"
          >
            {type}
          </span>
        ))}
        {plugin.resources.map(resource => (
          <span
            key={resource}
            className="rounded-full bg-[var(--surface)] px-2.5 py-1 text-[10px] font-medium text-[var(--accent)]"
          >
            {resource}
          </span>
        ))}
        {(plugin.releaseSources ?? []).map(source => (
          <span
            key={source}
            className="rounded-full bg-[var(--success-soft)] px-2.5 py-1 text-[10px] font-semibold text-[var(--success)]"
          >
            {source}
          </span>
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
          aria-label={setting.label}
          value={typeof value === 'string' ? value : (setting.default ?? '')}
          onChange={event => onChange(event.target.value)}
        >
          {setting.options.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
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
