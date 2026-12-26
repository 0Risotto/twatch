//! Headless application gateway shared by `twatchd`, the desktop shells, and
//! tests.
//!
//! The gateway owns the current browse session, the live download registry, the
//! local library, and the event stream.  It has no HTTP or UI types in it;
//! `twatch-server` turns these snapshots into JSON and WebSocket frames.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};

use crate::config::{Config, limits, paths};
use crate::domain::catalog::CatalogOrigin;
use crate::domain::common::spawner::TaskSpawner;
use crate::domain::history::ports::HistoryPort;
use crate::domain::history::{HistoryEntry, PlaybackProgress};
use crate::domain::torrent::ports::TorrentPort;
use crate::domain::torrent::{
    TorrentFile, TorrentId, TorrentStats, same_torrent, torrent_identity,
};
use crate::theme;
use library::LibraryFile;

mod config;
mod downloads;
mod error;
mod files;
mod history;
mod library;
mod lifecycle;
mod media;
mod origins;
mod persistence;
mod playback;
mod session;
mod store;
mod tick;
mod types;
mod watchlist;

pub use error::{GatewayError, GatewayResult};
pub use store::{GatewayStateFile, GatewayStore};
pub use types::*;

/// Typed identifier for a live transfer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DownloadId(u64);

impl DownloadId {
    #[must_use]
    pub const fn new(raw: u64) -> Self {
        Self(raw)
    }

    #[must_use]
    pub const fn raw(self) -> u64 {
        self.0
    }
}

impl std::fmt::Display for DownloadId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

/// Whether a transfer is a file download or a stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TransferKind {
    Download,
    Stream,
}

impl TransferKind {
    const fn is_streaming(self) -> bool {
        matches!(self, Self::Stream)
    }
}

/// How long a stream stays selected after its last player heartbeat.  The
/// player renews this every few seconds while the stream is open, so a closed
/// or crashed tab falls back to the cache instead of downloading forever.
const STREAM_LEASE_TTL: Duration = Duration::from_secs(90);
const ADD_TIMEOUT: Duration = Duration::from_secs(60);
const ADD_MAX_ATTEMPTS: u32 = 3;
const ADD_RETRY_DELAY: Duration = Duration::from_secs(5);
/// Remove an idle paused torrent handle after this long with no active users.
const IDLE_ENGINE_TTL: Duration = Duration::from_secs(120);

/// Events the WebSocket layer forwards to connected clients.
#[derive(Debug, Clone)]
pub enum GatewayEvent {
    SessionChanged,
    DownloadsChanged,
    PluginsChanged,
    Toast { level: ToastLevel, message: String },
}

/// An event tagged with the gateway revision at the moment it was emitted.
#[derive(Debug, Clone)]
pub struct GatewayEventEnvelope {
    pub revision: u64,
    pub event: GatewayEvent,
}

/// Internal completion messages from spawned download tasks.
enum InternalEvent {
    Ready { id: DownloadId, torrent_id: TorrentId, stream_path: Option<String> },
    Failed { id: DownloadId, message: String },
}

struct SessionState {
    url: String,
    name: String,
    files: Vec<TorrentFile>,
    selected: Vec<bool>,
    watched_files: Vec<String>,
    downloaded_files: Vec<String>,
    downloading_files: Vec<String>,
}

impl SessionState {
    fn new(
        url: String,
        name: String,
        files: Vec<TorrentFile>,
        watched_files: Vec<String>,
        downloaded_files: Vec<String>,
    ) -> Self {
        let selected = vec![false; files.len()];
        Self {
            url,
            name,
            files,
            selected,
            watched_files,
            downloaded_files,
            downloading_files: Vec::new(),
        }
    }

    fn managed_output_subfolder(&self) -> String {
        files::managed_output_subfolder(&self.url, &self.name)
    }

    fn managed_root_dir(&self, download_dir: &Path) -> PathBuf {
        download_dir.join(self.managed_output_subfolder())
    }

