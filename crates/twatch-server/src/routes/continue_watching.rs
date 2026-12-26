use axum::Json;
use axum::extract::State;

use twatch_core::domain::history::{PlaybackProgress, display_name};

use super::dto::ContinueWatchingItem;
use crate::state::AppState;

/// Persisted resume points from both torrent history and local library files,
/// newest first, excluding entries that have barely started or nearly ended.
pub async fn continue_watching(State(state): State<AppState>) -> Json<Vec<ContinueWatchingItem>> {
    let mut items = Vec::new();
    // Refresh the local library first so externally deleted files (and their
    // stale history progress) are reconciled before reading history.
    let local_entries = state.gateway.library();

    for entry in state.gateway.history() {
        let Some((file_name, progress)) =
            entry.progress.iter().max_by_key(|(_, progress)| progress.updated_at)
        else {
            continue;
        };
        if !in_progress(progress) {
            continue;
        }
        items.push(ContinueWatchingItem {
            id: format!("history:{}", entry.url),
            source: "download".into(),
            title: display_name(&entry).to_owned(),
            subtitle: file_name.clone(),
            position: progress.position,
            duration: progress.duration,
            progress: progress.fraction(),
            updated_at: progress.updated_at,
            url: Some(entry.url),
            library_id: None,
        });
    }

    let local_progress = state.gateway.local_progress();
    for entry in local_entries {
        let Some(progress) = local_progress.get(&entry.id) else {
            continue;
        };
        if !in_progress(progress) {
            continue;
        }
        let parsed = twatch_core::domain::media::naming::parse_local_name(&entry);
        items.push(ContinueWatchingItem {
            id: format!("library:{}", entry.id),
            source: "library".into(),
            title: parsed.title,
            subtitle: entry.name.clone(),
            position: progress.position,
            duration: progress.duration,
            progress: progress.fraction(),
            updated_at: progress.updated_at,
            url: None,
            library_id: Some(entry.id),
        });
    }

    items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
    let mut seen_files = std::collections::HashSet::new();
    items.retain(|item| {
        let base =
            item.subtitle.rsplit(['/', '\\']).next().unwrap_or(&item.subtitle).to_ascii_lowercase();
        seen_files.insert(base)
    });
    items.truncate(24);
    Json(items)
}

fn in_progress(progress: &PlaybackProgress) -> bool {
    progress.duration > 0.0
        && progress.position > 5.0
        && progress.fraction() > 0.0
        && progress.fraction() < 0.95
}
