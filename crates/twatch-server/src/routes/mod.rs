//! REST API routes.

mod books;
mod continue_watching;
mod covers;
mod downloads;
mod dto;
mod embedded_subtitles;
mod history;
mod library;
pub(crate) mod local_catalog;
mod party;
pub(crate) mod paths;
mod playback;
mod plugins;
mod session;
mod settings;
mod transcode;
mod tunnel;
mod watchlist;

pub use books::{ImportBookRequest, import_book};
pub use continue_watching::continue_watching;
pub use covers::covers;
pub use downloads::{
    ResumeDownloadQuery, delete_downloads, downloads, heartbeat_download, pause_download,
    release_download_stream, resume_download, set_download_seeding,
};
pub use dto::{
    AttachPartyMediaRequest, ConfigPatch, ContinueWatchingItem, CoverBatchRequest, CoverItem,
    CreatePartyRequest, DeleteDownloadsRequest, DeleteFilesRequest, DownloadRequest,
    GuestJoinRequest, GuestLeaveRequest, Health, HistoryDeleteRequest, HistoryEntryDto,
    HistoryUpdateRequest, InvitePartyRequest, JoinPartyRequest, LeavePartyRequest, OkResponse,
    OpenFolderRequest, PreviewRequest, ProgressRequest, ProgressResetRequest, RenameFileRequest,
    SeedingRequest, SelectFilesRequest, TunnelStartRequest, WatchRequest,
};
pub use embedded_subtitles::{
    EmbeddedSubtitle, EmbeddedSubtitleParams, embedded_subtitle, embedded_subtitles,
};
pub use history::{delete_history_entries, history, reset_progress, save_progress, update_history};
pub use library::{
    DeleteLibraryRequest, delete_library_files, library, library_groups, library_thumbnail,
    refresh_library_thumbnails, rescan_library,
};
pub use party::{
    JoinPartyResponse, PartyInviteResponse, PartyStateResponse, PartyWsInput, PartyWsQuery,
    attach_party_media, create_party, guest_join, guest_leave, guest_ws, invite_party, join_party,
    leave_party, party_state, party_ws, rescan_local_party,
};
pub use playback::{playback, plugin_ui};
pub use plugins::{
    CatalogItemParams, CatalogLocalParams, CatalogOriginRequest, CatalogRowParams,
    CatalogSearchParams, InstallPluginsRequest, PluginEnabledRequest, PluginSettingsRequest,
    RepositoryRequest, catalog_item, catalog_local, catalog_releases, catalog_row, catalog_rows,
    catalog_search, get_plugin_settings, install_plugins, list_plugins, preview_repository,
    put_plugin_settings, record_catalog_origin, remove_plugin, rescan_plugins, set_plugin_enabled,
};
pub use session::{
    bootstrap, close_session, delete_files, download_files, preview, rename_file, select_files,
    session, watch_file,
};
pub use settings::{config, open_folder_handler, patch_config, themes};
pub use transcode::{
    TranscodeLeaseRequest, TranscodeMeta, TranscodeParams, lease_transcode, release_transcode,
    stop_transcode, transcode_file, transcode_meta,
};
pub use tunnel::{start_tunnel, stop_tunnel, tunnel_status};
pub use watchlist::{
    AddWatchlistRequest, RemoveWatchlistRequest, add_to_watchlist, remove_from_watchlist, watchlist,
};

use axum::Json;

pub async fn health() -> Json<Health> {
    Json(Health { ok: true, version: env!("CARGO_PKG_VERSION") })
}
