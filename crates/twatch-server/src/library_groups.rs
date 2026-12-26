//! Server projection of gateway snapshots into the SQLite library index.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use twatch_core::domain::catalog::{CatalogOrigin, MediaType};
use twatch_core::domain::common::hash::fnv1a64;
use twatch_core::domain::media::naming::{parse_clean_label, parse_local_label, strip_site_prefix};
use twatch_core::gateway::{
    DownloadState, LibraryCatalogLink, LibraryEntry, MediaDescriptor, MediaId, MediaKind,
    PlaybackMode,
};
use twatch_engine::library::{FileRecord, GroupRecord, LibraryGroupsResponse};

use crate::error::ApiError;
use crate::state::AppState;

fn media_type_label(media_type: MediaType) -> String {
    serde_json::to_value(media_type)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| "movie".into())
}

fn episode_file_label(season: Option<u16>, episode: Option<u16>, fallback: &str) -> String {
    match (season, episode) {
        (Some(season), Some(episode)) => format!("S{season:02}E{episode:02}"),
        (None, Some(episode)) => format!("Episode {episode}"),
        _ => fallback.to_owned(),
    }
}

fn normalized_title_key(title: &str) -> String {
    title.chars().filter(|ch| ch.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn group_kind_is_series(kind: &str) -> bool {
    matches!(kind, "series" | "anime")
}

fn origin_key(origin: &CatalogOrigin) -> String {
    format!("origin:{}:{}", origin.item.plugin_id, origin.item.id)
}

fn catalog_link(origin: &CatalogOrigin) -> LibraryCatalogLink {
    let episode = origin.episode_id.as_deref().and_then(|episode_id| {
        origin.item.episodes.iter().find(|episode| episode.id == episode_id)
    });
    LibraryCatalogLink {
        plugin_id: origin.item.plugin_id.clone(),
        item_id: origin.item.id.clone(),
        media_type: origin.item.media_type,
        title: origin.item.title.clone(),
        year: origin.item.year,
        episode_id: origin.episode_id.clone(),
        season: episode.and_then(|episode| episode.season),
        episode: episode.and_then(|episode| episode.episode),
        episode_title: episode.map(|episode| episode.title.clone()),
        episode_description: episode.and_then(|episode| episode.description.clone()),
        episode_thumbnail: episode.and_then(|episode| episode.thumbnail.clone()),
    }
}

fn base_name(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name).trim()
}

fn filename_key(name: &str) -> String {
    base_name(name).to_ascii_lowercase()
}

fn guess_media_kind(name: &str) -> MediaKind {
    let ext = name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
    match ext.as_str() {
        "mp3" | "flac" | "wav" | "aac" | "m4a" | "mka" | "ogg" | "oga" | "opus" | "wma" => {
            MediaKind::Audio
        }
        "epub" | "pdf" | "mobi" | "azw" | "azw3" | "fb2" | "djvu" | "cbz" | "cbr" | "cb7" => {
            MediaKind::Book
        }
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" | "avif" => MediaKind::Image,
        _ => MediaKind::Video,
    }
}

fn stable_hash(value: &str) -> String {
    format!("{:016x}", fnv1a64(value.as_bytes()))
}

fn apply_origin(group: &mut GroupRecord, origin: &CatalogOrigin) {
    group.title = origin.item.title.clone();
    group.year = origin.item.year;
    group.kind = media_type_label(origin.item.media_type);
    group.linked = true;
    group.genres = origin.item.genres.clone();
    group.description = origin.item.description.clone();
    group.poster = origin.item.artwork.poster.clone();
    group.backdrop = origin.item.artwork.background.clone();
    group.sort_name = group.title.to_lowercase();
}

fn stream_status(state: DownloadState, complete: bool) -> &'static str {
    if complete || state == DownloadState::Completed {
        return "ready";
    }
    match state {
        DownloadState::Starting => "starting",
        DownloadState::Downloading => "downloading",
        DownloadState::Streaming => "streaming",
        DownloadState::Paused => "paused",
        DownloadState::Failed => "failed",
        DownloadState::Completed => "ready",
    }
}

