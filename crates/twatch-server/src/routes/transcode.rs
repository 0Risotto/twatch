use std::hash::{Hash, Hasher};

use serde::{Deserialize, Serialize};
use twatch_core::domain::common::routes;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::error::ApiError;
use crate::media::source::{base_url, source_url, wait_for_download_stream};
use crate::state::AppState;
use twatch_engine::transcode::{AudioTrackInfo, ChapterInfo, MediaProbeInfo, TranscodeService};

pub(super) fn library_key(id: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut hasher);
    format!("library-{:016x}", hasher.finish())
}

pub(super) fn stream_key(stream_path: &str) -> String {
    if let Some((torrent, file)) = routes::parse_stream_path(stream_path) {
        return format!("stream-{torrent}-{file}");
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
    #[serde(rename = "subtitleStream")]
    subtitle_stream: Option<usize>,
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
    let stream_path = wait_for_download_stream(&state.gateway, id).await?;
    let key = stream_key(&stream_path);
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
    subtitle_stream: Option<usize>,
) -> Result<String, ApiError> {
    let (key, input) = download_input(state, id, headers).await?;
    state
        .transcode
        .ensure_at(&key, &input, Some(&state.token), client_id, start_seconds, subtitle_stream)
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
    subtitle_stream: Option<usize>,
) -> Result<String, ApiError> {
    let (key, input) = library_input(state, id, headers).await?;
    state
        .transcode
        .ensure_at(&key, &input, Some(&state.token), client_id, start_seconds, subtitle_stream)
        .await
        .map_err(|error| {
            tracing::warn!("Library transcode start failed: {error}");
            ApiError::new(StatusCode::SERVICE_UNAVAILABLE, error)
        })?;
    Ok(key)
}

fn metadata_from_probe(probe: Option<MediaProbeInfo>) -> Result<Json<TranscodeMeta>, ApiError> {
    let probe = probe.ok_or_else(|| {
        ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "Media metadata is not ready")
    })?;
    Ok(Json(TranscodeMeta {
        duration: probe.duration,
        audio_tracks: probe.audio,
        chapters: probe.chapters,
    }))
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

enum TranscodeSource {
    Download(u64),
    Library(String),
}

impl TranscodeSource {
    fn parse(source: &str, id: &str) -> Result<Self, ApiError> {
        match source {
            "download" => id
                .parse::<u64>()
                .map(Self::Download)
                .map_err(|_| ApiError::bad_request("Invalid download id")),
            "library" => Ok(Self::Library(id.to_owned())),
            _ => Err(ApiError::bad_request("Unknown media source")),
        }
    }
}

async fn source_input(
    state: &AppState,
    source: &TranscodeSource,
    headers: &HeaderMap,
) -> Result<(String, String), ApiError> {
    match source {
        TranscodeSource::Download(id) => download_input(state, *id, headers).await,
        TranscodeSource::Library(id) => library_input(state, id, headers).await,
    }
}

async fn resolved_source_key(state: &AppState, source: &TranscodeSource) -> Option<String> {
    match source {
        TranscodeSource::Download(id) => resolved_download_key(state, *id).await,
        TranscodeSource::Library(id) => Some(library_key(id)),
    }
}

pub async fn transcode_file(
    State(state): State<AppState>,
    Path((source, id, file)): Path<(String, String, String)>,
    Query(params): Query<TranscodeParams>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let target = TranscodeSource::parse(&source, &id)?;
    let key = match &target {
        TranscodeSource::Download(id) if file == "index.m3u8" => {
            ensure_download(
                &state,
                *id,
                &headers,
                params.client_id.as_deref(),
                params.start.unwrap_or(0.0),
                params.subtitle_stream,
            )
            .await?
        }
        TranscodeSource::Download(id) => {
            if let Some(key) = state.transcode.download_key(*id).await {
                // Segment requests arrive thousands of times per movie; reuse
                // the key remembered by the playlist request.
                key
            } else {
                download_input(&state, *id, &headers)
                    .await
                    .map_err(|_| ApiError::not_found("Transcode file not found"))?
                    .0
            }
        }
        TranscodeSource::Library(id) => {
            if file == "index.m3u8" {
                ensure_library(
                    &state,
                    id,
                    &headers,
                    params.client_id.as_deref(),
                    params.start.unwrap_or(0.0),
                    params.subtitle_stream,
                )
                .await?;
            }
            library_key(id)
        }
    };
    read_file(&state.transcode, &key, &file).await
}

pub async fn transcode_meta(
    State(state): State<AppState>,
    Path((source, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<TranscodeMeta>, ApiError> {
    let target = TranscodeSource::parse(&source, &id)?;
    let (_, input) = source_input(&state, &target, &headers).await?;
    let probe = state.transcode.probe(&input, Some(&state.token)).await;
    metadata_from_probe(probe)
}

pub async fn stop_transcode(
    State(state): State<AppState>,
    Path((source, id)): Path<(String, String)>,
) -> Result<Json<super::dto::OkResponse>, ApiError> {
    let target = TranscodeSource::parse(&source, &id)?;
    if let Some(key) = resolved_source_key(&state, &target).await {
        state.transcode.stop(&key).await;
    }
    Ok(Json(super::dto::OkResponse { ok: true }))
}

pub async fn lease_transcode(
    State(state): State<AppState>,
    Path((source, id)): Path<(String, String)>,
    Json(request): Json<TranscodeLeaseRequest>,
) -> Result<Json<super::dto::OkResponse>, ApiError> {
    let target = TranscodeSource::parse(&source, &id)?;
    if let Some(key) = resolved_source_key(&state, &target).await {
        state.transcode.lease(&key, &request.client_id).await;
    }
    Ok(Json(super::dto::OkResponse { ok: true }))
}

pub async fn release_transcode(
    State(state): State<AppState>,
    Path((source, id)): Path<(String, String)>,
    Json(request): Json<TranscodeLeaseRequest>,
) -> Result<Json<super::dto::OkResponse>, ApiError> {
    let target = TranscodeSource::parse(&source, &id)?;
    if let Some(key) = resolved_source_key(&state, &target).await {
        state.transcode.release(&key, &request.client_id).await;
    }
    Ok(Json(super::dto::OkResponse { ok: true }))
}

#[cfg(test)]
mod tests {
    use super::{metadata_from_probe, stream_key};
    use twatch_engine::transcode::MediaProbeInfo;

    #[test]
    fn metadata_failure_returns_service_unavailable() {
        let Err(error) = metadata_from_probe(None) else {
            panic!("probe failure must not return metadata");
        };
        assert_eq!(error.status, axum::http::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(error.message, "Media metadata is not ready");
    }

    #[test]
    fn metadata_returns_a_durationless_probe_when_it_parsed() {
        let meta = metadata_from_probe(Some(MediaProbeInfo::default())).expect("parsed probe");
        assert!(meta.0.duration.is_none());
        assert!(meta.0.audio_tracks.is_empty());
        assert!(meta.0.chapters.is_empty());
    }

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