    fn legacy_root_dir(&self, download_dir: &Path) -> PathBuf {
        if self.files.len() > 1 {
            files::safe_child_path(download_dir, &self.name)
                .unwrap_or_else(|| download_dir.to_path_buf())
        } else {
            download_dir.to_path_buf()
        }
    }

    fn file_paths(&self, download_dir: &Path, name: &str) -> Vec<PathBuf> {
        let mut paths = Vec::new();
        for root in [self.managed_root_dir(download_dir), self.legacy_root_dir(download_dir)] {
            if let Some(path) = files::safe_child_path(&root, name)
                && !paths.contains(&path)
            {
                paths.push(path);
            }
        }
        paths
    }

    fn existing_file_path(&self, download_dir: &Path, name: &str) -> Option<PathBuf> {
        self.file_paths(download_dir, name).into_iter().find(|path| path.is_file())
    }

    fn snapshot(&self, download_dir: &Path) -> SessionSnapshot {
        let files: Vec<FileSnapshot> = self
            .files
            .iter()
            .enumerate()
            .map(|(index, file)| FileSnapshot {
                index,
                name: file.name.clone(),
                size: file.size,
                selected: self.selected.get(index).copied().unwrap_or(false),
                watched: self.watched_files.iter().any(|f| f == &file.name),
                downloaded: self.downloaded_files.iter().any(|f| f == &file.name),
                downloading: self.downloading_files.iter().any(|f| f == &file.name),
                complete: self.file_paths(download_dir, &file.name).iter().any(|path| {
                    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == file.size)
                }),
            })
            .collect();

        let selected_count = files.iter().filter(|f| f.selected).count();
        let selected_size = files.iter().filter(|f| f.selected).map(|f| f.size).sum();
        let total_size = files.iter().map(|f| f.size).sum();

        SessionSnapshot {
            url: self.url.clone(),
            name: self.name.clone(),
            files,
            selected_count,
            selected_size,
            total_size,
            download_root: Some(self.managed_output_subfolder()),
        }
    }

    fn prune_missing(&mut self, download_dir: &Path) {
        let watched_files = std::mem::take(&mut self.watched_files);
        self.watched_files = watched_files
            .into_iter()
            .filter(|name| self.existing_file_path(download_dir, name).is_some())
            .collect();
        let downloaded_files = std::mem::take(&mut self.downloaded_files);
        self.downloaded_files = downloaded_files
            .into_iter()
            .filter(|name| self.existing_file_path(download_dir, name).is_some())
            .collect();
    }

    fn mark_downloading(&mut self, names: &[String]) {
        for name in names {
            if !self.downloading_files.iter().any(|f| f == name) {
                self.downloading_files.push(name.clone());
            }
        }
    }

    fn mark_downloaded(&mut self, names: &[String]) {
        for name in names {
            self.downloading_files.retain(|f| f != name);
            if !self.downloaded_files.iter().any(|f| f == name) {
                self.downloaded_files.push(name.clone());
            }
        }
    }

    fn mark_watched(&mut self, name: &str) {
        if !self.watched_files.iter().any(|f| f == name) {
            self.watched_files.push(name.to_owned());
        }
    }
}

