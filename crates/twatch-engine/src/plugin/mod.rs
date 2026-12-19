//! Local plugin discovery and aggregate catalog calls.

mod repository;
mod runtime;

pub use repository::RepositoryClient;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use twatch_core::domain::catalog::{
    CATALOG_PAGE_LIMIT, CatalogEpisodeContext, CatalogFailure, CatalogItem, CatalogItemPage,
    CatalogItemRequest, CatalogItemResponse, CatalogPluginStatus, CatalogRelease,
    CatalogReleasePage, CatalogReleaseRequest, CatalogRow, CatalogRowRequest, CatalogSearchRequest,
    CatalogSearchResponse, Cover, CoverQuery, MediaType, ReleaseSource,
};
use twatch_core::domain::playback::{
    PlaybackEventResult, PlaybackPolicyDecision, PlaybackSeekRequest, PlaybackSnapshot,
};
use twatch_core::domain::plugin::{
    PluginManifest, PluginPermission, PluginResource, PluginSettingsView, PluginSummary,
    PluginUiSlot,
};

use runtime::{HostContext, PluginMethod, SessionWorker, UiSlots, request_json};

const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const PLUGIN_CONCURRENCY: usize = 4;
const PLUGIN_SEARCH_TIMEOUT: Duration = Duration::from_secs(8);
const METADATA_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const RELEASES_CACHE_TTL: Duration = Duration::from_secs(2 * 60);
const STATE_FILE: &str = "plugins-state.json";

/// A loaded plugin.  Runtime execution is stateless: every call gets a fresh
/// JavaScript context, so this only stores on-disk metadata.
#[derive(Debug, Clone)]
struct LoadedPlugin {
    dir: PathBuf,
    manifest: PluginManifest,
    enabled: bool,
    settings: BTreeMap<String, Value>,
}

/// Discovery and aggregate execution for local plugins.
pub struct PluginRegistry {
    root: PathBuf,
    data_root: PathBuf,
    plugins: RwLock<Vec<LoadedPlugin>>,
    workers: Mutex<HashMap<String, Arc<SessionWorker>>>,
    ui_slots: UiSlots,
    meta_cache: Mutex<HashMap<String, (Instant, Option<CatalogItem>)>>,
    releases_cache: Mutex<HashMap<String, (Instant, CatalogReleasePage)>>,
    row_cache: Mutex<HashMap<String, (Instant, CatalogItemPage)>>,
}

impl PluginRegistry {
    /// Load plugins from `<root>/<plugin-id>/manifest.json`.
    #[must_use]
    pub fn load(root: PathBuf) -> Self {
        let data_root = root.join(".data");
        let registry = Self {
            root,
            data_root,
            plugins: RwLock::new(Vec::new()),
            workers: Mutex::new(HashMap::new()),
            ui_slots: Arc::new(RwLock::new(BTreeMap::new())),
            meta_cache: Mutex::new(HashMap::new()),
            releases_cache: Mutex::new(HashMap::new()),
            row_cache: Mutex::new(HashMap::new()),
        };
        registry.reload();
        registry
    }

    fn invalidate_workers(&self) {
        self.workers.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.meta_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.releases_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.row_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    fn clear_plugin_ui(&self, plugin_id: &str) {
        self.ui_slots.write().unwrap_or_else(|e| e.into_inner()).remove(plugin_id);
    }

    fn host_context(&self, plugin: &LoadedPlugin) -> HostContext {
        HostContext {
            plugin_dir: plugin.dir.clone(),
            manifest: plugin.manifest.clone(),
            settings: plugin.settings.clone(),
            data_path: self.data_root.join(format!("{}.json", plugin.manifest.id)),
            ui_slots: Arc::clone(&self.ui_slots),
            realtime: runtime::RealtimeHandle::new(),
        }
    }

    /// Re-scan the plugin directory.  Invalid manifests are skipped and
    /// logged; they must never break discovery of valid plugins.
    pub fn reload(&self) {
        self.invalidate_workers();
        self.ui_slots.write().unwrap_or_else(|e| e.into_inner()).clear();
        let mut loaded = Vec::new();
        let root = &self.root;
        if let Err(error) = fs::create_dir_all(root) {
            tracing::warn!("could not create plugin directory {}: {error}", root.display());
            *self.plugins.write().unwrap_or_else(|e| e.into_inner()) = loaded;
            return;
        }
        let state = read_state(&self.state_path());
        let disabled: std::collections::HashSet<String> = state.disabled.iter().cloned().collect();
        let Ok(entries) = fs::read_dir(root) else {
            tracing::warn!("could not read plugin directory {}", root.display());
            *self.plugins.write().unwrap_or_else(|e| e.into_inner()) = loaded;
            return;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file_type) = entry.file_type() else { continue };
            if !file_type.is_dir() || entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            match load_one(&path) {
                Ok(mut plugin) => {
                    plugin.enabled = !disabled.contains(&plugin.manifest.id);
                    plugin.settings = effective_settings(
                        &plugin.manifest,
                        state.settings.get(&plugin.manifest.id),
                    );
                    tracing::info!(plugin = %plugin.manifest.id, enabled = plugin.enabled, "loaded plugin");
                    loaded.push(plugin);
                }
                Err(error) => {
                    tracing::warn!(path = %path.display(), "skipping plugin: {error:#}");
                }
            }
        }
        loaded.sort_by(|left, right| left.manifest.name.cmp(&right.manifest.name));
        *self.plugins.write().unwrap_or_else(|e| e.into_inner()) = loaded;
    }

