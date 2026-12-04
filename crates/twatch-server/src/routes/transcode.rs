use std::hash::{Hash, Hasher};

use serde::Serialize;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::error::ApiError;
use crate::state::AppState;
use crate::transcode::TranscodeService;

fn base_url(headers: &HeaderMap) -> String {
    let host =
        headers.get(header::HOST).and_then(|value| value.to_str().ok()).unwrap_or("127.0.0.1:7878");
    let scheme =
        headers.get("x-forwarded-proto").and_then(|value| value.to_str().ok()).unwrap_or("http");
    format!("{scheme}://{host}")
}

fn source_url(base_url: &str, path: &str) -> String {
    format!("{}{}", base_url.trim_end_matches('/'), path)
}

fn library_key(id: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut hasher);
    format!("library-{:016x}", hasher.finish())
}

#[derive(Serialize)]
pub struct TranscodeMeta {
    duration: Option<f64>,
}

async fn download_input(
    state: &AppState,
    id: u64,
    headers: &HeaderMap,
) -> Result<(String, String), ApiError> {
    let key = format!("download-{id}");
    let stream_path = state
        .gateway
        .downloads()
        .into_iter()
        .find(|download| download.id == id)
        .and_then(|download| download.stream_path)
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "Stream is not ready"))?;
    Ok((key, source_url(&base_url(headers), &stream_path)))
}

async fn library_input(
    state: &AppState,
    id: &str,
    headers: &HeaderMap,
) -> Result<(String, String), ApiError> {
    let key = library_key(id);
    let stream_path = state
        .gateway
        .library()
        .into_iter()
        .find(|entry| entry.id == id)
        .map(|entry| entry.stream_path)
        .ok_or_else(|| ApiError::not_found("Library file not found"))?;
    Ok((key, source_url(&base_url(headers), &stream_path)))
}

async fn ensure_download(
    state: &AppState,
    id: u64,
    headers: &HeaderMap,
) -> Result<String, ApiError> {
    let (key, input) = download_input(state, id, headers).await?;
    state.transcode.ensure(&key, &input, Some(&state.token)).await.map_err(|error| {
        tracing::warn!("Transcode start failed: {error}");
        ApiError::new(StatusCode::SERVICE_UNAVAILABLE, error)
    })?;
    Ok(key)
}

async fn ensure_library(
    state: &AppState,
    id: &str,
    headers: &HeaderMap,
) -> Result<String, ApiError> {
    let (key, input) = library_input(state, id, headers).await?;
    state.transcode.ensure(&key, &input, Some(&state.token)).await.map_err(|error| {
        tracing::warn!("Library transcode start failed: {error}");
        ApiError::new(StatusCode::SERVICE_UNAVAILABLE, error)
    })?;
    Ok(key)
}

async fn read_file(
    transcode: &TranscodeService,
    key: &str,
    file: &str,
) -> Result<Response, ApiError> {
    let Some(bytes) = transcode.read(key, file).await else {
        return Err(ApiError::not_found("Transcode file not found"));
    };
    let content_type =
        if file.ends_with(".m3u8") { "application/vnd.apple.mpegurl" } else { "video/mp2t" };
    let headers = [
        (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
    ];
    Ok((StatusCode::OK, headers, bytes).into_response())
}

pub async fn download_file(
    State(state): State<AppState>,
    Path((id, file)): Path<(u64, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if file == "index.m3u8" {
        ensure_download(&state, id, &headers).await?;
    }
    let key = format!("download-{id}");
    read_file(&state.transcode, &key, &file).await
}

pub async fn download_meta(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    headers: HeaderMap,
) -> Result<Json<TranscodeMeta>, ApiError> {
    let (_, input) = download_input(&state, id, &headers).await?;
    Ok(Json(TranscodeMeta {
        duration: state.transcode.probe_duration(&input, Some(&state.token)).await,
    }))
}

pub async fn library_file(
    State(state): State<AppState>,
    Path((id, file)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if file == "index.m3u8" {
        ensure_library(&state, &id, &headers).await?;
    }
    let key = library_key(&id);
    read_file(&state.transcode, &key, &file).await
}

pub async fn library_meta(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<TranscodeMeta>, ApiError> {
    let (_, input) = library_input(&state, &id, &headers).await?;
    Ok(Json(TranscodeMeta {
        duration: state.transcode.probe_duration(&input, Some(&state.token)).await,
    }))
}

pub async fn stop(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Json<super::dto::OkResponse> {
    state.transcode.stop(&format!("download-{id}")).await;
    Json(super::dto::OkResponse { ok: true })
}
