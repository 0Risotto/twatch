//! On-demand cached thumbnails for local library media.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use tokio::process::Command;
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;

const MAX_CONCURRENT_JOBS: usize = 2;
const POSTER_CACHE_VERSION: &str = "poster-v2";
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(20);

pub struct ThumbnailService {
    root: PathBuf,
    semaphore: Arc<Semaphore>,
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl ThumbnailService {
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&root);
        Self {
            root,
            semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_JOBS)),
            locks: Mutex::new(HashMap::new()),
        }
    }

    fn cache_key(id: &str, size: u64, modified_ms: Option<u64>) -> String {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in POSTER_CACHE_VERSION
            .as_bytes()
            .iter()
            .chain(id.as_bytes())
            .chain(&size.to_le_bytes())
            .chain(&modified_ms.unwrap_or(0).to_le_bytes())
        {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        format!("{hash:016x}")
    }

    /// Remove all cached thumbnail images; the next request regenerates them.
    pub fn clear(&self) -> std::io::Result<()> {
        if !self.root.exists() {
            return Ok(());
        }
        for entry in std::fs::read_dir(&self.root)? {
            let entry = entry?;
            let path = entry.path();
            if path.is_file() {
                let _ = std::fs::remove_file(path);
            }
        }
        Ok(())
    }

    /// Generate (or reuse) a poster-shaped JPEG thumbnail for a local media file.
    pub async fn ensure(
        &self,
        id: &str,
        path: &Path,
        size: u64,
        modified_ms: Option<u64>,
    ) -> Result<PathBuf, String> {
        let key = Self::cache_key(id, size, modified_ms);
        let destination = self.root.join(format!("{key}.jpg"));
        if destination.is_file() {
            return Ok(destination);
        }

        let lock = {
            let mut locks = self.locks.lock().unwrap_or_else(|e| e.into_inner());
            locks
                .entry(key.clone())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _guard = lock.lock().await;
        if destination.is_file() {
            return Ok(destination);
        }
        let _permit = self
            .semaphore
            .acquire()
            .await
            .map_err(|error| format!("Thumbnail queue unavailable: {error}"))?;

        let temp = self.root.join(format!("{key}-{}.tmp.jpg", std::process::id()));
        let mut generated = false;
        for seek in [Some("00:00:10"), Some("00:00:03"), None] {
            let _ = tokio::fs::remove_file(&temp).await;
            let mut command = Command::new("ffmpeg");
            command.kill_on_drop(true).args(["-hide_banner", "-loglevel", "error", "-y"]);
            if let Some(seek) = seek {
                command.args(["-ss", seek]);
            }
            command
                .arg("-i")
                .arg(path)
                .args([
                    "-an",
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=360:540:force_original_aspect_ratio=increase,crop=360:540",
                    "-q:v",
                    "4",
                ])
                .arg(&temp)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let status = tokio::time::timeout(FFMPEG_TIMEOUT, command.status()).await;
            if matches!(status, Ok(Ok(result)) if result.success())
                && tokio::fs::metadata(&temp).await.is_ok_and(|meta| meta.len() > 0)
            {
                generated = true;
                break;
            }
        }
        if !generated {
            let _ = tokio::fs::remove_file(&temp).await;
            return Err("Could not generate a thumbnail".into());
        }
        tokio::fs::rename(&temp, &destination)
            .await
            .map_err(|error| format!("Could not save thumbnail: {error}"))?;
        Ok(destination)
    }

    pub async fn serve_file(path: PathBuf, content_type: &str) -> Response {
        let file = match tokio::fs::File::open(&path).await {
            Ok(file) => file,
            Err(_) => return (StatusCode::NOT_FOUND, "Thumbnail not found").into_response(),
        };
        let len = match file.metadata().await {
            Ok(metadata) => metadata.len(),
            Err(_) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, "Could not read thumbnail")
                    .into_response();
            }
        };
        let body = Body::from_stream(ReaderStream::new(file));
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CONTENT_LENGTH, len)
            .header(header::CACHE_CONTROL, "private, max-age=86400")
            .body(body)
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
    }
}
