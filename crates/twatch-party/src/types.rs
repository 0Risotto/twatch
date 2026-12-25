use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MAX_ROOMS: usize = 32;
pub const MAX_MEMBERS: usize = 16;
pub const MAX_QUEUE_ITEMS: usize = 512;
pub const MEMBER_STALE_MS: u64 = 12_000;
pub const MEMBER_OFFLINE_MS: u64 = 30_000;
pub const ACTION_TTL_MS: u64 = 20_000;
pub const ACTION_LEAD_MS: u64 = 300;
pub const BUFFER_HOLD_GRACE_MS: u64 = 1_000;
pub const READY_TOLERANCE_SECS: f64 = 3.0;
pub const RATE_DRIFT_TOLERANCE_SECS: f64 = 0.5;
pub const MIN_RATE: f64 = 0.25;
pub const MAX_RATE: f64 = 4.0;
pub const RATE_TOLERANCE: f64 = 0.01;
pub const ROOM_TTL_MS: u64 = 6 * 60 * 60 * 1000;
pub const COMMAND_WINDOW_MS: u64 = 10_000;
pub const MAX_COMMANDS_PER_WINDOW: usize = 20;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum PartyError {
    #[error("Watch parties are disabled")]
    Disabled,
    #[error("Party room not found")]
    RoomNotFound,
    #[error("Party room is full")]
    RoomFull,
    #[error("Too many active party rooms")]
    TooManyRooms,
    #[error("Invalid party media")]
    InvalidMedia,
    #[error("Invalid party command")]
    InvalidCommand,
    #[error("Waiting for the host to start media")]
    NoMedia,
    #[error("You are not a member of this party")]
    NotMember,
    #[error("Another change is already waiting for everyone")]
    PendingActionExists,
    #[error("Only the room owner can do that")]
    NotOwner,
    #[error("Slow down — too many party commands")]
    RateLimited,
    #[error("Invalid party room code")]
    InvalidCode,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyQueueItem {
    /// Value passed to the local player's switch function (torrent file index).
    pub index: usize,
    pub name: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PartyTorrentFallback {
    pub url: String,
    pub torrent_name: String,
    pub file_index: usize,
}

/// The portable media identity shared over the tunnel. The actual media bytes
/// always stay local on each device.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PartyMediaSource {
    Torrent {
        /// Magnet link or torrent URL the guest app can add to its own gateway.
        url: String,
        torrent_name: String,
    },
    LocalFile {
        /// Stable fingerprint of the local file (size + sampled content bytes).
        fingerprint: String,
        file_name: String,
        file_size: u64,
        /// Optional torrent identity when this local file originally came from
        /// a known download, so guests without the file can fetch it themselves.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        torrent: Option<PartyTorrentFallback>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyMediaInput {
    pub title: String,
    pub subtitle: String,
    pub filename: String,
    pub queue: Vec<PartyQueueItem>,
    pub queue_index: usize,
    pub source: PartyMediaSource,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyMedia {
    pub title: String,
    pub subtitle: String,
    pub filename: String,
    pub queue: Vec<PartyQueueItem>,
    pub source: PartyMediaSource,
}

impl PartyMedia {
    pub fn from_input(input: PartyMediaInput) -> Result<Self, PartyError> {
        validate_text(&input.title, 256)?;
        validate_text(&input.subtitle, 512)?;
        validate_text(&input.filename, 512)?;
        if input.queue.is_empty() || input.queue.len() > MAX_QUEUE_ITEMS {
            return Err(PartyError::InvalidMedia);
        }
        if input.queue_index >= input.queue.len() {
            return Err(PartyError::InvalidMedia);
        }
        for item in &input.queue {
            validate_text(&item.name, 512)?;
        }
        match &input.source {
            PartyMediaSource::Torrent { url, torrent_name } => {
                validate_text(url, 8192)?;
                validate_text(torrent_name, 512)?;
                if url.trim().is_empty() {
                    return Err(PartyError::InvalidMedia);
                }
            }
            PartyMediaSource::LocalFile { fingerprint, file_name, file_size, torrent } => {
                validate_text(fingerprint, 128)?;
                validate_text(file_name, 512)?;
                if fingerprint.trim().is_empty() || *file_size == 0 {
                    return Err(PartyError::InvalidMedia);
                }
                if let Some(torrent) = torrent {
                    validate_text(&torrent.url, 8192)?;
                    validate_text(&torrent.torrent_name, 512)?;
                    if torrent.url.trim().is_empty() {
                        return Err(PartyError::InvalidMedia);
                    }
                }
            }
        }
        Ok(Self {
            title: input.title,
            subtitle: input.subtitle,
            filename: input.filename,
            queue: input.queue,
            source: input.source,
        })
    }

    #[must_use]
    pub fn same_source(&self, other: &Self) -> bool {
        self.source == other.source
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PartyStatus {
    Playing,
    Paused,
    Buffering,
    Loading,
    Ready,
    Unavailable,
    Offline,
}

impl PartyStatus {
    pub(crate) fn is_active(self) -> bool {
        !matches!(self, PartyStatus::Offline | PartyStatus::Unavailable)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyPlayback {
    pub revision: u64,
    pub queue_index: usize,
    pub paused: bool,
    pub position: f64,
    pub rate: f64,
    /// Timeline anchor/effective time in server time.
    pub updated_at_ms: u64,
    /// Scheduled server time when this playback state takes effect.
    #[serde(default)]
    pub execute_at_ms: u64,
}

impl PartyPlayback {
    pub fn position_at(&self, now_ms: u64) -> f64 {
        if now_ms < self.execute_at_ms || self.paused {
            self.position
        } else {
            let elapsed = now_ms.saturating_sub(self.execute_at_ms) as f64 / 1000.0;
            self.position + elapsed * self.rate
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyParticipant {
    pub client_id: String,
    pub name: String,
    pub position: f64,
    pub buffered_ahead: f64,
    pub queue_index: usize,
    pub status: PartyStatus,
    pub revision: u64,
    pub drift_seconds: f64,
    pub ready: bool,
    /// Local media readiness: local file complete or local stream prepared.
    pub local_ready: bool,
    /// Local torrent/file progress from 0 to 1.
    pub download_progress: f64,
    /// Base playback rate reported by the participant, when provided.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    pub updated_at_ms: u64,
    pub is_owner: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyWaiting {
    pub client_id: String,
    pub name: String,
    pub status: PartyStatus,
    pub drift_seconds: f64,
    pub local_ready: bool,
    pub download_progress: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PartyAction {
    Play,
    Pause,
    Seek { position: f64 },
    SetRate { rate: f64 },
    Next,
    Prev,
    Select { queue_index: usize },
    CancelPending,
    ForcePending,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyPendingAction {
    pub id: String,
    pub requested_by: String,
    pub requested_by_name: String,
    pub action: PartyAction,
    /// True when the room paused automatically because a participant is buffering.
    #[serde(default)]
    pub automatic: bool,
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
    pub waiting_for: Vec<PartyWaiting>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartyRoomSnapshot {
    pub code: String,
    pub owner_id: String,
    pub media: Option<PartyMedia>,
    pub playback: PartyPlayback,
    pub participants: Vec<PartyParticipant>,
    pub pending: Option<PartyPendingAction>,
    pub created_at_ms: u64,
    pub server_time_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PartyEvent {
    Snapshot { room: Box<PartyRoomSnapshot> },
    Closed { code: String, reason: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyHeartbeat {
    pub position: f64,
    #[serde(default)]
    pub buffered_ahead: f64,
    pub queue_index: usize,
    pub status: PartyStatus,
    pub revision: u64,
    #[serde(default)]
    pub local_ready: bool,
    #[serde(default)]
    pub download_progress: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
}

fn validate_text(value: &str, max_len: usize) -> Result<(), PartyError> {
    if value.len() > max_len || value.chars().any(|ch| ch.is_control() && ch != '\n') {
        return Err(PartyError::InvalidMedia);
    }
    Ok(())
}

pub fn validate_action(action: &PartyAction, queue_len: usize) -> Result<(), PartyError> {
    match action {
        PartyAction::Seek { position } => {
            if !position.is_finite() || *position < 0.0 {
                return Err(PartyError::InvalidCommand);
            }
        }
        PartyAction::SetRate { rate } => {
            if !rate.is_finite() || *rate < MIN_RATE || *rate > MAX_RATE {
                return Err(PartyError::InvalidCommand);
            }
        }
        PartyAction::Select { queue_index } => {
            if *queue_index >= queue_len {
                return Err(PartyError::InvalidCommand);
            }
        }
        PartyAction::Play
        | PartyAction::Pause
        | PartyAction::Next
        | PartyAction::Prev
        | PartyAction::CancelPending
        | PartyAction::ForcePending => {}
    }
    Ok(())
}

pub fn action_needs_barrier(action: &PartyAction, playback: &PartyPlayback) -> bool {
    match action {
        PartyAction::Play => playback.paused,
        PartyAction::Pause | PartyAction::CancelPending | PartyAction::ForcePending => false,
        PartyAction::Seek { position } => (playback.position_at(now_ms()) - *position).abs() > 1.0,
        PartyAction::SetRate { rate } => (playback.rate - *rate).abs() > 0.001,
        PartyAction::Next | PartyAction::Prev | PartyAction::Select { .. } => true,
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

pub fn normalize_code(raw: &str) -> Result<String, PartyError> {
    let code: String = raw
        .chars()
        .filter(|ch| *ch != '-' && !ch.is_whitespace())
        .map(|ch| ch.to_ascii_uppercase())
        .collect();
    if code.len() != 8 || !code.chars().all(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit()) {
        return Err(PartyError::InvalidCode);
    }
    Ok(code)
}
