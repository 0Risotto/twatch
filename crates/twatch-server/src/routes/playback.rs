use axum::Json;
use axum::extract::State;

use twatch_core::domain::playback::PlaybackSnapshot;
use twatch_core::domain::plugin::PluginUiSlot;

use crate::state::AppState;

pub async fn playback(State(state): State<AppState>) -> Json<Vec<PlaybackSnapshot>> {
    Json(state.gateway.playback_sessions())
}

pub async fn plugin_ui(State(state): State<AppState>) -> Json<Vec<PluginUiSlot>> {
    Json(state.plugins.ui_slots())
}