    /// Enable or disable an installed plugin. The state is persisted next to
    /// the plugin folders so restarting the daemon keeps the choice.
    pub fn set_enabled(&self, plugin_id: &str, enabled: bool) -> Result<Option<PluginSummary>> {
        let mut plugins = self.plugins.write().unwrap_or_else(|e| e.into_inner());
        let Some(plugin) = plugins.iter_mut().find(|plugin| plugin.manifest.id == plugin_id) else {
            return Ok(None);
        };
        plugin.enabled = enabled;
        let summary = summary_for(plugin);
        let disabled: Vec<String> = plugins
            .iter()
            .filter(|plugin| !plugin.enabled)
            .map(|plugin| plugin.manifest.id.clone())
            .collect();
        let settings = read_state(&self.state_path()).settings;
        drop(plugins);
        self.invalidate_workers();
        if !enabled {
            self.clear_plugin_ui(plugin_id);
        }
        write_state(&self.state_path(), &disabled, &settings)?;
        Ok(Some(summary))
    }

    /// Remove an installed plugin directory. Returns `false` when the plugin
    /// is not installed.
    pub fn remove(&self, plugin_id: &str) -> Result<bool> {
        let Some(plugin) = self.find_any(plugin_id) else {
            return Ok(false);
        };
        if plugin.dir.parent() != Some(self.root.as_path()) || !plugin.dir.is_dir() {
            anyhow::bail!("refusing to remove an unsafe plugin path");
        }
        fs::remove_dir_all(&plugin.dir).context("failed to remove plugin directory")?;
        let state = read_state(&self.state_path());
        let mut disabled = state.disabled;
        disabled.retain(|id| id != plugin_id);
        disabled.sort();
        let mut settings = state.settings;
        settings.remove(plugin_id);
        self.invalidate_workers();
        self.clear_plugin_ui(plugin_id);
        let _ = fs::remove_file(self.data_root.join(format!("{plugin_id}.json")));
        write_state(&self.state_path(), &disabled, &settings)?;
        self.reload();
        Ok(true)
    }

