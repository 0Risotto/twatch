//! HTTP/WebSocket API server for twatch.
//!
//! The daemon owns the engine; this crate exposes it to the SPA over a
//! local-first API.  The SPA is static: Rust serves the built assets.

pub mod auth;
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
use std::time::Duration;

use axum::Router;
use axum::middleware;
use axum::routing::{delete, get, patch, post, put};
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;

use twatch_core::gateway::Gateway;
use twatch_engine::stream::StreamService;

use crate::state::{AppState, ServerConfig};

/// Build the complete application router.
pub fn router(state: AppState) -> Router {
    let protected = Router::new()
        .route("/api/bootstrap", get(routes::bootstrap))
        .route("/api/session", get(routes::session))
        .route("/api/session/preview", post(routes::preview))
        .route("/api/session/close", post(routes::close_session))
        .route("/api/session/files/select", post(routes::select_files))
        .route("/api/session/files/watch", post(routes::watch_file))
        .route("/api/session/files/prewarm", post(routes::prewarm_file))
        .route("/api/session/files/download", post(routes::download_files))
        .route("/api/session/files/rename", patch(routes::rename_file))
        .route("/api/session/files", delete(routes::delete_files))
        .route("/api/downloads", get(routes::downloads))
        .route("/api/downloads/{id}/pause", post(routes::pause_download))
        .route("/api/downloads/{id}/resume", post(routes::resume_download))
        .route("/api/downloads/{id}/heartbeat", post(routes::heartbeat_download))
        .route("/api/downloads/{id}/release", post(routes::release_download_stream))
        .route("/api/downloads/{id}/seeding", post(routes::set_download_seeding))
        .route("/api/downloads/{id}", delete(routes::remove_download))
        .route("/api/library", get(routes::library))
        .route("/api/library/groups", get(routes::library_groups))
        .route("/api/library/thumbnails/refresh", post(routes::refresh_library_thumbnails))
        .route("/api/library/rescan", post(routes::rescan_library))
        .route("/api/library/delete", post(routes::delete_library_files))
        .route("/api/library/{id}/thumbnail", get(routes::library_thumbnail))
        .route("/api/library/{id}", delete(routes::delete_library))
        .route("/api/books/import", post(routes::import_book))
        .route("/api/plugins", get(routes::list_plugins))
        .route("/api/plugins/rescan", post(routes::rescan_plugins))
        .route("/api/plugins/{id}", patch(routes::set_plugin_enabled))
        .route("/api/plugins/{id}", delete(routes::remove_plugin))
        .route("/api/plugins/{id}/settings", get(routes::get_plugin_settings))
        .route("/api/plugins/{id}/settings", put(routes::put_plugin_settings))
        .route("/api/plugins/repository/preview", post(routes::preview_repository))
        .route("/api/plugins/repository/install", post(routes::install_plugins))
        .route("/api/plugins/ui", get(routes::plugin_ui))
        .route("/api/playback", get(routes::playback))
        .route("/api/catalog/rows", get(routes::catalog_rows))
        .route("/api/catalog/row", get(routes::catalog_row))
        .route("/api/catalog/local", get(routes::catalog_local))
        .route("/api/catalog/search", get(routes::catalog_search))
        .route("/api/catalog/item", get(routes::catalog_item))
        .route("/api/catalog/releases", get(routes::catalog_releases))
        .route("/api/catalog/origin", post(routes::record_catalog_origin))
        .route("/api/continue-watching", get(routes::continue_watching))
        .route("/api/history", get(routes::history))
        .route("/api/history", patch(routes::rename_history))
        .route("/api/history", delete(routes::delete_history))
        .route("/api/history/delete", post(routes::delete_history_entries))
        .route("/api/history/clear", post(routes::clear_history))
        .route("/api/history/open", post(routes::open_history))
        .route("/api/history/progress", put(routes::save_progress))
        .route("/api/progress/reset", post(routes::reset_progress))
        .route("/api/history/watched", post(routes::set_history_watched))
        .route("/api/themes", get(routes::themes))
        .route("/api/config", get(routes::config))
        .route("/api/config", patch(routes::patch_config))
        .route("/api/covers", post(routes::covers))
        .route("/api/stream/{torrent_id}/{file_idx}", get(stream::stream_file))
        .route("/api/library/{id}/stream", get(stream::library_stream))
        .route("/api/embedded-subtitles/{kind}/{id}", get(routes::embedded_subtitles))
        .route("/api/embedded-subtitles/{kind}/{id}/{stream_index}", get(routes::embedded_subtitle))
        .route("/api/transcode/download/{id}/meta", get(routes::download_meta))
        .route("/api/transcode/library/{id}/meta", get(routes::library_meta))
        .route("/api/transcode/download/{id}/stop", post(routes::stop_download))
        .route("/api/transcode/download/{id}/lease", post(routes::lease_download))
        .route("/api/transcode/download/{id}/release", post(routes::release_download))
        .route("/api/transcode/library/{id}/stop", post(routes::stop_library))
        .route("/api/transcode/library/{id}/lease", post(routes::lease_library))
        .route("/api/transcode/library/{id}/release", post(routes::release_library))
        .route("/api/transcode/download/{id}/{file}", get(routes::download_file))
        .route("/api/transcode/library/{id}/{file}", get(routes::library_file))
        .route("/api/subtitles/{torrent_id}/{file_idx}", get(subtitles::subtitles))
        .route("/api/ws", get(ws::ws_handler))
        .route("/api/party/create", post(routes::create_party))
        .route("/api/party/attach", post(routes::attach_party_media))
        .route("/api/party/invite", post(routes::invite_party))
        .route("/api/party/join", post(routes::join_party))
        .route("/api/party/leave", post(routes::leave_party))
        .route("/api/party/state", get(routes::party_state))
        .route("/api/party/rescan-local", post(routes::rescan_local_party))
        .route("/api/party/ws", get(routes::party_ws))
        .route("/api/party/guest/join", post(routes::guest_join))
        .route("/api/party/guest/leave", post(routes::guest_leave))
        .route("/api/party/guest/ws", get(routes::guest_ws))
        .route("/api/tunnel/status", get(routes::tunnel_status))
        .route("/api/tunnel/start", post(routes::start_tunnel))
        .route("/api/tunnel/stop", post(routes::stop_tunnel))
        .route("/api/system/open-folder", post(routes::open_folder_handler))
        .layer(middleware::from_fn_with_state(state.clone(), auth::require_token));

    Router::new()
        .route("/api/health", get(routes::health))
        .merge(protected)
        .route("/", get(static_files::index))
        .route("/assets/{*path}", get(static_files::asset))
        .route("/favicon.svg", get(static_files::favicon))
        .route("/theme-boot.js", get(static_files::theme_boot))
        .route("/tv_ghost_logo.svg", get(static_files::logo))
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
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            reaper.reap_idle().await;
        }
    });
    let party = Arc::clone(&state.party);
    let party_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(750));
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