struct DownloadEntry {
    id: DownloadId,
    torrent_id: Option<TorrentId>,
    torrent_name: String,
    label: String,
    file_names: Vec<String>,
    url: String,
    progress: f64,
    speed: u64,
    upload_speed: u64,
    peers: usize,
    total_size: u64,
    downloaded: u64,
    speed_ema: f64,
    kind: TransferKind,
    state: DownloadState,
    origin: DownloadOrigin,
    seeding: bool,
    /// Whether a background add/resume task is currently in flight for this entry.
    pending_add: bool,
    /// Hidden prewarmed stream that is not shown in the downloads list.
    prewarm: bool,
    uploaded: u64,
    /// Last player heartbeat for this stream.  Multiple streams from the same
    /// torrent can hold live leases at once; stale leases let their files leave
    /// the shared selection without affecting other players.
    stream_lease: Option<Instant>,
    /// When the entry was last paused, used to clean up idle engine handles.
    paused_at: Option<Instant>,
    /// Furthest byte offset consumed by an active HTTP stream for this file.
    stream_position: u64,
    stream_path: Option<String>,
    subtitles: Vec<SubtitleTrack>,
    error: Option<String>,
    file_index: usize,
    file_indices: Vec<usize>,
    output_subfolder: Option<String>,
    queue: Vec<QueueFile>,
    resume_position: Option<f64>,
    lookahead_file_index: Option<usize>,
    /// Explicitly resumed from Downloads: continue a stream to completion
    /// without requiring an open player heartbeat.
    background_download: bool,
    /// Last observed download progress, used by the stall watchdog.
    last_progress_at: Instant,
    /// Last time the stall watchdog tried to recover this entry.
    last_recovery_at: Option<Instant>,
}

/// The durable part of a download, restored in a paused state on startup.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedDownload {
    id: u64,
    url: String,
    torrent_name: String,
    label: String,
    file_names: Vec<String>,
    total_size: u64,
    downloaded: u64,
    progress: f64,
    is_streaming: bool,
    state: DownloadState,
    #[serde(default)]
    origin: DownloadOrigin,
    #[serde(default)]
    seeding: bool,
    #[serde(default)]
    uploaded: u64,
    #[serde(default)]
    background_download: bool,
    file_index: usize,
    file_indices: Vec<usize>,
    output_subfolder: Option<String>,
    queue: Vec<QueueFile>,
    subtitles: Vec<SubtitleTrack>,
}

impl DownloadEntry {
    fn snapshot(&self) -> DownloadSnapshot {
        let remaining = self.total_size.saturating_sub(self.downloaded);
        let filename = self.file_names.first().cloned().unwrap_or_else(|| self.label.clone());
        let media = media::descriptor(
            MediaId::Download(self.id.raw()),
            self.label.clone(),
            filename,
            self.total_size,
            self.stream_path.clone(),
        );
        let eta_seconds = if self.speed_ema > 1.0 && remaining > 0 {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            Some((remaining as f64 / self.speed_ema).ceil() as u64)
        } else {
            None
        };

        DownloadSnapshot {
            id: self.id.raw(),
            torrent_id: self.torrent_id.map(TorrentId::raw),
            torrent_name: self.torrent_name.clone(),
            label: self.label.clone(),
            file_names: self.file_names.clone(),
            url: self.url.clone(),
            media,
            progress: self.progress.clamp(0.0, 1.0),
            speed: self.speed,
            upload_speed: self.upload_speed,
            peers: self.peers,
            total_size: self.total_size,
            downloaded: self.downloaded,
            uploaded: self.uploaded,
            ratio: if self.total_size > 0 {
                self.uploaded as f64 / self.total_size as f64
            } else {
                0.0
            },
            eta_seconds,
            is_streaming: self.kind.is_streaming(),
            state: self.state,
            origin: self.origin,
            complete: self.state == DownloadState::Completed
                || (self.seeding
                    && self.progress >= 1.0
                    && self.total_size > 0
                    && self.downloaded >= self.total_size),
            seeding: self.seeding,
            stream_path: self.stream_path.clone(),
            subtitles: self.subtitles.clone(),
            error: self.error.clone(),
            file_index: self.file_index,
            queue: self.queue.clone(),
            resume_position: self.resume_position,
            catalog_link: None,
            poster: None,
        }
    }