    fn state_path(&self) -> PathBuf {
        self.root.join(STATE_FILE)
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    #[must_use]
    pub fn summaries(&self) -> Vec<PluginSummary> {
        self.plugins.read().unwrap_or_else(|e| e.into_inner()).iter().map(summary_for).collect()
    }

    #[must_use]
    pub fn rows(&self) -> Vec<CatalogRow> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|plugin| plugin.enabled)
            .flat_map(|plugin| {
                plugin.manifest.catalogs.iter().map(|catalog| CatalogRow {
                    plugin_id: plugin.manifest.id.clone(),
                    id: catalog.id.clone(),
                    name: catalog.name.clone(),
                    media_type: catalog.media_type,
                })
            })
            .collect()
    }

    /// Search every enabled plugin that supports search.
    pub async fn search(
        &self,
        query: &str,
        types: Vec<MediaType>,
        page: u32,
    ) -> CatalogSearchResponse {
        let query = query.trim().to_owned();
        if query.is_empty() {
            return CatalogSearchResponse::default();
        }
        let plugins = self.plugins_for(PluginResource::Search, &types);
        let request =
            CatalogSearchRequest { query, types: types.clone(), page, limit: CATALOG_PAGE_LIMIT };
        let Ok(request_json) = request_json(&request) else {
            return CatalogSearchResponse::default();
        };
        let results: Vec<PluginSearchOutcome> = stream::iter(plugins.into_iter().map(|plugin| {
            let request_json = request_json.clone();
            let host = self.host_context(&plugin);
            async move {
                let plugin_id = plugin.manifest.id.clone();
                let started = Instant::now();
                let task = tokio::task::spawn_blocking(move || {
                    let value = runtime::call(&host, PluginMethod::Search, &request_json)?;
                    runtime::parse_page(&value)
                });
                let (result, timed_out) = match tokio::time::timeout(PLUGIN_SEARCH_TIMEOUT, task)
                    .await
                {
                    Err(_) => (
                        Err(anyhow::anyhow!(
                            "plugin search timed out after {}s",
                            PLUGIN_SEARCH_TIMEOUT.as_secs()
                        )),
                        true,
                    ),
                    Ok(joined) => (
                        joined.context("plugin task cancelled").and_then(std::convert::identity),
                        false,
                    ),
                };
                PluginSearchOutcome {
                    plugin_id,
                    result,
                    duration_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
                    timed_out,
                }
            }
        }))
        .buffer_unordered(PLUGIN_CONCURRENCY)
        .collect()
        .await;

        aggregate_pages(results, &types)
    }

    /// Fetch one manifest-declared catalog row.
    pub async fn catalog_row(
        &self,
        plugin_id: &str,
        catalog_id: &str,
        page: u32,
        query: Option<String>,
    ) -> Result<CatalogItemPage> {
        let cache_key =
            format!("{plugin_id}|{catalog_id}|{page}|{}", query.as_deref().unwrap_or_default());
        {
            let cache = self.row_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((cached_at, cached)) = cache.get(&cache_key)
                && cached_at.elapsed() < METADATA_CACHE_TTL
            {
                return Ok(cached.clone());
            }
        }
        let plugin = self.find(plugin_id)?;
        let catalog =
            plugin.manifest.catalogs.iter().find(|catalog| catalog.id == catalog_id).with_context(
                || format!("catalog `{catalog_id}` is not declared by this plugin"),
            )?;
        let request = CatalogRowRequest {
            catalog_id: catalog.id.clone(),
            media_type: catalog.media_type,
            page,
            query,
        };
        let request_json = request_json(&request)?;
        let plugin_id = plugin.manifest.id.clone();
        let host = self.host_context(&plugin);
        let mut page = tokio::task::spawn_blocking(move || {
            let value = runtime::call(&host, PluginMethod::Catalog, &request_json)?;
            runtime::parse_page(&value)
        })
        .await
        .context("plugin task cancelled")??;
        for item in &mut page.items {
            item.plugin_id = plugin_id.clone();
        }
        let mut cache = self.row_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, (cached_at, _)| cached_at.elapsed() < METADATA_CACHE_TTL);
        cache.insert(cache_key, (Instant::now(), page.clone()));
        Ok(page)
    }

    /// Fetch full metadata for one item.
    pub async fn meta(
        &self,
        plugin_id: &str,
        id: &str,
        media_type: MediaType,
    ) -> Result<Option<CatalogItem>> {
        let cache_key = format!("{plugin_id}|{}|{id}", media_type.as_str());
        {
            let cache = self.meta_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((cached_at, cached)) = cache.get(&cache_key)
                && cached_at.elapsed() < METADATA_CACHE_TTL
            {
                return Ok(cached.clone());
            }
        }
        let plugin = self.find(plugin_id)?;
        let request = CatalogItemRequest { id: id.to_owned(), media_type };
        let request_json = request_json(&request)?;
        let host = self.host_context(&plugin);
        let response: CatalogItemResponse = tokio::task::spawn_blocking(move || {
            let value = runtime::call(&host, PluginMethod::Meta, &request_json)?;
            runtime::parse_item(&value)
        })
        .await
        .context("plugin task cancelled")??;
        let item = response.item.map(|mut item| {
            item.plugin_id = plugin_id.to_owned();
            item
        });
        let mut cache = self.meta_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, (cached_at, _)| cached_at.elapsed() < METADATA_CACHE_TTL);
        cache.insert(cache_key, (Instant::now(), item.clone()));
        Ok(item)
    }

    /// Fetch releases directly from one plugin (legacy/single-provider path).
    pub async fn releases(
        &self,
        plugin_id: &str,
        id: &str,
        media_type: MediaType,
        episode_id: Option<String>,
    ) -> Result<CatalogReleasePage> {
        let plugin = self.find(plugin_id)?;
        let request = CatalogReleaseRequest {
            id: id.to_owned(),
            media_type,
            episode_id,
            identifiers: BTreeMap::new(),
            episode: None,
        };
        let request_json = request_json(&request)?;
        self.releases_for_plugin(&plugin, &request_json).await
    }

    /// Resolve releases for an item across the owning plugin (when it bundles
    /// releases) and any standalone release providers. Metadata flows through
    /// generic identifiers and normalized episode coordinates only; the host
    /// never interprets provider-specific schemes.
    pub async fn releases_for_item(
        &self,
        plugin_id: &str,
        id: &str,
        media_type: MediaType,
        episode_id: Option<String>,
    ) -> Result<CatalogReleasePage> {
        self.meta_and_releases_for_item(plugin_id, id, media_type, episode_id).await.1
    }

    /// Resolve both the owning metadata snapshot and the release page so the
    /// caller can merge local copies using the same metadata fetch.
    pub async fn meta_and_releases_for_item(
        &self,
        plugin_id: &str,
        id: &str,
        media_type: MediaType,
        episode_id: Option<String>,
    ) -> (Option<CatalogItem>, Result<CatalogReleasePage>) {
        let owner = match self.find(plugin_id) {
            Ok(owner) => owner,
            Err(error) => return (None, Err(error)),
        };
        let item = if owner.manifest.resources.contains(&PluginResource::Meta) {
            match self.meta(plugin_id, id, media_type).await {
                Ok(item) => item,
                Err(error) => {
                    tracing::warn!(
                        plugin = %plugin_id,
                        "metadata lookup before release resolution failed: {error:#}"
                    );
                    None
                }
            }
        } else {
            None
        };
        let identifiers = item.as_ref().map(|item| item.external_ids.clone()).unwrap_or_default();
        let episode = item.as_ref().and_then(|item| {
            let selected = episode_id.as_deref()?;
            item.episodes.iter().find(|episode| episode.id == selected).map(|episode| {
                CatalogEpisodeContext {
                    season: episode.season,
                    episode: episode.episode,
                    absolute_number: episode.absolute_number,
                }
            })
        });
        let request = CatalogReleaseRequest {
            id: id.to_owned(),
            media_type,
            episode_id,
            identifiers,
            episode,
        };
        let request_json = match request_json(&request) {
            Ok(value) => value,
            Err(error) => return (item, Err(error)),
        };
        let mut releases = Vec::new();
        let mut first_error = None;

        let owner_has_releases = owner.manifest.resources.contains(&PluginResource::Releases);
        if owner_has_releases {
            match self.releases_for_plugin(&owner, &request_json).await {
                Ok(page) => releases.extend(page.releases),
                Err(error) => {
                    tracing::warn!(plugin = %plugin_id, "plugin releases failed: {error:#}");
                    first_error.get_or_insert(error);
                }
            }
        }

        for plugin in self.release_providers(&[media_type]) {
            if plugin.manifest.id == plugin_id {
                continue;
            }
            match self.releases_for_plugin(&plugin, &request_json).await {
                Ok(page) => releases.extend(page.releases),
                Err(error) => {
                    tracing::warn!(
                        plugin = %plugin.manifest.id,
                        "release provider failed: {error:#}"
                    );
                    first_error.get_or_insert(error);
                }
            }
        }

        let result = if releases.is_empty()
            && let Some(error) = first_error
        {
            Err(error)
        } else {
            Ok(CatalogReleasePage { releases })
        };
        (item, result)
    }

    async fn releases_for_plugin(
        &self,
        plugin: &LoadedPlugin,
        request: &str,
    ) -> Result<CatalogReleasePage> {
        let plugin_id = plugin.manifest.id.clone();
        let cache_key = format!("{plugin_id}|{request}");
        {
            let cache = self.releases_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((cached_at, cached)) = cache.get(&cache_key)
                && cached_at.elapsed() < RELEASES_CACHE_TTL
            {
                return Ok(cached.clone());
            }
        }
        let host = self.host_context(plugin);
        let request = request.to_owned();
        let page: CatalogReleasePage = tokio::task::spawn_blocking(move || {
            let value = runtime::call(&host, PluginMethod::Releases, &request)?;
            runtime::parse_releases(&value)
        })
        .await
        .context("plugin task cancelled")??;
        let mut releases = Vec::with_capacity(page.releases.len());
        for mut release in page.releases {
            validate_release(&plugin.manifest, &release)?;
            release.plugin_id = plugin_id.clone();
            releases.push(release);
        }
        let result = CatalogReleasePage { releases };
        let mut cache = self.releases_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, (cached_at, _)| cached_at.elapsed() < RELEASES_CACHE_TTL);
        cache.insert(cache_key, (Instant::now(), result.clone()));
        Ok(result)
    }

    /// Resolve artwork through the first enabled plugin that returns a usable
    /// cover. Plugins own all external lookups; the host only validates and
    /// normalizes the result.
    pub async fn resolve_cover(&self, query: &CoverQuery) -> Option<Cover> {
        let title = query.title.trim();
        if title.is_empty() {
            return None;
        }
        let request = CoverQuery { title: title.to_owned(), kind: query.kind.clone() };
        let Ok(request_json) = request_json(&request) else {
            return None;
        };

        for plugin in self.plugins_for(PluginResource::Covers, &[]) {
            let plugin_id = plugin.manifest.id.clone();
            let host = self.host_context(&plugin);
            let request_json = request_json.clone();
            let result = tokio::task::spawn_blocking(move || {
                let value = runtime::call(&host, PluginMethod::Cover, &request_json)?;
                runtime::parse_cover(&value)
            })
            .await
            .context("plugin task cancelled")
            .and_then(std::convert::identity);

            match result {
                Ok(response) => {
                    if let Some(candidate) = response.cover {
                        let url = candidate.url.trim();
                        let valid_url = reqwest::Url::parse(url)
                            .is_ok_and(|url| matches!(url.scheme(), "http" | "https"));
                        if valid_url {
                            let candidate_title = candidate
                                .title
                                .map(|value| value.trim().to_owned())
                                .filter(|value| !value.is_empty());
                            let candidate_kind = candidate
                                .kind
                                .map(|value| value.trim().to_owned())
                                .filter(|value| !value.is_empty());
                            return Some(Cover {
                                query: query.title.clone(),
                                title: candidate_title.unwrap_or_else(|| query.title.clone()),
                                url: Some(url.to_owned()),
                                provider: plugin_id,
                                year: candidate.year,
                                kind: candidate_kind.unwrap_or_else(|| query.kind.clone()),
                            });
                        }
                        tracing::debug!(
                            plugin = %plugin_id,
                            "ignoring cover with a non-HTTP(S) URL"
                        );
                    }
                }
                Err(error) => {
                    tracing::warn!(plugin = %plugin_id, "plugin cover lookup failed: {error:#}");
                }
            }
        }
        None
    }

    fn worker_for(&self, plugin: &LoadedPlugin) -> Arc<SessionWorker> {
        let mut workers = self.workers.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(worker) = workers.get(&plugin.manifest.id) {
            return Arc::clone(worker);
        }
        let worker = Arc::new(SessionWorker::spawn(self.host_context(plugin)));
        workers.insert(plugin.manifest.id.clone(), Arc::clone(&worker));
        worker
    }

    fn playback_plugins(&self, permission: PluginPermission) -> Vec<LoadedPlugin> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|plugin| plugin.enabled)
            .filter(|plugin| plugin.manifest.resources.contains(&PluginResource::Playback))
            .filter(|plugin| plugin.manifest.permissions.contains(&permission))
            .cloned()
            .collect()
    }

    /// Dispatch a live playback snapshot to session plugins and collect any
    /// playback commands they return. Plugins without `playbackControl` may
    /// observe state but cannot control the player.
    pub async fn dispatch_playback_state(
        &self,
        snapshot: &PlaybackSnapshot,
    ) -> PlaybackEventResult {
        let plugins = self.playback_plugins(PluginPermission::PlaybackRead);
        if plugins.is_empty() {
            return PlaybackEventResult::default();
        }
        let Ok(request) = serde_json::to_string(snapshot) else {
            return PlaybackEventResult::default();
        };
        let mut commands = Vec::new();
        for plugin in plugins {
            let worker = self.worker_for(&plugin);
            let request = request.clone();
            let result =
                tokio::task::spawn_blocking(move || worker.call("onPlaybackState", request)).await;
            let value = match result {
                Ok(Ok(value)) => value,
                Ok(Err(error)) => {
                    tracing::warn!(plugin = %plugin.manifest.id, "playback hook failed: {error:#}");
                    continue;
                }
                Err(error) => {
                    tracing::warn!(
                        plugin = %plugin.manifest.id,
                        "playback hook task cancelled: {error:#}"
                    );
                    continue;
                }
            };
            let event: PlaybackEventResult = match serde_json::from_str(&value) {
                Ok(event) => event,
                Err(error) => {
                    tracing::warn!(
                        plugin = %plugin.manifest.id,
                        "playback hook returned an invalid response: {error:#}"
                    );
                    continue;
                }
            };
            if event.commands.is_empty() {
                continue;
            }
            if plugin.manifest.permissions.contains(&PluginPermission::PlaybackControl) {
                commands.extend(event.commands);
            } else {
                tracing::warn!(
                    plugin = %plugin.manifest.id,
                    "ignoring playback commands from a plugin without playbackControl"
                );
            }
        }
        PlaybackEventResult { commands }
    }

    /// Run every enabled playback policy hook. A deny stops the pipeline; an
    /// explicit position acts as a clamp/adjustment for an allowed seek.
    pub async fn check_seek(&self, request: &PlaybackSeekRequest) -> PlaybackPolicyDecision {
        let plugins = self.playback_plugins(PluginPermission::PlaybackPolicy);
        if plugins.is_empty() {
            return PlaybackPolicyDecision::default();
        }
        let Ok(request_json) = serde_json::to_string(&request.plugin_request()) else {
            return PlaybackPolicyDecision::default();
        };
        let mut decision = PlaybackPolicyDecision::default();
        for plugin in plugins {
            let worker = self.worker_for(&plugin);
            let request_json = request_json.clone();
            let result =
                tokio::task::spawn_blocking(move || worker.call("onSeekRequest", request_json))
                    .await;
            let value = match result {
                Ok(Ok(value)) => value,
                Ok(Err(error)) => {
                    tracing::warn!(plugin = %plugin.manifest.id, "seek policy failed: {error:#}");
                    continue;
                }
                Err(error) => {
                    tracing::warn!(
                        plugin = %plugin.manifest.id,
                        "seek policy task cancelled: {error:#}"
                    );
                    continue;
                }
            };
            let policy: PlaybackPolicyDecision = match serde_json::from_str(&value) {
                Ok(policy) => policy,
                Err(error) => {
                    tracing::warn!(
                        plugin = %plugin.manifest.id,
                        "seek policy returned an invalid response: {error:#}"
                    );
                    continue;
                }
            };
            if !policy.allow {
                return PlaybackPolicyDecision {
                    allow: false,
                    position: policy.position,
                    reason: policy.reason,
                };
            }
            if let Some(position) = policy.position {
                decision.position = Some(position);
            }
        }
        decision
    }

    #[must_use]
    pub fn ui_slots(&self) -> Vec<PluginUiSlot> {
        let slots = self.ui_slots.read().unwrap_or_else(|e| e.into_inner());
        slots
            .iter()
            .flat_map(|(plugin_id, plugin_slots)| {
                plugin_slots.iter().map(move |(slot, value)| PluginUiSlot {
                    plugin_id: plugin_id.clone(),
                    slot: slot.clone(),
                    value: value.clone(),
                })
            })
            .collect()
    }

    #[must_use]
    pub fn settings_for(&self, plugin_id: &str) -> Option<PluginSettingsView> {
        let plugin = self.find_any(plugin_id)?;
        Some(PluginSettingsView {
            settings: plugin.manifest.settings.clone(),
            values: plugin.settings.clone(),
        })
    }

    /// Validate and persist user-provided settings for one plugin.
    pub fn update_settings(
        &self,
        plugin_id: &str,
        values: BTreeMap<String, Value>,
    ) -> Result<Option<PluginSettingsView>> {
        let mut plugins = self.plugins.write().unwrap_or_else(|e| e.into_inner());
        let Some(plugin) = plugins.iter_mut().find(|plugin| plugin.manifest.id == plugin_id) else {
            return Ok(None);
        };

        for key in values.keys() {
            if !plugin.manifest.settings.iter().any(|setting| setting.key() == key) {
                anyhow::bail!("unknown setting `{key}`");
            }
        }
        for setting in &plugin.manifest.settings {
            if let Some(value) = values.get(setting.key()) {
                setting
                    .validate_value(value)
                    .map_err(|error| anyhow::anyhow!("setting `{}` {error}", setting.key()))?;
            } else if matches!(
                setting,
                twatch_core::domain::plugin::PluginSetting::Text {
                    required: true,
                    default: None,
                    ..
                }
            ) {
                anyhow::bail!("setting `{}` is required", setting.key());
            }
        }

        plugin.settings = effective_settings(&plugin.manifest, Some(&values));
        let schema = plugin.manifest.settings.clone();
        let effective = plugin.settings.clone();
        let summary = PluginSettingsView { settings: schema, values: effective.clone() };
        let mut disabled: Vec<String> = plugins
            .iter()
            .filter(|plugin| !plugin.enabled)
            .map(|plugin| plugin.manifest.id.clone())
            .collect();
        disabled.sort();
        let mut settings = read_state(&self.state_path()).settings;
        settings.insert(plugin_id.to_owned(), effective);
        drop(plugins);
        self.invalidate_workers();
        self.clear_plugin_ui(plugin_id);
        write_state(&self.state_path(), &disabled, &settings)?;
        Ok(Some(summary))
    }

    fn find(&self, plugin_id: &str) -> Result<LoadedPlugin> {
        self.find_any(plugin_id)
            .filter(|plugin| plugin.enabled)
            .with_context(|| format!("plugin `{plugin_id}` is not installed or is disabled"))
    }

    fn find_any(&self, plugin_id: &str) -> Option<LoadedPlugin> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|plugin| plugin.manifest.id == plugin_id)
            .cloned()
    }

    fn plugins_for(&self, resource: PluginResource, types: &[MediaType]) -> Vec<LoadedPlugin> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|plugin| plugin.enabled)
            .filter(|plugin| plugin.manifest.resources.contains(&resource))
            .filter(|plugin| {
                types.is_empty()
                    || types.iter().any(|media_type| plugin.manifest.types.contains(media_type))
            })
            .cloned()
            .collect()
    }

    fn release_providers(&self, types: &[MediaType]) -> Vec<LoadedPlugin> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|plugin| plugin.enabled)
            .filter(|plugin| {
                plugin.manifest.resources.contains(&PluginResource::Releases)
                    && !plugin.manifest.resources.iter().any(|resource| {
                        matches!(
                            resource,
                            PluginResource::Search | PluginResource::Catalog | PluginResource::Meta
                        )
                    })
            })
            .filter(|plugin| {
                types.is_empty()
                    || types.iter().any(|media_type| plugin.manifest.types.contains(media_type))
            })
            .cloned()
            .collect()
    }
}

