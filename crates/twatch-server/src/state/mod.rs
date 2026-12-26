//! Shared server state and configuration.

mod config;
mod guest;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use twatch_core::config::url::validate_public_url;
use twatch_core::gateway::Gateway;
use twatch_engine::covers::CoverService;
use twatch_engine::library::LibraryStore;
use twatch_engine::plugin::{PluginRegistry, RepositoryClient};
use twatch_engine::stream::StreamService;
use twatch_engine::thumbnails::ThumbnailService;
use twatch_engine::transcode::TranscodeService;
use twatch_engine::tunnel::TunnelManager;
use twatch_party::PartyManager;

pub use config::ServerConfig;
pub use guest::{GuestGrant, GuestLocalMedia, GuestSession};

/// Concrete adapter handles constructed by the daemon composition root.
pub struct ServerServices {
    pub covers: Arc<CoverService>,
    pub plugins: Arc<PluginRegistry>,
    pub repositories: Arc<RepositoryClient>,
    pub transcode: Arc<TranscodeService>,
    pub thumbnails: Arc<ThumbnailService>,
    pub library_store: Arc<LibraryStore>,
    pub tunnel: Arc<TunnelManager>,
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
    pub guest_resolve: Arc<tokio::sync::Mutex<()>>,
    pub web_dir: Option<Arc<PathBuf>>,
    pub token: Arc<str>,
    pub allow_remote: bool,
}

impl AppState {
    #[must_use]
    pub fn from_services(
        gateway: Arc<Gateway>,
        stream: Option<StreamService>,
        config: &ServerConfig,
        services: ServerServices,
    ) -> Self {
        Self {
            gateway,
            stream,
            covers: services.covers,
            plugins: services.plugins,
            repositories: services.repositories,
            transcode: services.transcode,
            thumbnails: services.thumbnails,
            library_store: services.library_store,
            party: Arc::new(PartyManager::new()),
            tunnel: services.tunnel,
            guests: Arc::new(Mutex::new(HashMap::new())),
            guest_session: Arc::new(Mutex::new(None)),
            guest_resolve: Arc::new(tokio::sync::Mutex::new(())),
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
