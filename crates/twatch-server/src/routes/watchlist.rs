//! Persistent catalog watchlist routes.

use axum::Json;
use axum::extract::State;
use serde::Deserialize;

use twatch_core::domain::catalog::{CatalogItem, MediaType};
use twatch_core::gateway::WatchlistEntry;

use super::dto::OkResponse;
use crate::error::ApiError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct AddWatchlistRequest {
    pub item: CatalogItem,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveWatchlistRequest {
    pub plugin_id: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
    pub id: String,
}

pub async fn watchlist(State(state): State<AppState>) -> Json<Vec<WatchlistEntry>> {
    Json(state.gateway.watchlist())
}

pub async fn add_to_watchlist(
    State(state): State<AppState>,
    Json(request): Json<AddWatchlistRequest>,
) -> Result<Json<WatchlistEntry>, ApiError> {
    Ok(Json(state.gateway.add_to_watchlist(request.item)?))
}

pub async fn remove_from_watchlist(
    State(state): State<AppState>,
    Json(request): Json<RemoveWatchlistRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    state.gateway.remove_from_watchlist(&request.plugin_id, request.media_type, &request.id)?;
    Ok(Json(OkResponse { ok: true }))
}
