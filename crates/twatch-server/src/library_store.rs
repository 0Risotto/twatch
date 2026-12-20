//! SQLite-backed library and watch-history index with persisted display
//! metadata, torrent/episode grouping, live stream state, and thumbnail cache
//! revisions.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{Connection, params};
use serde::Serialize;

use twatch_core::domain::catalog::{CatalogOrigin, MediaType};
use twatch_core::gateway::{
    DownloadState, LibraryCatalogLink, LibraryEntry, MediaDescriptor, MediaId, MediaKind,
    PlaybackMode,
};

use crate::error::ApiError;
use crate::routes::local_catalog::parse_local_label;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFileView {
    #[serde(flatten)]
    pub entry: LibraryEntry,
    pub display_title: String,
    pub parsed_year: Option<u16>,
    pub season: Option<u16>,
    pub episode: Option<u16>,
    /// `local`, `stream`, or `history`.
    pub source: String,
    /// `ready`, `starting`, `streaming`, `paused`, `downloading`, `failed`, or `history`.
    pub status: String,
    /// Transfer progress for live streams, `1.0` for ready local files.
    pub progress: f64,
    pub download_id: Option<u64>,
    pub history_url: Option<String>,
    pub watched: bool,
    pub last_activity_ms: Option<u64>,
    /// Fraction of playback completed for history-backed items.
    pub history_progress: Option<f64>,
    pub duration: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGroupView {
    pub id: String,
    pub title: String,
    pub year: Option<u16>,
    pub kind: String,
    pub linked: bool,
    pub genres: Vec<String>,
    pub description: Option<String>,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub total_size: u64,
    pub updated_ms: Option<u64>,
    pub thumbnail_version: u64,
    pub watched: bool,
    pub has_history: bool,
    pub last_activity_ms: Option<u64>,
    pub files: Vec<LibraryFileView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGroupsResponse {
    pub groups: Vec<LibraryGroupView>,
    pub files_count: usize,
    pub total_size: u64,
    pub thumbnail_version: u64,
}

pub(crate) struct GroupRecord {
    id: String,
    title: String,
    year: Option<u16>,
    kind: String,
    linked: bool,
    genres: Vec<String>,
    description: Option<String>,
    poster: Option<String>,
    backdrop: Option<String>,
    total_size: u64,
    updated_ms: Option<u64>,
    sort_name: String,
    watched: bool,
    has_history: bool,
    last_activity_ms: Option<u64>,
    files: Vec<FileRecord>,
}

pub(crate) struct FileRecord {
    entry: LibraryEntry,
    display_title: String,
    parsed_year: Option<u16>,
    season: Option<u16>,
    episode: Option<u16>,
    source: String,
    status: String,
    progress: f64,
    download_id: Option<u64>,
    history_url: Option<String>,
    watched: bool,
    last_activity_ms: Option<u64>,
    history_progress: Option<f64>,
    duration: Option<f64>,
}

pub struct LibraryStore {
    path: PathBuf,
    signature: Mutex<String>,
}

impl LibraryStore {
    #[must_use]
    pub fn new(path: PathBuf) -> Self {
        Self { path, signature: Mutex::new(String::new()) }
    }

    fn connect(&self) -> anyhow::Result<Connection> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(&self.path)?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS meta (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );
             INSERT OR IGNORE INTO meta(key, value) VALUES('thumbnail_revision', '1');",
        )?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version < 2 {
            // The library database is a rebuildable index over durable files,
            // download state, and history, so schema upgrades can safely reset
            // the cached grouping tables.
            conn.execute_batch(
                "DROP TABLE IF EXISTS library_files;
                 DROP TABLE IF EXISTS library_groups;
                 PRAGMA user_version = 2;",
            )?;
        }
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS library_groups (
               id TEXT PRIMARY KEY,
               title TEXT NOT NULL,
               year INTEGER,
               kind TEXT NOT NULL,
               linked INTEGER NOT NULL,
               genres_json TEXT NOT NULL,
               description TEXT,
               poster TEXT,
               backdrop TEXT,
               total_size INTEGER NOT NULL,
               updated_ms INTEGER,
               sort_name TEXT NOT NULL,
               watched INTEGER NOT NULL DEFAULT 0,
               has_history INTEGER NOT NULL DEFAULT 0,
               last_activity_ms INTEGER
             );
             CREATE TABLE IF NOT EXISTS library_files (
               id TEXT PRIMARY KEY,
               group_id TEXT NOT NULL REFERENCES library_groups(id) ON DELETE CASCADE,
               entry_json TEXT NOT NULL,
               display_title TEXT NOT NULL,
               parsed_year INTEGER,
               season INTEGER,
               episode INTEGER,
               source TEXT NOT NULL,
               status TEXT NOT NULL,
               progress REAL NOT NULL,
               download_id INTEGER,
               history_url TEXT,
               watched INTEGER NOT NULL DEFAULT 0,
               last_activity_ms INTEGER,
               history_progress REAL,
               duration REAL,
               sort_order INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_library_files_group
               ON library_files(group_id, sort_order);",
        )?;
        Ok(conn)
    }

    pub(crate) fn sync_if_needed(
        &self,
        signature: &str,
        groups: &[GroupRecord],
    ) -> anyhow::Result<()> {
        {
            let current = self.signature.lock().unwrap_or_else(|e| e.into_inner());
            if *current == signature {
                return Ok(());
            }
        }
        let mut conn = self.connect()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM library_files", [])?;
        tx.execute("DELETE FROM library_groups", [])?;
        {
            let mut insert_group = tx.prepare(
                "INSERT INTO library_groups
                 (id, title, year, kind, linked, genres_json, description, poster, backdrop,
                  total_size, updated_ms, sort_name, watched, has_history, last_activity_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            )?;
            let mut insert_file = tx.prepare(
                "INSERT INTO library_files
                 (id, group_id, entry_json, display_title, parsed_year, season, episode,
                  source, status, progress, download_id, history_url, watched, last_activity_ms,
                  history_progress, duration, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            )?;
            for group in groups {
                insert_group.execute(params![
                    group.id,
                    group.title,
                    group.year,
                    group.kind,
                    i64::from(group.linked),
                    serde_json::to_string(&group.genres)?,
                    group.description,
                    group.poster,
                    group.backdrop,
                    i64::try_from(group.total_size).unwrap_or(i64::MAX),
                    group.updated_ms.map(|value| i64::try_from(value).unwrap_or(i64::MAX)),
                    group.sort_name,
                    i64::from(group.watched),
                    i64::from(group.has_history),
                    group.last_activity_ms.map(|value| i64::try_from(value).unwrap_or(i64::MAX)),
                ])?;
                for (index, file) in group.files.iter().enumerate() {
                    insert_file.execute(params![
                        file.entry.id,
                        group.id,
                        serde_json::to_string(&file.entry)?,
                        file.display_title,
                        file.parsed_year,
                        file.season,
                        file.episode,
                        file.source,
                        file.status,
                        file.progress,
                        file.download_id.map(|value| i64::try_from(value).unwrap_or(i64::MAX)),
                        file.history_url,
                        i64::from(file.watched),
                        file.last_activity_ms.map(|value| i64::try_from(value).unwrap_or(i64::MAX)),
                        file.history_progress,
                        file.duration,
                        i64::try_from(index).unwrap_or(i64::MAX),
                    ])?;
                }
            }
        }
        tx.commit()?;
        let mut current = self.signature.lock().unwrap_or_else(|e| e.into_inner());
        *current = signature.to_owned();
        Ok(())
    }

    pub fn bump_thumbnail_revision(&self) -> anyhow::Result<u64> {
        let conn = self.connect()?;
        conn.execute(
            "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
             WHERE key = 'thumbnail_revision'",
            [],
        )?;
        let revision: String =
            conn.query_row("SELECT value FROM meta WHERE key = 'thumbnail_revision'", [], |row| {
                row.get(0)
            })?;
        Ok(revision.parse::<u64>().unwrap_or(1))
    }

    fn thumbnail_revision(conn: &Connection) -> anyhow::Result<u64> {
        let revision: String =
            conn.query_row("SELECT value FROM meta WHERE key = 'thumbnail_revision'", [], |row| {
                row.get(0)
            })?;
        Ok(revision.parse::<u64>().unwrap_or(1))
    }

    pub fn list_groups(&self) -> anyhow::Result<LibraryGroupsResponse> {
        let conn = self.connect()?;
        let thumbnail_version = Self::thumbnail_revision(&conn)?;
        let mut file_stmt = conn.prepare(
            "SELECT entry_json, display_title, parsed_year, season, episode, source, status,
                    progress, download_id, history_url, watched, last_activity_ms,
                    history_progress, duration
             FROM library_files WHERE group_id = ?1 ORDER BY sort_order ASC",
        )?;
        let mut group_stmt = conn.prepare(
            "SELECT id, title, year, kind, linked, genres_json, description, poster, backdrop,
                    total_size, updated_ms, watched, has_history, last_activity_ms
             FROM library_groups ORDER BY sort_name ASC",
        )?;
        let rows = group_stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<u16>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)? != 0,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, u64>(9)?,
                row.get::<_, Option<u64>>(10)?,
                row.get::<_, i64>(11)? != 0,
                row.get::<_, i64>(12)? != 0,
                row.get::<_, Option<u64>>(13)?,
            ))
        })?;
        let mut groups = Vec::new();
        let mut files_count = 0usize;
        let mut total_size = 0u64;
        for row in rows {
            let (
                id,
                title,
                year,
                kind,
                linked,
                genres_json,
                description,
                poster,
                backdrop,
                group_size,
                updated_ms,
                watched,
                has_history,
                last_activity_ms,
            ) = row?;
            let files = file_stmt
                .query_map([&id], |file_row| {
                    Ok((
                        file_row.get::<_, String>(0)?,
                        file_row.get::<_, String>(1)?,
                        file_row.get::<_, Option<u16>>(2)?,
                        file_row.get::<_, Option<u16>>(3)?,
                        file_row.get::<_, Option<u16>>(4)?,
                        file_row.get::<_, String>(5)?,
                        file_row.get::<_, String>(6)?,
                        file_row.get::<_, f64>(7)?,
                        file_row.get::<_, Option<u64>>(8)?,
                        file_row.get::<_, Option<String>>(9)?,
                        file_row.get::<_, i64>(10)? != 0,
                        file_row.get::<_, Option<u64>>(11)?,
                        file_row.get::<_, Option<f64>>(12)?,
                        file_row.get::<_, Option<f64>>(13)?,
                    ))
                })?
                .filter_map(Result::ok)
                .filter_map(
                    |(
                        entry_json,
                        display_title,
                        parsed_year,
                        season,
                        episode,
                        source,
                        status,
                        progress,
                        download_id,
                        history_url,
                        watched,
                        last_activity_ms,
                        history_progress,
                        duration,
                    )| {
                        let entry: LibraryEntry = serde_json::from_str(&entry_json).ok()?;
                        Some(LibraryFileView {
                            entry,
                            display_title,
                            parsed_year,
                            season,
                            episode,
                            source,
                            status,
                            progress,
                            download_id,
                            history_url,
                            watched,
                            last_activity_ms,
                            history_progress,
                            duration,
                        })
                    },
                )
                .collect::<Vec<_>>();
            files_count += files.len();
            total_size = total_size.saturating_add(group_size);
            groups.push(LibraryGroupView {
                id,
                title,
                year,
                kind,
                linked,
                genres: serde_json::from_str(&genres_json).unwrap_or_default(),
                description,
                poster,
                backdrop,
                total_size: group_size,
                updated_ms,
                thumbnail_version,
                watched,
                has_history,
                last_activity_ms,
                files,
            });
        }
        Ok(LibraryGroupsResponse { groups, files_count, total_size, thumbnail_version })
    }
}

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

fn strip_site_prefix(value: &str) -> String {
    let trimmed = value.trim_start();
    if let Some(index) = trimmed.find(" - ") {
        let prefix = trimmed[..index].trim();
        let lower = prefix.to_ascii_lowercase();
        let looks_like_site = prefix.len() <= 80
            && (lower.contains("www.")
                || lower.contains(".com")
                || lower.contains(".org")
                || lower.contains(".net")
                || lower.contains(".de")
                || lower.contains(".tv")
                || lower.contains(".io")
                || lower.contains(".co"));
        if looks_like_site {
            return trimmed[index + 3..].trim_start().to_owned();
        }
    }
    trimmed.to_owned()
}

fn parse_clean_label(name: &str, kind: MediaKind) -> crate::routes::local_catalog::ParsedLocalName {
    parse_local_label(&strip_site_prefix(name), kind)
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
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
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
        if names.is_empty() {
            names.insert(entry.torrent_name.clone());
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
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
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
