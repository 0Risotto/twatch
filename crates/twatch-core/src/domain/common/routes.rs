//! Shared HTTP route path builders and parsers.
//!
//! These paths are part of the wire contract between the server, the gateway
//! snapshots, and the web/desktop clients.  Keep the exact strings stable.

/// Prefix for direct torrent stream paths.
pub const API_STREAM_PREFIX: &str = "/api/stream/";
/// Prefix for local library stream paths.
pub const LIBRARY_STREAM_PREFIX: &str = "/api/library/";
/// Prefix for download transcode paths.
pub const TRANSCODE_DOWNLOAD_PREFIX: &str = "/api/transcode/download/";
/// Prefix for local-library transcode paths.
pub const TRANSCODE_LIBRARY_PREFIX: &str = "/api/transcode/library/";
/// Prefix for embedded-subtitle paths.
pub const EMBEDDED_SUBTITLE_PREFIX: &str = "/api/embedded-subtitles/";
/// Health check route used by tunnel adapters and the server.
pub const HEALTH: &str = "/api/health";
/// Outbound guest watch-party routes used by the client adapter.
pub const PARTY_GUEST_JOIN: &str = "/api/party/guest/join";
pub const PARTY_GUEST_LEAVE: &str = "/api/party/guest/leave";
pub const PARTY_GUEST_WS: &str = "/api/party/guest/ws";

/// Build the direct stream path for a torrent file.
#[must_use]
pub fn api_stream_path(torrent_id: usize, file_index: usize) -> String {
    format!("{API_STREAM_PREFIX}{torrent_id}/{file_index}")
}

/// Build the direct stream path for a local library entry.
#[must_use]
pub fn library_stream_path(id: &str) -> String {
    format!("{LIBRARY_STREAM_PREFIX}{id}/stream")
}

/// Whether `path` points at a local library stream endpoint.
#[must_use]
pub fn is_library_stream_path(path: &str) -> bool {
    path.starts_with(LIBRARY_STREAM_PREFIX)
}

/// Build the HLS playlist path for a download transcode session.
#[must_use]
pub fn transcode_download_playlist_path(id: u64) -> String {
    format!("{TRANSCODE_DOWNLOAD_PREFIX}{id}/index.m3u8")
}

/// Build the HLS playlist path for a local-library transcode session.
#[must_use]
pub fn transcode_library_playlist_path(id: &str) -> String {
    format!("{TRANSCODE_LIBRARY_PREFIX}{id}/index.m3u8")
}

/// Build the path for one embedded subtitle track.
#[must_use]
pub fn embedded_subtitle_path(kind: &str, id: &str, stream_index: usize) -> String {
    format!("{EMBEDDED_SUBTITLE_PREFIX}{kind}/{id}/{stream_index}")
}

/// Parse a canonical direct stream path into its raw torrent and file segments.
///
/// Returns `None` unless the path is exactly `/api/stream/<digits>/<digits>`
/// (with any number of leading slashes ignored, matching the historical
/// transcode cache-key parser).
#[must_use]
pub fn parse_stream_path(stream_path: &str) -> Option<(&str, &str)> {
    let normalized = stream_path.trim_start_matches('/');
    let rest = normalized.strip_prefix(API_STREAM_PREFIX.trim_start_matches('/'))?;
    let mut parts = rest.split('/');
    let (Some(torrent), Some(file), None) = (parts.next(), parts.next(), parts.next()) else {
        return None;
    };
    (torrent.chars().all(|ch| ch.is_ascii_digit()) && file.chars().all(|ch| ch.is_ascii_digit()))
        .then_some((torrent, file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_canonical_paths() {
        assert_eq!(api_stream_path(7, 0), "/api/stream/7/0");
        assert_eq!(library_stream_path("cache-abc"), "/api/library/cache-abc/stream");
        assert_eq!(transcode_download_playlist_path(7), "/api/transcode/download/7/index.m3u8");
        assert_eq!(
            transcode_library_playlist_path("cache-abc"),
            "/api/transcode/library/cache-abc/index.m3u8"
        );
        assert_eq!(
            embedded_subtitle_path("download", "7", 2),
            "/api/embedded-subtitles/download/7/2"
        );
        assert!(is_library_stream_path("/api/library/cache-abc/stream"));
        assert!(!is_library_stream_path("/api/stream/7/0"));
    }

    #[test]
    fn parses_direct_stream_paths() {
        assert_eq!(parse_stream_path("/api/stream/7/0"), Some(("7", "0")));
        assert_eq!(parse_stream_path("///api/stream/7/0"), Some(("7", "0")));
        assert_eq!(parse_stream_path("/api/stream/007/0"), Some(("007", "0")));
        assert_eq!(parse_stream_path("/api/stream/7/0/extra"), None);
        assert_eq!(parse_stream_path("/api/stream/7/x"), None);
        assert_eq!(parse_stream_path("/api/library/example/stream"), None);
    }
}
