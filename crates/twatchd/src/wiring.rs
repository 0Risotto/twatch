//! Composition-root wiring for the daemon.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result};
use shaku::HasComponent;
use tokio::net::TcpListener;

use twatch_core::config::{Config, paths};
use twatch_core::domain::history::ports::HistoryPort;
use twatch_core::domain::torrent::ports::TorrentPort;
use twatch_core::gateway::Gateway;
use twatch_engine::covers::CoverService;
use twatch_engine::library::LibraryStore;
use twatch_engine::module::AppModule;
use twatch_engine::persistence::JsonGatewayStore;
use twatch_engine::plugin::{PluginRegistry, RepositoryClient};
use twatch_engine::service::storage::{RealStorage, RealStorageParameters, StorageState};
use twatch_engine::service::task::{TokioTaskSpawner, TokioTaskSpawnerParameters};
use twatch_engine::service::torrent::{
    StreamUrlProvider, StreamUrlProviderParameters, TorrentEngineImpl, TorrentEngineImplParameters,
};
use twatch_engine::stream::StreamService;
use twatch_engine::thumbnails::ThumbnailService;
use twatch_engine::transcode::TranscodeService;
use twatch_engine::tunnel::TunnelManager;
use twatch_server::config::PARTY_TICK_INTERVAL;
use twatch_server::state::{AppState, ServerConfig, ServerServices};

pub(crate) async fn build_gateway(
    config: &Config,
    port: u16,
) -> Result<(Arc<Gateway>, StreamService)> {
    let session = twatch_engine::session::create(config)
        .await
        .context("Failed to create librqbit session")?;
    let stream = StreamService::new(session.clone());

    let storage = StorageState::new(config.config_dir.clone(), &config.history_filename)?;

    let module = AppModule::builder()
        .with_component_parameters::<TorrentEngineImpl>(TorrentEngineImplParameters {
            session: Some(session),
        })
        .with_component_parameters::<StreamUrlProvider>(StreamUrlProviderParameters {
            http_port: Some(port),
        })
        .with_component_parameters::<TokioTaskSpawner>(TokioTaskSpawnerParameters {
            rt: None,
            handle: Some(tokio::runtime::Handle::current()),
        })
        .with_component_parameters::<RealStorage>(RealStorageParameters {
            state: Some(Mutex::new(storage)),
        })
        .build();

    let torrent: Arc<dyn TorrentPort> = module.resolve();
    let history: Arc<dyn HistoryPort> = module.resolve();
    let spawner: Arc<dyn twatch_core::domain::common::spawner::TaskSpawner> = module.resolve();

    let store = Arc::new(JsonGatewayStore::new(config.config_dir.clone()));
    let gateway = Gateway::new(config.clone(), torrent, history, spawner, store);
    gateway.restore_downloads();

    {
        let gateway = gateway.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(250));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticker.tick().await;
                gateway.tick();
            }
        });
    }

    Ok((gateway, stream))
}

pub(crate) fn server_config(
    bind: SocketAddr,
    web_dir_arg: Option<PathBuf>,
    token: String,
    allow_remote: bool,
) -> ServerConfig {
    ServerConfig { bind, web_dir: crate::token::web_dir(web_dir_arg), token, allow_remote }
}

fn build_services(config: &Config, server: &ServerConfig) -> ServerServices {
    let config_dir = &config.config_dir;
    let plugins = Arc::new(PluginRegistry::load(paths::plugins_dir(config_dir)));
    let covers = Arc::new(CoverService::new(paths::covers_file(config_dir), Arc::clone(&plugins)));
    let repositories = Arc::new(RepositoryClient::new());
    let transcode = Arc::new(TranscodeService::new(paths::transcode_dir(config_dir)));
    let thumbnails = Arc::new(ThumbnailService::new(paths::thumbnails_dir(config_dir)));
    let library_store = Arc::new(LibraryStore::new(paths::library_db_file(config_dir)));
    let local_url = format!("http://127.0.0.1:{}", server.bind.port());
    let tunnel = Arc::new(TunnelManager::new(config_dir, local_url));
    ServerServices { covers, plugins, repositories, transcode, thumbnails, library_store, tunnel }
}

pub(crate) async fn serve(
    listener: TcpListener,
    gateway: Arc<Gateway>,
    stream: StreamService,
    config: &Config,
    server_config: ServerConfig,
) -> Result<()> {
    let state = AppState::from_services(
        gateway,
        Some(stream),
        &server_config,
        build_services(config, &server_config),
    );
    let transcode = Arc::clone(&state.transcode);
    let reaper = Arc::clone(&state.transcode);
    let reaper_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(twatch_engine::transcode::REAPER_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            reaper.reap_idle().await;
        }
    });
    let party = Arc::clone(&state.party);
    let party_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(PARTY_TICK_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            party.tick();
        }
    });
    let tunnel = Arc::clone(&state.tunnel);
    let result = twatch_server::serve(listener, state).await;
    reaper_handle.abort();
    party_handle.abort();
    transcode.stop_all().await;
    tunnel.stop().await;
    result
}