fn validate_release(manifest: &PluginManifest, release: &CatalogRelease) -> Result<()> {
    if let Some(filename) = &release.filename
        && (filename.trim().is_empty()
            || filename.len() > 1024
            || filename.contains(['\0', '\n', '\r']))
    {
        anyhow::bail!("release `{}` has an invalid filename hint", release.id);
    }
    if !manifest.release_sources.is_empty() && !manifest.release_sources.contains(&release.source) {
        anyhow::bail!(
            "plugin returned a {} release but did not declare that release source",
            release.source.as_str()
        );
    }

    let has_http_url = release
        .url
        .as_deref()
        .is_some_and(|url| url.starts_with("http://") || url.starts_with("https://"));
    match release.source {
        ReleaseSource::Torrent => {
            let has_magnet =
                release.magnet.as_deref().is_some_and(|url| url.starts_with("magnet:?"));
            if !has_magnet && !has_http_url {
                anyhow::bail!(
                    "torrent release `{}` has no magnet link or HTTP torrent URL",
                    release.id
                );
            }
        }
        ReleaseSource::Http => {
            if !has_http_url {
                anyhow::bail!("HTTP release `{}` has no HTTP URL", release.id);
            }
        }
        ReleaseSource::Local => {}
    }
    Ok(())
}

