//! Shared server state and configuration.

mod config;
mod guest;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use twatch_core::config::paths;
use twatch_core::gateway::Gateway;
use twatch_engine::covers::CoverService;
use twatch_engine::plugin::{PluginRegistry, RepositoryClient};
use twatch_engine::stream::StreamService;
use twatch_party::PartyManager;

use crate::library_store::LibraryStore;
use crate::thumbnails::ThumbnailService;
use crate::transcode::TranscodeService;
use crate::tunnel::{TunnelManager, validate_public_url};

pub use config::ServerConfig;
pub use guest::{GuestGrant, GuestLocalMedia, GuestSession};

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
        let config_dir = gateway.config().config_dir;
        let transcode = Arc::new(TranscodeService::new(paths::transcode_dir(&config_dir)));
        let plugins = Arc::new(PluginRegistry::load(paths::plugins_dir(&config_dir)));
        let covers =
            Arc::new(CoverService::new(paths::covers_file(&config_dir), Arc::clone(&plugins)));
        let repositories = Arc::new(RepositoryClient::new());
        let thumbnails = Arc::new(ThumbnailService::new(paths::thumbnails_dir(&config_dir)));
        let library_store = Arc::new(LibraryStore::new(paths::library_db_file(&config_dir)));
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

impl AppState {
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
