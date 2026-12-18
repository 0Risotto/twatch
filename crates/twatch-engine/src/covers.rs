//! Provider-neutral cover-art resolution with a local cache.
//!
//! Artwork lookups are delegated to enabled plugins that declare the `covers`
//! resource. The host validates and caches results; plugins own every external
//! lookup. Results are cached in `$XDG_CONFIG_HOME/twatch/covers.json` for 30
//! days. Cover lookup is decorative: misses and plugin failures degrade to
//! `url: None` and the UI falls back to a file-type icon.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};

use twatch_core::domain::catalog::{Cover, CoverQuery};

use crate::plugin::PluginRegistry;

const CACHE_TTL_SECS: u64 = 60 * 60 * 24 * 30;
const NEGATIVE_TTL_SECS: u64 = 60 * 60;
const CACHE_VERSION: &str = "v4";
const MAX_QUERY_LEN: usize = 300;
const CONCURRENCY: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedCover {
    cover: Cover,
    fetched_at: u64,
}

pub struct CoverService {
    plugins: Arc<PluginRegistry>,
    cache: RwLock<HashMap<String, CachedCover>>,
    cache_path: Option<PathBuf>,
}

impl CoverService {
    #[must_use]
    pub fn new(cache_path: PathBuf, plugins: Arc<PluginRegistry>) -> Self {
        let cache = load_cache(&cache_path);
        Self { plugins, cache: RwLock::new(cache), cache_path: Some(cache_path) }
    }

    /// No persistence, for tests.
    #[must_use]
    pub fn ephemeral(plugins: Arc<PluginRegistry>) -> Self {
        Self { plugins, cache: RwLock::new(HashMap::new()), cache_path: None }
    }

    /// Resolve one title. Never returns an error: missing covers are `url: None`.
    pub async fn resolve(&self, query: CoverQuery) -> Cover {
        let title = query.title.trim();
        if title.is_empty() || title.len() > MAX_QUERY_LEN {
            return none_cover(&query);
        }

        let cache_key = cache_key(&query);
        if let Some(cached) = self.cached(&cache_key) {
            return cached;
        }

        let mut cover =
            self.plugins.resolve_cover(&query).await.unwrap_or_else(|| none_cover(&query));
        cover.query = query.title.clone();
        if cover.kind.trim().is_empty() {
            cover.kind = query.kind.clone();
        }
        self.store(cache_key, cover.clone());
        cover
    }

    /// Resolve a batch while keeping plugin traffic bounded.
    pub async fn resolve_many(&self, queries: &[CoverQuery]) -> Vec<Cover> {
        let covers: Vec<Cover> = stream::iter(queries.iter().cloned())
            .map(|query| async move { self.resolve(query).await })
            .buffer_unordered(CONCURRENCY)
            .collect()
            .await;
        self.persist();
        covers
    }

    fn cached(&self, key: &str) -> Option<Cover> {
        let now = now_secs();
        let cache = self.cache.read().unwrap_or_else(|e| e.into_inner());
        let entry = cache.get(key)?;
        let ttl = if entry.cover.url.is_some() { CACHE_TTL_SECS } else { NEGATIVE_TTL_SECS };
        if now.saturating_sub(entry.fetched_at) > ttl {
            return None;
        }
        Some(entry.cover.clone())
    }

    fn store(&self, key: String, cover: Cover) {
        let mut cache = self.cache.write().unwrap_or_else(|e| e.into_inner());
        cache.insert(key, CachedCover { cover, fetched_at: now_secs() });
    }

    fn persist(&self) {
        let Some(path) = &self.cache_path else {
            return;
        };
        let cache = self.cache.read().unwrap_or_else(|e| e.into_inner());
        let Ok(json) = serde_json::to_string_pretty(&*cache) else {
            return;
        };
        drop(cache);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = path.with_extension("tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

fn cache_key(query: &CoverQuery) -> String {
    format!("{CACHE_VERSION}|{}|{}", normalize(&query.kind), normalize(&query.title))
}

fn load_cache(path: &PathBuf) -> HashMap<String, CachedCover> {
    let prefix = format!("{CACHE_VERSION}|");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str::<HashMap<String, CachedCover>>(&contents).ok())
        .map(|cache| cache.into_iter().filter(|(key, _)| key.starts_with(&prefix)).collect())
        .unwrap_or_default()
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn normalize(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .map(|character| if character.is_alphanumeric() { character } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn none_cover(query: &CoverQuery) -> Cover {
    Cover {
        query: query.title.clone(),
        title: query.title.clone(),
        url: None,
        provider: "none".into(),
        year: None,
        kind: query.kind.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::{CACHE_VERSION, cache_key, normalize};
    use twatch_core::domain::catalog::CoverQuery;

    #[test]
    fn normalizes_cache_keys() {
        assert_eq!(normalize("  The  Matrix "), "the matrix");
        let query = CoverQuery { title: "The Matrix".into(), kind: "movie".into() };
        assert_eq!(cache_key(&query), format!("{CACHE_VERSION}|movie|the matrix"));
    }
}
