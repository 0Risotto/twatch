//! Persistent history store port.

use super::HistoryEntry;
use anyhow::Result;
use shaku::Interface;

/// `CRUD` operations for a JSON-backed torrent history store.
pub trait HistoryPort: Interface {
    /// Return a snapshot of every history entry (newest last).
    fn history(&self) -> Vec<HistoryEntry>;

    /// Add (or move to front) a history entry for `url`.
    fn add_entry(&self, url: &str, torrent_name: &str);

    /// Set a custom display name for an entry at `index`.
    fn rename_entry(&self, index: usize, new_name: &str) -> Result<()>;

    /// Mark the entry matching `url` as watched, recording the file name.
    fn mark_watched(&self, url: &str, file_name: &str);

    /// Mark the entry matching `url` as downloaded, recording the file name.
    fn mark_downloaded(&self, url: &str, file_name: &str);

    /// Record the resume position for one file in the entry matching `url`.
    ///
    /// Implementations should ignore non-finite or negative values.
    fn set_progress(&self, _url: &str, _file_name: &str, _position: f64, _duration: f64) {}

    /// Remove every saved resume position from the entry matching `url`.
    fn clear_progress(&self, _url: &str) {}

    /// Set the watched state for the entry matching `url` and reset its resume points.
    fn set_watched(&self, _url: &str, _watched: bool) {}

    /// Remove `file_name` from watched/downloaded files on the entry matching `url`.
    fn mark_deleted(&self, url: &str, file_name: &str);

    /// Rename `old_name` to `new_name` in the watched/downloaded file
    /// lists of the entry matching `url`.
    fn rename_file(&self, url: &str, old_name: &str, new_name: &str);

    /// Remove the entry at `index`.
    fn remove_entry(&self, index: usize) -> Result<()>;
}
