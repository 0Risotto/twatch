//! Shared librqbit session construction and connection defaults.
//!
//! Centralizes the peer timeouts used by both the daemon's session and each
//! `AddTorrentOptions` constructed by the torrent engine.

use std::sync::Arc;
use std::time::Duration;

use twatch_core::config::{Config, paths};

/// Timeout for establishing a peer connection.
pub const PEER_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
/// Timeout for peer socket reads and writes.
pub const PEER_READ_WRITE_TIMEOUT: Duration = Duration::from_secs(15);
/// Keep-alive interval for peer connections.
pub const PEER_KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(25);

/// Shared librqbit peer connection options.
#[must_use]
pub fn peer_connection_options() -> librqbit::PeerConnectionOptions {
    librqbit::PeerConnectionOptions {
        connect_timeout: Some(PEER_CONNECT_TIMEOUT),
        read_write_timeout: Some(PEER_READ_WRITE_TIMEOUT),
        keep_alive_interval: Some(PEER_KEEP_ALIVE_INTERVAL),
        max_request_window: None,
    }
}

/// Shared librqbit connection options with peer defaults.
#[must_use]
pub fn connection_options() -> librqbit::ConnectionOptions {
    librqbit::ConnectionOptions { peer_opts: Some(peer_connection_options()), ..Default::default() }
}

/// Create the daemon's librqbit session with persisted DHT state.
///
/// Streams and batch downloads share one durable output root.  librqbit keeps
/// a single handle (and one output folder) per info hash, so using the
/// downloads directory for both avoids surprise cache/downloads splits when a
/// stream and a download share the same torrent.
pub async fn create(config: &Config) -> anyhow::Result<Arc<librqbit::Session>> {
    librqbit::Session::new_with_opts(
        config.download_dir.clone(),
        librqbit::SessionOptions {
            dht: Some(librqbit::DhtSessionConfig {
                persistence: Some(librqbit::dht::DhtPersistenceConfig {
                    config_filename: Some(paths::dht_file(&config.session_path)),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            fastresume: true,
            listen: Some(librqbit::ListenerOptions {
                enable_upnp_port_forwarding: true,
                ..Default::default()
            }),
            concurrent_init_limit: Some(8),
            connect: Some(connection_options()),
            ..Default::default()
        },
    )
    .await
}
