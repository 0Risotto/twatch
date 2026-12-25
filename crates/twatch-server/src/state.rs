//! Shared server state and configuration.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;

use twatch_core::gateway::{DownloadSnapshot, Gateway, LibraryEntry};
use twatch_engine::covers::CoverService;
use twatch_engine::plugin::{PluginRegistry, RepositoryClient};
use twatch_engine::stream::StreamService;
use twatch_party::{PartyEvent, PartyManager, PartyQueueItem, PartyRoomSnapshot, now_ms};

use crate::library_store::LibraryStore;
use crate::thumbnails::ThumbnailService;
use crate::transcode::TranscodeService;
use crate::tunnel::{TunnelManager, validate_public_url};

/// Runtime configuration for the gateway HTTP server.
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub bind: SocketAddr,
    /// Directory containing the built SPA.  `None` falls back to embedded
    /// assets (release feature) or a small "build the UI" page.
    pub web_dir: Option<PathBuf>,
    /// Shared secret for API/auth.  The SPA receives it as an HttpOnly cookie.
    pub token: String,
    /// When false (default), requests with a non-loopback Host header are
    /// rejected.  Set by `--bind 0.0.0.0` deployments that know what they want.
    pub allow_remote: bool,
}

impl ServerConfig {
    #[must_use]
    pub fn local(bind: SocketAddr, token: impl Into<String>) -> Self {
        Self { bind, web_dir: None, token: token.into(), allow_remote: false }
    }
}

#[derive(Debug, Clone)]
pub struct GuestGrant {
    pub room_code: String,
    pub expires_at_ms: u64,
}

/// Local media resolved for one remote room slot on a guest app.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestLocalMedia {
    pub key: String,
    /// `ready`, `downloading`, `missing`, or `error`.
    pub status: String,
    pub progress: f64,
    pub error: Option<String>,
    pub download: Option<DownloadSnapshot>,
    pub library_entry: Option<LibraryEntry>,
    pub library_entries: Vec<LibraryEntry>,
    pub queue_index: usize,
    pub queue: Vec<PartyQueueItem>,
}

/// One outbound guest connection from this local app to a remote host.
pub struct GuestSession {
    pub remote_base: String,
    pub code: String,
    pub invite_token: String,
    pub client_id: String,
    pub name: String,
    pub snapshot: Option<PartyRoomSnapshot>,
    pub local_media: Option<GuestLocalMedia>,
    pub resolved_key: Option<String>,
    pub clock_offset_ms: i64,
    pub clock_rtt_ms: u64,
    pub clock_samples: Vec<(u64, i64)>,
    pub input_tx: mpsc::UnboundedSender<String>,
    pub events: broadcast::Sender<PartyEvent>,
    pub task: JoinHandle<()>,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct AppState {
    pub gateway: Arc<Gateway>,
    pub stream: Option<StreamService>,
    pub covers: Arc<CoverService>,
    pub plugins: Arc<PluginRegistry>,
    pub repositories: Arc<RepositoryClient>,
    pub transcode: Arc<TranscodeService>,
    pub thumbnails: Arc<ThumbnailService>,
    pub library_store: Arc<LibraryStore>,
    pub party: Arc<PartyManager>,
    pub tunnel: Arc<TunnelManager>,
    pub guests: Arc<Mutex<HashMap<String, GuestGrant>>>,
    pub guest_session: Arc<Mutex<Option<GuestSession>>>,
    pub web_dir: Option<Arc<PathBuf>>,
    pub token: Arc<str>,
    pub allow_remote: bool,
}

impl AppState {
    #[must_use]
    pub fn new(
        gateway: Arc<Gateway>,
        stream: Option<StreamService>,
        config: &ServerConfig,
    ) -> Self {
        let transcode =
            Arc::new(TranscodeService::new(gateway.config().config_dir.join("transcode")));
        let plugins = Arc::new(PluginRegistry::load(gateway.config().config_dir.join("plugins")));
        let covers = Arc::new(CoverService::new(
            gateway.config().config_dir.join("covers.json"),
            Arc::clone(&plugins),
        ));
        let repositories = Arc::new(RepositoryClient::new());
        let config_dir = gateway.config().config_dir;
        let thumbnails = Arc::new(ThumbnailService::new(config_dir.join("thumbnails")));
        let library_store = Arc::new(LibraryStore::new(config_dir.join("library.db")));
        let local_url = format!("http://127.0.0.1:{}", config.bind.port());
        let tunnel = Arc::new(TunnelManager::new(&gateway.config().config_dir, local_url));
        Self {
            gateway,
            stream,
            covers,
            plugins,
            repositories,
            transcode,
            thumbnails,
            library_store,
            party: Arc::new(PartyManager::new()),
            tunnel,
            guests: Arc::new(Mutex::new(HashMap::new())),
            guest_session: Arc::new(Mutex::new(None)),
            web_dir: config.web_dir.clone().map(Arc::new),
            token: Arc::from(config.token.as_str()),
            allow_remote: config.allow_remote,
        }
    }
}

const GUEST_INVITE_TTL_MS: u64 = 4 * 60 * 60 * 1000;

impl AppState {
    pub fn create_guest_grant(&self, room_code: &str) -> String {
        let token = PartyManager::new_guest_token();
        let expires_at_ms = now_ms().saturating_add(GUEST_INVITE_TTL_MS);
        self.guests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(token.clone(), GuestGrant { room_code: room_code.to_owned(), expires_at_ms });
        token
    }