struct PluginSearchOutcome {
    plugin_id: String,
    result: Result<CatalogItemPage>,
    duration_ms: u32,
    timed_out: bool,
}

fn aggregate_pages(
    results: Vec<PluginSearchOutcome>,
    types: &[MediaType],
) -> CatalogSearchResponse {
    let mut response = CatalogSearchResponse::default();
    let mut seen = BTreeSet::new();
    for outcome in results {
        let PluginSearchOutcome { plugin_id, result, duration_ms, timed_out } = outcome;
        match result {
            Ok(page) => {
                let next_page = page.next_page;
                let mut item_count = 0;
                for mut item in page.items {
                    if !types.is_empty() && !types.contains(&item.media_type) {
                        continue;
                    }
                    let key = dedup_key(&item);
                    if seen.insert(key) {
                        item.plugin_id = plugin_id.clone();
                        response.items.push(item);
                        item_count += 1;
                    }
                }
                if let Some(next) = next_page {
                    response.next_page =
                        Some(response.next_page.map_or(next, |current| current.min(next)));
                }
                response.plugin_statuses.push(CatalogPluginStatus {
                    plugin_id,
                    ok: true,
                    duration_ms,
                    item_count,
                    timed_out: false,
                    message: None,
                });
            }
            Err(error) => {
                tracing::warn!(plugin = %plugin_id, "plugin search failed: {error:#}");
                response.failures.push(CatalogFailure {
                    plugin_id: plugin_id.clone(),
                    message: error.to_string(),
                });
                response.plugin_statuses.push(CatalogPluginStatus {
                    plugin_id,
                    ok: false,
                    duration_ms,
                    item_count: 0,
                    timed_out,
                    message: Some(error.to_string()),
                });
            }
        }
    }
    response
}

