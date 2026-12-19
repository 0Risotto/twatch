use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;

use twatch_core::gateway::{DeleteReport, LibraryEntry};

use super::transcode;
use crate::error::ApiError;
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