fn synthetic_entry(
    id: String,
    name: String,
    relative_path: String,
    size: u64,
    modified_ms: Option<u64>,
    media: MediaDescriptor,
    resume_position: Option<f64>,
    origin: Option<&CatalogOrigin>,
) -> LibraryEntry {
    let stream_path = media.stream_path.clone().unwrap_or_default();
    LibraryEntry {
        id,
        name,
        relative_path,
        root: twatch_core::gateway::LibraryRoot::Downloads,
        size,
        modified_ms,
        stream_path,
        media,
        resume_position,
        catalog_link: origin.map(catalog_link),
    }
}

fn file_lookup_add(
    lookup: &mut HashMap<String, Vec<(String, usize)>>,
    base: &str,
    group_id: &str,
    index: usize,
) {
    lookup.entry(filename_key(base)).or_default().push((group_id.to_owned(), index));
}

fn annotate_history(
    file: &mut FileRecord,
    entry: &twatch_core::domain::history::HistoryEntry,
    name: &str,
    watched: bool,
    last_activity: u64,
) {
    file.history_url = Some(entry.url.clone());
    file.watched |= watched;
    file.last_activity_ms =
        Some(file.last_activity_ms.map_or(last_activity, |v| v.max(last_activity)));
    if file.source != "local"
        && let Some(progress) = entry.progress.get(name).or_else(|| {
            entry
                .progress
                .iter()
                .find(|(key, _)| filename_key(key) == filename_key(name))
                .map(|(_, progress)| progress)
        })
    {
        file.entry.resume_position = Some(progress.position);
        file.history_progress = Some(progress.fraction());
        file.duration = Some(progress.duration);
    }
}

