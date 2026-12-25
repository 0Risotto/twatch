//! HTTP/WebSocket API server for twatch.
//!
//! The daemon owns the engine; this crate exposes it to the SPA over a
//! local-first API.  The SPA is static: Rust serves the built assets.

pub mod auth;
pub mod config;
pub mod error;
pub mod library_store;
pub mod media;
pub mod routes;
pub mod state;
pub mod static_files;
pub mod stream;
pub mod subtitles;
pub mod thumbnails;
pub mod transcode;
pub mod tunnel;
pub mod ws;

use std::sync::Arc;

use axum::Router;
use axum::middleware;
use axum::routing::{delete, get, patch, post, put};
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;

use twatch_core::gateway::Gateway;
use twatch_engine::stream::StreamService;

use crate::routes::paths;
use crate::state::{AppState, ServerConfig};

/// Build the complete application router.
pub fn router(state: AppState) -> Router {
    let protected = Router::new()
        .route(paths::BOOTSTRAP, get(routes::bootstrap))
        .route(paths::SESSION, get(routes::session))
        .route(paths::SESSION_PREVIEW, post(routes::preview))
        .route(paths::SESSION_CLOSE, post(routes::close_session))
        .route(paths::SESSION_FILES_SELECT, post(routes::select_files))
        .route(paths::SESSION_FILES_WATCH, post(routes::watch_file))
        .route(paths::SESSION_FILES_PREWARM, post(routes::prewarm_file))
        .route(paths::SESSION_FILES_DOWNLOAD, post(routes::download_files))
        .route(paths::SESSION_FILES_RENAME, patch(routes::rename_file))
        .route(paths::SESSION_FILES, delete(routes::delete_files))
        .route(paths::DOWNLOADS, get(routes::downloads))
        .route(paths::DOWNLOAD_PAUSE, post(routes::pause_download))
        .route(paths::DOWNLOAD_RESUME, post(routes::resume_download))
        .route(paths::DOWNLOAD_HEARTBEAT, post(routes::heartbeat_download))
        .route(paths::DOWNLOAD_RELEASE, post(routes::release_download_stream))
        .route(paths::DOWNLOAD_SEEDING, post(routes::set_download_seeding))
        .route(paths::DOWNLOAD, delete(routes::remove_download))
        .route(paths::LIBRARY, get(routes::library))
        .route(paths::LIBRARY_GROUPS, get(routes::library_groups))
        .route(paths::LIBRARY_THUMBNAILS_REFRESH, post(routes::refresh_library_thumbnails))
        .route(paths::LIBRARY_RESCAN, post(routes::rescan_library))
        .route(paths::LIBRARY_DELETE, post(routes::delete_library_files))
        .route(paths::LIBRARY_THUMBNAIL, get(routes::library_thumbnail))
        .route(paths::LIBRARY_ENTRY, delete(routes::delete_library))
        .route(paths::BOOKS_IMPORT, post(routes::import_book))
        .route(paths::PLUGINS, get(routes::list_plugins))
        .route(paths::PLUGINS_RESCAN, post(routes::rescan_plugins))
        .route(paths::PLUGIN, patch(routes::set_plugin_enabled))
        .route(paths::PLUGIN, delete(routes::remove_plugin))
        .route(paths::PLUGIN_SETTINGS, get(routes::get_plugin_settings))
        .route(paths::PLUGIN_SETTINGS, put(routes::put_plugin_settings))
        .route(paths::PLUGINS_REPOSITORY_PREVIEW, post(routes::preview_repository))
        .route(paths::PLUGINS_REPOSITORY_INSTALL, post(routes::install_plugins))
        .route(paths::PLUGINS_UI, get(routes::plugin_ui))
        .route(paths::PLAYBACK, get(routes::playback))
        .route(paths::CATALOG_ROWS, get(routes::catalog_rows))
        .route(paths::CATALOG_ROW, get(routes::catalog_row))
        .route(paths::CATALOG_LOCAL, get(routes::catalog_local))
        .route(paths::CATALOG_SEARCH, get(routes::catalog_search))
        .route(paths::CATALOG_ITEM, get(routes::catalog_item))
        .route(paths::CATALOG_RELEASES, get(routes::catalog_releases))
        .route(paths::CATALOG_ORIGIN, post(routes::record_catalog_origin))
        .route(paths::CONTINUE_WATCHING, get(routes::continue_watching))
        .route(paths::HISTORY, get(routes::history))
        .route(paths::HISTORY, patch(routes::rename_history))
        .route(paths::HISTORY, delete(routes::delete_history))
        .route(paths::HISTORY_DELETE_ENTRIES, post(routes::delete_history_entries))
        .route(paths::HISTORY_CLEAR, post(routes::clear_history))
        .route(paths::HISTORY_OPEN, post(routes::open_history))
        .route(paths::HISTORY_PROGRESS, put(routes::save_progress))
        .route(paths::PROGRESS_RESET, post(routes::reset_progress))
        .route(paths::HISTORY_WATCHED, post(routes::set_history_watched))
        .route(paths::THEMES, get(routes::themes))
        .route(paths::CONFIG, get(routes::config))
        .route(paths::CONFIG, patch(routes::patch_config))
        .route(paths::COVERS, post(routes::covers))
        .route(paths::STREAM_FILE, get(stream::stream_file))
        .route(paths::LIBRARY_STREAM, get(stream::library_stream))
        .route(paths::EMBEDDED_SUBTITLES, get(routes::embedded_subtitles))
        .route(paths::EMBEDDED_SUBTITLE, get(routes::embedded_subtitle))
        .route(paths::TRANSCODE_DOWNLOAD_META, get(routes::download_meta))
        .route(paths::TRANSCODE_LIBRARY_META, get(routes::library_meta))
        .route(paths::TRANSCODE_DOWNLOAD_STOP, post(routes::stop_download))
        .route(paths::TRANSCODE_DOWNLOAD_LEASE, post(routes::lease_download))
        .route(paths::TRANSCODE_DOWNLOAD_RELEASE, post(routes::release_download))
        .route(paths::TRANSCODE_LIBRARY_STOP, post(routes::stop_library))
        .route(paths::TRANSCODE_LIBRARY_LEASE, post(routes::lease_library))
        .route(paths::TRANSCODE_LIBRARY_RELEASE, post(routes::release_library))
        .route(paths::TRANSCODE_DOWNLOAD_FILE, get(routes::download_file))
        .route(paths::TRANSCODE_LIBRARY_FILE, get(routes::library_file))
        .route(paths::SUBTITLES, get(subtitles::subtitles))
        .route(paths::WS, get(ws::ws_handler))
        .route(paths::PARTY_CREATE, post(routes::create_party))
        .route(paths::PARTY_ATTACH, post(routes::attach_party_media))
        .route(paths::PARTY_INVITE, post(routes::invite_party))
        .route(paths::PARTY_JOIN, post(routes::join_party))
        .route(paths::PARTY_LEAVE, post(routes::leave_party))
        .route(paths::PARTY_STATE, get(routes::party_state))
        .route(paths::PARTY_RESCAN_LOCAL, post(routes::rescan_local_party))
        .route(paths::PARTY_WS, get(routes::party_ws))
        .route(paths::PARTY_GUEST_JOIN, post(routes::guest_join))
        .route(paths::PARTY_GUEST_LEAVE, post(routes::guest_leave))
        .route(paths::PARTY_GUEST_WS, get(routes::guest_ws))
        .route(paths::TUNNEL_STATUS, get(routes::tunnel_status))
        .route(paths::TUNNEL_START, post(routes::start_tunnel))
        .route(paths::TUNNEL_STOP, post(routes::stop_tunnel))
        .route(paths::SYSTEM_OPEN_FOLDER, post(routes::open_folder_handler))
        .layer(middleware::from_fn_with_state(state.clone(), auth::require_token));

    Router::new()
        .route(paths::HEALTH, get(routes::health))
        .merge(protected)
        .route(paths::ROOT, get(static_files::index))
        .route(paths::ASSETS, get(static_files::asset))
        .route(paths::FAVICON, get(static_files::favicon))
        .route(paths::THEME_BOOT, get(static_files::theme_boot))
        .route(paths::LOGO, get(static_files::logo))
        .fallback(static_files::fallback)
        .layer(middleware::from_fn(auth::security_headers))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Serve until the process is stopped.
pub async fn serve(
    listener: TcpListener,
    gateway: Arc<Gateway>,
    stream: StreamService,
    config: ServerConfig,
) -> anyhow::Result<()> {
    let state = AppState::new(gateway, Some(stream), &config);
    let transcode = Arc::clone(&state.transcode);
    let reaper = Arc::clone(&state.transcode);
    let reaper_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(crate::config::TRANSCODE_REAPER_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            reaper.reap_idle().await;
        }
    });
    let party = Arc::clone(&state.party);
    let party_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(crate::config::PARTY_TICK_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            party.tick();
        }
    });
    let tunnel = Arc::clone(&state.tunnel);
    let app = router(state);
    let result = tokio::select! {
        result = axum::serve(listener, app) => result.map_err(anyhow::Error::from),
        _ = shutdown_signal() => Ok(()),
    };
    reaper_handle.abort();
    party_handle.abort();
    transcode.stop_all().await;
    tunnel.stop().await;
    result
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = terminate.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
