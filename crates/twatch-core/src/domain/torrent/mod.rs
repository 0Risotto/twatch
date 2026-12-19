//! Torrent domain: entities, value objects, and engine ports.

pub mod file_tree;
pub mod ports;

pub use file_tree::FileTree;

/// Stable identity for a torrent URL.
///
/// Magnet links are normalized to their BTIH info hash so the same torrent
/// with different trackers or query parameters dedupes together. Other URLs
/// are trimmed and kept as-is.
#[must_use]
pub fn torrent_identity(url: &str) -> String {
    magnet_info_hash(url)
        .map(|hash| format!("btih:{}", hash.to_ascii_lowercase()))
        .unwrap_or_else(|| url.trim().to_owned())
}

/// Whether two URLs refer to the same torrent.
#[must_use]
pub fn same_torrent(left: &str, right: &str) -> bool {
    torrent_identity(left) == torrent_identity(right)
}

fn magnet_info_hash(url: &str) -> Option<&str> {
    let query = url.trim().strip_prefix("magnet:?")?;
    for part in query.split('&') {
        let Some(value) = part.strip_prefix("xt=urn:btih:") else {
            continue;
        };
        let hash = value.trim();
        let hex = hash.len() == 40 && hash.chars().all(|ch| ch.is_ascii_hexdigit());
        let base32 = hash.len() == 32 && hash.chars().all(|ch| ch.is_ascii_alphanumeric());
        if hex || base32 {
            return Some(hash);
        }
    }
    None
}

/// Opaque handle to a torrent managed by the engine.
///
/// The raw identifier is owned by the adapter; domain code treats
/// the handle as an opaque token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TorrentId(usize);

impl TorrentId {
    /// Wrap an adapter-supplied raw identifier.
    #[must_use]
    pub const fn new(raw: usize) -> Self {
        Self(raw)
    }

    /// Raw adapter identifier.  Used to build local stream URLs.
    #[must_use]
    pub const fn raw(self) -> usize {
        self.0
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TorrentFile {
    pub index: usize,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct TorrentInfo {
    pub name: String,
    pub files: Vec<TorrentFile>,
}

#[derive(Debug, Clone)]
pub struct TorrentStats {
    pub progress: f64,
    pub download_speed: u64,
    pub upload_speed: u64,
    pub peers: usize,
    pub total_size: u64,
    pub downloaded: u64,
    pub uploaded: u64,
}

/// A single entry in the collapsible folder-tree browser list.
#[derive(Debug, Clone)]
pub enum DisplayEntry {
    /// A collapsible subfolder.
    Folder { name: String, depth: usize, expanded: bool },
    /// A regular file from the torrent.
    File { file: TorrentFile, depth: usize },
}

impl DisplayEntry {
    /// Nesting depth of this entry in the tree projection.
    #[must_use]
    pub const fn depth(&self) -> usize {
        match self {
            Self::Folder { depth, .. } | Self::File { depth, .. } => *depth,
        }
    }
}

/// Lifecycle status of a single file within the current session.
///
/// Aggregated from history (`watched` / `downloaded`) and the live
/// download list (`downloading`).  This is the single source of truth
/// used by the presentation layer to derive status badges.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FileStatus {
    pub watched: bool,
    pub downloaded: bool,
    pub downloading: bool,
}

#[cfg(test)]
mod tests {
    use super::{same_torrent, torrent_identity};

    const HASH: &str = "0123456789abcdef0123456789abcdef01234567";

    #[test]
    fn magnet_identity_ignores_trackers_and_case() {
        let first = format!("magnet:?xt=urn:btih:{HASH}&tr=udp%3A%2F%2Fone");
        let second =
            format!("magnet:?xt=urn:btih:{}&dn=Example&tr=udp%3A%2F%2Ftwo", HASH.to_uppercase());
        assert_eq!(torrent_identity(&first), torrent_identity(&second));
        assert!(same_torrent(&first, &second));
        assert_eq!(torrent_identity(&first), format!("btih:{HASH}"));
    }

    #[test]
    fn non_magnets_are_trimmed() {
        assert_eq!(
            torrent_identity(" https://example.com/file.torrent "),
            "https://example.com/file.torrent"
        );
        assert!(!same_torrent("https://example.com/a.torrent", "https://example.com/b.torrent"));
    }
}
