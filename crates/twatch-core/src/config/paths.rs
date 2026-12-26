//! Documented on-disk layout for twatch data files and directories.
//!
//! Pure path construction: these helpers never touch the filesystem.

use std::path::{Path, PathBuf};

/// Main configuration file.
pub const CONFIG_FILE: &str = "config.json";
/// Temporary file used while saving the configuration.
pub const CONFIG_TMP: &str = "config.tmp";
/// Durable download list.
pub const DOWNLOADS_FILE: &str = "downloads.json";
/// Default history file name.
pub const HISTORY_FILE: &str = "history.json";
/// Local library playback progress.
pub const LOCAL_PROGRESS_FILE: &str = "local-progress.json";
/// Persisted catalog origins.
pub const CATALOG_ORIGINS_FILE: &str = "catalog-origins.json";
/// Saved catalog items in the user's watchlist.
pub const WATCHLIST_FILE: &str = "watchlist.json";
/// Cover-art cache.
pub const COVERS_FILE: &str = "covers.json";
/// SQLite library index.
pub const LIBRARY_DB_FILE: &str = "library.db";
/// Cached local-library thumbnails.
pub const THUMBNAILS_DIR: &str = "thumbnails";
/// Temporary HLS transcoding output.
pub const TRANSCODE_DIR: &str = "transcode";
/// Installed local plugins.
pub const PLUGINS_DIR: &str = "plugins";
/// Tunnel adapter sidecars.
pub const TUNNELS_DIR: &str = "tunnels";
/// Saved tunnel adapter configuration.
pub const TUNNEL_CONFIG_FILE: &str = "tunnel-config.json";
/// Imported book files.
pub const BOOKS_DIR: &str = "books";
/// Managed tree for downloaded and streamed torrent media.
pub const MEDIA_DIR: &str = "media";
/// Persisted daemon API token.
pub const TOKEN_FILE: &str = "server-token";
/// Single-instance daemon lock.
pub const LOCK_FILE: &str = "twatchd.lock";
/// Running daemon URL discovery file.
pub const RUNNING_URL_FILE: &str = "twatchd.url";
/// DHT persistence state.
pub const DHT_FILE: &str = "dht.json";

/// Path to the configuration file inside `config_dir`.
#[must_use]
pub fn config_file(config_dir: &Path) -> PathBuf {
    config_dir.join(CONFIG_FILE)
}

/// Path to the temporary configuration file inside `config_dir`.
#[must_use]
pub fn config_tmp(config_dir: &Path) -> PathBuf {
    config_dir.join(CONFIG_TMP)
}

/// Path to the history store inside `config_dir`.
#[must_use]
pub fn history_file(config_dir: &Path, history_filename: &str) -> PathBuf {
    config_dir.join(history_filename)
}

/// Path to the durable download list inside `config_dir`.
#[must_use]
pub fn downloads_file(config_dir: &Path) -> PathBuf {
    config_dir.join(DOWNLOADS_FILE)
}

/// Path to the local playback progress store inside `config_dir`.
#[must_use]
pub fn local_progress_file(config_dir: &Path) -> PathBuf {
    config_dir.join(LOCAL_PROGRESS_FILE)
}

/// Path to the catalog origins store inside `config_dir`.
#[must_use]
pub fn catalog_origins_file(config_dir: &Path) -> PathBuf {
    config_dir.join(CATALOG_ORIGINS_FILE)
}

/// Path to the watchlist store inside `config_dir`.
#[must_use]
pub fn watchlist_file(config_dir: &Path) -> PathBuf {
    config_dir.join(WATCHLIST_FILE)
}

/// Path to the cover cache inside `config_dir`.
#[must_use]
pub fn covers_file(config_dir: &Path) -> PathBuf {
    config_dir.join(COVERS_FILE)
}

/// Path to the SQLite library index inside `config_dir`.
#[must_use]
pub fn library_db_file(config_dir: &Path) -> PathBuf {
    config_dir.join(LIBRARY_DB_FILE)
}

/// Path to the thumbnail cache directory inside `config_dir`.
#[must_use]
pub fn thumbnails_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(THUMBNAILS_DIR)
}

/// Path to the transcode scratch directory inside `config_dir`.
#[must_use]
pub fn transcode_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(TRANSCODE_DIR)
}

/// Path to the plugin directory inside `config_dir`.
#[must_use]
pub fn plugins_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(PLUGINS_DIR)
}

/// Path to the tunnel adapters directory inside `config_dir`.
#[must_use]
pub fn tunnels_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(TUNNELS_DIR)
}

/// Path to the saved tunnel configuration inside `config_dir`.
#[must_use]
pub fn tunnel_config_file(config_dir: &Path) -> PathBuf {
    config_dir.join(TUNNEL_CONFIG_FILE)
}

/// Path to the imported-books directory inside `download_dir`.
#[must_use]
pub fn books_dir(download_dir: &Path) -> PathBuf {
    download_dir.join(BOOKS_DIR)
}

/// Path to the managed torrent-media directory inside `download_dir`.
#[must_use]
pub fn media_dir(download_dir: &Path) -> PathBuf {
    download_dir.join(MEDIA_DIR)
}

/// Path to the persisted daemon token inside `config_dir`.
#[must_use]
pub fn token_file(config_dir: &Path) -> PathBuf {
    config_dir.join(TOKEN_FILE)
}

/// Path to the daemon lock file inside `config_dir`.
#[must_use]
pub fn lock_file(config_dir: &Path) -> PathBuf {
    config_dir.join(LOCK_FILE)
}

/// Path to the running daemon URL file inside `config_dir`.
#[must_use]
pub fn running_url_file(config_dir: &Path) -> PathBuf {
    config_dir.join(RUNNING_URL_FILE)
}

/// Path to the DHT state file inside `session_path`.
#[must_use]
pub fn dht_file(session_path: &Path) -> PathBuf {
    session_path.join(DHT_FILE)
}
