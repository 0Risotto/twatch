//! Range-capable `/api/stream/{torrentId}/{fileIndex}` handler.

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use std::path::{Path as FsPath, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Instant;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeek, AsyncSeekExt, ReadBuf, SeekFrom};
use tokio::time::{Duration, sleep};
use tokio_util::io::ReaderStream;

use twatch_core::domain::torrent::TorrentId;
use twatch_core::gateway::Gateway;
use twatch_engine::stream::{StreamPhase, StreamService};

use crate::state::AppState;

const STREAM_POLL: Duration = Duration::from_millis(120);
const STREAM_MAX_WAIT: Duration = Duration::from_secs(60);
const STREAM_STALL_WAIT: Duration = Duration::from_secs(8);
const STREAM_REPORT_INTERVAL: u64 = 256 * 1024;

/// Wraps a response body stream and reports the consumed byte offset back to
/// the gateway so torrent read-ahead can be paced against player consumption.
struct ReportingReader<S> {
    inner: S,
    gateway: Arc<Gateway>,
    torrent_id: TorrentId,
    file_index: usize,
    read_id: u64,
    position: u64,
    last_report: u64,
    finished: bool,
}

impl<S> ReportingReader<S> {
    fn report(&mut self) {
        if self.position != self.last_report {
            self.last_report = self.position;
            self.gateway.report_stream_read(
                self.torrent_id,
                self.file_index,
                self.read_id,
                self.position,
            );
        }
    }

    fn finish(&mut self) {
        if self.finished {
            return;
        }
        self.finished = true;
        self.report();
        self.gateway.end_stream_read(self.torrent_id, self.file_index, self.read_id);
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for ReportingReader<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let result = Pin::new(&mut self.inner).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = &result {
            let read = buf.filled().len().saturating_sub(before);
            if read > 0 {
                self.position = self.position.saturating_add(read as u64);
                if self.position.saturating_sub(self.last_report) >= STREAM_REPORT_INTERVAL {
                    self.report();
                }
            }
        }
        result
    }
}

impl<S> Drop for ReportingReader<S> {
    fn drop(&mut self) {
        self.finish();
    }
}

/// Open a file stream, waiting while a freshly added torrent initializes.
///
/// Waiting is progress-based: a torrent that is moving bytes gets up to a
/// minute, while a swarm with no peers fails after a short stall instead of
/// holding the request open for a fixed timeout.
pub(crate) async fn open_stream(
    stream_service: &StreamService,
    torrent: TorrentId,
    file_idx: usize,
) -> Result<impl AsyncRead + AsyncSeek + Unpin + Send + 'static, (StatusCode, &'static str)> {
    let started = Instant::now();
    let mut last_progress = 0_u64;
    let mut last_progress_at = started;

    loop {
        match stream_service.open(torrent, file_idx).await {
            Ok(stream) => return Ok(stream),
            Err(error) => {
                let initializing = format!("{error:#}").contains("initializing");
                if !initializing {
                    tracing::warn!(
                        "Stream open failed for {}/{file_idx}: {error:#}",
                        torrent.raw()
                    );
                    return Err((StatusCode::NOT_FOUND, "Torrent file not found"));
                }
            }
        }

        let now = Instant::now();
        if now.duration_since(started) >= STREAM_MAX_WAIT {
            tracing::warn!("Stream initialization timed out for {}/{file_idx}", torrent.raw());
            return Err((StatusCode::SERVICE_UNAVAILABLE, "Torrent is still initializing"));
        }

        let Some(status) = stream_service.status(torrent, file_idx) else {
            return Err((StatusCode::NOT_FOUND, "Torrent file not found"));
        };
        let initializing = match status.phase {
            StreamPhase::Error => {
                tracing::warn!("Torrent failed while opening stream {}/{file_idx}", torrent.raw());
                return Err((StatusCode::SERVICE_UNAVAILABLE, "Torrent failed to initialize"));
            }
            StreamPhase::Paused => {
                return Err((StatusCode::CONFLICT, "Torrent is paused"));
            }
            StreamPhase::Initializing => true,
            StreamPhase::Live => false,
        };

        if status.progress_bytes > last_progress {
            last_progress = status.progress_bytes;
            last_progress_at = now;
        } else if !initializing
            && now.duration_since(last_progress_at) >= STREAM_STALL_WAIT
            && status.peers == 0
        {
            tracing::warn!(
                "Stream is waiting for peers for {}/{file_idx} after {:.1}s",
                torrent.raw(),
                now.duration_since(started).as_secs_f32()
            );
            return Err((StatusCode::SERVICE_UNAVAILABLE, "Waiting for peers"));
        }

        sleep(STREAM_POLL).await;
    }
}

/// Inclusive byte range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

impl ByteRange {
    #[must_use]
    pub const fn len(self) -> u64 {
        self.end - self.start + 1
    }

    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.len() == 0
    }
}

