use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use twatch_core::gateway::{DeleteReport, LibraryEntry, MediaKind};

use super::transcode;
use crate::error::ApiError;
use crate::library_store::{self, LibraryGroupsResponse};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct DeleteLibraryRequest {
    pub ids: Vec<String>,
}

pub async fn library(State(state): State<AppState>) -> Json<Vec<LibraryEntry>> {
    Json(state.gateway.library())
}

pub async fn rescan_library(State(state): State<AppState>) -> Json<Vec<LibraryEntry>> {
    Json(state.gateway.rescan_library())
}

pub async fn delete_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<DeleteReport>, ApiError> {
    state.transcode.stop(&transcode::library_key(&id)).await;
    Ok(Json(state.gateway.delete_library_file(&id)?))
}

pub async fn delete_library_files(
    State(state): State<AppState>,
    Json(request): Json<DeleteLibraryRequest>,
) -> Json<DeleteReport> {
    for id in &request.ids {
        state.transcode.stop(&transcode::library_key(id)).await;
    }
    Json(state.gateway.delete_library_files(&request.ids))
}

pub async fn library_thumbnail(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let Some(entry) = state.gateway.library().into_iter().find(|entry| entry.id == id) else {
        return (StatusCode::NOT_FOUND, "Library file not found").into_response();
    };
    let Some(path) = state.gateway.library_file_path(&id) else {
        return (StatusCode::NOT_FOUND, "Library file not found").into_response();
    };
    match entry.media.kind {
        MediaKind::Image => {
            let mime = mime_guess::from_path(&entry.name).first_or_octet_stream().to_string();
            crate::thumbnails::ThumbnailService::serve_file(path, &mime).await
        }
        MediaKind::Video | MediaKind::Audio => {
            match state.thumbnails.ensure(&entry.id, &path, entry.size, entry.modified_ms).await {
                Ok(thumbnail) => {
                    crate::thumbnails::ThumbnailService::serve_file(thumbnail, "image/jpeg").await
                }
                Err(error) => {
                    tracing::debug!(library = %entry.id, "Library thumbnail unavailable: {error}");
                    (StatusCode::NOT_FOUND, "Thumbnail unavailable").into_response()
                }
            }
        }
        _ => (StatusCode::NOT_FOUND, "No thumbnail for this file type").into_response(),
    }
}

pub async fn library_groups(
    State(state): State<AppState>,
) -> Result<Json<LibraryGroupsResponse>, ApiError> {
    library_store::library_groups(&state).map(Json)
}

pub async fn refresh_library_thumbnails(
    State(state): State<AppState>,
) -> Result<Json<super::dto::OkResponse>, ApiError> {
    library_store::refresh_thumbnails(&state)?;
    Ok(Json(super::dto::OkResponse { ok: true }))
}
