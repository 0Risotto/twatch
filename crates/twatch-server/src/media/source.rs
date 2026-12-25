//! Request-derived source URLs and download readiness waits.

use axum::http::{HeaderMap, StatusCode, header};
use twatch_core::gateway::{DownloadState, Gateway};

use crate::config::{DOWNLOAD_READY_POLL, DOWNLOAD_READY_TIMEOUT, default_loopback_authority};
use crate::error::ApiError;

/// Derive the public origin from the incoming request headers.
#[must_use]
pub fn base_url(headers: &HeaderMap) -> String {
    let fallback = default_loopback_authority();
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or(fallback.as_str());
    let scheme =
        headers.get("x-forwarded-proto").and_then(|value| value.to_str().ok()).unwrap_or("http");
    format!("{scheme}://{host}")
}

/// Join a request origin with an API stream path.
#[must_use]
pub fn source_url(base_url: &str, path: &str) -> String {
    format!("{}{}", base_url.trim_end_matches('/'), path)
}

/// Wait briefly for a streaming download to expose its direct stream path.
pub async fn wait_for_download_stream(gateway: &Gateway, id: u64) -> Result<String, ApiError> {
    let deadline = tokio::time::Instant::now() + DOWNLOAD_READY_TIMEOUT;
    loop {
        let download = gateway.downloads().into_iter().find(|download| download.id == id);
        let Some(download) = download else {
            return Err(ApiError::new(StatusCode::CONFLICT, "Stream is not ready"));
        };
        if let Some(stream_path) = download.stream_path {
            return Ok(stream_path);
        }
        let preparing = download.is_streaming
            && matches!(
                download.state,
                DownloadState::Starting | DownloadState::Downloading | DownloadState::Streaming
            );
        if !preparing || tokio::time::Instant::now() >= deadline {
            return Err(ApiError::new(StatusCode::CONFLICT, "Stream is not ready"));
        }
        tokio::time::sleep(DOWNLOAD_READY_POLL).await;
    }
}
