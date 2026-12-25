//! Import a remote book file into the local library.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::State;
use futures_util::StreamExt;
use serde::Deserialize;
use tokio::io::AsyncWriteExt;

use twatch_core::config::paths;
use twatch_core::gateway::{LibraryEntry, LibraryRoot};

use crate::error::ApiError;
use crate::state::AppState;

const MAX_BOOK_BYTES: u64 = 250 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Deserialize)]
pub struct ImportBookRequest {
    pub url: String,
}

/// Download a plugin-provided book into the library's downloads root and
/// return the newly indexed library entry. The URL is only fetched after an
/// explicit user action.
pub async fn import_book(
    State(state): State<AppState>,
    Json(request): Json<ImportBookRequest>,
) -> Result<Json<LibraryEntry>, ApiError> {
    let url = reqwest::Url::parse(request.url.trim())
        .map_err(|_| ApiError::bad_request("book URL is invalid"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ApiError::bad_request("book URL must use HTTP or HTTPS"));
    }
    let filename =
        filename(&url).ok_or_else(|| ApiError::bad_request("book URL has no file name"))?;
    let config = state.gateway.config();
    let books_dir = paths::books_dir(&config.download_dir);
    tokio::fs::create_dir_all(&books_dir)
        .await
        .map_err(|error| ApiError::from(anyhow::Error::from(error)))?;
    let destination = unique_destination(&books_dir, &filename);
    let temporary = books_dir.join(format!(
        ".download-{}-{}",
        std::process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos())
    ));

    let client = reqwest::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .redirect(reqwest::redirect::Policy::limited(3))
        .user_agent("twatch-book-import/0.1")
        .build()
        .map_err(|error| ApiError::from(anyhow::Error::from(error)))?;
    let result = download(&client, url, &temporary).await;
    if let Err(error) = result {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(ApiError::new(axum::http::StatusCode::BAD_GATEWAY, error.to_string()));
    }
    tokio::fs::rename(&temporary, &destination)
        .await
        .map_err(|error| ApiError::from(anyhow::Error::from(error)))?;

    let entries = state.gateway.rescan_library();
    let relative = destination
        .strip_prefix(&config.download_dir)
        .unwrap_or(&destination)
        .to_string_lossy()
        .replace('\\', "/");
    entries
        .into_iter()
        .find(|entry| entry.root == LibraryRoot::Downloads && entry.relative_path == relative)
        .map(Json)
        .ok_or_else(|| {
            ApiError::new(
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                "book was saved but not indexed",
            )
        })
}

async fn download(client: &reqwest::Client, url: reqwest::Url, path: &Path) -> anyhow::Result<()> {
    let response = client.get(url).send().await?;
    if !response.status().is_success() {
        anyhow::bail!("book source returned HTTP {}", response.status());
    }
    if response.content_length().is_some_and(|length| length > MAX_BOOK_BYTES) {
        anyhow::bail!("book file is too large");
    }
    let mut file = tokio::fs::File::create(path).await?;
    let mut written = 0_u64;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        written += chunk.len() as u64;
        if written > MAX_BOOK_BYTES {
            anyhow::bail!("book file is too large");
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok(())
}

fn filename(url: &reqwest::Url) -> Option<String> {
    let raw = url.path_segments()?.next_back()?;
    let raw = raw.replace("%20", " ").replace("%2F", "/");
    let name = Path::new(&raw).file_name()?.to_str()?.trim();
    if name.is_empty() {
        return None;
    }
    let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(extension.as_str(), "pdf" | "epub" | "txt" | "mobi" | "azw3" | "cbz" | "cbr") {
        return None;
    }
    let mut clean = name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-' | ' ') {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    if clean.len() > 180 {
        clean.truncate(180);
    }
    Some(clean)
}

fn unique_destination(directory: &Path, filename: &str) -> PathBuf {
    let candidate = directory.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("book");
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("bin");
    for index in 1..10_000 {
        let candidate = directory.join(format!("{stem}-{index}.{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    directory.join(filename)
}
