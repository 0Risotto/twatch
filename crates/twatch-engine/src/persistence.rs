//! Atomic JSON persistence and the production gateway state store.

use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Serialize;

use twatch_core::config::{Config, paths};
use twatch_core::gateway::{GatewayStateFile, GatewayStore};

/// Error context strings used by [`write_json_atomic`].
#[derive(Debug, Clone, Copy)]
pub struct AtomicJsonContext {
    pub serialize: &'static str,
    /// When set, create the target's parent directory using this error context.
    pub create_dir: Option<&'static str>,
    pub open_temp: &'static str,
    pub write: &'static str,
    pub flush: &'static str,
    pub rename: &'static str,
}

fn write_text_atomic(path: &Path, contents: &str, context: &AtomicJsonContext) -> Result<()> {
    if let Some(message) = context.create_dir
        && let Some(parent) = path.parent()
    {
        std::fs::create_dir_all(parent).context(message)?;
    }
    let tmp = path.with_extension("tmp");
    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)
            .context(context.open_temp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600)).ok();
        }
        file.write_all(contents.as_bytes()).context(context.write)?;
        file.flush().context(context.flush)?;
    }
    std::fs::rename(&tmp, path).context(context.rename)?;
    Ok(())
}

/// Atomically persist `value` as pretty-printed JSON at `path`.
pub fn write_json_atomic<T: Serialize + ?Sized>(
    path: &Path,
    value: &T,
    context: &AtomicJsonContext,
) -> Result<()> {
    let json = serde_json::to_string_pretty(value).context(context.serialize)?;
    write_text_atomic(path, &json, context)
}

const CONFIG_CONTEXT: AtomicJsonContext = AtomicJsonContext {
    serialize: "Failed to serialize config",
    create_dir: Some("Failed to create config directory"),
    open_temp: "Failed to open temp config file",
    write: "Failed to write config",
    flush: "Failed to flush config",
    rename: "Failed to rename config file",
};

const GATEWAY_STATE_CONTEXT: AtomicJsonContext = AtomicJsonContext {
    serialize: "Failed to serialize downloads",
    create_dir: Some("Failed to create download state directory"),
    open_temp: "Failed to open download state file",
    write: "Failed to write download state",
    flush: "Failed to flush download state",
    rename: "Failed to replace download state",
};

/// Load configuration from `config_dir/config.json`, merging with defaults.
#[must_use]
pub fn load_config_from(config_dir: &Path) -> Config {
    std::fs::read_to_string(paths::config_file(config_dir))
        .map(|contents| Config::from_json(&contents))
        .unwrap_or_default()
}

/// Load configuration from the default per-user config directory.
#[must_use]
pub fn load_config() -> Config {
    load_config_from(&Config::default().config_dir)
}

/// Atomically persist a configuration snapshot.
pub fn save_config(config: &Config) -> Result<()> {
    write_json_atomic(&paths::config_file(&config.config_dir), config, &CONFIG_CONTEXT)
}

/// JSON-file implementation of [`GatewayStore`] rooted at `config_dir`.
pub struct JsonGatewayStore {
    config_dir: PathBuf,
}

impl JsonGatewayStore {
    #[must_use]
    pub fn new(config_dir: PathBuf) -> Self {
        Self { config_dir }
    }

    fn state_path(&self, file: GatewayStateFile) -> PathBuf {
        match file {
            GatewayStateFile::Downloads => paths::downloads_file(&self.config_dir),
            GatewayStateFile::LocalProgress => paths::local_progress_file(&self.config_dir),
            GatewayStateFile::CatalogOrigins => paths::catalog_origins_file(&self.config_dir),
            GatewayStateFile::Watchlist => paths::watchlist_file(&self.config_dir),
        }
    }
}

impl GatewayStore for JsonGatewayStore {
    fn save_config(&self, config: &Config) -> Result<()> {
        save_config(config)
    }

    fn read_state(&self, file: GatewayStateFile) -> Option<String> {
        std::fs::read_to_string(self.state_path(file)).ok()
    }

    fn write_state(&self, file: GatewayStateFile, contents: &str) -> Result<()> {
        write_text_atomic(&self.state_path(file), contents, &GATEWAY_STATE_CONTEXT)
    }
}