    #[must_use]
    pub fn guest_grant(&self, token: &str) -> Option<GuestGrant> {
        let grant = {
            let mut guests = self.guests.lock().unwrap_or_else(|e| e.into_inner());
            let now = now_ms();
            guests.retain(|_, grant| grant.expires_at_ms > now);
            guests.get(token).cloned()
        }?;
        if self.party.room_exists(&grant.room_code) { Some(grant) } else { None }
    }

    #[must_use]
    pub fn guest_room(&self, grant: &GuestGrant) -> Option<PartyRoomSnapshot> {
        self.party.snapshot(&grant.room_code).ok()
    }

    pub fn set_guest_snapshot(&self, code: &str, mut snapshot: PartyRoomSnapshot) {
        let mut guard = self.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = guard.as_mut()
            && session.code == code
        {
            translate_snapshot_times(&mut snapshot, session.clock_offset_ms);
            session.snapshot = Some(snapshot.clone());
            session.error = None;
            let _ = session.events.send(PartyEvent::Snapshot { room: Box::new(snapshot) });
        }
    }

    /// Record a host round-trip time sample and keep the best recent clock
    /// offset. Host timeline timestamps are translated into the local clock
    /// before reaching the local UI.
    pub fn record_guest_clock_sample(
        &self,
        code: &str,
        client_sent_at_ms: u64,
        server_time_ms: u64,
    ) {
        let now = now_ms();
        let rtt = now.saturating_sub(client_sent_at_ms);
        let offset = i64::try_from(server_time_ms).unwrap_or(i64::MAX)
            - i64::try_from(client_sent_at_ms.saturating_add(rtt / 2)).unwrap_or(i64::MAX);
        let mut guard = self.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = guard.as_mut()
            && session.code == code
        {
            session.clock_samples.push((rtt, offset));
            if session.clock_samples.len() > 6 {
                session.clock_samples.remove(0);
            }
            if let Some((best_rtt, best_offset)) =
                session.clock_samples.iter().min_by_key(|(rtt, _)| *rtt).copied()
            {
                session.clock_rtt_ms = best_rtt;
                session.clock_offset_ms = best_offset;
            }
        }
    }

    pub fn set_guest_error(&self, code: &str, reason: String) {
        let mut guard = self.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = guard.as_mut()
            && session.code == code
        {
            session.error = Some(reason.clone());
            let _ = session.events.send(PartyEvent::Closed { code: session.code.clone(), reason });
        }
    }

    pub fn clear_guest_session(&self) {
        let mut guard = self.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = guard.take() {
            session.task.abort();
            let _ = session.events.send(PartyEvent::Closed {
                code: session.code,
                reason: "Left the watch party".into(),
            });
        }
    }

    #[must_use]
    pub fn public_base_url(&self) -> Option<String> {
        if let Some(url) = self.tunnel.live_url() {
            return Some(url);
        }
        let config = self.gateway.config();
        if config.public_party_links_enabled {
            validate_public_url(&config.public_base_url).ok()
        } else {
            None
        }
    }

    #[must_use]
    pub fn public_origin(&self) -> Option<(String, String)> {
        let url = self.public_base_url()?;
        let (scheme, authority) = url.split_once("://")?;
        let authority = authority.split('/').next()?;
        Some((scheme.to_owned(), authority.to_owned()))
    }
}

fn translate_snapshot_times(snapshot: &mut PartyRoomSnapshot, offset_ms: i64) {
    let shift = |value: u64| -> u64 {
        if value == 0 {
            0
        } else {
            u64::try_from(i64::try_from(value).unwrap_or(i64::MAX).saturating_sub(offset_ms))
                .unwrap_or(0)
        }
    };
    snapshot.server_time_ms = shift(snapshot.server_time_ms);
    snapshot.created_at_ms = shift(snapshot.created_at_ms);
    snapshot.playback.updated_at_ms = shift(snapshot.playback.updated_at_ms);
    snapshot.playback.execute_at_ms = shift(snapshot.playback.execute_at_ms);
    for participant in &mut snapshot.participants {
        participant.updated_at_ms = shift(participant.updated_at_ms);
    }
    if let Some(pending) = snapshot.pending.as_mut() {
        pending.created_at_ms = shift(pending.created_at_ms);
        pending.expires_at_ms = shift(pending.expires_at_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use twatch_party::{PartyParticipant, PartyPlayback, PartyStatus};

    #[test]
    fn host_timestamps_are_translated_to_local_clock() {
        let mut snapshot = PartyRoomSnapshot {
            code: "ABCDEFGH".into(),
            owner_id: "host".into(),
            media: None,
            playback: PartyPlayback {
                revision: 1,
                queue_index: 0,
                paused: true,
                position: 0.0,
                rate: 1.0,
                updated_at_ms: 5_000,
                execute_at_ms: 6_000,
            },
            participants: vec![PartyParticipant {
                client_id: "host".into(),
                name: "Host".into(),
                position: 0.0,
                buffered_ahead: 0.0,
                queue_index: 0,
                status: PartyStatus::Paused,
                revision: 1,
                drift_seconds: 0.0,
                ready: false,
                local_ready: true,
                download_progress: 1.0,
                rate: None,
                updated_at_ms: 7_000,
                is_owner: true,
            }],
            pending: None,
            created_at_ms: 4_000,
            server_time_ms: 8_000,
        };
        translate_snapshot_times(&mut snapshot, 1_000);
        assert_eq!(snapshot.server_time_ms, 7_000);
        assert_eq!(snapshot.created_at_ms, 3_000);
        assert_eq!(snapshot.playback.updated_at_ms, 4_000);
        assert_eq!(snapshot.playback.execute_at_ms, 5_000);
        assert_eq!(snapshot.participants[0].updated_at_ms, 6_000);
    }
}