    fn mark_ready(&mut self, torrent_id: TorrentId, stream_path: Option<String>) {
        self.torrent_id = Some(torrent_id);
        self.stream_path = stream_path;
        self.pending_add = false;
        self.paused_at = None;
        self.state = if self.kind.is_streaming() {
            DownloadState::Streaming
        } else {
            DownloadState::Downloading
        };
        self.stream_lease = self.kind.is_streaming().then(Instant::now);
        self.last_progress_at = Instant::now();
        self.last_recovery_at = None;
    }

    fn touch_stream(&mut self) -> bool {
        if !self.kind.is_streaming() {
            return false;
        }
        self.stream_lease = Some(Instant::now());
        true
    }

    fn stream_lease_live(&self, now: Instant) -> bool {
        self.kind.is_streaming()
            && !matches!(self.state, DownloadState::Paused | DownloadState::Failed)
            && self
                .stream_lease
                .is_some_and(|lease| now.saturating_duration_since(lease) < STREAM_LEASE_TTL)
    }

    fn mark_paused(&mut self) {
        self.state = DownloadState::Paused;
        self.paused_at = Some(Instant::now());
        self.seeding = false;
        self.speed = 0;
        self.upload_speed = 0;
        self.speed_ema = 0.0;
        self.stream_lease = None;
    }

    fn is_download_finished(&self) -> bool {
        self.total_size > 0 && (self.downloaded >= self.total_size || self.progress >= 1.0)
    }

    fn mark_completed(&mut self, seeding: bool) {
        self.state = DownloadState::Completed;
        self.paused_at = None;
        self.seeding = seeding && !self.kind.is_streaming();
        self.speed = 0;
        self.upload_speed = 0;
        self.speed_ema = 0.0;
        self.stream_lease = None;
        self.background_download = false;
    }

    fn mark_failed(&mut self, message: String) {
        self.state = DownloadState::Failed;
        self.paused_at = None;
        self.error = Some(message);
        self.seeding = false;
        self.pending_add = false;
        self.speed = 0;
        self.upload_speed = 0;
        self.speed_ema = 0.0;
        self.stream_lease = None;
        self.background_download = false;
    }

    fn persisted(&self) -> PersistedDownload {
        PersistedDownload {
            id: self.id.raw(),
            url: self.url.clone(),
            torrent_name: self.torrent_name.clone(),
            label: self.label.clone(),
            file_names: self.file_names.clone(),
            total_size: self.total_size,
            downloaded: self.downloaded,
            progress: self.progress,
            is_streaming: self.kind.is_streaming(),
            state: self.state,
            origin: self.origin,
            seeding: self.seeding,
            uploaded: self.uploaded,
            background_download: self.background_download,
            file_index: self.file_index,
            file_indices: self.file_indices.clone(),
            output_subfolder: self.output_subfolder.clone(),
            queue: self.queue.clone(),
            subtitles: self.subtitles.clone(),
        }
    }
}

fn is_playable_file(name: &str) -> bool {
    matches!(media::media_kind(name), MediaKind::Video | MediaKind::Audio)
}

fn playable_queue(files: &[TorrentFile]) -> Vec<QueueFile> {
    files
        .iter()
        .filter(|file| is_playable_file(&file.name))
        .map(|file| QueueFile { index: file.index, name: file.name.clone(), size: file.size })
        .collect()
}

/// The headless twatch application.
pub struct Gateway {
    config: RwLock<Config>,
    session: RwLock<Option<SessionState>>,
    downloads: Arc<RwLock<Vec<DownloadEntry>>>,
    playback: RwLock<std::collections::BTreeMap<String, crate::domain::playback::PlaybackSnapshot>>,
    library: RwLock<Option<Vec<LibraryFile>>>,
    local_progress: RwLock<std::collections::BTreeMap<String, PlaybackProgress>>,
    progress_sessions: Mutex<HashMap<String, u64>>,
    catalog_origins: RwLock<std::collections::BTreeMap<String, CatalogOrigin>>,
    watchlist: RwLock<Vec<WatchlistEntry>>,
    next_download_id: AtomicU64,
    revision: AtomicU64,
    events: broadcast::Sender<GatewayEventEnvelope>,
    internal_tx: mpsc::UnboundedSender<InternalEvent>,
    internal_rx: Mutex<mpsc::UnboundedReceiver<InternalEvent>>,
    cancelled: Mutex<HashSet<DownloadId>>,
    paced_torrents: Mutex<HashSet<TorrentId>>,
    stream_reads: Mutex<HashMap<(usize, usize), HashMap<u64, u64>>>,
    next_stream_read_id: AtomicU64,
    torrent_ops: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    torrent: Arc<dyn TorrentPort>,
    history: Arc<dyn HistoryPort>,
    spawner: Arc<dyn TaskSpawner>,
    store: Arc<dyn GatewayStore>,
}

