//! Runtime configuration for the gateway HTTP server.

use std::net::SocketAddr;
use std::path::PathBuf;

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
