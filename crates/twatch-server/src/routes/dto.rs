use serde::{Deserialize, Serialize};
use ts_rs::TS;

use twatch_core::domain::history::{HistoryEntry, PlaybackProgress};

#[derive(Debug, Deserialize)]
pub struct PreviewRequest {
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct SelectFilesRequest {
    pub indices: Vec<usize>,
    pub selected: bool,
}

#[derive(Debug, Deserialize)]
pub struct WatchRequest {
    pub index: usize,
    #[serde(default)]
    pub prewarm: bool,
}

#[derive(Debug, Deserialize)]
pub struct DownloadRequest {
    pub indices: Vec<usize>,
}

#[derive(Debug, Deserialize)]
pub struct RenameFileRequest {
    pub index: usize,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct DeleteFilesRequest {
    pub indices: Vec<usize>,
}

#[derive(Debug, Deserialize)]
pub struct HistoryUpdateRequest {
    pub url: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub watched: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
pub struct HistoryDeleteRequest {
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(default)]
    pub all: bool,
}

#[derive(Debug, Deserialize)]
pub struct ProgressRequest {
    pub url: String,
    pub file: String,
    pub position: f64,
    pub duration: f64,
    #[serde(rename = "sessionStartedAt", default)]
    pub session_started_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressResetRequest {
    pub source: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub library_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPatch {
    pub theme: Option<String>,
    pub seed_after_completion: Option<bool>,
    pub upload_limit_kib: Option<u64>,
    pub stream_buffer_mib: Option<u64>,
    pub seed_ratio_limit: Option<f64>,
    pub watch_party_enabled: Option<bool>,
    pub public_party_links_enabled: Option<bool>,
    pub public_base_url: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDownloadsRequest {
    pub ids: Vec<u64>,
    #[serde(default)]
    pub delete_files: bool,
}

#[derive(Debug, Deserialize)]
pub struct SeedingRequest {
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HistoryEntryDto {
    pub url: String,
    pub custom_name: Option<String>,
    pub torrent_name: String,
    #[ts(type = "number")]
    pub added_at: u64,
    pub watched: bool,
    pub watched_files: Vec<String>,
    pub downloaded: bool,
    pub downloaded_files: Vec<String>,
    pub progress: std::collections::BTreeMap<String, PlaybackProgress>,
}

impl From<HistoryEntry> for HistoryEntryDto {
    fn from(entry: HistoryEntry) -> Self {
        Self {
            url: entry.url,
            custom_name: entry.custom_name,
            torrent_name: entry.torrent_name,
            added_at: entry.added_at,
            watched: entry.watched,
            watched_files: entry.watched_files,
            downloaded: entry.downloaded,
            downloaded_files: entry.downloaded_files,
            progress: entry.progress,
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContinueWatchingItem {
    pub id: String,
    pub source: String,
    pub title: String,
    pub subtitle: String,
    pub position: f64,
    pub duration: f64,
    pub progress: f64,
    #[ts(type = "number")]
    pub updated_at: u64,
    pub url: Option<String>,
    pub library_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CoverBatchRequest {
    pub items: Vec<CoverItem>,
}

#[derive(Debug, Deserialize)]
pub struct CoverItem {
    pub title: String,
    #[serde(default)]
    pub kind: String,
}

#[derive(Debug, Serialize)]
pub struct Health {
    pub ok: bool,
    pub version: &'static str,
}

#[derive(Debug, Serialize)]
pub struct OkResponse {
    pub ok: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePartyRequest {
    pub client_id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachPartyMediaRequest {
    pub code: String,
    pub client_id: String,
    /// Local playback key such as `download:12` or `library:<id>`.
    pub source_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub position: Option<f64>,
    #[serde(default)]
    pub paused: Option<bool>,
    #[serde(default)]
    pub rate: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvitePartyRequest {
    pub code: String,
    pub client_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinPartyRequest {
    pub invite_url: String,
    pub client_id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeavePartyRequest {
    #[serde(default)]
    pub code: Option<String>,
    pub client_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestJoinRequest {
    pub code: String,
    pub client_id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestLeaveRequest {
    pub code: String,
    pub client_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStartRequest {
    pub adapter: String,
    #[serde(default)]
    pub fields: std::collections::HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFolderRequest {
    pub target: String,
}