impl Gateway {
    pub fn new(
        config: Config,
        torrent: Arc<dyn TorrentPort>,
        history: Arc<dyn HistoryPort>,
        spawner: Arc<dyn TaskSpawner>,
        store: Arc<dyn GatewayStore>,
    ) -> Arc<Self> {
        let (events, _) = broadcast::channel(256);
        let (internal_tx, internal_rx) = mpsc::unbounded_channel();
        torrent.set_upload_limit(limits::upload_limit_bytes(config.upload_limit_kib));
        let local_progress = origins::load_local_progress(store.as_ref());
        let catalog_origins = origins::load_catalog_origins(store.as_ref());
        let watchlist = watchlist::load_watchlist(store.as_ref());
        Arc::new(Self {
            config: RwLock::new(config),
            session: RwLock::new(None),
            downloads: Arc::new(RwLock::new(Vec::new())),
            playback: RwLock::new(std::collections::BTreeMap::new()),
            library: RwLock::new(None),
            local_progress: RwLock::new(local_progress),
            progress_sessions: Mutex::new(HashMap::new()),
            catalog_origins: RwLock::new(catalog_origins),
            watchlist: RwLock::new(watchlist),
            next_download_id: AtomicU64::new(1),
            revision: AtomicU64::new(1),
            events,
            internal_tx,
            internal_rx: Mutex::new(internal_rx),
            cancelled: Mutex::new(HashSet::new()),
            paced_torrents: Mutex::new(HashSet::new()),
            stream_reads: Mutex::new(HashMap::new()),
            next_stream_read_id: AtomicU64::new(1),
            torrent_ops: Mutex::new(HashMap::new()),
            torrent,
            history,
            spawner,
            store,
        })
    }

    pub(super) fn write_state_json<T: Serialize>(
        &self,
        file: GatewayStateFile,
        value: &T,
    ) -> Result<()> {
        let json = serde_json::to_string_pretty(value).context("Failed to serialize downloads")?;
        self.store.write_state(file, &json)
    }

    // ── Read snapshots ───────────────────────────────────────────────

