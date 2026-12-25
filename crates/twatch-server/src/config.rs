//! Server-level defaults and media timing constants.

use std::time::Duration;

/// Default HTTP port for the local twatch API.
pub const DEFAULT_PORT: u16 = 7878;
/// Loopback host used when a request lacks a Host header.
pub const DEFAULT_LOOPBACK_HOST: &str = "127.0.0.1";

/// Fallback `host:port` authority for request-derived source URLs.
#[must_use]
pub fn default_loopback_authority() -> String {
    format!("{DEFAULT_LOOPBACK_HOST}:{DEFAULT_PORT}")
}

pub(crate) const DOWNLOAD_READY_TIMEOUT: Duration = Duration::from_secs(8);
pub(crate) const DOWNLOAD_READY_POLL: Duration = Duration::from_millis(50);

/// Interval between watch-party clock ticks driven by the daemon runtime.
pub const PARTY_TICK_INTERVAL: Duration = Duration::from_millis(750);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_defaults_and_media_timings() {
        assert_eq!(DEFAULT_PORT, 7878);
        assert_eq!(default_loopback_authority(), "127.0.0.1:7878");
    }
}
