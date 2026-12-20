use axum::Json;
use axum::extract::State;

use twatch_core::gateway::ConfigView;
use twatch_core::theme::{self, ThemeSpec};

use super::dto::ConfigPatch;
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
