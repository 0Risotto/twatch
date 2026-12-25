//! SQLite-backed library and watch-history index with persisted display
//! metadata, torrent/episode grouping, live stream state, and thumbnail cache
//! revisions.

//! SQLite-backed library grouping store.
//!
//! The server projects gateway snapshots into [`GroupRecord`] values and this
//! adapter owns the rebuildable SQLite index and cached group responses.

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{Connection, params};
use serde::Serialize;

use twatch_core::gateway::LibraryEntry;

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

pub struct GroupRecord {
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
    pub sort_name: String,
    pub watched: bool,
    pub has_history: bool,
    pub last_activity_ms: Option<u64>,
    pub files: Vec<FileRecord>,
}

pub struct FileRecord {
    pub entry: LibraryEntry,
    pub display_title: String,
    pub parsed_year: Option<u16>,
    pub season: Option<u16>,
    pub episode: Option<u16>,
    pub source: String,
    pub status: String,
    pub progress: f64,
    pub download_id: Option<u64>,
    pub history_url: Option<String>,
    pub watched: bool,
    pub last_activity_ms: Option<u64>,
    pub history_progress: Option<f64>,
    pub duration: Option<f64>,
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

    pub fn sync_if_needed(&self, signature: &str, groups: &[GroupRecord]) -> anyhow::Result<()> {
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