fn dedup_key(item: &CatalogItem) -> String {
    if let Some((namespace, value)) = item.external_ids.iter().next() {
        return format!("{}:{namespace}:{value}", item.media_type.as_str());
    }
    format!(
        "{}:{}:{}",
        item.media_type.as_str(),
        item.title.trim().to_ascii_lowercase(),
        item.year.unwrap_or_default()
    )
}

fn load_one(dir: &Path) -> Result<LoadedPlugin> {
    let manifest_path = dir.join("manifest.json");
    let metadata = fs::metadata(&manifest_path)
        .with_context(|| format!("missing {}", manifest_path.display()))?;
    if metadata.len() > MAX_MANIFEST_BYTES {
        anyhow::bail!("manifest is too large");
    }
    let contents = fs::read_to_string(&manifest_path)
        .with_context(|| format!("could not read {}", manifest_path.display()))?;
    let manifest: PluginManifest =
        serde_json::from_str(&contents).context("manifest is not valid JSON")?;
    manifest.validate().context("manifest validation failed")?;
    Ok(LoadedPlugin { dir: dir.to_path_buf(), manifest, enabled: true, settings: BTreeMap::new() })
}

fn summary_for(plugin: &LoadedPlugin) -> PluginSummary {
    let mut summary = PluginSummary::from_manifest(&plugin.manifest);
    summary.enabled = plugin.enabled;
    summary
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PluginState {
    #[serde(default)]
    disabled: Vec<String>,
    #[serde(default)]
    settings: BTreeMap<String, BTreeMap<String, Value>>,
}

fn read_state(path: &Path) -> PluginState {
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str::<PluginState>(&contents).ok())
        .unwrap_or_default()
}

