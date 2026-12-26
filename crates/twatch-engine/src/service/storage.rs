//! Default [`HistoryPort`](twatch_core::domain::history::ports::HistoryPort) implementation.
//!
//! Persists a torrent history list to a JSON file inside the config
//! directory.  Every mutation is written to disk immediately.

use crate::persistence::{AtomicJsonContext, write_json_atomic};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use shaku::{Component, Module, ModuleBuildContext};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use twatch_core::config::paths;
use twatch_core::domain::history::HistoryEntry;
use twatch_core::domain::history::ports::HistoryPort;
use twatch_core::domain::torrent::same_torrent;

/// Maximum number of history entries before older ones are evicted.
const MAX_HISTORY: usize = 1000;

/// Serialisable container for the full history list.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    history: Vec<HistoryEntry>,
}

/// Encapsulates the on-disk path and in-memory store.
pub struct StorageState {
    path: PathBuf,
    data: Store,
}

impl StorageState {
    /// Read existing history from `config_dir/history_filename`, or
    /// seed an empty store if the file does not exist yet.
    pub fn new(config_dir: PathBuf, history_filename: &str) -> Result<Self> {
        fs::create_dir_all(&config_dir).context("Failed to create config directory")?;

        let path = paths::history_file(&config_dir, history_filename);

        let data = if path.exists() {
            let contents = fs::read_to_string(&path).context("Failed to read history file")?;
            serde_json::from_str(&contents).unwrap_or_else(|e| {
                tracing::warn!("History file corrupted, starting fresh: {e}");
                Store::default()
            })
        } else {
            Store::default()
        };

        Ok(Self { path, data })
    }

    fn save(&mut self) -> Result<()> {
        // Evict oldest entries once we exceed the cap, keeping memory
        // and disk consistent.
        if self.data.history.len() > MAX_HISTORY {
            let excess = self.data.history.len() - MAX_HISTORY;
            self.data.history.drain(0..excess);
        }

        // Write atomically with 0o600 permissions so other users cannot read
        // history.
        write_json_atomic(
            &self.path,
            &self.data,
            &AtomicJsonContext {
                serialize: "Failed to serialize",
                create_dir: None,
                open_temp: "Failed to open temp history file",
                write: "Failed to write history",
                flush: "Failed to flush history",
                rename: "Failed to rename history file",
            },
        )
    }
}

/// Production [`HistoryPort`] backed by a JSON file.
pub struct RealStorage {
    pub state: Mutex<StorageState>,
}

/// Shaku parameters for [`RealStorage`].
///
/// `state` must be set via [`AppModule::builder`].
#[derive(Default)]
pub struct RealStorageParameters {
    pub state: Option<Mutex<StorageState>>,
}

impl<M: Module> Component<M> for RealStorage {
    type Interface = dyn HistoryPort;
    type Parameters = RealStorageParameters;

    #[allow(clippy::expect_used)]
    fn build(
        _context: &mut ModuleBuildContext<M>,
        params: Self::Parameters,
    ) -> Box<Self::Interface> {
        Box::new(Self { state: params.state.expect("RealStorage: state parameter required") })
    }
}

impl HistoryPort for RealStorage {
    fn history(&self) -> Vec<HistoryEntry> {
        super::lock_state(&self.state).data.history.clone()
    }

    fn add_entry(&self, url: &str, torrent_name: &str) {
        let mut state = super::lock_state(&self.state);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();

        let old = state.data.history.iter().find(|e| same_torrent(&e.url, url));

        let custom_name = old.and_then(|e| e.custom_name.clone());
        let watched = old.map(|e| e.watched).unwrap_or(false);
        let watched_files = old.map(|e| e.watched_files.clone()).unwrap_or_default();
        let downloaded = old.map(|e| e.downloaded).unwrap_or(false);
        let downloaded_files = old.map(|e| e.downloaded_files.clone()).unwrap_or_default();
        let progress = old.map(|e| e.progress.clone()).unwrap_or_default();

        state.data.history.retain(|e| !same_torrent(&e.url, url));

        state.data.history.push(HistoryEntry {
            url: url.to_string(),
            custom_name,
            torrent_name: torrent_name.to_string(),
            added_at: now,
            watched,
            watched_files,
            downloaded,
            downloaded_files,
            progress,
        });

        log_save_error(state.save());
    }

    fn rename_entry(&self, index: usize, new_name: &str) -> Result<()> {
        let mut state = super::lock_state(&self.state);
        let entry = state.data.history.get_mut(index).context("History entry not found")?;
        entry.custom_name = Some(new_name.to_string());
        state.save()
    }

