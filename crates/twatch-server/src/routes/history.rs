use axum::Json;
use axum::extract::State;

use twatch_core::gateway::DeleteReport;

use super::dto::{
    HistoryDeleteRequest, HistoryEntryDto, HistoryUpdateRequest, OkResponse, ProgressRequest,
    ProgressResetRequest,
};
use crate::error::ApiError;
use crate::state::AppState;

pub async fn history(State(state): State<AppState>) -> Json<Vec<HistoryEntryDto>> {
    Json(state.gateway.history().into_iter().map(HistoryEntryDto::from).collect())
}

pub async fn update_history(
    State(state): State<AppState>,
    Json(request): Json<HistoryUpdateRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    if request.name.is_none() && request.watched.is_none() {
        return Err(ApiError::bad_request("History update requires name or watched"));
    }
    if let Some(name) = request.name.as_deref() {
        state.gateway.rename_history(&request.url, name)?;
    }
    if let Some(watched) = request.watched {
        state.gateway.set_history_watched(&request.url, watched)?;
    }
    Ok(Json(OkResponse { ok: true }))
}

pub async fn delete_history_entries(
    State(state): State<AppState>,
    Json(request): Json<HistoryDeleteRequest>,
) -> Json<DeleteReport> {
    if request.all {
        return Json(state.gateway.clear_history());
    }
    Json(state.gateway.delete_history_entries(&request.urls))
}

pub async fn save_progress(
    State(state): State<AppState>,
    Json(request): Json<ProgressRequest>,
) -> Json<OkResponse> {
    state.gateway.save_progress_with_session(
        &request.url,
        &request.file,
        request.position,
        request.duration,
        request.session_started_at,
    );
    Json(OkResponse { ok: true })
}

pub async fn reset_progress(
    State(state): State<AppState>,
    Json(request): Json<ProgressResetRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    state.gateway.reset_progress(
        &request.source,
        request.url.as_deref(),
        request.library_id.as_deref(),
    )?;
    Ok(Json(OkResponse { ok: true }))
}