fn write_state(
    path: &Path,
    disabled: &[String],
    settings: &BTreeMap<String, BTreeMap<String, Value>>,
) -> Result<()> {
    let state = PluginState { disabled: disabled.to_vec(), settings: settings.clone() };
    let json = serde_json::to_string_pretty(&state).context("failed to serialize plugin state")?;
    let temp = path.with_extension("tmp");
    fs::write(&temp, json).context("failed to write plugin state")?;
    fs::rename(&temp, path).context("failed to replace plugin state")?;
    Ok(())
}

fn effective_settings(
    manifest: &PluginManifest,
    stored: Option<&BTreeMap<String, Value>>,
) -> BTreeMap<String, Value> {
    let mut values = BTreeMap::new();
    for setting in &manifest.settings {
        if let Some(default) = setting.default_value() {
            values.insert(setting.key().to_owned(), default);
        }
    }
    if let Some(stored) = stored {
        values.extend(stored.clone());
    }
    values
}

/// Plugin IDs are namespaced with the host.  This helper keeps the distinction
/// explicit for the API layer.
#[must_use]
pub fn namespaced_id(plugin_id: &str, item_id: &str) -> String {
    format!("{plugin_id}:{item_id}")
}

#[must_use]
pub fn split_id(value: &str) -> Option<(&str, &str)> {
    value.split_once(':')
}

