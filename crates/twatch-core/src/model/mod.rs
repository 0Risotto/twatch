//! Compatibility re-exports of pure domain types.
//!
//! New code should import from [`crate::domain`] directly.

pub use crate::domain::common::{fuzzy_match, validate_torrent_input};
pub use crate::domain::history::{HistoryEntry, display_name};
pub use crate::domain::torrent::file_tree::entry_matches;
pub use crate::domain::torrent::{
    DisplayEntry, FileStatus, FileTree, TorrentFile, TorrentId, TorrentInfo, TorrentStats,
};