    #[must_use]
    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    #[must_use]
    pub fn session(&self) -> Option<SessionSnapshot> {
        let download_dir = self.config().download_dir;
        self.session
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|session| session.snapshot(&download_dir))
    }

    #[must_use]
    pub fn downloads(&self) -> Vec<DownloadSnapshot> {
        self.downloads
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|entry| !entry.prewarm)
            .map(|entry| self.download_snapshot(entry))
            .collect()
    }

    fn download_snapshot(&self, entry: &DownloadEntry) -> DownloadSnapshot {
        let mut snapshot = entry.snapshot();
        let origin = entry
            .file_names
            .iter()
            .find_map(|name| self.catalog_origin_for_file(name))
            .or_else(|| self.catalog_origin_for_file(&entry.label));
        if let Some(origin) = origin {
            snapshot.catalog_link = Some(origins::library_catalog_link(&origin));
            snapshot.poster = origin.item.artwork.poster.clone();
        }
        snapshot
    }

    #[must_use]
    pub fn config(&self) -> Config {
        self.config.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    #[must_use]
    pub fn config_view(&self) -> ConfigView {
        let config = self.config();
        ConfigView {
            theme: config.web_theme,
            config_dir: config.config_dir.display().to_string(),
            session_dir: config.session_path.display().to_string(),
            download_dir: config.download_dir.display().to_string(),
            plugins_dir: paths::plugins_dir(&config.config_dir).display().to_string(),
            seed_after_completion: config.seed_after_completion,
            upload_limit_kib: config.upload_limit_kib,
            stream_buffer_mib: config.stream_buffer_mib,
            seed_ratio_limit: config.seed_ratio_limit,
            watch_party_enabled: config.watch_party_enabled,
            public_party_links_enabled: config.public_party_links_enabled,
            public_base_url: config.public_base_url,
        }
    }

    #[must_use]
    pub fn bootstrap(&self) -> BootstrapSnapshot {
        BootstrapSnapshot {
            version: env!("CARGO_PKG_VERSION").to_owned(),
            config: self.config_view(),
            session: self.session(),
            downloads: self.downloads(),
            themes: theme::THEMES.to_vec(),
        }
    }

    /// Subscribe to live changes.
    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<GatewayEventEnvelope> {
        self.events.subscribe()
    }

    /// Notify connected clients that the installed/enabled plugin set changed.
    pub fn notify_plugins_changed(&self) {
        self.emit(GatewayEvent::PluginsChanged);
    }

    fn emit(&self, event: GatewayEvent) {
        let revision = self.revision.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = self.events.send(GatewayEventEnvelope { revision, event });
    }

    pub(super) fn torrent_op_lock(&self, url: &str) -> Arc<tokio::sync::Mutex<()>> {
        let key = torrent_identity(url);
        let mut ops = self.torrent_ops.lock().unwrap_or_else(|e| e.into_inner());
        ops.entry(key).or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))).clone()
    }
}
fn apply_stats(entry: &mut DownloadEntry, stats: &TorrentStats) {
    entry.progress = stats.progress.clamp(0.0, 1.0);
    entry.speed = stats.download_speed;
    entry.upload_speed = stats.upload_speed;
    entry.uploaded = stats.uploaded;
    entry.peers = stats.peers;
    entry.total_size = stats.total_size;
    entry.downloaded = stats.downloaded;
    #[allow(clippy::cast_precision_loss)]
    let speed = stats.download_speed as f64;
    entry.speed_ema =
        if entry.speed_ema == 0.0 { speed } else { 0.7 * entry.speed_ema + 0.3 * speed };
}

/// Files that should stay selected in the engine for one shared torrent handle.
///
/// Every active batch download contributes its file set.  Every stream with a
/// live player lease contributes its primary file and subtitle sidecars.  A
/// stream that was closed or crashed expires after [`STREAM_LEASE_TTL`], so
/// switching episodes does not download a whole season forever.
fn desired_files(downloads: &[DownloadEntry], torrent_id: TorrentId) -> Vec<usize> {
    let mut files = std::collections::BTreeSet::new();
    for entry in downloads.iter().filter(|entry| {
        entry.torrent_id == Some(torrent_id)
            && !entry.kind.is_streaming()
            && !matches!(entry.state, DownloadState::Failed | DownloadState::Paused)
            && (entry.state != DownloadState::Completed || entry.seeding)
    }) {
        files.extend(entry.file_indices.iter().copied());
    }

    let now = Instant::now();
    for stream in downloads.iter().filter(|entry| {
        entry.torrent_id == Some(torrent_id)
            && !matches!(entry.state, DownloadState::Paused | DownloadState::Failed)
            && (entry.stream_lease_live(now) || entry.background_download)
    }) {
        files.insert(stream.file_index);
        files.extend(stream.subtitles.iter().map(|track| track.index));
        if entry_is_live_stream(stream, now)
            && let Some(lookahead) = stream.lookahead_file_index
        {
            files.insert(lookahead);
        }
    }

    files.into_iter().collect()
}

