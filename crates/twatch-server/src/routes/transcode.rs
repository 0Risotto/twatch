use std::hash::{Hash, Hasher};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::error::ApiError;
use crate::state::AppState;
use crate::transcode::{AudioTrackInfo, ChapterInfo, TranscodeService};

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

pub(super) fn library_key(id: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut hasher);
    format!("library-{:016x}", hasher.finish())
}

pub(super) fn stream_key(stream_path: &str) -> String {
    if let Some(rest) = stream_path.trim_start_matches('/').strip_prefix("api/stream/") {
        let mut parts = rest.split('/');
        if let (Some(torrent), Some(file), None) = (parts.next(), parts.next(), parts.next())
            && torrent.chars().all(|ch| ch.is_ascii_digit())
            && file.chars().all(|ch| ch.is_ascii_digit())
        {
            return format!("stream-{torrent}-{file}");
        }
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    stream_path.hash(&mut hasher);
    format!("stream-{:016x}", hasher.finish())
}

#[derive(Deserialize)]
pub struct TranscodeParams {
    #[serde(rename = "clientId")]
    client_id: Option<String>,
    start: Option<f64>,
}

#[derive(Deserialize)]
pub struct TranscodeLeaseRequest {
    #[serde(rename = "clientId")]
    client_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeMeta {
    duration: Option<f64>,
    audio_tracks: Vec<AudioTrackInfo>,
    chapters: Vec<ChapterInfo>,
}

async fn download_input(
    state: &AppState,
    id: u64,
    headers: &HeaderMap,
) -> Result<(String, String), ApiError> {
    use twatch_core::gateway::DownloadState;

    const READY_TIMEOUT: Duration = Duration::from_secs(8);
    let deadline = tokio::time::Instant::now() + READY_TIMEOUT;
    loop {
        let download = state.gateway.downloads().into_iter().find(|download| download.id == id);
        let Some(download) = download else {
            return Err(ApiError::new(StatusCode::CONFLICT, "Stream is not ready"));
        };
        if let Some(stream_path) = download.stream_path {
            let key = stream_key(&stream_path);
            return Ok((key, source_url(&base_url(headers), &stream_path)));
        }
        let preparing = download.is_streaming
            && matches!(
                download.state,
                DownloadState::Starting | DownloadState::Downloading | DownloadState::Streaming
            );
        if !preparing || tokio::time::Instant::now() >= deadline {
            return Err(ApiError::new(StatusCode::CONFLICT, "Stream is not ready"));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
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

fn active_download_key(state: &AppState, id: u64) -> Option<String> {
    state
        .gateway
        .downloads()
        .into_iter()
        .find(|download| download.id == id)
        .and_then(|download| download.stream_path)
        .map(|path| stream_key(&path))
}

async fn resolved_download_key(state: &AppState, id: u64) -> Option<String> {
    match active_download_key(state, id) {
        Some(key) => Some(key),
        None => state.transcode.download_key(id).await,
    }
}

async fn ensure_download(
    state: &AppState,
    id: u64,
    headers: &HeaderMap,
    client_id: Option<&str>,
    start_seconds: f64,
) -> Result<String, ApiError> {
    let (key, input) = download_input(state, id, headers).await?;
    state
        .transcode
        .ensure_at(&key, &input, Some(&state.token), client_id, start_seconds)
        .await
        .map_err(|error| {
            tracing::warn!("Transcode start failed: {error}");
            ApiError::new(StatusCode::SERVICE_UNAVAILABLE, error)
        })?;
    state.transcode.remember_download_key(id, &key).await;
    Ok(key)
}

async fn ensure_library(
    state: &AppState,
    id: &str,
    headers: &HeaderMap,
    client_id: Option<&str>,
    start_seconds: f64,
) -> Result<String, ApiError> {
    let (key, input) = library_input(state, id, headers).await?;
    state
        .transcode
        .ensure_at(&key, &input, Some(&state.token), client_id, start_seconds)
        .await
        .map_err(|error| {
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
    Query(params): Query<TranscodeParams>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let key = if file == "index.m3u8" {
        ensure_download(
            &state,
            id,
            &headers,
            params.client_id.as_deref(),
            params.start.unwrap_or(0.0),
        )
        .await?
    } else if let Some(key) = state.transcode.download_key(id).await {
        // Segment requests arrive thousands of times per movie; reuse the key
        // remembered by the playlist request instead of snapshotting every
        // download entry.
        key
    } else {
        download_input(&state, id, &headers)
            .await
            .map_err(|_| ApiError::not_found("Transcode file not found"))?
            .0
    };
    read_file(&state.transcode, &key, &file).await
}

pub async fn download_meta(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    headers: HeaderMap,
) -> Result<Json<TranscodeMeta>, ApiError> {
    let (_, input) = download_input(&state, id, &headers).await?;
    let probe = state.transcode.probe(&input, Some(&state.token)).await;
    Ok(Json(TranscodeMeta {
        duration: probe.duration,
        audio_tracks: probe.audio,
        chapters: probe.chapters,
    }))
}

pub async fn library_file(
    State(state): State<AppState>,
    Path((id, file)): Path<(String, String)>,
    Query(params): Query<TranscodeParams>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if file == "index.m3u8" {
        ensure_library(
            &state,
            &id,
            &headers,
            params.client_id.as_deref(),
            params.start.unwrap_or(0.0),
        )
        .await?;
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
    let probe = state.transcode.probe(&input, Some(&state.token)).await;
    Ok(Json(TranscodeMeta {
        duration: probe.duration,
        audio_tracks: probe.audio,
        chapters: probe.chapters,
    }))
}

pub async fn stop_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Json<super::dto::OkResponse> {
    if let Some(key) = resolved_download_key(&state, id).await {
        state.transcode.stop(&key).await;
    }
    Json(super::dto::OkResponse { ok: true })
}

pub async fn stop_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<super::dto::OkResponse> {
    state.transcode.stop(&library_key(&id)).await;
    Json(super::dto::OkResponse { ok: true })
}

pub async fn lease_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    Json(request): Json<TranscodeLeaseRequest>,
) -> Json<super::dto::OkResponse> {
    if let Some(key) = resolved_download_key(&state, id).await {
        state.transcode.lease(&key, &request.client_id).await;
    }
    Json(super::dto::OkResponse { ok: true })
}

pub async fn release_download(
    State(state): State<AppState>,
    Path(id): Path<u64>,
    Json(request): Json<TranscodeLeaseRequest>,
) -> Json<super::dto::OkResponse> {
    if let Some(key) = resolved_download_key(&state, id).await {
        state.transcode.release(&key, &request.client_id).await;
    }
    Json(super::dto::OkResponse { ok: true })
}

pub async fn lease_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<TranscodeLeaseRequest>,
) -> Json<super::dto::OkResponse> {
    state.transcode.lease(&library_key(&id), &request.client_id).await;
    Json(super::dto::OkResponse { ok: true })
}

pub async fn release_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<TranscodeLeaseRequest>,
) -> Json<super::dto::OkResponse> {
    state.transcode.release(&library_key(&id), &request.client_id).await;
    Json(super::dto::OkResponse { ok: true })
}

#[cfg(test)]
mod tests {
    use super::stream_key;

    #[test]
    fn stream_keys_identity_torrent_and_file() {
        assert_eq!(stream_key("/api/stream/7/0"), "stream-7-0");
        assert_eq!(stream_key("/api/stream/7/0"), stream_key("/api/stream/7/0"));
        assert_ne!(stream_key("/api/stream/7/0"), stream_key("/api/stream/7/1"));
        assert_ne!(stream_key("/api/stream/7/0"), stream_key("/api/stream/8/0"));
    }

    #[test]
    fn stream_keys_fall_back_to_a_hash_for_unknown_paths() {
        let first = stream_key("/api/library/example/stream");
        let second = stream_key("/api/library/example/stream");
        assert_eq!(first, second);
        assert!(first.starts_with("stream-"));
    }
}
