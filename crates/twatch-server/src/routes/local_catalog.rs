//! Local library entries exposed as catalog items and releases.

use twatch_core::domain::catalog::{
    Artwork, CATALOG_PAGE_LIMIT, CatalogItem, CatalogOrigin, CatalogRelease, CatalogReleasePage,
    CatalogSearchResponse, MediaType, ReleaseSource,
};
use twatch_core::domain::media::naming::{ParsedLocalName, parse_local_name};
use twatch_core::gateway::LibraryEntry;

use crate::state::AppState;

/// One local file alongside its parsed identity.
#[derive(Debug, Clone)]
pub(crate) struct LocalEntryInfo {
    pub entry: LibraryEntry,
    pub parsed: ParsedLocalName,
}

/// Return local catalog items for browse rows when no search query is active.
pub fn all(state: &AppState, types: &[MediaType]) -> Vec<CatalogItem> {
    let mut items: Vec<CatalogItem> =
        entries(state, types).into_iter().map(|info| item_from_info(&info)).collect();
    items.sort_by_key(|item| item.title.to_lowercase());
    items.truncate(CATALOG_PAGE_LIMIT as usize);
    items
}

pub(crate) fn entries(state: &AppState, types: &[MediaType]) -> Vec<LocalEntryInfo> {
    state
        .gateway
        .library()
        .into_iter()
        .map(|entry| {
            let parsed = parse_local_name(&entry);
            LocalEntryInfo { entry, parsed }
        })
        .filter(|info| types.is_empty() || types.contains(&info.parsed.media_type))
        .collect()
}

pub(crate) fn matching_entries(
    state: &AppState,
    query: &str,
    types: &[MediaType],
) -> Vec<LocalEntryInfo> {
    let query = query.trim().to_lowercase();
    let mut entries: Vec<LocalEntryInfo> = entries(state, types)
        .into_iter()
        .filter(|info| {
            info.parsed.title.to_lowercase().contains(&query)
                || info.entry.name.to_lowercase().contains(&query)
                || info.entry.relative_path.to_lowercase().contains(&query)
        })
        .collect();
    entries.sort_by_key(|info| info.parsed.title.to_lowercase());
    entries
}

/// Resolve one local item by its library ID.
pub fn item(state: &AppState, id: &str) -> Option<CatalogItem> {
    let entry = state.gateway.library().into_iter().find(|entry| entry.id == id)?;
    Some(item_for(&entry))
}

/// Return the local file as a playable release.
pub fn releases(state: &AppState, id: &str) -> Option<CatalogReleasePage> {
    let entry = state.gateway.library().into_iter().find(|entry| entry.id == id)?;
    Some(CatalogReleasePage { releases: vec![local_release(&entry, None)] })
}

/// Merge local files into plugin search results without creating duplicate
/// cards. Files with a recorded catalog origin resolve to their original item;
/// older files fall back to exact normalized title/year matching.
pub(crate) fn merge_into_search(
    state: &AppState,
    response: &mut CatalogSearchResponse,
    query: &str,
    types: &[MediaType],
) {
    for info in matching_entries(state, query, types) {
        if let Some(origin) = state.gateway.catalog_origin_for_file(&info.entry.name) {
            let already_present =
                response.items.iter().any(|item| same_identity(item, &origin.item));
            if !already_present {
                let allowed = types.is_empty() || types.contains(&origin.item.media_type);
                if allowed {
                    response.items.push(origin.item);
                }
            }
            continue;
        }

        let matched_plugin =
            response.items.iter().any(|item| entry_matches_item(&info, item, None));
        if matched_plugin {
            continue;
        }

        let local = item_from_info(&info);
        let duplicate = response.items.iter().any(|item| {
            item.plugin_id == "local"
                && item.media_type == local.media_type
                && item.year == local.year
                && normalize_title(&item.title) == normalize_title(&local.title)
        });
        if !duplicate {
            response.items.push(local);
        }
    }
}

/// Find local files belonging to a plugin catalog item, optionally narrowed to
/// a selected episode. Recorded origins take priority; filename parsing lets
/// files downloaded outside the catalog UI still merge by title/year/episode.
pub(crate) fn local_releases_for_item(
    state: &AppState,
    plugin_id: &str,
    id: &str,
    media_type: MediaType,
    episode_id: Option<&str>,
    item: Option<&CatalogItem>,
) -> Vec<CatalogRelease> {
    let selected_episode = episode_id.and_then(|episode_id| {
        item.and_then(|item| item.episodes.iter().find(|episode| episode.id == episode_id))
            .map(|episode| (episode.season, episode.episode))
    });

    entries(state, &[])
        .into_iter()
        .filter_map(|info| {
            let origin = state.gateway.catalog_origin_for_file(&info.entry.name);
            let origin_matches = origin.as_ref().is_some_and(|origin| {
                same_identity_fields(
                    &origin.item.plugin_id,
                    &origin.item.id,
                    origin.item.media_type,
                    plugin_id,
                    id,
                    media_type,
                ) && origin_matches_episode(origin, &info.parsed, episode_id, selected_episode)
            });
            let fuzzy_matches =
                item.is_some_and(|item| entry_matches_item(&info, item, episode_id));
            (origin_matches || fuzzy_matches).then(|| local_release(&info.entry, episode_id))
        })
        .collect()
}

fn item_for(entry: &LibraryEntry) -> CatalogItem {
    let parsed = parse_local_name(entry);
    item_from_parsed(entry, parsed)
}

fn item_from_info(info: &LocalEntryInfo) -> CatalogItem {
    item_from_parsed(&info.entry, info.parsed.clone())
}

