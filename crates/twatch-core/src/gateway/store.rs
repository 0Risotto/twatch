//! Persistence port used by the application gateway.

use anyhow::Result;

use crate::config::Config;

/// JSON state files owned by the gateway.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GatewayStateFile {
    Downloads,
    LocalProgress,
    CatalogOrigins,
    Watchlist,
}

/// Storage adapter boundary for config and durable gateway state.
pub trait GatewayStore: Send + Sync {
    fn save_config(&self, config: &Config) -> Result<()>;
    fn read_state(&self, file: GatewayStateFile) -> Option<String>;
    fn write_state(&self, file: GatewayStateFile, contents: &str) -> Result<()>;
}