    fn mark_watched(&self, url: &str, file_name: &str) {
        let mut state = super::lock_state(&self.state);
        for e in &mut state.data.history {
            if same_torrent(&e.url, url) {
                e.watched = true;
                if !e.watched_files.iter().any(|f| f == file_name) {
                    e.watched_files.push(file_name.to_string());
                }
                break;
            }
        }
        log_save_error(state.save());
    }

    fn mark_downloaded(&self, url: &str, file_name: &str) {
        let mut state = super::lock_state(&self.state);
        for e in &mut state.data.history {
            if same_torrent(&e.url, url) {
                e.downloaded = true;
                if !e.downloaded_files.iter().any(|f| f == file_name) {
                    e.downloaded_files.push(file_name.to_string());
                }
                break;
            }
        }
        log_save_error(state.save());
    }

    fn set_progress(&self, url: &str, file_name: &str, position: f64, duration: f64) {
        if !position.is_finite() || !duration.is_finite() || position < 0.0 || duration <= 0.0 {
            return;
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let mut state = super::lock_state(&self.state);
        for entry in &mut state.data.history {
            if same_torrent(&entry.url, url) {
                entry.progress.insert(
                    file_name.to_string(),
                    twatch_core::domain::history::PlaybackProgress {
                        position: position.min(duration),
                        duration,
                        updated_at: now,
                    },
                );
                break;
            }
        }
        log_save_error(state.save());
    }

    fn clear_progress(&self, url: &str) {
        let mut state = super::lock_state(&self.state);
        for entry in &mut state.data.history {
            if same_torrent(&entry.url, url) {
                entry.progress.clear();
                break;
            }
        }
        log_save_error(state.save());
    }

    fn set_watched(&self, url: &str, watched: bool) {
        let mut state = super::lock_state(&self.state);
        for entry in &mut state.data.history {
            if same_torrent(&entry.url, url) {
                if watched {
                    let names: Vec<String> = entry.progress.keys().cloned().collect();
                    for name in names {
                        if !entry.watched_files.iter().any(|item| item == &name) {
                            entry.watched_files.push(name);
                        }
                    }
                    entry.watched = true;
                } else {
                    entry.watched = false;
                    entry.watched_files.clear();
                }
                entry.progress.clear();
                break;
            }
        }
        log_save_error(state.save());
    }

    fn mark_deleted(&self, url: &str, file_name: &str) {
        let mut state = super::lock_state(&self.state);
        let mut remove_index = None;
        for (index, e) in state.data.history.iter_mut().enumerate() {
            if same_torrent(&e.url, url) {
                e.watched_files.retain(|f| f != file_name);
                e.downloaded_files.retain(|f| f != file_name);
                e.progress.remove(file_name);
                if e.watched_files.is_empty() {
                    e.watched = false;
                }
                if e.downloaded_files.is_empty() {
                    e.downloaded = false;
                }
                if e.watched_files.is_empty()
                    && e.downloaded_files.is_empty()
                    && e.progress.is_empty()
                {
                    remove_index = Some(index);
                }
                break;
            }
        }
        if let Some(index) = remove_index {
            state.data.history.remove(index);
        }
        log_save_error(state.save());
    }

    fn rename_file(&self, url: &str, old_name: &str, new_name: &str) {
        let mut state = super::lock_state(&self.state);
        for e in &mut state.data.history {
            if same_torrent(&e.url, url) {
                for list in [&mut e.watched_files, &mut e.downloaded_files] {
                    for name in list.iter_mut() {
                        if name == old_name {
                            *name = new_name.to_string();
                        }
                    }
                }
                if let Some(progress) = e.progress.remove(old_name) {
                    e.progress.insert(new_name.to_string(), progress);
                }
                break;
            }
        }
        if let Err(e) = state.save() {
            tracing::error!("Failed to persist rename: {e}");
        }
    }

    fn remove_entry(&self, index: usize) -> Result<()> {
        let mut state = super::lock_state(&self.state);
        if index >= state.data.history.len() {
            anyhow::bail!("History entry not found");
        }
        state.data.history.remove(index);
        state.save()
    }
}

/// Persistence failures must not be silent: log them so at least the
/// log file carries a record of the lost write.
fn log_save_error(result: Result<()>) {
    if let Err(e) = result {
        tracing::error!("Failed to persist history: {e}");
    }
}
