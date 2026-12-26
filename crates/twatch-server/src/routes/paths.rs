//! Canonical server route path templates.
//!
//! Shared by the axum router, the guest allowlist, and server-side URL
//! builders so every exact route string has a single definition.

pub const API_PREFIX: &str = "/api/";

pub const BOOTSTRAP: &str = "/api/bootstrap";
pub const SESSION: &str = "/api/session";
pub const SESSION_PREVIEW: &str = "/api/session/preview";
pub const SESSION_CLOSE: &str = "/api/session/close";
pub const SESSION_FILES_SELECT: &str = "/api/session/files/select";
pub const SESSION_FILES_WATCH: &str = "/api/session/files/watch";
pub const SESSION_FILES_PREWARM: &str = "/api/session/files/prewarm";
pub const SESSION_FILES_DOWNLOAD: &str = "/api/session/files/download";
pub const SESSION_FILES_RENAME: &str = "/api/session/files/rename";
pub const SESSION_FILES: &str = "/api/session/files";
pub const DOWNLOADS: &str = "/api/downloads";
pub const DOWNLOAD_PAUSE: &str = "/api/downloads/{id}/pause";
pub const DOWNLOAD_RESUME: &str = "/api/downloads/{id}/resume";
pub const DOWNLOAD_HEARTBEAT: &str = "/api/downloads/{id}/heartbeat";
pub const DOWNLOAD_RELEASE: &str = "/api/downloads/{id}/release";
pub const DOWNLOAD_SEEDING: &str = "/api/downloads/{id}/seeding";
pub const DOWNLOAD: &str = "/api/downloads/{id}";
pub const LIBRARY: &str = "/api/library";
pub const LIBRARY_GROUPS: &str = "/api/library/groups";
pub const LIBRARY_THUMBNAILS_REFRESH: &str = "/api/library/thumbnails/refresh";
pub const LIBRARY_RESCAN: &str = "/api/library/rescan";
pub const LIBRARY_DELETE: &str = "/api/library/delete";
pub const LIBRARY_THUMBNAIL: &str = "/api/library/{id}/thumbnail";
pub const LIBRARY_ENTRY: &str = "/api/library/{id}";
pub const BOOKS_IMPORT: &str = "/api/books/import";
pub const PLUGINS: &str = "/api/plugins";
pub const PLUGINS_RESCAN: &str = "/api/plugins/rescan";
pub const PLUGIN: &str = "/api/plugins/{id}";
pub const PLUGIN_SETTINGS: &str = "/api/plugins/{id}/settings";
pub const PLUGINS_REPOSITORY_PREVIEW: &str = "/api/plugins/repository/preview";
pub const PLUGINS_REPOSITORY_INSTALL: &str = "/api/plugins/repository/install";
pub const PLUGINS_UI: &str = "/api/plugins/ui";
pub const PLAYBACK: &str = "/api/playback";
pub const CATALOG_ROWS: &str = "/api/catalog/rows";
pub const CATALOG_ROW: &str = "/api/catalog/row";
pub const CATALOG_LOCAL: &str = "/api/catalog/local";
pub const CATALOG_SEARCH: &str = "/api/catalog/search";
pub const CATALOG_ITEM: &str = "/api/catalog/item";
pub const CATALOG_RELEASES: &str = "/api/catalog/releases";
pub const CATALOG_ORIGIN: &str = "/api/catalog/origin";
pub const WATCHLIST: &str = "/api/watchlist";
pub const CONTINUE_WATCHING: &str = "/api/continue-watching";
pub const HISTORY: &str = "/api/history";
pub const HISTORY_DELETE_ENTRIES: &str = "/api/history/delete";
pub const HISTORY_CLEAR: &str = "/api/history/clear";
pub const HISTORY_OPEN: &str = "/api/history/open";
pub const HISTORY_PROGRESS: &str = "/api/history/progress";
pub const PROGRESS_RESET: &str = "/api/progress/reset";
pub const HISTORY_WATCHED: &str = "/api/history/watched";
pub const THEMES: &str = "/api/themes";
pub const CONFIG: &str = "/api/config";
pub const COVERS: &str = "/api/covers";
pub const STREAM_FILE: &str = "/api/stream/{torrent_id}/{file_idx}";
pub const LIBRARY_STREAM: &str = "/api/library/{id}/stream";
pub const EMBEDDED_SUBTITLES: &str = "/api/embedded-subtitles/{kind}/{id}";
pub const EMBEDDED_SUBTITLE: &str = "/api/embedded-subtitles/{kind}/{id}/{stream_index}";
pub const TRANSCODE_DOWNLOAD_META: &str = "/api/transcode/download/{id}/meta";
pub const TRANSCODE_LIBRARY_META: &str = "/api/transcode/library/{id}/meta";
pub const TRANSCODE_DOWNLOAD_STOP: &str = "/api/transcode/download/{id}/stop";
pub const TRANSCODE_DOWNLOAD_LEASE: &str = "/api/transcode/download/{id}/lease";
pub const TRANSCODE_DOWNLOAD_RELEASE: &str = "/api/transcode/download/{id}/release";
pub const TRANSCODE_LIBRARY_STOP: &str = "/api/transcode/library/{id}/stop";
pub const TRANSCODE_LIBRARY_LEASE: &str = "/api/transcode/library/{id}/lease";
pub const TRANSCODE_LIBRARY_RELEASE: &str = "/api/transcode/library/{id}/release";
pub const TRANSCODE_DOWNLOAD_FILE: &str = "/api/transcode/download/{id}/{file}";
pub const TRANSCODE_LIBRARY_FILE: &str = "/api/transcode/library/{id}/{file}";
pub const SUBTITLES: &str = "/api/subtitles/{torrent_id}/{file_idx}";
pub const WS: &str = "/api/ws";
pub const PARTY_CREATE: &str = "/api/party/create";
pub const PARTY_ATTACH: &str = "/api/party/attach";
pub const PARTY_INVITE: &str = "/api/party/invite";
pub const PARTY_JOIN: &str = "/api/party/join";
pub const PARTY_LEAVE: &str = "/api/party/leave";
pub const PARTY_STATE: &str = "/api/party/state";
pub const PARTY_RESCAN_LOCAL: &str = "/api/party/rescan-local";
pub const PARTY_WS: &str = "/api/party/ws";
pub use twatch_core::domain::common::routes::{
    PARTY_GUEST_JOIN, PARTY_GUEST_LEAVE, PARTY_GUEST_WS,
};
pub const TUNNEL_STATUS: &str = "/api/tunnel/status";
pub const TUNNEL_START: &str = "/api/tunnel/start";
pub const TUNNEL_STOP: &str = "/api/tunnel/stop";
pub const SYSTEM_OPEN_FOLDER: &str = "/api/system/open-folder";
pub const HEALTH: &str = "/api/health";

pub const ROOT: &str = "/";
pub const ASSETS: &str = "/assets/{*path}";
pub const FAVICON: &str = "/favicon.svg";
pub const THEME_BOOT: &str = "/theme-boot.js";
pub const LOGO: &str = "/tv_ghost_logo.svg";
