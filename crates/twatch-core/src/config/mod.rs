//! Application configuration.
//!
//! Defaults use per-user `XDG` directories.
//! Persisted to `$XDG_CONFIG_HOME/twatch/config.json` by the engine store.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub mod limits;
pub mod paths;
pub mod url;

/// Constructed via defaults or a parsed JSON configuration merged over them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    /// Directory for librqbit/DHT state and legacy stream-cache files
    /// (default: `$XDG_CACHE_HOME/twatch/session`).  New streamed and
    /// downloaded media is stored under [`Self::download_dir`].
    #[serde(default)]
    pub session_path: PathBuf,
    /// Directory for persistent config/history data (default: `$XDG_CONFIG_HOME/twatch`).
    #[serde(default)]
    pub config_dir: PathBuf,
    /// Directory for all downloaded and streamed media
    /// (default: `$XDG_DOWNLOAD_DIR/twatch`).
    #[serde(default)]
    pub download_dir: PathBuf,
    /// Base filename for the history JSON file inside `config_dir` (default: `"history.json"`).
    #[serde(default = "default_history_filename")]
    pub history_filename: String,
    /// Theme name for the web UI (default: `"mono-dark"`).
    #[serde(default = "default_web_theme")]
    pub web_theme: String,
    /// Keep completed downloads seeding unless explicitly disabled.
    #[serde(default = "default_true")]
    pub seed_after_completion: bool,
    /// Global upload cap in KiB/s; zero means unlimited.
    #[serde(default)]
    pub upload_limit_kib: u64,
    /// Target read-ahead buffer per active stream before pacing torrents.
    #[serde(default = "default_stream_buffer_mib")]
    pub stream_buffer_mib: u64,
    /// Stop seeding a torrent once its upload/download ratio reaches this value.
    /// Zero disables the limit.
    #[serde(default)]
    pub seed_ratio_limit: f64,
    /// Enable collaborative watch-party rooms (default off).
    #[serde(default)]
    pub watch_party_enabled: bool,
    /// Use the configured public base URL for invite links.
    #[serde(default)]
    pub public_party_links_enabled: bool,
    /// Optional externally managed public base URL for invite links.
    #[serde(default)]
    pub public_base_url: String,
}

const fn default_true() -> bool {
    true
}

const fn default_stream_buffer_mib() -> u64 {
    limits::STREAM_BUFFER_MIB_DEFAULT
}

fn default_history_filename() -> String {
    paths::HISTORY_FILE.into()
}

fn default_web_theme() -> String {
    "mono-dark".into()
}

impl Default for Config {
    fn default() -> Self {
        let default_pb = PathBuf::default();
        let config_dir = dirs::config_dir().unwrap_or_else(|| default_pb.clone()).join("twatch");
        let download_dir =
            dirs::download_dir().unwrap_or_else(|| default_pb.clone()).join("twatch");
        let cache_dir = dirs::cache_dir().unwrap_or_else(|| default_pb.clone()).join("twatch");

        Self {
            session_path: cache_dir.join("session"),
            config_dir,
            download_dir,
            history_filename: paths::HISTORY_FILE.to_string(),
            web_theme: "mono-dark".to_string(),
            seed_after_completion: true,
            upload_limit_kib: 0,
            stream_buffer_mib: default_stream_buffer_mib(),
            seed_ratio_limit: 0.0,
            watch_party_enabled: false,
            public_party_links_enabled: false,
            public_base_url: String::new(),
        }
    }
}

impl Config {
    /// Parse stored JSON configuration and merge it over built-in defaults.
    ///
    /// Malformed JSON falls back to defaults with a warning.
    #[must_use]
    pub fn from_json(contents: &str) -> Self {
        let default = Self::default();
        match serde_json::from_str::<Config>(contents) {
            Ok(user) => merge_config(default, user),
            Err(error) => {
                tracing::warn!("Config file corrupted, using defaults: {error}");
                default
            }
        }
    }
}

/// Merge a user-supplied config over the built-in defaults: an empty
/// path or string means "not set" and keeps the default.
fn merge_config(default: Config, user: Config) -> Config {
    Config {
        session_path: or_default_path(&user.session_path, &default.session_path),
        config_dir: or_default_path(&user.config_dir, &default.config_dir),
        download_dir: or_default_path(&user.download_dir, &default.download_dir),
        history_filename: or_default_str(&user.history_filename, &default.history_filename),
        web_theme: or_default_str(&user.web_theme, &default.web_theme),
        seed_after_completion: user.seed_after_completion,
        upload_limit_kib: user.upload_limit_kib,
        stream_buffer_mib: if user.stream_buffer_mib == 0 {
            default_stream_buffer_mib()
        } else {
            user.stream_buffer_mib
        },
        seed_ratio_limit: limits::normalize_seed_ratio_limit(user.seed_ratio_limit),
        watch_party_enabled: user.watch_party_enabled,
        public_party_links_enabled: user.public_party_links_enabled,
        public_base_url: user.public_base_url,
    }
}

fn or_default_path(user: &std::path::Path, default: &std::path::Path) -> PathBuf {
    if user.as_os_str().is_empty() { default.to_path_buf() } else { user.to_path_buf() }
}

fn or_default_str(user: &str, default: &str) -> String {
    if user.is_empty() { default.to_string() } else { user.to_string() }
}