/// Serve a file from the local cache or downloads folder.
///
/// The id is resolved through the gateway's library index; the request never
/// supplies a filesystem path directly.
pub async fn library_stream(
    State(state): State<AppState>,
    Path(id): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let Some(path) = state.gateway.library_file_path(&id) else {
        return (StatusCode::NOT_FOUND, "Library file not found").into_response();
    };
    serve_local_path(&path, method, &headers).await
}

/// Serve an already-downloaded local path with `Accept-Ranges`, `HEAD`, and
/// `206` support.  Completed torrent streams use this fast path so seeking is
/// an instant local-file seek instead of a piece wait.
async fn serve_local_path(path: &FsPath, method: Method, headers: &HeaderMap) -> Response {
    let mut file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(error) => {
            tracing::warn!("Library stream open failed: {error:#}");
            return (StatusCode::NOT_FOUND, "Library file not found").into_response();
        }
    };
    let len = match file.metadata().await {
        Ok(metadata) => metadata.len(),
        Err(error) => {
            tracing::warn!("Library stream metadata failed: {error:#}");
            return (StatusCode::INTERNAL_SERVER_ERROR, "Could not read file").into_response();
        }
    };

    let range_header = headers.get(header::RANGE).and_then(|value| value.to_str().ok());
    let range = match parse_range(range_header, len) {
        Ok(range) => range,
        Err(RangeError) => {
            let mut response_headers = HeaderMap::new();
            response_headers.insert(header::CONTENT_RANGE, header_value(format!("bytes */{len}")));
            return (StatusCode::RANGE_NOT_SATISFIABLE, response_headers).into_response();
        }
    };

    let (start, end, status) = match range {
        Some(range) => (range.start, range.end, StatusCode::PARTIAL_CONTENT),
        None => (0, len.saturating_sub(1), StatusCode::OK),
    };
    let content_len = if len == 0 { 0 } else { end - start + 1 };

    if let Err(error) = file.seek(SeekFrom::Start(start)).await {
        tracing::warn!("Library stream seek failed: {error:#}");
        return (StatusCode::INTERNAL_SERVER_ERROR, "Could not seek file").into_response();
    }

    let mut response_headers = HeaderMap::new();
    response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    response_headers.insert(header::CONTENT_LENGTH, header_value(content_len));
    response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response_headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    response_headers.insert(
        header::CONTENT_TYPE,
        header_value(mime_guess::from_path(path).first_or_octet_stream()),
    );
    if status == StatusCode::PARTIAL_CONTENT {
        response_headers
            .insert(header::CONTENT_RANGE, header_value(format!("bytes {start}-{end}/{len}")));
    }

    if method == Method::HEAD {
        return (status, response_headers).into_response();
    }

    let limited = file.take(content_len);
    let body = Body::from_stream(ReaderStream::with_capacity(limited, 64 * 1024));
    (status, response_headers, body).into_response()
}

/// The range header was malformed or unsatisfiable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RangeError;

impl std::fmt::Display for RangeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("invalid byte range")
    }
}

impl std::error::Error for RangeError {}

/// Parse a single `Range: bytes=...` header.
///
/// Returns `Ok(None)` when there is no range, `Err(())` when it is malformed or
/// unsatisfiable.  Multiple ranges are intentionally rejected: browsers and
/// players use a single range, and a multipart response buys us nothing.
pub fn parse_range(header: Option<&str>, len: u64) -> Result<Option<ByteRange>, RangeError> {
    let Some(value) = header else {
        return Ok(None);
    };
    let value = value.trim();
    let Some(spec) = value.strip_prefix("bytes=") else {
        return Err(RangeError);
    };
    if spec.contains(',') {
        return Err(RangeError);
    }
    let (start_s, end_s) = spec.split_once('-').ok_or(RangeError)?;
    if len == 0 {
        return Err(RangeError);
    }

    let (start, end) = if start_s.is_empty() {
        let suffix: u64 = end_s.parse().map_err(|_| RangeError)?;
        if suffix == 0 {
            return Err(RangeError);
        }
        (len.saturating_sub(suffix), len - 1)
    } else {
        let start: u64 = start_s.parse().map_err(|_| RangeError)?;
        if start >= len {
            return Err(RangeError);
        }
        let end = if end_s.is_empty() {
            len - 1
        } else {
            let end: u64 = end_s.parse().map_err(|_| RangeError)?;
            if end < start {
                return Err(RangeError);
            }
            end.min(len - 1)
        };
        (start, end)
    };

    Ok(Some(ByteRange { start, end }))
}

fn header_value(value: impl ToString) -> HeaderValue {
    HeaderValue::from_str(&value.to_string())
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"))
}

