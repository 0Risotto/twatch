//! Embedded subtitle discovery and WebVTT extraction for MKV/MP4 files.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use twatch_core::domain::common::routes;
use twatch_engine::embedded_subtitles::{
    SubtitleAdapterError, extract_embedded_subtitle, probe_embedded_subtitles,
};

use crate::error::ApiError;
use crate::media::source::{base_url, source_url, wait_for_download_stream};
use crate::state::AppState;

#[derive(Serialize)]
pub struct EmbeddedSubtitle {
    index: usize,
    name: String,
    language: Option<String>,
    title: Option<String>,
    codec: Option<String>,
    default: bool,
    forced: bool,
    bitmap: bool,
    url: String,
}

#[derive(Deserialize)]
pub struct EmbeddedSubtitleParams {
    format: Option<String>,
}

async fn input_url(
    state: &AppState,
    kind: &str,
    id: &str,
    headers: &HeaderMap,
) -> Result<String, ApiError> {
    let stream_path = match kind {
        "download" => {
            let id: u64 = id.parse().map_err(|_| ApiError::bad_request("Invalid download id"))?;
            if let Some(path) = state.gateway.download_file_path(id) {
                return Ok(path.to_string_lossy().into_owned());
            }
            wait_for_download_stream(&state.gateway, id).await?
        }
        "library" => {
            if let Some(path) = state.gateway.library_file_path(id) {
                return Ok(path.to_string_lossy().into_owned());
            }
            state
                .gateway
                .library()
                .into_iter()
                .find(|entry| entry.id == id)
                .map(|entry| entry.stream_path)
                .ok_or_else(|| ApiError::not_found("Library file not found"))?
        }
        _ => return Err(ApiError::bad_request("Unknown media source")),
    };
    Ok(source_url(&base_url(headers), &stream_path))
}

fn map_adapter_error(error: SubtitleAdapterError) -> ApiError {
    match error {
        SubtitleAdapterError::Timeout(message) => {
            ApiError::new(StatusCode::GATEWAY_TIMEOUT, message)
        }
        SubtitleAdapterError::Failed(message) => ApiError::new(StatusCode::BAD_GATEWAY, message),
    }
}

pub async fn embedded_subtitles(
    State(state): State<AppState>,
    Path((kind, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<Vec<EmbeddedSubtitle>>, ApiError> {
    let input = input_url(&state, &kind, &id, &headers).await?;
    let tracks = probe_embedded_subtitles(&input, &state.token).await.map_err(map_adapter_error)?;
    let tracks = tracks
        .into_iter()
        .map(|track| EmbeddedSubtitle {
            url: routes::embedded_subtitle_path(&kind, &id, track.index),
            index: track.index,
            name: track.name,
            language: track.language,
            title: track.title,
            codec: track.codec,
            default: track.default,
            forced: track.forced,
            bitmap: track.bitmap,
        })
        .collect();
    Ok(Json(tracks))
}

pub async fn embedded_subtitle(
    State(state): State<AppState>,
    Path((kind, id, stream_index)): Path<(String, String, usize)>,
    Query(params): Query<EmbeddedSubtitleParams>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let input = input_url(&state, &kind, &id, &headers).await?;
    let raw = params.format.as_deref() == Some("raw");
    let bytes = extract_embedded_subtitle(&input, &state.token, stream_index, raw)
        .await
        .map_err(map_adapter_error)?;

    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(if raw {
            "text/x-ssa; charset=utf-8"
        } else {
            "text/vtt; charset=utf-8"
        }),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    Ok(response)
}
