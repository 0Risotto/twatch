//! Embedded subtitle discovery and WebVTT extraction for MKV/MP4 files.

use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::error::ApiError;
use crate::state::AppState;

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize)]
pub struct EmbeddedSubtitle {
    index: usize,
    name: String,
    url: String,
}

#[derive(Deserialize)]
struct ProbeOutput {
    streams: Option<Vec<ProbeStream>>,
}

#[derive(Deserialize)]
struct ProbeStream {
    index: Option<usize>,
    codec_name: Option<String>,
    tags: Option<ProbeTags>,
}

#[derive(Deserialize)]
struct ProbeTags {
    language: Option<String>,
    title: Option<String>,
}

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

async fn input_url(
    state: &AppState,
    kind: &str,
    id: &str,
    headers: &HeaderMap,
) -> Result<String, ApiError> {
    let stream_path = match kind {
        "download" => {
            let id: u64 = id.parse().map_err(|_| ApiError::bad_request("Invalid download id"))?;
            state
                .gateway
                .downloads()
                .into_iter()
                .find(|download| download.id == id)
                .and_then(|download| download.stream_path)
                .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "Stream is not ready"))?
        }
        "library" => state
            .gateway
            .library()
            .into_iter()
            .find(|entry| entry.id == id)
            .map(|entry| entry.stream_path)
            .ok_or_else(|| ApiError::not_found("Library file not found"))?,
        _ => return Err(ApiError::bad_request("Unknown media source")),
    };
    Ok(source_url(&base_url(headers), &stream_path))
}

fn supported_codec(codec: &str) -> bool {
    matches!(codec, "subrip" | "ass" | "ssa" | "webvtt" | "mov_text" | "text")
}

fn label(stream: &ProbeStream, index: usize) -> String {
    stream
        .tags
        .as_ref()
        .and_then(|tags| tags.title.clone().or_else(|| tags.language.clone()))
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("Subtitle {index}"))
}

pub async fn embedded_subtitles(
    State(state): State<AppState>,
    Path((kind, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<Vec<EmbeddedSubtitle>>, ApiError> {
    let input = input_url(&state, &kind, &id, &headers).await?;
    let mut command = Command::new("ffprobe");
    command.args([
        "-v",
        "error",
        "-select_streams",
        "s",
        "-show_entries",
        "stream=index,codec_name:stream_tags=language,title",
        "-of",
        "json",
    ]);
    command.args(["-headers", &format!("Authorization: Bearer {}\r\n", state.token)]);
    command.arg(input);

    let output = tokio::time::timeout(PROBE_TIMEOUT, command.output())
        .await
        .map_err(|_| ApiError::new(StatusCode::GATEWAY_TIMEOUT, "Subtitle probe timed out"))?
        .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, error.to_string()))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            if message.is_empty() { "Could not probe subtitles".into() } else { message },
        ));
    }

    let parsed: ProbeOutput = serde_json::from_slice(&output.stdout)
        .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, error.to_string()))?;
    let tracks = parsed
        .streams
        .unwrap_or_default()
        .into_iter()
        .filter_map(|stream| {
            let index = stream.index?;
            let codec = stream.codec_name.as_deref()?;
            if !supported_codec(codec) {
                return None;
            }
            Some(EmbeddedSubtitle {
                index,
                name: label(&stream, index),
                url: format!("/api/embedded-subtitles/{kind}/{id}/{index}"),
            })
        })
        .collect();
    Ok(Json(tracks))
}

pub async fn embedded_subtitle(
    State(state): State<AppState>,
    Path((kind, id, stream_index)): Path<(String, String, usize)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let input = input_url(&state, &kind, &id, &headers).await?;
    let mut command = Command::new("ffmpeg");
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    command.args(["-headers", &format!("Authorization: Bearer {}\r\n", state.token)]);
    command.args(["-i", &input, "-map", &format!("0:{stream_index}")]);
    command.args(["-c:s", "webvtt", "-f", "webvtt", "pipe:1"]);

    let output = tokio::time::timeout(EXTRACT_TIMEOUT, command.output())
        .await
        .map_err(|_| ApiError::new(StatusCode::GATEWAY_TIMEOUT, "Subtitle extraction timed out"))?
        .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, error.to_string()))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            if message.is_empty() { "Could not extract subtitle".into() } else { message },
        ));
    }

    let mut response = output.stdout.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/vtt; charset=utf-8"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    Ok(response)
}
