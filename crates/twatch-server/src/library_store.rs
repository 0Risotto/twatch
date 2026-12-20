//! SQLite-backed local library index with persisted display metadata,
//! torrent/episode grouping, and thumbnail cache revisions.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{Connection, params};
use serde::Serialize;

use twatch_core::domain::catalog::MediaType;
use twatch_core::gateway::{LibraryEntry, MediaKind};

use crate::error::ApiError;
use crate::routes::local_catalog::{parse_local_label, parse_local_name};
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
    files: Vec<FileRecord>,
}

pub(crate) struct FileRecord {
    entry: LibraryEntry,
    display_title: String,
    parsed_year: Option<u16>,
    season: Option<u16>,
    episode: Option<u16>,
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
             INSERT OR IGNORE INTO meta(key, value) VALUES('thumbnail_revision', '1');
             CREATE TABLE IF NOT EXISTS library_groups (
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
               sort_name TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS library_files (
               id TEXT PRIMARY KEY,
               group_id TEXT NOT NULL REFERENCES library_groups(id) ON DELETE CASCADE,
               entry_json TEXT NOT NULL,
               display_title TEXT NOT NULL,
               parsed_year INTEGER,
               season INTEGER,
               episode INTEGER,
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
                  total_size, updated_ms, sort_name)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            )?;
            let mut insert_file = tx.prepare(
                "INSERT INTO library_files
                 (id, group_id, entry_json, display_title, parsed_year, season, episode, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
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
            "SELECT entry_json, display_title, parsed_year, season, episode
             FROM library_files WHERE group_id = ?1 ORDER BY sort_order ASC",
        )?;
        let mut group_stmt = conn.prepare(
            "SELECT id, title, year, kind, linked, genres_json, description, poster, backdrop,
                    total_size, updated_ms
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
            ) = row?;
            let files = file_stmt
                .query_map([&id], |file_row| {
                    let entry_json: String = file_row.get(0)?;
                    let display_title: String = file_row.get(1)?;
                    let parsed_year: Option<u16> = file_row.get(2)?;
                    let season: Option<u16> = file_row.get(3)?;
                    let episode: Option<u16> = file_row.get(4)?;
                    Ok((entry_json, display_title, parsed_year, season, episode))
                })?
                .filter_map(Result::ok)
                .filter_map(|(entry_json, display_title, parsed_year, season, episode)| {
                    let entry: LibraryEntry = serde_json::from_str(&entry_json).ok()?;
                    Some(LibraryFileView { entry, display_title, parsed_year, season, episode })
                })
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

fn collect_records(state: &AppState) -> (String, Vec<GroupRecord>) {
    let entries = state.gateway.library();
    let mut signature = String::new();
    let mut groups: BTreeMap<String, GroupRecord> = BTreeMap::new();
    for entry in entries {
        let parsed = parse_local_name(&entry);
        let origin = state.gateway.catalog_origin_for_file(&entry.name);
        signature.push_str(&entry.id);
        signature.push(':');
        signature.push_str(&entry.size.to_string());
        signature.push(':');
        signature.push_str(&entry.modified_ms.unwrap_or(0).to_string());
        if let Some(origin) = &origin {
            signature.push_str(":origin:");
            signature.push_str(&origin.item.plugin_id);
            signature.push(':');
            signature.push_str(&origin.item.id);
        }
        signature.push('|');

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
                    format!("origin:{}:{}", origin.item.plugin_id, origin.item.id),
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
            id: group_id,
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
            files: Vec::new(),
        });
        if !group.linked
            && let Some(origin) = &origin
        {
            // A folder may contain both linked and unlinked episodes; prefer
            // the catalog metadata for the whole nested group.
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
        if parsed.media_type == MediaType::Series && !group_kind_is_series(&group.kind) {
            group.kind = "series".into();
        }
        group.total_size = group.total_size.saturating_add(entry.size);
        if let Some(modified) = entry.modified_ms {
            group.updated_ms =
                Some(group.updated_ms.map_or(modified, |current| current.max(modified)));
        }
        group.files.push(FileRecord {
            entry,
            display_title,
            parsed_year: parsed.year,
            season,
            episode,
        });
    }

    let mut records: Vec<GroupRecord> = groups.into_values().collect();
    for group in &mut records {
        group.files.sort_by(|left, right| {
            left.season
                .cmp(&right.season)
                .then_with(|| left.episode.cmp(&right.episode))
                .then_with(|| left.display_title.cmp(&right.display_title))
                .then_with(|| left.entry.relative_path.cmp(&right.entry.relative_path))
        });
    }
    records.sort_by(|left, right| left.sort_name.cmp(&right.sort_name));
    (signature, records)
}

fn group_kind_is_series(kind: &str) -> bool {
    matches!(kind, "series" | "anime")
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
