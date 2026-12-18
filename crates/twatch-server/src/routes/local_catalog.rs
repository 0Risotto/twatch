//! Local library entries exposed as catalog items and releases.

use std::path::Path;

use twatch_core::domain::catalog::{
    Artwork, CatalogItem, CatalogRelease, CatalogReleasePage, MediaType,
};
use twatch_core::gateway::{LibraryEntry, MediaKind};

use crate::state::AppState;

/// Convert matching local library files into catalog items. The existing
/// library scan remains the source of truth; no separate index is maintained.
pub fn search(state: &AppState, query: &str, types: &[MediaType]) -> Vec<CatalogItem> {
    let query = query.trim().to_lowercase();
    let mut items: Vec<CatalogItem> = items(state, types)
        .into_iter()
        .filter(|item| {
            item.title.to_lowercase().contains(&query)
                || item
                    .description
                    .as_deref()
                    .is_some_and(|description| description.to_lowercase().contains(&query))
        })
        .collect();
    items.sort_by_key(|item| item.title.to_lowercase());
    items.truncate(twatch_core::domain::catalog::CATALOG_PAGE_LIMIT as usize);
    items
}

/// Return local catalog items for browse rows when no search query is active.
pub fn all(state: &AppState, types: &[MediaType]) -> Vec<CatalogItem> {
    let mut items = items(state, types);
    items.sort_by_key(|item| item.title.to_lowercase());
    items.truncate(twatch_core::domain::catalog::CATALOG_PAGE_LIMIT as usize);
    items
}

fn items(state: &AppState, types: &[MediaType]) -> Vec<CatalogItem> {
    state
        .gateway
        .library()
        .into_iter()
        .filter(|entry| types.is_empty() || types.contains(&media_type(entry)))
        .map(|entry| item_for(&entry))
        .collect()
}

/// Resolve one local item by its library ID.
pub fn item(state: &AppState, id: &str) -> Option<CatalogItem> {
    state.gateway.library().into_iter().find(|entry| entry.id == id).map(|entry| item_for(&entry))
}

/// Return the local file as a playable release.
pub fn releases(state: &AppState, id: &str) -> Option<CatalogReleasePage> {
    let entry = state.gateway.library().into_iter().find(|entry| entry.id == id)?;
    Some(CatalogReleasePage {
        releases: vec![CatalogRelease {
            id: format!("local:{}", entry.id),
            plugin_id: "local".into(),
            item_id: entry.id.clone(),
            episode_id: None,
            title: entry.name.clone(),
            source: twatch_core::domain::catalog::ReleaseSource::Local,
            quality: None,
            size: Some(entry.size),
            seeders: None,
            leechers: None,
            magnet: None,
            url: None,
            file_index: None,
            filename: None,
        }],
    })
}

fn item_for(entry: &LibraryEntry) -> CatalogItem {
    let title = title(&entry.name);
    CatalogItem {
        id: entry.id.clone(),
        plugin_id: "local".into(),
        media_type: media_type(entry),
        title,
        original_title: None,
        year: None,
        description: Some(format!("Local file in {} · {}", root_label(entry), entry.relative_path)),
        genres: Vec::new(),
        external_ids: Default::default(),
        artwork: Artwork::default(),
        episodes: Vec::new(),
        tracks: Vec::new(),
        authors: Vec::new(),
        artists: Vec::new(),
        album: None,
        isbn: None,
        metadata: Default::default(),
    }
}

fn media_type(entry: &LibraryEntry) -> MediaType {
    match entry.media.kind {
        MediaKind::Audio => MediaType::Music,
        MediaKind::Book => MediaType::Book,
        MediaKind::Video if looks_like_episode(&entry.name) => MediaType::Series,
        _ => MediaType::Movie,
    }
}

fn root_label(entry: &LibraryEntry) -> &'static str {
    match entry.root {
        twatch_core::gateway::LibraryRoot::Cache => "cache",
        twatch_core::gateway::LibraryRoot::Downloads => "downloads",
    }
}

fn title(name: &str) -> String {
    let stem = Path::new(name).file_stem().and_then(|stem| stem.to_str()).unwrap_or(name);
    let mut title = String::with_capacity(stem.len());
    let mut last_space = false;
    for ch in stem.chars() {
        let ch = match ch {
            '.' | '_' | '-' => ' ',
            other => other,
        };
        if ch == ' ' {
            if !last_space && !title.is_empty() {
                title.push(ch);
            }
            last_space = true;
        } else {
            title.push(ch);
            last_space = false;
        }
    }
    title.trim().to_owned()
}

fn looks_like_episode(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.contains("season ") || lower.contains("episode ") {
        return true;
    }
    let bytes = lower.as_bytes();
    let mut index = 0;
    while index + 4 < bytes.len() {
        if bytes[index] == b's'
            && bytes[index + 1].is_ascii_digit()
            && bytes[index + 2].is_ascii_digit()
            && bytes[index + 3] == b'e'
            && bytes[index + 4].is_ascii_digit()
        {
            return true;
        }
        index += 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{looks_like_episode, title};

    #[test]
    fn cleans_local_titles() {
        assert_eq!(title("Local.Movie.2024.mp4"), "Local Movie 2024");
        assert_eq!(title("Show_S01E02.mkv"), "Show S01E02");
    }

    #[test]
    fn detects_episode_names() {
        assert!(looks_like_episode("Show.S01E02.mkv"));
        assert!(looks_like_episode("Show Season 2 Episode 1.mkv"));
        assert!(!looks_like_episode("Movie.2024.mkv"));
    }
}
