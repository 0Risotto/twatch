//! Live playback session contracts shared by the gateway, browser, and plugins.
//!
//! The browser is authoritative for the media element, but the host owns the
//! latest snapshot so plugins can read live state and return commands or seek
//! policy decisions without reaching into the UI directly.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// One buffered range, in seconds.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PlaybackRange {
    pub start: f64,
    pub end: f64,
}

/// One playable item in the active queue.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PlaybackQueueItem {
    pub index: u32,
    pub name: String,
    #[ts(type = "number")]
    pub size: u64,
}

/// The media currently loaded in a player.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PlaybackMedia {
    /// Stable host item ID, such as `download:42` or `library:...`.
    pub id: String,
    pub source: String,
    pub title: String,
    pub filename: String,
    pub kind: String,
    #[serde(default)]
    pub torrent_name: Option<String>,
    #[serde(default)]
    pub file_index: Option<u32>,
    #[serde(default)]
    pub queue: Vec<PlaybackQueueItem>,
}

/// Latest player state reported by the browser to the host.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PlaybackSnapshot {
    pub client_id: String,
    pub session_id: String,
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub media: Option<PlaybackMedia>,
    pub position: f64,
    pub duration: f64,
    pub paused: bool,
    pub buffering: bool,
    pub rate: f64,
    pub volume: f64,
    pub muted: bool,
    #[serde(default)]
    pub buffered: Vec<PlaybackRange>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub downloaded_bytes: Option<u64>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub total_bytes: Option<u64>,
    #[serde(default)]
    pub download_progress: Option<f64>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub download_speed: Option<u64>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub peers: Option<usize>,
    #[serde(default)]
    pub subtitle_track: Option<String>,
    #[serde(default)]
    #[ts(type = "number")]
    pub updated_at_ms: u64,
}

impl PlaybackSnapshot {
    #[must_use]
    pub fn inactive(client_id: &str, session_id: &str) -> Self {
        Self {
            client_id: client_id.to_owned(),
            session_id: session_id.to_owned(),
            active: false,
            media: None,
            position: 0.0,
            duration: 0.0,
            paused: true,
            buffering: false,
            rate: 1.0,
            volume: 1.0,
            muted: false,
            buffered: Vec::new(),
            downloaded_bytes: None,
            total_bytes: None,
            download_progress: None,
            download_speed: None,
            peers: None,
            subtitle_track: None,
            updated_at_ms: 0,
        }
    }
}

/// A user-initiated seek that can be checked by playback policy plugins.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSeekRequest {
    pub client_id: String,
    pub session_id: String,
    pub from: f64,
    pub to: f64,
    #[serde(default)]
    pub source: String,
}

impl PlaybackSeekRequest {
    #[must_use]
    pub fn plugin_request(&self) -> serde_json::Value {
        serde_json::json!({
            "clientId": self.client_id,
            "sessionId": self.session_id,
            "from": self.from,
            "to": self.to,
            "source": self.source,
        })
    }
}

/// Policy decision returned by a playback policy plugin.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackPolicyDecision {
    #[serde(default = "default_allow")]
    pub allow: bool,
    #[serde(default)]
    pub position: Option<f64>,
    #[serde(default)]
    pub reason: Option<String>,
}

const fn default_allow() -> bool {
    true
}

impl Default for PlaybackPolicyDecision {
    fn default() -> Self {
        Self { allow: true, position: None, reason: None }
    }
}

/// Commands the host may send back to a browser player.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "command", rename_all = "camelCase")]
#[ts(export)]
pub enum PlaybackCommand {
    Seek { position: f64 },
    Play,
    Pause,
    SetRate { rate: f64 },
}

/// Result of dispatching a playback event to plugins.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackEventResult {
    #[serde(default)]
    pub commands: Vec<PlaybackCommand>,
}