/// Parse a comma-separated media type filter.  Unknown values are rejected.
pub fn parse_types(value: Option<&str>) -> Result<Vec<MediaType>> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let mut types = Vec::new();
    for part in value.split(',').map(str::trim).filter(|part| !part.is_empty()) {
        let media_type = match part {
            "movie" => MediaType::Movie,
            "series" => MediaType::Series,
            "anime" => MediaType::Anime,
            "book" => MediaType::Book,
            "music" => MediaType::Music,
            "game" => MediaType::Game,
            other => anyhow::bail!("unknown media type `{other}`"),
        };
        if !types.contains(&media_type) {
            types.push(media_type);
        }
    }
    Ok(types)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_by_external_id() {
        let mut left = CatalogItem {
            id: "1".into(),
            plugin_id: "a".into(),
            media_type: MediaType::Movie,
            title: "One".into(),
            original_title: None,
            year: Some(2020),
            description: None,
            genres: Vec::new(),
            external_ids: [("isbn".into(), "123".into())].into(),
            artwork: Default::default(),
            episodes: Vec::new(),
            tracks: Vec::new(),
            authors: Vec::new(),
            artists: Vec::new(),
            album: None,
            isbn: None,
            metadata: Default::default(),
        };
        let right = CatalogItem {
            id: "2".into(),
            plugin_id: "b".into(),
            title: "Two".into(),
            ..left.clone()
        };
        left.title = "Other".into();
        assert_eq!(dedup_key(&left), dedup_key(&right));
    }

    #[test]
    fn parses_types() {
        assert_eq!(
            parse_types(Some("movie, anime")).unwrap(),
            vec![MediaType::Movie, MediaType::Anime]
        );
        assert!(parse_types(Some("movie,nope")).is_err());
    }

    #[test]
    fn filters_search_results_by_requested_type() {
        fn item(id: &str, media_type: MediaType) -> CatalogItem {
            CatalogItem {
                id: id.into(),
                plugin_id: String::new(),
                media_type,
                title: id.into(),
                original_title: None,
                year: None,
                description: None,
                genres: Vec::new(),
                external_ids: BTreeMap::new(),
                artwork: Default::default(),
                episodes: Vec::new(),
                tracks: Vec::new(),
                authors: Vec::new(),
                artists: Vec::new(),
                album: None,
                isbn: None,
                metadata: BTreeMap::new(),
            }
        }

        let results = vec![
            PluginSearchOutcome {
                plugin_id: "plugin".to_string(),
                result: Ok(CatalogItemPage {
                    items: vec![item("anime", MediaType::Anime), item("book", MediaType::Book)],
                    next_page: Some(3),
                }),
                duration_ms: 5,
                timed_out: false,
            },
            PluginSearchOutcome {
                plugin_id: "slow".to_string(),
                result: Err(anyhow::anyhow!("timed out")),
                duration_ms: 8000,
                timed_out: true,
            },
        ];
        let response = aggregate_pages(results, &[MediaType::Book]);
        assert_eq!(response.items.len(), 1);
        assert_eq!(response.items[0].media_type, MediaType::Book);
        assert_eq!(response.items[0].plugin_id, "plugin");
        assert_eq!(response.next_page, Some(3));
        assert_eq!(response.plugin_statuses.len(), 2);
        let slow = response
            .plugin_statuses
            .iter()
            .find(|status| status.plugin_id == "slow")
            .expect("slow plugin status");
        assert!(!slow.ok);
        assert!(slow.timed_out);
    }
}
