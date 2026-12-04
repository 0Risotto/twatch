//! Plugin management and aggregate catalog routes.

use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use twatch_core::domain::catalog::{
    CatalogItem, CatalogReleasePage, CatalogRow, CatalogSearchResponse, MediaType,
};
use twatch_core::domain::plugin::PluginSummary;

use crate::error::ApiError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct CatalogSearchParams {
    pub q: String,
    #[serde(default)]
    pub types: Option<String>,
    #[serde(default)]
    pub page: u32,
}

#[derive(Debug, Deserialize)]
pub struct CatalogItemParams {
    #[serde(rename = "pluginId")]
    pub plugin_id: String,
    pub id: String,
    #[serde(rename = "type")]
    pub media_type: String,
    #[serde(default, rename = "episodeId")]
    pub episode_id: Option<String>,
}

pub async fn list_plugins(State(state): State<AppState>) -> Json<Vec<PluginSummary>> {
    Json(state.plugins.summaries())
}

pub async fn rescan_plugins(State(state): State<AppState>) -> Json<Vec<PluginSummary>> {
    state.plugins.reload();
    Json(state.plugins.summaries())
}

pub async fn catalog_rows(State(state): State<AppState>) -> Json<Vec<CatalogRow>> {
    Json(state.plugins.rows())
}

pub async fn catalog_search(
    State(state): State<AppState>,
    Query(params): Query<CatalogSearchParams>,
) -> Result<Json<CatalogSearchResponse>, ApiError> {
    let query = params.q.trim();
    if query.is_empty() {
        return Ok(Json(CatalogSearchResponse::default()));
    }
    let types = twatch_engine::plugin::parse_types(params.types.as_deref())
        .map_err(|error| ApiError::bad_request(error.to_string()))?;
    Ok(Json(state.plugins.search(query, types, params.page).await))
}

pub async fn catalog_item(
    State(state): State<AppState>,
    Query(params): Query<CatalogItemParams>,
) -> Result<Json<CatalogItem>, ApiError> {
    let media_type = parse_media_type(&params.media_type)?;
    let item = state
        .plugins
        .meta(&params.plugin_id, &params.id, media_type)
        .await
        .map_err(plugin_error)?
        .ok_or_else(|| ApiError::not_found("catalog item was not found"))?;
    Ok(Json(item))
}

pub async fn catalog_releases(
    State(state): State<AppState>,
    Query(params): Query<CatalogItemParams>,
) -> Result<Json<CatalogReleasePage>, ApiError> {
    let media_type = parse_media_type(&params.media_type)?;
    let page = state
        .plugins
        .releases(&params.plugin_id, &params.id, media_type, params.episode_id)
        .await
        .map_err(plugin_error)?;
    Ok(Json(page))
}

fn parse_media_type(value: &str) -> Result<MediaType, ApiError> {
    match value {
        "movie" => Ok(MediaType::Movie),
        "series" => Ok(MediaType::Series),
        "anime" => Ok(MediaType::Anime),
        "book" => Ok(MediaType::Book),
        "music" => Ok(MediaType::Music),
        "game" => Ok(MediaType::Game),
        other => Err(ApiError::bad_request(format!("unknown media type `{other}`"))),
    }
}

fn plugin_error(error: anyhow::Error) -> ApiError {
    tracing::warn!("plugin request failed: {error:#}");
    ApiError::new(axum::http::StatusCode::BAD_GATEWAY, error.to_string())
}