fn item_from_parsed(entry: &LibraryEntry, parsed: ParsedLocalName) -> CatalogItem {
    CatalogItem {
        id: entry.id.clone(),
        plugin_id: "local".into(),
        media_type: parsed.media_type,
        title: parsed.title,
        original_title: None,
        year: parsed.year,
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

fn local_release(entry: &LibraryEntry, episode_id: Option<&str>) -> CatalogRelease {
    CatalogRelease {
        id: format!("local:{}", entry.id),
        plugin_id: "local".into(),
        item_id: entry.id.clone(),
        episode_id: episode_id.map(str::to_owned),
        title: entry.name.clone(),
        source: ReleaseSource::Local,
        quality: None,
        size: Some(entry.size),
        seeders: None,
        leechers: None,
        magnet: None,
        url: None,
        file_index: None,
        filename: Some(entry.name.clone()),
    }
}

fn same_identity(a: &CatalogItem, b: &CatalogItem) -> bool {
    same_identity_fields(&a.plugin_id, &a.id, a.media_type, &b.plugin_id, &b.id, b.media_type)
}

fn same_identity_fields(
    left_plugin: &str,
    left_id: &str,
    left_type: MediaType,
    right_plugin: &str,
    right_id: &str,
    right_type: MediaType,
) -> bool {
    left_plugin == right_plugin && left_id == right_id && left_type == right_type
}

fn origin_matches_episode(
    origin: &CatalogOrigin,
    parsed: &ParsedLocalName,
    episode_id: Option<&str>,
    selected_episode: Option<(Option<u16>, Option<u16>)>,
) -> bool {
    let Some(episode_id) = episode_id else {
        return !matches!(origin.item.media_type, MediaType::Series | MediaType::Anime)
            || origin.episode_id.is_none();
    };

    if let Some(origin_episode) = origin.episode_id.as_deref() {
        return origin_episode == episode_id;
    }

    let Some((season, episode)) = selected_episode else {
        return false;
    };
    match (parsed.season, parsed.episode) {
        (Some(local_season), Some(local_episode)) => {
            season == Some(local_season) && episode == Some(local_episode)
        }
        _ => false,
    }
}

fn entry_matches_item(info: &LocalEntryInfo, item: &CatalogItem, episode_id: Option<&str>) -> bool {
    if item.plugin_id == "local" {
        return false;
    }
    if !types_compatible(info.parsed.media_type, item.media_type) {
        return false;
    }
    let local_title = normalize_title(&info.parsed.title);
    if local_title.is_empty() || local_title != normalize_title(&item.title) {
        return false;
    }
    if let (Some(local_year), Some(item_year)) = (info.parsed.year, item.year)
        && local_year != item_year
    {
        let has_episode_coordinates = info.parsed.season.is_some() && info.parsed.episode.is_some();
        if !matches!(item.media_type, MediaType::Series | MediaType::Anime)
            || !has_episode_coordinates
        {
            return false;
        }
    }

    if matches!(item.media_type, MediaType::Series | MediaType::Anime)
        && let Some(episode_id) = episode_id
    {
        let Some(episode) = item.episodes.iter().find(|episode| episode.id == episode_id) else {
            return false;
        };
        let (Some(local_season), Some(local_episode)) = (info.parsed.season, info.parsed.episode)
        else {
            return false;
        };
        return episode.season == Some(local_season) && episode.episode == Some(local_episode);
    }
    true
}

fn types_compatible(local: MediaType, item: MediaType) -> bool {
    match local {
        MediaType::Movie => matches!(item, MediaType::Movie | MediaType::Anime),
        MediaType::Series => matches!(item, MediaType::Series | MediaType::Anime),
        other => other == item,
    }
}

fn normalize_title(title: &str) -> String {
    title
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch.to_ascii_lowercase() } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn root_label(entry: &LibraryEntry) -> &'static str {
    match entry.root {
        twatch_core::gateway::LibraryRoot::Downloads => "downloads",
    }
}

#[cfg(test)]
mod tests {
    use twatch_core::gateway::{
        LibraryEntry, LibraryRoot, MediaDescriptor, MediaId, MediaKind, PlaybackMode,
    };

    use super::parse_local_name;

    fn entry(name: &str) -> LibraryEntry {
        LibraryEntry {
            id: "test".into(),
            name: name.into(),
            relative_path: name.into(),
            root: LibraryRoot::Downloads,
            size: 0,
            modified_ms: None,
            stream_path: String::new(),
            media: MediaDescriptor {
                id: MediaId::Library("test".into()),
                title: name.into(),
                filename: name.into(),
                kind: MediaKind::Video,
                playback: PlaybackMode::Direct,
                stream_path: None,
                size: 0,
            },
            resume_position: None,
            catalog_link: None,
        }
    }

    #[test]
    fn parses_movie_titles_and_years() {
        let parsed = parse_local_name(&entry("The.Lorax.2012.1080p.BluRay.x264-YIFY.mp4"));
        assert_eq!(parsed.title, "The Lorax");
        assert_eq!(parsed.year, Some(2012));
    }

    #[test]
    fn parses_episode_coordinates() {
        let parsed = parse_local_name(&entry("Show.Name.S02E03.1080p.WEB-DL.mkv"));
        assert_eq!(parsed.title, "Show Name");
        assert_eq!(parsed.season, Some(2));
        assert_eq!(parsed.episode, Some(3));
    }

    #[test]
    fn keeps_plain_titles() {
        let parsed = parse_local_name(&entry("Local.Book.epub"));
        assert_eq!(parsed.title, "Local Book");
    }
}
