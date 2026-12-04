//! Local plugin discovery and aggregate catalog calls.

mod repository;
mod runtime;

pub use repository::RepositoryClient;

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use anyhow::{Context, Result};
use futures_util::stream::{self, StreamExt};
use twatch_core::domain::catalog::{
    CATALOG_PAGE_LIMIT, CatalogFailure, CatalogItem, CatalogItemPage, CatalogItemRequest,
    CatalogItemResponse, CatalogReleasePage, CatalogReleaseRequest, CatalogRow, CatalogRowRequest,
    CatalogSearchRequest, CatalogSearchResponse, MediaType,
};
use twatch_core::domain::plugin::{PluginManifest, PluginResource, PluginSummary};

use runtime::{PluginMethod, request_json};

const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const PLUGIN_CONCURRENCY: usize = 4;

/// A loaded plugin.  Runtime execution is stateless: every call gets a fresh
/// JavaScript context, so this only stores on-disk metadata.
#[derive(Debug, Clone)]
struct LoadedPlugin {
    dir: PathBuf,
    manifest: PluginManifest,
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
                Ok(plugin) => {
                    tracing::info!(plugin = %plugin.manifest.id, "loaded plugin");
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

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    #[must_use]
    pub fn summaries(&self) -> Vec<PluginSummary> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|plugin| PluginSummary::from_manifest(&plugin.manifest))
            .collect()
    }

    #[must_use]
    pub fn rows(&self) -> Vec<CatalogRow> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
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
        let request = CatalogSearchRequest { query, types, page, limit: CATALOG_PAGE_LIMIT };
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
                    let result = tokio::task::spawn_blocking(move || {
                        let value =
                            runtime::call(&dir, &manifest, PluginMethod::Search, &request_json)?;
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

        aggregate_pages(results)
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
        let mut page = tokio::task::spawn_blocking(move || {
            let value = runtime::call(&dir, &manifest, PluginMethod::Catalog, &request_json)?;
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
        let response: CatalogItemResponse = tokio::task::spawn_blocking(move || {
            let value = runtime::call(&dir, &manifest, PluginMethod::Meta, &request_json)?;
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
        let page: CatalogReleasePage = tokio::task::spawn_blocking(move || {
            let value = runtime::call(&dir, &manifest, PluginMethod::Releases, &request_json)?;
            runtime::parse_releases(&value)
        })
        .await
        .context("plugin task cancelled")??;
        Ok(CatalogReleasePage {
            releases: page
                .releases
                .into_iter()
                .map(|mut release| {
                    release.plugin_id = plugin_id.to_owned();
                    release
                })
                .collect(),
        })
    }

    fn find(&self, plugin_id: &str) -> Result<LoadedPlugin> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|plugin| plugin.manifest.id == plugin_id)
            .cloned()
            .with_context(|| format!("plugin `{plugin_id}` is not installed"))
    }

    fn plugins_for(&self, resource: PluginResource, types: &[MediaType]) -> Vec<LoadedPlugin> {
        self.plugins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|plugin| plugin.manifest.resources.contains(&resource))
            .filter(|plugin| {
                types.is_empty()
                    || types.iter().any(|media_type| plugin.manifest.types.contains(media_type))
            })
            .cloned()
            .collect()
    }
}

fn aggregate_pages(results: Vec<(String, Result<CatalogItemPage>)>) -> CatalogSearchResponse {
    let mut response = CatalogSearchResponse::default();
    let mut seen = BTreeSet::new();
    for (plugin_id, result) in results {
        match result {
            Ok(page) => {
                for mut item in page.items {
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
    Ok(LoadedPlugin { dir: dir.to_path_buf(), manifest })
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
}
