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

pub(crate) const TRANSCODE_START_TIMEOUT: Duration = Duration::from_secs(45);
pub(crate) const TRANSCODE_POLL_INTERVAL: Duration = Duration::from_millis(30);
pub(crate) const TRANSCODE_SESSION_IDLE_TTL: Duration = Duration::from_secs(90);
pub(crate) const TRANSCODE_CLIENT_LEASE_TTL: Duration = Duration::from_secs(120);
pub(crate) const TRANSCODE_PROBE_TTL: Duration = Duration::from_secs(30 * 60);
pub(crate) const TRANSCODE_MAX_PROBE_CACHE: usize = 256;
/// Keep the number of concurrent ffmpeg jobs bounded.  Multi-stream playback
/// can legitimately need several sessions from one torrent or across tabs;
/// older idle sessions are still evicted first.
pub(crate) const TRANSCODE_MAX_SESSIONS: usize = 4;
/// Keep the probe deadline below the client's metadata timeout so a failed
/// startup probe can be retried without aborting an in-flight request.
pub(crate) const TRANSCODE_PROBE_TIMEOUT: Duration = Duration::from_secs(8);

pub(crate) const SUBTITLE_PROBE_TIMEOUT: Duration = Duration::from_secs(40);
pub(crate) const SUBTITLE_EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) const DOWNLOAD_READY_TIMEOUT: Duration = Duration::from_secs(8);
pub(crate) const DOWNLOAD_READY_POLL: Duration = Duration::from_millis(50);

pub(crate) const TRANSCODE_REAPER_INTERVAL: Duration = Duration::from_secs(15);
pub(crate) const PARTY_TICK_INTERVAL: Duration = Duration::from_millis(750);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_defaults_and_media_timings() {
        assert_eq!(DEFAULT_PORT, 7878);
        assert_eq!(default_loopback_authority(), "127.0.0.1:7878");
        assert_eq!(TRANSCODE_START_TIMEOUT, Duration::from_secs(45));
        assert_eq!(TRANSCODE_SESSION_IDLE_TTL, Duration::from_secs(90));
        assert_eq!(TRANSCODE_CLIENT_LEASE_TTL, Duration::from_secs(120));
        assert_eq!(TRANSCODE_PROBE_TIMEOUT, Duration::from_secs(8));
        assert_eq!(SUBTITLE_PROBE_TIMEOUT, Duration::from_secs(40));
        assert_eq!(SUBTITLE_EXTRACT_TIMEOUT, Duration::from_secs(30));
    }
}
