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
        let thumbnails =
            Arc::new(ThumbnailService::new(gateway.config().config_dir.join("thumbnails")));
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

    pub fn set_guest_snapshot(&self, code: &str, snapshot: PartyRoomSnapshot) {
        let mut guard = self.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = guard.as_mut()
            && session.code == code
        {
            session.snapshot = Some(snapshot.clone());
            session.error = None;
            let _ = session.events.send(PartyEvent::Snapshot { room: Box::new(snapshot) });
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
