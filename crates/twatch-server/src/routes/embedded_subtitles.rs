//! Embedded subtitle discovery and WebVTT extraction for MKV/MP4 files.

use std::collections::HashMap;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use twatch_core::gateway::DownloadState;

use crate::error::ApiError;
use crate::state::AppState;

const PROBE_TIMEOUT: Duration = Duration::from_secs(40);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize)]
pub struct EmbeddedSubtitle {
    index: usize,
    name: String,
    language: Option<String>,
    title: Option<String>,
    codec: Option<String>,
    default: bool,
    forced: bool,
    url: String,
}

#[derive(Deserialize)]
pub struct EmbeddedSubtitleParams {
    format: Option<String>,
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
    disposition: Option<ProbeDisposition>,
}

#[derive(Deserialize)]
struct ProbeTags {
    language: Option<String>,
    title: Option<String>,
}

#[derive(Deserialize, Default)]
struct ProbeDisposition {
    #[serde(default)]
    default: u8,
    #[serde(default)]
    forced: u8,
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
            let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
            loop {
                let download =
                    state.gateway.downloads().into_iter().find(|download| download.id == id);
                let Some(download) = download else {
                    return Err(ApiError::new(StatusCode::CONFLICT, "Stream is not ready"));
                };
                if let Some(stream_path) = download.stream_path {
                    break stream_path;
                }
                let preparing = download.is_streaming
                    && matches!(
                        download.state,
                        DownloadState::Starting
                            | DownloadState::Downloading
                            | DownloadState::Streaming
                    );
                if !preparing || tokio::time::Instant::now() >= deadline {
                    return Err(ApiError::new(StatusCode::CONFLICT, "Stream is not ready"));
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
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

fn is_flag_title(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "forced" | "sdh" | "cc" | "full" | "default" | "sub" | "subs"
    )
}

fn language_label(code: Option<&str>) -> Option<String> {
    let code = code?.trim().to_ascii_lowercase();
    if code.is_empty() {
        return None;
    }
    let label = match code.as_str() {
        "eng" | "en" => "English",
        "jpn" | "ja" | "jp" => "Japanese",
        "spa" | "es" => "Spanish",
        "fra" | "fre" | "fr" => "French",
        "deu" | "ger" | "de" => "German",
        "ita" | "it" => "Italian",
        "por" | "pt" => "Portuguese",
        "rus" | "ru" => "Russian",
        "kor" | "ko" => "Korean",
        "zho" | "chi" | "zh" => "Chinese",
        "ara" | "ar" => "Arabic",
        "hin" | "hi" => "Hindi",
        _ => return Some(code.to_uppercase()),
    };
    Some(label.to_owned())
}

fn label(language: Option<&str>, title: Option<&str>, forced: bool, position: usize) -> String {
    let language = language_label(language);
    let title = title.map(str::trim).filter(|title| !title.is_empty());
    let mut base = match (title, language.as_deref()) {
        (Some(title), Some(language))
            if !is_flag_title(title) && !title.eq_ignore_ascii_case(language) =>
        {
            format!("{language} ({title})")
        }
        (Some(title), _) if !is_flag_title(title) => title.to_owned(),
        (_, Some(language)) => language.to_owned(),
        (Some(title), None) => title.to_owned(),
        (None, None) => format!("Subtitle {}", position + 1),
    };

    let mut flags = Vec::new();
    if forced {
        flags.push("Forced");
    }
    if title.is_some_and(|title| {
        let title = title.to_ascii_lowercase();
        title.contains("sdh") || title.contains("cc")
    }) {
        flags.push("SDH");
    }
    if !flags.is_empty() {
        base.push_str(&format!(" ({})", flags.join(", ")));
    }
    base
}

pub async fn embedded_subtitles(
    State(state): State<AppState>,
    Path((kind, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<Vec<EmbeddedSubtitle>>, ApiError> {
    let input = input_url(&state, &kind, &id, &headers).await?;
    let mut command = Command::new("ffprobe");
    command.kill_on_drop(true);
    command.args([
        "-v",
        "error",
        "-probesize",
        "2097152",
        "-analyzeduration",
        "2000000",
        "-select_streams",
        "s",
        "-show_entries",
        "stream=index,codec_name:stream_tags=language,title:stream_disposition=default,forced",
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
    let mut tracks: Vec<EmbeddedSubtitle> = parsed
        .streams
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .filter_map(|(position, stream)| {
            let index = stream.index?;
            let codec = stream.codec_name.clone()?;
            if !supported_codec(&codec) {
                return None;
            }
            let language = stream.tags.as_ref().and_then(|tags| tags.language.clone());
            let title = stream.tags.as_ref().and_then(|tags| tags.title.clone());
            let forced = stream.disposition.as_ref().is_some_and(|value| value.forced != 0)
                || title
                    .as_deref()
                    .is_some_and(|title| title.to_ascii_lowercase().contains("forced"));
            let default = stream.disposition.as_ref().is_some_and(|value| value.default != 0);
            Some(EmbeddedSubtitle {
                index,
                name: label(language.as_deref(), title.as_deref(), forced, position),
                language,
                title,
                codec: Some(codec),
                default,
                forced,
                url: format!("/api/embedded-subtitles/{kind}/{id}/{index}"),
            })
        })
        .collect();

    let mut counts: HashMap<String, usize> = HashMap::new();
    for track in &mut tracks {
        let count = counts.entry(track.name.clone()).or_default();
        *count += 1;
        if *count > 1 {
            track.name = format!("{} {}", track.name, count);
        }
    }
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
    let mut command = Command::new("ffmpeg");
    command.kill_on_drop(true);
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    command.args(["-headers", &format!("Authorization: Bearer {}\r\n", state.token)]);
    command.args(["-i", &input, "-map", &format!("0:{stream_index}")]);
    if raw {
        command.args(["-c:s", "copy", "-f", "ass", "pipe:1"]);
    } else {
        command.args(["-c:s", "webvtt", "-f", "webvtt", "pipe:1"]);
    }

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