fn next_queue_file_index(queue: &[QueueFile], file_index: usize) -> Option<usize> {
    let position = queue.iter().position(|file| file.index == file_index)?;
    queue.get(position + 1).map(|file| file.index)
}

/// Whether an entry still actively needs its torrent handle to stay alive
/// (downloading, starting, leasing a stream, or seeding a completed file).
fn entry_is_live_stream(entry: &DownloadEntry, now: Instant) -> bool {
    entry.stream_lease_live(now)
        && !matches!(entry.state, DownloadState::Paused | DownloadState::Failed)
}

fn entry_needs_torrent(entry: &DownloadEntry, now: Instant) -> bool {
    (entry.kind.is_streaming()
        && entry.background_download
        && !matches!(
            entry.state,
            DownloadState::Paused | DownloadState::Failed | DownloadState::Completed
        ))
        || entry_is_live_stream(entry, now)
        || matches!(entry.state, DownloadState::Starting | DownloadState::Downloading)
        || (entry.state == DownloadState::Completed && entry.seeding)
}

fn torrent_needs_handle(downloads: &[DownloadEntry], torrent_id: TorrentId, now: Instant) -> bool {
    downloads
        .iter()
        .any(|entry| entry.torrent_id == Some(torrent_id) && entry_needs_torrent(entry, now))
}

/// Whether any live transfer still needs a torrent handle.
fn torrent_has_references(downloads: &[DownloadEntry], torrent_id: TorrentId) -> bool {
    downloads.iter().any(|entry| {
        entry.torrent_id == Some(torrent_id)
            && entry.state != DownloadState::Failed
            && (entry.state != DownloadState::Completed || entry.seeding)
    })
}

fn is_subtitle_file(name: &str) -> bool {
    let extension = name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
    matches!(extension.as_str(), "srt" | "ass" | "ssa" | "vtt")
}

fn collect_subtitles(files: &[TorrentFile]) -> Vec<SubtitleTrack> {
    files
        .iter()
        .filter(|file| is_subtitle_file(&file.name))
        .map(|file| SubtitleTrack { index: file.index, name: file.name.clone() })
        .collect()
}

#[cfg(test)]
mod playable_tests {
    use super::{is_playable_file, playable_queue};
    use crate::domain::torrent::TorrentFile;

    #[test]
    fn filters_to_playable_media_and_keeps_torrent_order() {
        let files = vec![
            TorrentFile { index: 0, name: "Show.S01E01.mkv".into(), size: 10 },
            TorrentFile { index: 1, name: "Show.S01E01.en.srt".into(), size: 2 },
            TorrentFile { index: 2, name: "Show.S01E02.MKV".into(), size: 11 },
            TorrentFile { index: 3, name: "extras/notes.txt".into(), size: 1 },
            TorrentFile { index: 4, name: "Show.S01E03.flac".into(), size: 12 },
        ];
        assert!(is_playable_file("Show.S01E01.mkv"));
        assert!(is_playable_file("Show.S01E02.MKV"));
        assert!(is_playable_file("track.flac"));
        assert!(is_playable_file("track.oga"));
        assert!(!is_playable_file("Show.S01E01.en.srt"));
        assert!(!is_playable_file("notes.txt"));

        let queue = playable_queue(&files);
        assert_eq!(queue.iter().map(|file| file.index).collect::<Vec<_>>(), vec![0, 2, 4]);
        assert_eq!(queue[1].name, "Show.S01E02.MKV");
    }
}

#[cfg(test)]
mod subtitle_tests {
    use super::{collect_subtitles, is_subtitle_file};
    use crate::domain::torrent::TorrentFile;

