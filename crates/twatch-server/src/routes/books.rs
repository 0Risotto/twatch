//! Import a remote book file into the local library.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::Deserialize;

use twatch_core::gateway::{LibraryEntry, LibraryRoot};
use twatch_engine::books::{BookImportError, download_book};

use crate::error::ApiError;
use crate::state::AppState;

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
    let config = state.gateway.config();
    let destination =
        download_book(&config.download_dir, &request.url).await.map_err(|error| match error {
            BookImportError::InvalidUrl(message) => ApiError::bad_request(message),
            BookImportError::Download(message) => ApiError::new(StatusCode::BAD_GATEWAY, message),
            BookImportError::Io(error) => ApiError::from(error),
        })?;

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
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "book was saved but not indexed")
        })
}
