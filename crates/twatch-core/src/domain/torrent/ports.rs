//! Torrent engine and stream server ports.

use super::{TorrentId, TorrentInfo, TorrentStats};
use anyhow::Result;
use async_trait::async_trait;
use shaku::Interface;
use std::path::Path;

/// Downloads and inspects torrents through the engine adapter.
#[allow(clippy::double_must_use)]
#[async_trait]
pub trait TorrentPort: Interface {
    /// Fetch a torrent's metadata without downloading any data.
    async fn preview(&self, url: &str) -> Result<TorrentInfo>;

    /// Download a single file by index for streaming.
    async fn download(&self, url: &str, file_idx: usize) -> Result<TorrentId>;

    /// Download one stream file plus companion files (subtitle sidecars).
    /// Adapters that cannot select extra files may keep the default.
    async fn download_with_extra(
        &self,
        url: &str,
        file_idx: usize,
        _extra_indices: &[usize],
    ) -> Result<TorrentId> {
        self.download(url, file_idx).await
    }

    /// Download one stream file plus companion files into `dir`.
    /// Adapters that cannot choose an output folder may keep the default.
    async fn download_with_extra_to_folder(
        &self,
        url: &str,
        file_idx: usize,
        extra_indices: &[usize],
        _dir: &Path,
    ) -> Result<TorrentId> {
        self.download_with_extra(url, file_idx, extra_indices).await
    }

    /// Download selected files to a directory on disk.
    async fn download_to_folder(
        &self,
        url: &str,
        indices: &[usize],
        dir: &Path,
    ) -> Result<TorrentId>;

    /// Download into `dir`, optionally forcing a recheck when the torrent is
    /// already managed and its files were removed from disk.
    async fn download_to_folder_rechecked(
        &self,
        url: &str,
        indices: &[usize],
        dir: &Path,
        _recheck: bool,
    ) -> Result<TorrentId> {
        self.download_to_folder(url, indices, dir).await
    }

    /// Change which files an already managed torrent should download.  An
    /// empty slice clears the selection without removing the handle.
    /// Adapters that cannot update selections may keep the default.
    async fn update_files(&self, _id: &TorrentId, _indices: &[usize]) -> Result<()> {
        Ok(())
    }

    /// Cap upload speed globally (bytes/sec); None means unlimited.
    fn set_upload_limit(&self, _bytes_per_sec: Option<u64>) {}

    /// Query download progress and speed for a running torrent.
    fn get_stats(&self, id: &TorrentId) -> Result<TorrentStats>;

    /// Query progress for a subset of a torrent's files.  Adapters that only
    /// expose torrent-wide progress may keep the default.
    fn get_stats_for(&self, id: &TorrentId, _indices: &[usize]) -> Result<TorrentStats> {
        self.get_stats(id)
    }

    /// Pause a torrent.  Adapters that cannot pause may keep the default.
    async fn pause(&self, _id: &TorrentId) -> Result<()> {
        Ok(())
    }

    /// Resume a paused torrent.
    async fn resume(&self, _id: &TorrentId) -> Result<()> {
        Ok(())
    }

    /// Remove a torrent from the engine.  `delete_files` is intentionally
    /// separate from twatch's own safe file deletion path.
    async fn remove(&self, _id: &TorrentId, _delete_files: bool) -> Result<()> {
        Ok(())
    }
}

/// Resolves local HTTP stream URLs served by the embedded stream server.
pub trait StreamPort: Interface {
    /// The stream URL for a file within a running torrent.
    fn stream_url(&self, id: &TorrentId, file_idx: usize) -> String;
}
