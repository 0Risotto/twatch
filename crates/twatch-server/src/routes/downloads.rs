use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;

use twatch_core::gateway::{DownloadId, DownloadSnapshot};

use super::dto::{OkResponse, RemoveDownloadQuery, SeedingRequest};
use super::transcode;
use crate::error::ApiError;
use crate::state::AppState;

pub async fn downloads(State(state): State<AppState>) -> Json<Vec<DownloadSnapshot>> {
    Json(state.gateway.downloads())
}

pub async fn pause_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Result<Json<OkResponse>, ApiError> {
    state.gateway.pause_download(DownloadId::new(id)).await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn release_download_stream(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Result<Json<OkResponse>, ApiError> {
    state.gateway.release_download_stream(DownloadId::new(id)).await?;
    Ok(Json(OkResponse { ok: true }))
}

#[derive(Debug, Deserialize)]
pub struct ResumeDownloadQuery {
    background: Option<bool>,
}

pub async fn resume_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    Query(query): Query<ResumeDownloadQuery>,
) -> Result<Json<OkResponse>, ApiError> {
    state
        .gateway
        .resume_download_with_background(DownloadId::new(id), query.background.unwrap_or(false))
        .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn heartbeat_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Result<Json<OkResponse>, ApiError> {
    state.gateway.heartbeat_download(DownloadId::new(id))?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn remove_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    Query(query): Query<RemoveDownloadQuery>,
) -> Result<Json<OkResponse>, ApiError> {
    let key = state
        .gateway
        .downloads()
        .into_iter()
        .find(|download| download.id == id)
        .and_then(|download| download.stream_path)
        .map(|path| transcode::stream_key(&path))
        .or(state.transcode.download_key(id).await);
    if let Some(key) = key {
        state.transcode.stop(&key).await;
    }
    if query.delete_files {
        state.gateway.remove_download_with_files(DownloadId::new(id)).await?;
    } else {
        state.gateway.remove_download(DownloadId::new(id)).await?;
    }
    state.transcode.forget_download_key(id).await;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn set_download_seeding(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    Json(request): Json<SeedingRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    state.gateway.set_seeding(DownloadId::new(id), request.enabled).await?;
    Ok(Json(OkResponse { ok: true }))
}