fn collect_records(state: &AppState) -> (String, Vec<GroupRecord>) {
    let mut groups: BTreeMap<String, GroupRecord> = BTreeMap::new();
    let mut origin_groups: HashMap<String, String> = HashMap::new();
    let mut file_lookup: HashMap<String, Vec<(String, usize)>> = HashMap::new();

    // ── 1. Local ready library files ────────────────────────────────
    let local_progress = state.gateway.local_progress();
    for entry in state.gateway.library() {
        let local_point = local_progress.get(&entry.id);
        let parsed = parse_clean_label(&entry.name, entry.media.kind);
        let origin = state.gateway.catalog_origin_for_file(&entry.name);
        let directory = entry
            .relative_path
            .split('/')
            .next()
            .filter(|dir| entry.relative_path.contains('/') && !dir.is_empty());

        let origin_episode = origin.as_ref().and_then(|origin| {
            origin.episode_id.as_ref().and_then(|episode_id| {
                origin.item.episodes.iter().find(|episode| &episode.id == episode_id)
            })
        });
        let season = origin_episode.and_then(|episode| episode.season).or(parsed.season);
        let episode = origin_episode.and_then(|episode| episode.episode).or(parsed.episode);
        let display_title = origin_episode
            .map(|episode| episode_file_label(episode.season, episode.episode, &episode.title))
            .unwrap_or_else(|| {
                if parsed.media_type == MediaType::Series {
                    episode_file_label(parsed.season, parsed.episode, &parsed.title)
                } else {
                    parsed.title.clone()
                }
            });

        let (group_id, default_title, default_year, default_kind) =
            if let Some(directory) = directory {
                let folder = parse_local_label(&format!("{directory}.mp4"), MediaKind::Video);
                let folder_kind = if parsed.media_type == MediaType::Series {
                    "series".to_owned()
                } else {
                    media_type_label(folder.media_type)
                };
                (format!("folder:{directory}"), folder.title, folder.year, folder_kind)
            } else if let Some(origin) = &origin {
                (
                    origin_key(origin),
                    origin.item.title.clone(),
                    origin.item.year,
                    media_type_label(origin.item.media_type),
                )
            } else {
                (
                    format!("file:{}", entry.id),
                    parsed.title.clone(),
                    parsed.year,
                    media_type_label(parsed.media_type),
                )
            };

        let group = groups.entry(group_id.clone()).or_insert_with(|| GroupRecord {
            id: group_id.clone(),
            title: default_title.clone(),
            year: default_year,
            kind: default_kind.clone(),
            linked: false,
            genres: Vec::new(),
            description: None,
            poster: None,
            backdrop: None,
            total_size: 0,
            updated_ms: None,
            sort_name: default_title.to_lowercase(),
            watched: false,
            has_history: false,
            last_activity_ms: None,
            files: Vec::new(),
        });
        if let Some(origin) = &origin {
            origin_groups.insert(origin_key(origin), group_id.clone());
            if !group.linked || group.title == origin.item.title {
                apply_origin(group, origin);
            }
        }
        if parsed.media_type == MediaType::Series && !group_kind_is_series(&group.kind) {
            group.kind = "series".into();
        }
        group.total_size = group.total_size.saturating_add(entry.size);
        if let Some(modified) = entry.modified_ms {
            group.updated_ms =
                Some(group.updated_ms.map_or(modified, |current| current.max(modified)));
        }
        let index = group.files.len();
        let base = entry.name.clone();
        group.files.push(FileRecord {
            entry,
            display_title,
            parsed_year: parsed.year,
            season,
            episode,
            source: "local".into(),
            status: "ready".into(),
            progress: 1.0,
            download_id: None,
            history_url: None,
            watched: false,
            last_activity_ms: None,
            history_progress: local_point.map(|point| point.fraction()),
            duration: local_point.map(|point| point.duration),
        });
        file_lookup_add(&mut file_lookup, &base, &group_id, index);
    }

    // ── 2. Live / paused Watch streams not already in the local scan ─
    for download in state.gateway.downloads() {
        if !download.is_streaming {
            continue;
        }
        let base = base_name(&download.label).to_owned();
        let key = filename_key(&base);
        if let Some((group_id, file_index)) =
            file_lookup.get(&key).and_then(|matches| matches.first()).cloned()
            && let Some(group) = groups.get_mut(&group_id)
            && let Some(file) = group.files.get_mut(file_index)
            && file.source == "local"
        {
            file.download_id = Some(download.id);
            if !download.complete && download.state != DownloadState::Completed {
                // Local scan only contains complete files, so keep it ready.
                file.progress = 1.0;
            }
            continue;
        }

        let origin = state.gateway.catalog_origin_for_file(&base);
        let parsed = parse_clean_label(&base, guess_media_kind(&base));
        let origin_episode = origin.as_ref().and_then(|origin| {
            origin.episode_id.as_ref().and_then(|episode_id| {
                origin.item.episodes.iter().find(|episode| &episode.id == episode_id)
            })
        });
        let season = origin_episode.and_then(|episode| episode.season).or(parsed.season);
        let episode = origin_episode.and_then(|episode| episode.episode).or(parsed.episode);
        let display_title = origin_episode
            .map(|episode| episode_file_label(episode.season, episode.episode, &episode.title))
            .unwrap_or_else(|| {
                if parsed.media_type == MediaType::Series {
                    episode_file_label(parsed.season, parsed.episode, &parsed.title)
                } else {
                    parsed.title.clone()
                }
            });
        let stream_kind_label = stream_status(download.state, download.complete).to_owned();
        let stream_entry_id = format!("watch-{}", download.id);
        let torrent_parsed = parse_local_label(
            &strip_site_prefix(&format!("{}.mp4", download.torrent_name)),
            MediaKind::Video,
        );
        let default_title = torrent_parsed.title.clone();
        let default_year = torrent_parsed.year;
        let default_kind = if parsed.media_type == MediaType::Series {
            "series".to_owned()
        } else {
            media_type_label(torrent_parsed.media_type)
        };
        let group_id = if let Some(origin) = &origin {
            origin_key(origin)
        } else {
            format!("stream:{}", download.url)
        };
        let group = groups.entry(group_id.clone()).or_insert_with(|| GroupRecord {
            id: group_id.clone(),
            title: default_title.clone(),
            year: default_year,
            kind: default_kind.clone(),
            linked: false,
            genres: Vec::new(),
            description: None,
            poster: None,
            backdrop: None,
            total_size: 0,
            updated_ms: None,
            sort_name: default_title.to_lowercase(),
            watched: false,
            has_history: false,
            last_activity_ms: None,
            files: Vec::new(),
        });
        if let Some(origin) = &origin {
            origin_groups.insert(origin_key(origin), group_id.clone());
            if !group.linked || group.title == origin.item.title {
                apply_origin(group, origin);
            }
        }
        if parsed.media_type == MediaType::Series && !group_kind_is_series(&group.kind) {
            group.kind = "series".into();
        }
        if !download.complete && download.state != DownloadState::Completed {
            group.total_size = group.total_size.saturating_add(download.total_size);
        }
        let index = group.files.len();
        let stream_entry = synthetic_entry(
            stream_entry_id,
            base.clone(),
            download.label.clone(),
            download.total_size,
            None,
            download.media.clone(),
            download.resume_position,
            origin.as_ref(),
        );
        group.files.push(FileRecord {
            entry: stream_entry,
            display_title,
            parsed_year: parsed.year,
            season,
            episode,
            source: "stream".into(),
            status: stream_kind_label,
            progress: if download.complete { 1.0 } else { download.progress.clamp(0.0, 1.0) },
            download_id: Some(download.id),
            history_url: None,
            watched: false,
            last_activity_ms: None,
            history_progress: None,
            duration: None,
        });
        file_lookup_add(&mut file_lookup, &base, &group_id, index);
    }

    // ── 3. Watch / browse history, including entries whose files are gone ─
    let history = state.gateway.history();
    for entry in &history {
        let entry_activity = entry.added_at.saturating_mul(1000).max(
            entry
                .progress
                .values()
                .map(|progress| progress.updated_at.saturating_mul(1000))
                .max()
                .unwrap_or(0),
        );
        let mut names: BTreeSet<String> = BTreeSet::new();
        for name in &entry.watched_files {
            names.insert(name.clone());
        }
        for name in &entry.downloaded_files {
            names.insert(name.clone());
        }
        for name in entry.progress.keys() {
            names.insert(name.clone());
        }
        // Entries with no watched/downloaded/progress files are preview-only
        // or became empty after their downloaded files were deleted.  They
        // should not reappear as ghost library cards.
        if names.is_empty() {
            continue;
        }

        let mut created_history_group: Option<String> = None;
        for name in names {
            let base = base_name(&name).to_owned();
            let watched = entry.watched
                || entry.watched_files.iter().any(|file| filename_key(file) == filename_key(&name))
                || entry.watched_files.iter().any(|file| filename_key(file) == filename_key(&base));
            let last_activity = entry_activity;
            let key = filename_key(&base);
            if let Some((group_id, file_index)) = file_lookup.get(&key).and_then(|matches| {
                matches
                    .iter()
                    .find(|(gid, idx)| {
                        groups
                            .get(gid)
                            .and_then(|group| group.files.get(*idx))
                            .is_some_and(|file| file.source != "history")
                    })
                    .or_else(|| matches.first())
                    .cloned()
            }) {
                if let Some(group) = groups.get_mut(&group_id)
                    && let Some(file) = group.files.get_mut(file_index)
                {
                    annotate_history(file, entry, &name, watched, last_activity);
                    group.has_history = true;
                    group.watched |= watched;
                    group.last_activity_ms = Some(
                        group
                            .last_activity_ms
                            .map_or(last_activity, |current| current.max(last_activity)),
                    );
                    if let Some(origin) = state.gateway.catalog_origin_for_file(&base)
                        && !group.linked
                    {
                        origin_groups.insert(origin_key(&origin), group_id.clone());
                        apply_origin(group, &origin);
                    }
                }
                continue;
            }

            let origin = state.gateway.catalog_origin_for_file(&base);
            let parsed = parse_clean_label(&base, guess_media_kind(&base));
            let origin_episode = origin.as_ref().and_then(|origin| {
                origin.episode_id.as_ref().and_then(|episode_id| {
                    origin.item.episodes.iter().find(|episode| &episode.id == episode_id)
                })
            });
            let season = origin_episode.and_then(|episode| episode.season).or(parsed.season);
            let episode = origin_episode.and_then(|episode| episode.episode).or(parsed.episode);
            let display_title = origin_episode
                .map(|episode| episode_file_label(episode.season, episode.episode, &episode.title))
                .unwrap_or_else(|| {
                    if parsed.media_type == MediaType::Series {
                        episode_file_label(parsed.season, parsed.episode, &parsed.title)
                    } else {
                        parsed.title.clone()
                    }
                });

            let torrent_label = entry.custom_name.as_deref().unwrap_or(&entry.torrent_name);
            let parsed_torrent = parse_local_label(
                &strip_site_prefix(&format!("{torrent_label}.mp4")),
                MediaKind::Video,
            );
            let group_id = if let Some(origin) = &origin {
                origin_groups
                    .get(&origin_key(origin))
                    .cloned()
                    .unwrap_or_else(|| origin_key(origin))
            } else if let Some(existing) = &created_history_group {
                existing.clone()
            } else {
                let parsed_key = normalized_title_key(&parsed_torrent.title);
                groups
                    .values()
                    .find(|group| {
                        normalized_title_key(&group.title) == parsed_key
                            && (group.year.is_none()
                                || parsed_torrent.year.is_none()
                                || group.year == parsed_torrent.year)
                    })
                    .map(|group| group.id.clone())
                    .unwrap_or_else(|| format!("history:{}", entry.url))
            };
            let is_new_group = !groups.contains_key(&group_id);
            if is_new_group {
                let default_kind = match origin.as_ref() {
                    Some(origin) => media_type_label(origin.item.media_type),
                    None if parsed.media_type == MediaType::Series => "series".to_owned(),
                    None => media_type_label(parsed_torrent.media_type),
                };
                groups.insert(
                    group_id.clone(),
                    GroupRecord {
                        id: group_id.clone(),
                        title: if origin.is_some() {
                            origin.as_ref().map_or_else(
                                || parsed_torrent.title.clone(),
                                |o| o.item.title.clone(),
                            )
                        } else {
                            parsed_torrent.title.clone()
                        },
                        year: origin
                            .as_ref()
                            .and_then(|origin| origin.item.year)
                            .or(parsed_torrent.year),
                        kind: default_kind,
                        linked: false,
                        genres: Vec::new(),
                        description: None,
                        poster: None,
                        backdrop: None,
                        total_size: 0,
                        updated_ms: found_updated_ms(entry_activity),
                        sort_name: parsed_torrent.title.to_lowercase(),
                        watched: false,
                        has_history: false,
                        last_activity_ms: None,
                        files: Vec::new(),
                    },
                );
            }
            if origin.is_none() && created_history_group.is_none() {
                created_history_group = Some(group_id.clone());
            }
            let group = groups.get_mut(&group_id).expect("group just inserted");
            if let Some(origin) = &origin {
                origin_groups.insert(origin_key(origin), group_id.clone());
                if !group.linked || group.title == origin.item.title {
                    apply_origin(group, origin);
                }
            }
            if parsed.media_type == MediaType::Series && !group_kind_is_series(&group.kind) {
                group.kind = "series".into();
            }
            let history_entry_id =
                format!("history-{}", stable_hash(&format!("{}:{name}", entry.url)));
            let media = MediaDescriptor {
                id: MediaId::Library(history_entry_id.clone()),
                title: display_title.clone(),
                filename: base.clone(),
                kind: guess_media_kind(&base),
                playback: PlaybackMode::Direct,
                stream_path: None,
                size: 0,
            };
            let history_entry = synthetic_entry(
                history_entry_id,
                base.clone(),
                name.clone(),
                0,
                Some(entry_activity),
                media,
                None,
                origin.as_ref(),
            );
            let mut file = FileRecord {
                entry: history_entry,
                display_title,
                parsed_year: parsed.year,
                season,
                episode,
                source: "history".into(),
                status: "history".into(),
                progress: 0.0,
                download_id: None,
                history_url: None,
                watched: false,
                last_activity_ms: None,
                history_progress: None,
                duration: None,
            };
            annotate_history(&mut file, entry, &name, watched, last_activity);
            group.has_history = true;
            group.watched |= watched;
            group.last_activity_ms = Some(
                group.last_activity_ms.map_or(last_activity, |current| current.max(last_activity)),
            );
            group.updated_ms = Some(
                group.updated_ms.map_or(entry_activity, |current| current.max(entry_activity)),
            );
            let index = group.files.len();
            group.files.push(file);
            file_lookup_add(&mut file_lookup, &base, &group_id, index);
        }
    }

    let mut records: Vec<GroupRecord> = Vec::new();
    for group in groups.into_values() {
        if let Some(existing) = records.iter_mut().find(|existing| {
            normalized_title_key(&existing.title) == normalized_title_key(&group.title)
                && (existing.year.is_none() || group.year.is_none() || existing.year == group.year)
                && (existing.kind == group.kind
                    || group_kind_is_series(&existing.kind) && group_kind_is_series(&group.kind))
        }) {
            if group.linked && !existing.linked {
                existing.title = group.title.clone();
                existing.year = group.year.or(existing.year);
                existing.kind = group.kind.clone();
                existing.linked = true;
                existing.genres = group.genres.clone();
                existing.description = group.description.clone();
                existing.poster = group.poster.clone();
                existing.backdrop = group.backdrop.clone();
                existing.sort_name = group.sort_name.clone();
            } else if existing.year.is_none() {
                existing.year = group.year;
            }
            existing.total_size = existing.total_size.saturating_add(group.total_size);
            existing.updated_ms = match (existing.updated_ms, group.updated_ms) {
                (Some(left), Some(right)) => Some(left.max(right)),
                (left, right) => left.or(right),
            };
            existing.last_activity_ms = match (existing.last_activity_ms, group.last_activity_ms) {
                (Some(left), Some(right)) => Some(left.max(right)),
                (left, right) => left.or(right),
            };
            existing.watched |= group.watched;
            existing.has_history |= group.has_history;
            existing.files.extend(group.files);
        } else {
            records.push(group);
        }
    }
    for group in &mut records {
        group.files.sort_by(|left, right| {
            left.season
                .cmp(&right.season)
                .then_with(|| left.episode.cmp(&right.episode))
                .then_with(|| left.display_title.cmp(&right.display_title))
                .then_with(|| left.entry.relative_path.cmp(&right.entry.relative_path))
                .then_with(|| left.entry.id.cmp(&right.entry.id))
        });
        group.files.dedup_by(|left, right| left.entry.id == right.entry.id);
    }
    records.sort_by(|left, right| left.sort_name.cmp(&right.sort_name));

    let mut signature = String::new();
    for group in &records {
        signature.push_str(&format!(
            "g:{}:{}:{:?}:{}:{}:{}:{}:{:?}:{}:{}:{:?}:{}:{}:{}|",
            group.id,
            group.title,
            group.year,
            group.kind,
            group.linked,
            group.genres.join(","),
            group.total_size,
            group.updated_ms,
            group.watched,
            group.has_history,
            group.last_activity_ms,
            group.poster.is_some(),
            group.description.is_some(),
            group.backdrop.is_some(),
        ));
        for file in &group.files {
            signature.push_str("f:");
            signature.push_str(&file.entry.id);
            signature.push(':');
            signature.push_str(&file.entry.size.to_string());
            signature.push(':');
            signature.push_str(&file.entry.modified_ms.unwrap_or(0).to_string());
            signature.push(':');
            signature.push_str(&file.entry.relative_path);
            signature.push(':');
            signature.push_str(&file.display_title);
            signature.push(':');
            signature.push_str(&format!("{:?}:", file.parsed_year));
            signature.push_str(&file.season.unwrap_or(0).to_string());
            signature.push(':');
            signature.push_str(&file.episode.unwrap_or(0).to_string());
            signature.push(':');
            signature.push_str(&file.source);
            signature.push(':');
            signature.push_str(&file.status);
            signature.push(':');
            signature.push_str(&format!("{:016x}:", file.progress.to_bits()));
            signature.push_str(&file.download_id.unwrap_or(0).to_string());
            signature.push(':');
            signature
                .push_str(&file.history_url.as_deref().map_or(0, stable_hash_number).to_string());
            signature.push(':');
            signature.push_str(&file.watched.to_string());
            signature.push(':');
            signature.push_str(&file.last_activity_ms.unwrap_or(0).to_string());
            signature.push(':');
            signature
                .push_str(&format!("{:016x}:", file.history_progress.unwrap_or(0.0).to_bits()));
            signature.push_str(&format!("{:016x}:", file.duration.unwrap_or(0.0).to_bits()));
            signature.push_str(&format!(
                "{:016x}|",
                file.entry.resume_position.unwrap_or(0.0).to_bits()
            ));
        }
    }
    (signature, records)
}

fn found_updated_ms(value: u64) -> Option<u64> {
    (value > 0).then_some(value)
}

fn stable_hash_number(value: &str) -> u64 {
    fnv1a64(value.as_bytes())
}

pub fn library_groups(state: &AppState) -> Result<LibraryGroupsResponse, ApiError> {
    let (signature, records) = collect_records(state);
    state.library_store.sync_if_needed(&signature, &records).map_err(ApiError::from)?;
    state.library_store.list_groups().map_err(ApiError::from)
}

pub fn refresh_thumbnails(state: &AppState) -> Result<u64, ApiError> {
    state.thumbnails.clear().map_err(|error| ApiError::from(anyhow::Error::from(error)))?;
    state.library_store.bump_thumbnail_revision().map_err(ApiError::from)
}
