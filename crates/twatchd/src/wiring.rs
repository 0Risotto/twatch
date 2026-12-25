//! Composition-root wiring for the daemon.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result};
use shaku::HasComponent;

use twatch_core::config::Config;
use twatch_core::domain::history::ports::HistoryPort;
use twatch_core::domain::torrent::ports::TorrentPort;
use twatch_core::gateway::Gateway;
use twatch_engine::module::AppModule;
use twatch_engine::service::storage::{RealStorage, RealStorageParameters, StorageState};
use twatch_engine::service::task::{TokioTaskSpawner, TokioTaskSpawnerParameters};
use twatch_engine::service::torrent::{
    StreamUrlProvider, StreamUrlProviderParameters, TorrentEngineImpl, TorrentEngineImplParameters,
};
use twatch_engine::stream::StreamService;
use twatch_server::state::ServerConfig;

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

    let gateway = Gateway::new(config.clone(), torrent, history, spawner);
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
