//! Persisted catalog origins and local playback progress.

use std::collections::BTreeMap;
use std::path::Path;

use crate::domain::catalog::CatalogOrigin;
use crate::domain::history::PlaybackProgress;

use super::*;

const LOCAL_PROGRESS_FILE: &str = "local-progress.json";
const CATALOG_ORIGINS_FILE: &str = "catalog-origins.json";

pub(super) fn load_local_progress(config_dir: &Path) -> BTreeMap<String, PlaybackProgress> {
    load_json(&config_dir.join(LOCAL_PROGRESS_FILE))
}

pub(super) fn load_catalog_origins(config_dir: &Path) -> BTreeMap<String, CatalogOrigin> {
    load_json(&config_dir.join(CATALOG_ORIGINS_FILE))
}

fn load_json<T>(path: &Path) -> BTreeMap<String, T>
where
    T: serde::de::DeserializeOwned,
{
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str(&contents).ok())
        .unwrap_or_default()
}

fn filename_key(filename: &str) -> String {
    filename.rsplit(['/', '\\']).next().unwrap_or(filename).trim().to_ascii_lowercase()
}

fn basename(filename: &str) -> String {
    filename.rsplit(['/', '\\']).next().unwrap_or(filename).trim().to_owned()
}

pub(super) fn library_catalog_link(origin: &CatalogOrigin) -> LibraryCatalogLink {
    let episode = origin.episode_id.as_deref().and_then(|episode_id| {
        origin.item.episodes.iter().find(|episode| episode.id == episode_id)
    });
    LibraryCatalogLink {
        plugin_id: origin.item.plugin_id.clone(),
        item_id: origin.item.id.clone(),
        media_type: origin.item.media_type,
        title: origin.item.title.clone(),
        year: origin.item.year,
        episode_id: origin.episode_id.clone(),
        season: episode.and_then(|episode| episode.season),
        episode: episode.and_then(|episode| episode.episode),
        episode_title: episode.map(|episode| episode.title.clone()),
        episode_description: episode.and_then(|episode| episode.description.clone()),
        episode_thumbnail: episode.and_then(|episode| episode.thumbnail.clone()),
    }
}

impl Gateway {
    #[must_use]
    pub fn catalog_origin_for_file(&self, filename: &str) -> Option<CatalogOrigin> {
        self.catalog_origins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&filename_key(filename))
            .cloned()
    }

    #[must_use]
    pub fn catalog_origins(&self) -> Vec<CatalogOrigin> {
        self.catalog_origins.read().unwrap_or_else(|e| e.into_inner()).values().cloned().collect()
    }

    pub fn record_catalog_origin(&self, mut origin: CatalogOrigin) -> GatewayResult<()> {
        origin.filename = basename(&origin.filename);
        let key = filename_key(&origin.filename);
        if key.is_empty() || origin.item.plugin_id.trim().is_empty() {
            return Err(GatewayError::InvalidFileName);
        }
        let config_dir = self.config().config_dir;
        {
            let mut origins = self.catalog_origins.write().unwrap_or_else(|e| e.into_inner());
            origins.insert(key, origin);
            write_private_json(&config_dir.join(CATALOG_ORIGINS_FILE), &*origins)?;
        }
        Ok(())
    }

    #[must_use]
    pub fn local_progress(&self) -> BTreeMap<String, PlaybackProgress> {
        self.local_progress.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(super) fn save_local_progress(
        &self,
        library_id: &str,
        _file_name: &str,
        position: f64,
        duration: f64,
    ) {
        if !position.is_finite() || !duration.is_finite() || position < 0.0 || duration <= 0.0 {
            return;
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let progress =
            PlaybackProgress { position: position.min(duration), duration, updated_at: now };
        let config_dir = self.config().config_dir;
        let mut local = self.local_progress.write().unwrap_or_else(|e| e.into_inner());
        local.insert(library_id.to_owned(), progress);
        log_save(write_private_json(&config_dir.join(LOCAL_PROGRESS_FILE), &*local));
    }

    pub(super) fn clear_local_progress(&self, library_id: &str) {
        let config_dir = self.config().config_dir;
        let mut local = self.local_progress.write().unwrap_or_else(|e| e.into_inner());
        let removed = local.remove(library_id).is_some();
        if removed {
            log_save(write_private_json(&config_dir.join(LOCAL_PROGRESS_FILE), &*local));
        }
        drop(local);
        self.progress_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&format!("library:{library_id}"));
    }

    pub(super) fn clear_all_local_progress(&self) {
        let config_dir = self.config().config_dir;
        let mut local = self.local_progress.write().unwrap_or_else(|e| e.into_inner());
        if local.is_empty() {
            return;
        }
        local.clear();
        log_save(write_private_json(&config_dir.join(LOCAL_PROGRESS_FILE), &*local));
    }
}

fn log_save(result: Result<()>) {
    if let Err(error) = result {
        tracing::warn!("failed to save local playback state: {error:#}");
    }
}
