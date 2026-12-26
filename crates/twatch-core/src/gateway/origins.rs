//! Persisted catalog origins and local playback progress.

use std::collections::BTreeMap;

use crate::domain::catalog::CatalogOrigin;
use crate::domain::history::PlaybackProgress;

use super::*;

pub(super) fn load_local_progress(store: &dyn GatewayStore) -> BTreeMap<String, PlaybackProgress> {
    load_json(store, GatewayStateFile::LocalProgress)
}

pub(super) fn load_catalog_origins(store: &dyn GatewayStore) -> BTreeMap<String, CatalogOrigin> {
    load_json(store, GatewayStateFile::CatalogOrigins)
}

fn load_json<T>(store: &dyn GatewayStore, file: GatewayStateFile) -> BTreeMap<String, T>
where
    T: serde::de::DeserializeOwned,
{
    store
        .read_state(file)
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
        {
            let mut origins = self.catalog_origins.write().unwrap_or_else(|e| e.into_inner());
            origins.insert(key, origin);
            self.write_state_json(GatewayStateFile::CatalogOrigins, &*origins)?;
        }
        Ok(())
    }

    pub(super) fn forget_catalog_origin_keys(&self, keys: &[String]) {
        if keys.is_empty() {
            return;
        }
        let mut origins = self.catalog_origins.write().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for key in keys {
            changed |= origins.remove(key).is_some();
        }
        if changed {
            log_save(self.write_state_json(GatewayStateFile::CatalogOrigins, &*origins));
        }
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
        let mut local = self.local_progress.write().unwrap_or_else(|e| e.into_inner());
        local.insert(library_id.to_owned(), progress);
        log_save(self.write_state_json(GatewayStateFile::LocalProgress, &*local));
    }

    pub(super) fn clear_local_progress(&self, library_id: &str) {
        let mut local = self.local_progress.write().unwrap_or_else(|e| e.into_inner());
        let removed = local.remove(library_id).is_some();
        if removed {
            log_save(self.write_state_json(GatewayStateFile::LocalProgress, &*local));
        }
        drop(local);
        self.progress_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&format!("library:{library_id}"));
    }

    pub(super) fn clear_all_local_progress(&self) {
        let mut local = self.local_progress.write().unwrap_or_else(|e| e.into_inner());
        if local.is_empty() {
            return;
        }
        local.clear();
        log_save(self.write_state_json(GatewayStateFile::LocalProgress, &*local));
    }
}

fn log_save(result: Result<()>) {
    if let Err(error) = result {
        tracing::warn!("failed to save local playback state: {error:#}");
    }
}
