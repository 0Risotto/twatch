//! Plugin management and aggregate catalog routes.

use std::collections::BTreeMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::Value;
use twatch_core::domain::catalog::{
    CatalogItem, CatalogItemPage, CatalogReleasePage, CatalogRow, CatalogSearchResponse, MediaType,
};
use twatch_core::domain::plugin::{
    PluginSettingsView, PluginSummary, RepositoryInstallResult, RepositoryPreview,
};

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

#[derive(Debug, Deserialize)]
pub struct PluginEnabledRequest {
    pub enabled: bool,
}

pub async fn set_plugin_enabled(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<PluginEnabledRequest>,
) -> Result<Json<PluginSummary>, ApiError> {
    state
        .plugins
        .set_enabled(&id, request.enabled)?
        .map(Json)
        .ok_or_else(|| ApiError::not_found("plugin is not installed"))
}

#[derive(Debug, Deserialize)]
pub struct PluginSettingsRequest {
    pub values: BTreeMap<String, Value>,
}

pub async fn get_plugin_settings(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<PluginSettingsView>, ApiError> {
    state
        .plugins
        .settings_for(&id)
        .map(Json)
        .ok_or_else(|| ApiError::not_found("plugin is not installed"))
}

pub async fn put_plugin_settings(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<PluginSettingsRequest>,
) -> Result<Json<PluginSettingsView>, ApiError> {
    state
        .plugins
        .update_settings(&id, request.values)
        .map_err(|error| ApiError::bad_request(error.to_string()))?
        .map(Json)
        .ok_or_else(|| ApiError::not_found("plugin is not installed"))
}

pub async fn remove_plugin(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !state.plugins.remove(&id)? {
        return Err(ApiError::not_found("plugin is not installed"));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryRequest {
    pub url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPluginsRequest {
    pub url: String,
    pub plugin_ids: Vec<String>,
}

pub async fn preview_repository(
    State(state): State<AppState>,
    Json(request): Json<RepositoryRequest>,
) -> Json<RepositoryPreview> {
    let installed = state.plugins.summaries().into_iter().map(|plugin| plugin.id).collect();
    Json(state.repositories.preview(&request.url, &installed).await)
}

pub async fn install_plugins(
    State(state): State<AppState>,
    Json(request): Json<InstallPluginsRequest>,
) -> Json<RepositoryInstallResult> {
    let result =
        state.repositories.install(&request.url, &request.plugin_ids, state.plugins.root()).await;
    state.plugins.reload();
    Json(result)
}

pub async fn catalog_rows(State(state): State<AppState>) -> Json<Vec<CatalogRow>> {
    Json(state.plugins.rows())
}

#[derive(Debug, Deserialize)]
pub struct CatalogRowParams {
    #[serde(rename = "pluginId")]
    pub plugin_id: String,
    #[serde(rename = "catalogId")]
    pub catalog_id: String,
    #[serde(default)]
    pub page: u32,
    #[serde(default)]
    pub query: Option<String>,
}

pub async fn catalog_row(
    State(state): State<AppState>,
    Query(params): Query<CatalogRowParams>,
) -> Result<Json<CatalogItemPage>, ApiError> {
    let page = state
        .plugins
        .catalog_row(&params.plugin_id, &params.catalog_id, params.page, params.query)
        .await
        .map_err(plugin_error)?;
    Ok(Json(page))
}

#[derive(Debug, Deserialize)]
pub struct CatalogLocalParams {
    #[serde(default)]
    pub types: Option<String>,
}

pub async fn catalog_local(
    State(state): State<AppState>,
    Query(params): Query<CatalogLocalParams>,
) -> Result<Json<Vec<CatalogItem>>, ApiError> {
    let types = twatch_engine::plugin::parse_types(params.types.as_deref())
        .map_err(|error| ApiError::bad_request(error.to_string()))?;
    Ok(Json(super::local_catalog::all(&state, &types)))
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
    let mut response = state.plugins.search(query, types.clone(), params.page).await;
    if params.page == 0 {
        response.items.extend(super::local_catalog::search(&state, query, &types));
    }
    Ok(Json(response))
}

pub async fn catalog_item(
    State(state): State<AppState>,
    Query(params): Query<CatalogItemParams>,
) -> Result<Json<CatalogItem>, ApiError> {
    let media_type = parse_media_type(&params.media_type)?;
    if params.plugin_id == "local" {
        return super::local_catalog::item(&state, &params.id)
            .map(Json)
            .ok_or_else(|| ApiError::not_found("catalog item was not found"));
    }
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
    if params.plugin_id == "local" {
        return super::local_catalog::releases(&state, &params.id)
            .map(Json)
            .ok_or_else(|| ApiError::not_found("catalog item was not found"));
    }
    let page = state
        .plugins
        .releases_for_item(&params.plugin_id, &params.id, media_type, params.episode_id)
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
