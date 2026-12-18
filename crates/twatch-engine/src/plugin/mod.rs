//! Local plugin discovery and aggregate catalog calls.

mod repository;
mod runtime;

pub use repository::RepositoryClient;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use anyhow::{Context, Result};
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use twatch_core::domain::catalog::{
    CATALOG_PAGE_LIMIT, CatalogFailure, CatalogItem, CatalogItemPage, CatalogItemRequest,
    CatalogItemResponse, CatalogRelease, CatalogReleasePage, CatalogReleaseRequest, CatalogRow,
    CatalogRowRequest, CatalogSearchRequest, CatalogSearchResponse, Cover, CoverQuery, MediaType,
    ReleaseSource,
};
use twatch_core::domain::plugin::{
    PluginManifest, PluginResource, PluginSettingsView, PluginSummary,
};

use runtime::{PluginMethod, request_json};

const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const PLUGIN_CONCURRENCY: usize = 4;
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
    plugins: RwLock<Vec<LoadedPlugin>>,
}

impl PluginRegistry {
    /// Load plugins from `<root>/<plugin-id>/manifest.json`.
    #[must_use]
    pub fn load(root: PathBuf) -> Self {
        let registry = Self { root, plugins: RwLock::new(Vec::new()) };
        registry.reload();
        registry
    }

    /// Re-scan the plugin directory.  Invalid manifests are skipped and
    /// logged; they must never break discovery of valid plugins.
    pub fn reload(&self) {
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
            if !file_type.is_dir() {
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
        let results: Vec<(String, Result<CatalogItemPage>)> =
            stream::iter(plugins.into_iter().map(|plugin| {
                let request_json = request_json.clone();
                async move {
                    let plugin_id = plugin.manifest.id.clone();
                    let dir = plugin.dir.clone();
                    let manifest = plugin.manifest.clone();
                    let settings = plugin.settings.clone();
                    let result = tokio::task::spawn_blocking(move || {
                        let value = runtime::call(
                            &dir,
                            &manifest,
                            PluginMethod::Search,
                            &request_json,
                            &settings,
                        )?;
                        runtime::parse_page(&value)
                    })
                    .await
                    .context("plugin task cancelled")
                    .and_then(std::convert::identity);
                    (plugin_id, result)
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
        let dir = plugin.dir.clone();
        let manifest = plugin.manifest.clone();
        let settings = plugin.settings.clone();
        let mut page = tokio::task::spawn_blocking(move || {
            let value =
                runtime::call(&dir, &manifest, PluginMethod::Catalog, &request_json, &settings)?;
            runtime::parse_page(&value)
        })
        .await
        .context("plugin task cancelled")??;
        for item in &mut page.items {
            item.plugin_id = plugin_id.clone();
        }
        Ok(page)
    }

    /// Fetch full metadata for one item.
    pub async fn meta(
        &self,
        plugin_id: &str,
        id: &str,
        media_type: MediaType,
    ) -> Result<Option<CatalogItem>> {
        let plugin = self.find(plugin_id)?;
        let request = CatalogItemRequest { id: id.to_owned(), media_type };
        let request_json = request_json(&request)?;
        let dir = plugin.dir.clone();
        let manifest = plugin.manifest.clone();
        let settings = plugin.settings.clone();
        let response: CatalogItemResponse = tokio::task::spawn_blocking(move || {
            let value =
                runtime::call(&dir, &manifest, PluginMethod::Meta, &request_json, &settings)?;
            runtime::parse_item(&value)
        })
        .await
        .context("plugin task cancelled")??;
        Ok(response.item.map(|mut item| {
            item.plugin_id = plugin_id.to_owned();
            item
        }))
    }

    /// Fetch releases for an item or a specific episode.
    pub async fn releases(
        &self,
        plugin_id: &str,
        id: &str,
        media_type: MediaType,
        episode_id: Option<String>,
    ) -> Result<CatalogReleasePage> {
        let plugin = self.find(plugin_id)?;
        let request = CatalogReleaseRequest { id: id.to_owned(), media_type, episode_id };
        let request_json = request_json(&request)?;
        let dir = plugin.dir.clone();
        let manifest = plugin.manifest.clone();
        let call_manifest = manifest.clone();
        let settings = plugin.settings.clone();
        let page: CatalogReleasePage = tokio::task::spawn_blocking(move || {
            let value = runtime::call(
                &dir,
                &call_manifest,
                PluginMethod::Releases,
                &request_json,
                &settings,
            )?;
            runtime::parse_releases(&value)
        })
        .await
        .context("plugin task cancelled")??;
        let mut releases = Vec::with_capacity(page.releases.len());
        for mut release in page.releases {
            validate_release(&manifest, &release)?;
            release.plugin_id = plugin_id.to_owned();
            releases.push(release);
        }
        Ok(CatalogReleasePage { releases })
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
            let dir = plugin.dir.clone();
            let manifest = plugin.manifest.clone();
            let settings = plugin.settings.clone();
            let request_json = request_json.clone();
            let result = tokio::task::spawn_blocking(move || {
                let value =
                    runtime::call(&dir, &manifest, PluginMethod::Cover, &request_json, &settings)?;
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

fn aggregate_pages(
    results: Vec<(String, Result<CatalogItemPage>)>,
    types: &[MediaType],
) -> CatalogSearchResponse {
    let mut response = CatalogSearchResponse::default();
    let mut seen = BTreeSet::new();
    for (plugin_id, result) in results {
        match result {
            Ok(page) => {
                for mut item in page.items {
                    if !types.is_empty() && !types.contains(&item.media_type) {
                        continue;
                    }
                    let key = dedup_key(&item);
                    if seen.insert(key) {
                        item.plugin_id = plugin_id.clone();
                        response.items.push(item);
                    }
                }
            }
            Err(error) => {
                tracing::warn!(plugin = %plugin_id, "plugin search failed: {error:#}");
                response.failures.push(CatalogFailure { plugin_id, message: error.to_string() });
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

        let results = vec![(
            "plugin".to_string(),
            Ok(CatalogItemPage {
                items: vec![item("anime", MediaType::Anime), item("book", MediaType::Book)],
                next_page: None,
            }),
        )];
        let response = aggregate_pages(results, &[MediaType::Book]);
        assert_eq!(response.items.len(), 1);
        assert_eq!(response.items[0].media_type, MediaType::Book);
        assert_eq!(response.items[0].plugin_id, "plugin");
    }
}