    #[test]
    fn collects_only_browser_convertible_subtitles() {
        let files = vec![
            TorrentFile { index: 0, name: "movie.mkv".into(), size: 10 },
            TorrentFile { index: 1, name: "subs/movie.en.srt".into(), size: 2 },
            TorrentFile { index: 2, name: "subs/movie.es.ass".into(), size: 2 },
            TorrentFile { index: 3, name: "subs/movie.sup".into(), size: 2 },
            TorrentFile { index: 4, name: "subs/movie.en.vtt".into(), size: 2 },
        ];
        assert!(is_subtitle_file("subs/movie.en.srt"));
        assert!(!is_subtitle_file("movie.mkv"));
        let subtitles = collect_subtitles(&files);
        assert_eq!(subtitles.iter().map(|track| track.index).collect::<Vec<_>>(), vec![1, 2, 4]);
    }
}

#[cfg(test)]
mod lease_tests {
    use super::{
        DownloadEntry, DownloadId, DownloadOrigin, DownloadState, STREAM_LEASE_TTL, TorrentId,
        TransferKind, desired_files,
    };
    use std::time::Instant;

    fn entry(
        id: u64,
        kind: TransferKind,
        state: DownloadState,
        file_index: usize,
        file_indices: Vec<usize>,
        stream_lease: Option<Instant>,
    ) -> DownloadEntry {
        DownloadEntry {
            id: DownloadId::new(id),
            torrent_id: Some(TorrentId::new(7)),
            torrent_name: "Shared".into(),
            label: format!("file-{file_index}"),
            file_names: vec![format!("file-{file_index}.mkv")],
            url: "magnet:test".into(),
            progress: 0.0,
            speed: 0,
            upload_speed: 0,
            peers: 0,
            total_size: 10,
            downloaded: 0,
            speed_ema: 0.0,
            kind,
            state,
            origin: DownloadOrigin::Torrent,
            seeding: false,
            pending_add: false,
            prewarm: false,
            uploaded: 0,
            stream_lease,
            paused_at: None,
            stream_position: 0,
            stream_path: None,
            subtitles: Vec::new(),
            error: None,
            file_index,
            file_indices,
            output_subfolder: None,
            queue: Vec::new(),
            resume_position: None,
            lookahead_file_index: None,
            background_download: false,
            last_progress_at: Instant::now(),
            last_recovery_at: None,
        }
    }

    #[test]
    fn unions_all_live_streams_and_batches() {
        let now = Instant::now();
        let mut first =
            entry(1, TransferKind::Stream, DownloadState::Streaming, 0, Vec::new(), Some(now));
        first.lookahead_file_index = Some(4);
        let downloads = vec![
            first,
            entry(2, TransferKind::Stream, DownloadState::Streaming, 1, Vec::new(), Some(now)),
            entry(3, TransferKind::Download, DownloadState::Downloading, 0, vec![0, 2], None),
        ];
        assert_eq!(desired_files(&downloads, TorrentId::new(7)), vec![0, 1, 2, 4]);
    }

    #[test]
    fn expired_or_paused_streams_leave_the_selection() {
        let now = Instant::now();
        let stale = now - STREAM_LEASE_TTL;
        let downloads = vec![
            entry(1, TransferKind::Stream, DownloadState::Streaming, 0, Vec::new(), Some(stale)),
            entry(2, TransferKind::Stream, DownloadState::Streaming, 1, Vec::new(), Some(now)),
            entry(3, TransferKind::Stream, DownloadState::Paused, 2, Vec::new(), Some(now)),
        ];
        assert_eq!(desired_files(&downloads, TorrentId::new(7)), vec![1]);
    }

    #[test]
    fn background_streams_keep_downloading_after_their_lease_expires() {
        let now = Instant::now();
        let stale = now - STREAM_LEASE_TTL;
        let mut background =
            entry(1, TransferKind::Stream, DownloadState::Streaming, 0, Vec::new(), Some(stale));
        background.background_download = true;
        let downloads = vec![background];
        assert_eq!(desired_files(&downloads, TorrentId::new(7)), vec![0]);
    }
}
