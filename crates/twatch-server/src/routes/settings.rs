use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use axum::Json;
use axum::extract::State;

use twatch_core::config::paths;
use twatch_core::gateway::ConfigView;
use twatch_core::theme::{self, ThemeSpec};

use super::dto::{ConfigPatch, OkResponse, OpenFolderRequest};
use crate::error::ApiError;
use crate::state::AppState;
use crate::tunnel::validate_public_url;

pub async fn themes() -> Json<Vec<ThemeSpec>> {
    Json(theme::THEMES.to_vec())
}

pub async fn config(State(state): State<AppState>) -> Json<ConfigView> {
    Json(state.gateway.config_view())
}

pub async fn patch_config(
    State(state): State<AppState>,
    Json(request): Json<ConfigPatch>,
) -> Result<Json<ConfigView>, ApiError> {
    if let Some(theme) = request.theme {
        state.gateway.update_theme(&theme)?;
    }
    if request.seed_after_completion.is_some()
        || request.upload_limit_kib.is_some()
        || request.stream_buffer_mib.is_some()
        || request.seed_ratio_limit.is_some()
    {
        state.gateway.update_torrent_settings(
            request.seed_after_completion,
            request.upload_limit_kib,
            request.stream_buffer_mib,
            request.seed_ratio_limit,
        )?;
    }
    if request.watch_party_enabled.is_some() {
        let enabled = request.watch_party_enabled.unwrap_or(false);
        state.gateway.update_watch_party_enabled(enabled)?;
        if !enabled {
            state.tunnel.stop().await;
            state.clear_guest_session();
            state.party.close_all("Watch parties were disabled");
        }
    }
    if request.public_party_links_enabled.is_some() || request.public_base_url.is_some() {
        let current = state.gateway.config();
        let enabled =
            request.public_party_links_enabled.unwrap_or(current.public_party_links_enabled);
        let url = request.public_base_url.unwrap_or(current.public_base_url);
        let trimmed = url.trim().trim_end_matches('/').to_owned();
        if !trimmed.is_empty() {
            validate_public_url(&trimmed).map_err(ApiError::bad_request)?;
        }
        if enabled && trimmed.is_empty() {
            return Err(ApiError::bad_request(
                "Enter a public base URL before enabling public links",
            ));
        }
        state.gateway.update_public_links(Some(enabled), Some(trimmed))?;
    }
    Ok(Json(state.gateway.config_view()))
}

fn folder_target(state: &AppState, target: &str) -> Result<PathBuf, ApiError> {
    let config = state.gateway.config();
    let path = match target {
        "downloads" => config.download_dir,
        "config" => config.config_dir.clone(),
        "plugins" => paths::plugins_dir(&config.config_dir),
        "tunnels" => paths::tunnels_dir(&config.config_dir),
        "session" => config.session_path,
        _ => return Err(ApiError::bad_request("Unknown folder target")),
    };
    std::fs::create_dir_all(&path)
        .map_err(|error| ApiError::bad_request(format!("Could not create folder: {error}")))?;
    Ok(path)
}

fn open_folder(path: &Path) -> Result<(), ApiError> {
    #[cfg(target_os = "windows")]
    let candidates: &[(&str, &[&str])] = &[("explorer", &[])];
    #[cfg(target_os = "macos")]
    let candidates: &[(&str, &[&str])] = &[("open", &[])];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: &[(&str, &[&str])] = &[("xdg-open", &[]), ("gio", &["open"])];

    let mut last_error = None;
    for (program, args) in candidates {
        let result = Command::new(program)
            .args(*args)
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        match result {
            Ok(_) => return Ok(()),
            Err(error) => last_error = Some(error),
        }
    }
    Err(ApiError::bad_request(format!(
        "Could not open the file explorer: {}",
        last_error.map(|error| error.to_string()).unwrap_or_else(|| "no opener available".into())
    )))
}

pub async fn open_folder_handler(
    State(state): State<AppState>,
    Json(request): Json<OpenFolderRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    let path = folder_target(&state, request.target.trim())?;
    open_folder(&path)?;
    Ok(Json(OkResponse { ok: true }))
}
