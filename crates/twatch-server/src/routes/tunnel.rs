use axum::Json;
use axum::extract::State;

use twatch_engine::tunnel::TunnelStatus;

use super::dto::TunnelStartRequest;
use crate::error::ApiError;
use crate::state::AppState;

pub async fn tunnel_status(State(state): State<AppState>) -> Json<TunnelStatus> {
    Json(state.tunnel.status().await)
}

pub async fn start_tunnel(
    State(state): State<AppState>,
    Json(request): Json<TunnelStartRequest>,
) -> Result<Json<TunnelStatus>, ApiError> {
    if !state.gateway.config().watch_party_enabled {
        return Err(ApiError::bad_request("Enable watch parties before starting a tunnel"));
    }
    state
        .tunnel
        .start(&request.adapter, request.fields)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

pub async fn stop_tunnel(State(state): State<AppState>) -> Json<TunnelStatus> {
    state.tunnel.stop().await;
    Json(state.tunnel.status().await)
}