fn completed_local_stream_path(
    state: &AppState,
    stream_service: &StreamService,
    torrent: TorrentId,
    file_idx: usize,
) -> Option<PathBuf> {
    let status = stream_service.status(torrent, file_idx)?;
    let file_size = status.file_size?;
    let complete = status.file_downloaded.is_some_and(|downloaded| downloaded >= file_size)
        || (status.file_size.is_none()
            && status.total_bytes > 0
            && status.progress_bytes >= status.total_bytes);
    if !complete {
        return None;
    }
    let name = stream_service.file_name(torrent, file_idx)?;
    let base = name.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let entry = state
        .gateway
        .library()
        .into_iter()
        .find(|entry| entry.size == file_size && entry.name.to_ascii_lowercase() == base)?;
    state.gateway.library_file_path(&entry.id)
}

/// Serve a torrent file with `Accept-Ranges`, `HEAD`, and `206` support.
pub async fn stream_file(
    State(state): State<AppState>,
    Path((torrent_id, file_idx)): Path<(usize, usize)>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let Some(stream_service) = &state.stream else {
        return (StatusCode::SERVICE_UNAVAILABLE, "Stream engine unavailable").into_response();
    };
    let torrent = TorrentId::new(torrent_id);
    if let Some(path) = completed_local_stream_path(&state, stream_service, torrent, file_idx) {
        return serve_local_path(&path, method, &headers).await;
    }
    let mut stream = match open_stream(stream_service, torrent, file_idx).await {
        Ok(stream) => stream,
        Err((status, message)) => return (status, message).into_response(),
    };

    let len = match stream_service.file_len(torrent, file_idx) {
        Some(len) => len,
        None => match stream.seek(SeekFrom::End(0)).await {
            Ok(position) => position,
            Err(error) => {
                tracing::warn!("Stream length failed for {torrent_id}/{file_idx}: {error:#}");
                return (StatusCode::INTERNAL_SERVER_ERROR, "Could not read torrent")
                    .into_response();
            }
        },
    };

    let range_header = headers.get(header::RANGE).and_then(|value| value.to_str().ok());
    let range = match parse_range(range_header, len) {
        Ok(range) => range,
        Err(RangeError) => {
            let mut response_headers = HeaderMap::new();
            response_headers.insert(header::CONTENT_RANGE, header_value(format!("bytes */{len}")));
            return (StatusCode::RANGE_NOT_SATISFIABLE, response_headers).into_response();
        }
    };

    let (start, end, status) = match range {
        Some(range) => (range.start, range.end, StatusCode::PARTIAL_CONTENT),
        None => (0, len.saturating_sub(1), StatusCode::OK),
    };
    let content_len = if len == 0 { 0 } else { end - start + 1 };

    if let Err(error) = stream.seek(SeekFrom::Start(start)).await {
        tracing::warn!("Stream seek failed for {torrent_id}/{file_idx}: {error:#}");
        return (StatusCode::INTERNAL_SERVER_ERROR, "Could not seek torrent").into_response();
    }

    let mut response_headers = HeaderMap::new();
    response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    response_headers.insert(header::CONTENT_LENGTH, header_value(content_len));
    response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response_headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    if let Some(mime) = stream_service.mime(torrent, file_idx) {
        response_headers.insert(header::CONTENT_TYPE, header_value(mime));
    } else {
        response_headers
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
    }
    if status == StatusCode::PARTIAL_CONTENT {
        response_headers
            .insert(header::CONTENT_RANGE, header_value(format!("bytes {start}-{end}/{len}")));
    }

    if method == Method::HEAD {
        return (status, response_headers).into_response();
    }

    let read_id = state.gateway.begin_stream_read(torrent, file_idx, start);
    let limited = stream.take(content_len);
    let reporting = ReportingReader {
        inner: limited,
        gateway: Arc::clone(&state.gateway),
        torrent_id: torrent,
        file_index: file_idx,
        read_id,
        position: start,
        last_report: start,
        finished: false,
    };
    let body = Body::from_stream(ReaderStream::with_capacity(reporting, 64 * 1024));
    (status, response_headers, body).into_response()
}

#[cfg(test)]
mod tests {
    use super::parse_range;

    #[test]
    fn parses_standard_ranges() {
        assert_eq!(parse_range(Some("bytes=0-99"), 1000).unwrap().unwrap().len(), 100);
        assert_eq!(parse_range(Some("bytes=100-"), 1000).unwrap().unwrap().end, 999);
        assert_eq!(parse_range(Some("bytes=-100"), 1000).unwrap().unwrap().start, 900);
        assert_eq!(parse_range(None, 1000).unwrap(), None);
    }

    #[test]
    fn clamps_and_rejects() {
        assert_eq!(parse_range(Some("bytes=900-5000"), 1000).unwrap().unwrap().end, 999);
        assert!(parse_range(Some("bytes=1000-"), 1000).is_err());
        assert!(parse_range(Some("bytes=5-1"), 1000).is_err());
        assert!(parse_range(Some("bytes=0-1,3-4"), 1000).is_err());
        assert!(parse_range(Some("nibbles=0-1"), 1000).is_err());
    }
}
