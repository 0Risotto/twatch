//! Catalog entities shared by the local library and plugin sources.
//!
//! A catalog item describes *what* something is.  A [`CatalogRelease`]
//! describes one place a copy can be obtained.  Playback remains a separate
//! contract (`MediaDescriptor`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Maximum number of catalog items requested from one plugin page.
pub const CATALOG_PAGE_LIMIT: u32 = 50;

/// The kind of media represented by a catalog item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MediaType {
    Movie,
    Series,
    Anime,
    Book,
    Music,
    Game,
}

impl MediaType {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Series => "series",
            Self::Anime => "anime",
            Self::Book => "book",
            Self::Music => "music",
            Self::Game => "game",
        }
    }
}

/// Artwork URLs supplied by a plugin.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Artwork {
    #[serde(default)]
    pub poster: Option<String>,
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub logo: Option<String>,
}

/// A season/episode entry for series and anime.
///
/// `id` is an opaque plugin-local reference. `season`, `episode`, and
/// `absolute_number` are normalized identities so release providers can match
/// an episode without knowing how the metadata plugin labels it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogEpisode {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub season: Option<u16>,
    #[serde(default)]
    pub episode: Option<u16>,
    #[serde(default)]
    pub absolute_number: Option<u16>,
    #[serde(default)]
    pub released: Option<String>,
    /// Optional artwork for the episode (usually a 16:9 still).
    #[serde(default)]
    pub thumbnail: Option<String>,
    /// Optional episode summary.
    #[serde(default)]
    pub description: Option<String>,
}

/// A request for artwork matching an optional title and media kind.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverQuery {
    pub title: String,
    #[serde(default)]
    pub kind: String,
}

/// Artwork resolved by a cover provider plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Cover {
    /// The original request title, so a batch client can map responses back.
    pub query: String,
    /// The matched title supplied by the plugin.
    pub title: String,
    pub url: Option<String>,
    /// The plugin ID that supplied this cover.
    pub provider: String,
    pub year: Option<u32>,
    pub kind: String,
}

/// Artwork returned by a cover provider plugin.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverCandidate {
    #[serde(default)]
    pub title: Option<String>,
    pub url: String,
    #[serde(default)]
    pub year: Option<u32>,
    #[serde(default)]
    pub kind: Option<String>,
}

/// Response returned by a cover provider plugin.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverResponse {
    #[serde(default)]
    pub cover: Option<CoverCandidate>,
}

/// A track entry for music releases.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogTrack {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub track_number: Option<u16>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub duration_ms: Option<u64>,
}

/// A normalized media item returned by a plugin or the local library.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogItem {
    /// Plugin-local item ID. The host attaches [`Self::plugin_id`].
    pub id: String,
    #[serde(default)]
    pub plugin_id: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub year: Option<u16>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub genres: Vec<String>,
    /// Opaque identifier schemes defined by plugins. The host never interprets
    /// scheme names; they are passed through for other plugins to consume.
    #[serde(default)]
    pub external_ids: BTreeMap<String, String>,
    #[serde(default)]
    pub artwork: Artwork,
    #[serde(default)]
    pub episodes: Vec<CatalogEpisode>,
    #[serde(default)]
    pub tracks: Vec<CatalogTrack>,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub artists: Vec<String>,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub isbn: Option<String>,
    /// Free-form plugin metadata. Values are strings so the model stays simple.
    #[serde(default)]
    pub metadata: BTreeMap<String, String>,
}

/// Where a release can be obtained.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ReleaseSource {
    Torrent,
    Http,
    Local,
}

impl ReleaseSource {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Torrent => "torrent",
            Self::Http => "http",
            Self::Local => "local",
        }
    }
}

/// One downloadable or playable source for a catalog item.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogRelease {
    pub id: String,
    #[serde(default)]
    pub plugin_id: String,
    pub item_id: String,
    #[serde(default)]
    pub episode_id: Option<String>,
    pub title: String,
    pub source: ReleaseSource,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub size: Option<u64>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub seeders: Option<u64>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub leechers: Option<u64>,
    #[serde(default)]
    pub magnet: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    /// Optional hint for a multi-file release: the file index to open.
    #[serde(default)]
    pub file_index: Option<u32>,
    /// Optional hint for a multi-file release: the file name to open.
    #[serde(default)]
    pub filename: Option<String>,
}

/// Recorded link between a local media file and the catalog item it came from.
///
/// The host stores only provider-neutral catalog snapshots and opaque local
/// file names; matching and merging happen without interpreting any plugin's
/// identity scheme.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogOrigin {
    pub url: String,
    pub filename: String,
    pub item: CatalogItem,
    #[serde(default)]
    pub episode_id: Option<String>,
}

/// Search request sent to a plugin.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogSearchRequest {
    pub query: String,
    pub types: Vec<MediaType>,
    pub page: u32,
    pub limit: u32,
}

/// One page of catalog items.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogItemPage {
    #[serde(default)]
    pub items: Vec<CatalogItem>,
    #[serde(default)]
    pub next_page: Option<u32>,
}

/// One page of releases for an item or episode.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogReleasePage {
    #[serde(default)]
    pub releases: Vec<CatalogRelease>,
}

/// Request for a full catalog item.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogItemRequest {
    pub id: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
}

/// Request for one manifest-declared catalog row.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogRowRequest {
    pub catalog_id: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
    pub page: u32,
    #[serde(default)]
    pub query: Option<String>,
}

/// Full item response from a plugin.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogItemResponse {
    #[serde(default)]
    pub item: Option<CatalogItem>,
}

/// Normalized episode coordinates passed alongside opaque provider references.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogEpisodeContext {
    #[serde(default)]
    pub season: Option<u16>,
    #[serde(default)]
    pub episode: Option<u16>,
    #[serde(default)]
    pub absolute_number: Option<u16>,
}

/// Request for releases attached to a catalog item or episode.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogReleaseRequest {
    pub id: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
    #[serde(default)]
    pub episode_id: Option<String>,
    /// Opaque identifier schemes published by the metadata provider.
    #[serde(default)]
    pub identifiers: BTreeMap<String, String>,
    /// Normalized episode identity when a specific episode was selected.
    #[serde(default)]
    pub episode: Option<CatalogEpisodeContext>,
}

/// A plugin that failed during an aggregate request.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogFailure {
    pub plugin_id: String,
    pub message: String,
}

/// Status of one plugin queried during aggregate search.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogPluginStatus {
    pub plugin_id: String,
    pub ok: bool,
    pub duration_ms: u32,
    pub item_count: usize,
    pub timed_out: bool,
    #[serde(default)]
    pub message: Option<String>,
}

/// Aggregated search response. Local results can be added by the caller later.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogSearchResponse {
    #[serde(default)]
    pub items: Vec<CatalogItem>,
    #[serde(default)]
    pub failures: Vec<CatalogFailure>,
    #[serde(default)]
    pub next_page: Option<u32>,
    #[serde(default)]
    pub plugin_statuses: Vec<CatalogPluginStatus>,
}

/// Catalog row declared by a plugin manifest.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogRow {
    pub plugin_id: String,
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
}
