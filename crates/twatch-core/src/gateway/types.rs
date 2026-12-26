//! Serializable snapshots exposed by the gateway.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::domain::catalog::{CatalogItem, MediaType};
use crate::theme::ThemeSpec;

/// A catalog item saved to the user's watchlist.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchlistEntry {
    pub item: CatalogItem,
    #[ts(type = "number")]
    pub added_at_ms: u64,
}

/// Catalog context recorded for a local file downloaded or played from an item.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LibraryCatalogLink {
    pub plugin_id: String,
    pub item_id: String,
    pub media_type: MediaType,
    pub title: String,
    #[serde(default)]
    pub year: Option<u16>,
    #[serde(default)]
    pub episode_id: Option<String>,
    #[serde(default)]
    pub season: Option<u16>,
    #[serde(default)]
    pub episode: Option<u16>,
    #[serde(default)]
    pub episode_title: Option<String>,
    #[serde(default)]
    pub episode_description: Option<String>,
    #[serde(default)]
    pub episode_thumbnail: Option<String>,
}

/// Where a download entry came from: a torrent transfer or an existing local file.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum DownloadOrigin {
    #[default]
    Torrent,
    Local,
}

/// Lifecycle state shown in the downloads UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum DownloadState {
    Starting,
    Downloading,
    Streaming,
    Paused,
    Completed,
    Failed,
}

/// A single file in the current torrent session.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileSnapshot {
    pub index: usize,
    pub name: String,
    #[ts(type = "number")]
    pub size: u64,
    pub selected: bool,
    pub watched: bool,
    pub downloaded: bool,
    pub downloading: bool,
    /// The complete file is present locally with the expected size.
    pub complete: bool,
}

/// The currently browsed torrent.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionSnapshot {
    pub url: String,
    pub name: String,
    pub files: Vec<FileSnapshot>,
    pub selected_count: usize,
    #[ts(type = "number")]
    pub selected_size: u64,
    #[ts(type = "number")]
    pub total_size: u64,
    pub download_root: Option<String>,
}

/// One subtitle file inside the torrent, addressable by its file index.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SubtitleTrack {
    pub index: usize,
    pub name: String,
}

/// One playable file in the current torrent, used to build a next/previous queue.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct QueueFile {
    pub index: usize,
    pub name: String,
    #[ts(type = "number")]
    pub size: u64,
}

/// Which local root owns a library file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LibraryRoot {
    Downloads,
}

impl LibraryRoot {
    pub(crate) const fn key(self) -> &'static str {
        match self {
            Self::Downloads => "downloads",
        }
    }
}

/// A playable file discovered under the local downloads folder.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LibraryEntry {
    pub id: String,
    pub name: String,
    pub relative_path: String,
    pub root: LibraryRoot,
    #[ts(type = "number")]
    pub size: u64,
    #[ts(type = "number | null")]
    pub modified_ms: Option<u64>,
    /// Direct byte stream for the raw file. Playback uses [`Self::media`].
    pub stream_path: String,
    pub media: MediaDescriptor,
    /// Saved resume position for local playback, when available.
    pub resume_position: Option<f64>,
    /// Linked catalog item when this file's origin is known.
    pub catalog_link: Option<LibraryCatalogLink>,
}

/// A live or recently completed download.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DownloadSnapshot {
    #[ts(type = "number")]
    pub id: u64,
    pub torrent_id: Option<usize>,
    pub torrent_name: String,
    pub label: String,
    pub file_names: Vec<String>,
    pub url: String,
    pub media: MediaDescriptor,
    pub progress: f64,
    #[ts(type = "number")]
    pub speed: u64,
    #[ts(type = "number")]
    pub upload_speed: u64,
    pub peers: usize,
    #[ts(type = "number")]
    pub total_size: u64,
    #[ts(type = "number")]
    pub downloaded: u64,
    #[ts(type = "number")]
    pub uploaded: u64,
    pub ratio: f64,
    #[ts(type = "number | null")]
    pub eta_seconds: Option<u64>,
    pub is_streaming: bool,
    pub state: DownloadState,
    /// Whether this entry is a torrent transfer or a reused local file.
    pub origin: DownloadOrigin,
    /// The complete file is present locally.
    pub complete: bool,
    /// Whether a completed download is still available for seeding.
    pub seeding: bool,
    pub stream_path: Option<String>,
    pub subtitles: Vec<SubtitleTrack>,
    pub error: Option<String>,
    /// Index of this file inside the torrent (streams only).
    pub file_index: usize,
    /// Playable files in the torrent, in torrent order (streams only).
    pub queue: Vec<QueueFile>,
    /// Saved resume position for this file, if any.
    pub resume_position: Option<f64>,
    /// Catalog metadata for this file when it was started from a catalog item.
    #[serde(default)]
    pub catalog_link: Option<LibraryCatalogLink>,
    /// Catalog poster URL when known.
    #[serde(default)]
    pub poster: Option<String>,
}

/// Config fields that are safe to send to the browser.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConfigView {
    pub theme: String,
    pub config_dir: String,
    pub session_dir: String,
    pub download_dir: String,
    pub plugins_dir: String,
    pub seed_after_completion: bool,
    #[ts(type = "number")]
    pub upload_limit_kib: u64,
    #[ts(type = "number")]
    pub stream_buffer_mib: u64,
    pub seed_ratio_limit: f64,
    pub watch_party_enabled: bool,
    pub public_party_links_enabled: bool,
    pub public_base_url: String,
}

/// Everything the SPA needs for its first paint.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BootstrapSnapshot {
    pub version: String,
    pub config: ConfigView,
    pub session: Option<SessionSnapshot>,
    pub downloads: Vec<DownloadSnapshot>,
    pub themes: Vec<ThemeSpec>,
}

/// A result of the safe delete operation.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DeleteReport {
    pub deleted: usize,
    pub failed: Vec<String>,
}

/// Severity for a toast.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ToastLevel {
    Info,
    Success,
    Warning,
    Error,
}

/// The category of media represented by a playable item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MediaKind {
    Video,
    Audio,
    Book,
    Image,
    Other,
}

/// How the frontend should request playback.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PlaybackMode {
    Direct,
    Hls,
}

/// Stable identity for a download or local-library item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
#[ts(export)]
pub enum MediaId {
    Download(#[ts(type = "number")] u64),
    Library(String),
}

/// The shared playback contract used by the player, library, and downloads UI.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MediaDescriptor {
    pub id: MediaId,
    pub title: String,
    pub filename: String,
    pub kind: MediaKind,
    pub playback: PlaybackMode,
    pub stream_path: Option<String>,
    #[ts(type = "number")]
    pub size: u64,
}
