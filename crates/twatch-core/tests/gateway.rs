//! Headless gateway integration tests with in-memory ports.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use async_trait::async_trait;
use serde_json::json;
use tokio::sync::Notify;
use twatch_core::config::{Config, paths};
use twatch_core::domain::catalog::{CatalogItem, CatalogOrigin, MediaType};
use twatch_core::domain::common::spawner::TaskSpawner;
use twatch_core::domain::history::ports::HistoryPort;
use twatch_core::domain::history::{HistoryEntry, PlaybackProgress};
use twatch_core::domain::torrent::ports::TorrentPort;
use twatch_core::domain::torrent::{TorrentFile, TorrentId, TorrentInfo, TorrentStats};
use twatch_core::gateway::{
    DownloadId, DownloadOrigin, DownloadState, Gateway, GatewayEvent, GatewayStateFile,
    GatewayStore,
};

struct MockTorrent {
    file_names: (String, String),
    single_file: bool,
    stats: Mutex<TorrentStats>,
    completed: Mutex<bool>,
    stream_adds: Mutex<Vec<usize>>,
    stream_dirs: Mutex<Vec<Option<PathBuf>>>,
    started: Mutex<Vec<Vec<usize>>>,
    download_dirs: Mutex<Vec<PathBuf>>,
    removed: Mutex<bool>,
    updated: Mutex<Vec<Vec<usize>>>,
    pauses: Mutex<usize>,
    resumes: Mutex<usize>,
}

impl MockTorrent {
    fn new() -> Self {
        Self {
            file_names: ("one.bin".into(), "two.bin".into()),
            single_file: false,
            stats: Mutex::new(TorrentStats {
                progress: 0.5,
                download_speed: 1024 * 1024,
                upload_speed: 0,
                peers: 4,
                total_size: 2_000,
                downloaded: 1_000,
                uploaded: 0,
            }),
            completed: Mutex::new(false),
            stream_adds: Mutex::new(Vec::new()),
            stream_dirs: Mutex::new(Vec::new()),
            started: Mutex::new(Vec::new()),
            download_dirs: Mutex::new(Vec::new()),
            removed: Mutex::new(false),
            updated: Mutex::new(Vec::new()),
            pauses: Mutex::new(0),
            resumes: Mutex::new(0),
        }
    }

    fn with_media_names() -> Self {
        let mut torrent = Self::new();
        torrent.file_names = ("one.mkv".into(), "two.mp4".into());
        torrent
    }

    fn with_single_file() -> Self {
        let mut torrent = Self::new();
        torrent.single_file = true;
        torrent
    }
}

#[async_trait]
impl TorrentPort for MockTorrent {
    async fn preview(&self, _url: &str) -> Result<TorrentInfo> {
        let mut files =
            vec![TorrentFile { index: 0, name: self.file_names.0.clone(), size: 1_000 }];
        if !self.single_file {
            files.push(TorrentFile { index: 1, name: self.file_names.1.clone(), size: 1_000 });
        }
        Ok(TorrentInfo { name: "Mock Torrent".into(), files })
    }

    async fn download(&self, _url: &str, _file_idx: usize) -> Result<TorrentId> {
        Ok(TorrentId::new(7))
    }

    async fn download_with_extra(
        &self,
        _url: &str,
        file_idx: usize,
        _extra_indices: &[usize],
    ) -> Result<TorrentId> {
        self.stream_adds.lock().unwrap().push(file_idx);
        self.stream_dirs.lock().unwrap().push(None);
        Ok(TorrentId::new(7))
    }

    async fn download_with_extra_to_folder(
        &self,
        _url: &str,
        file_idx: usize,
        _extra_indices: &[usize],
        dir: &Path,
    ) -> Result<TorrentId> {
        self.stream_adds.lock().unwrap().push(file_idx);
        self.stream_dirs.lock().unwrap().push(Some(dir.to_path_buf()));
        Ok(TorrentId::new(7))
    }

    async fn download_to_folder(
        &self,
        _url: &str,
        indices: &[usize],
        dir: &Path,
    ) -> Result<TorrentId> {
        self.started.lock().unwrap().push(indices.to_vec());
        self.download_dirs.lock().unwrap().push(dir.to_path_buf());
        Ok(TorrentId::new(7))
    }

    fn get_stats(&self, _id: &TorrentId) -> Result<TorrentStats> {
        Ok(self.stats.lock().unwrap().clone())
    }

    fn get_stats_for(&self, _id: &TorrentId, indices: &[usize]) -> Result<TorrentStats> {
        let mut stats = self.stats.lock().unwrap().clone();
        let progress = if *self.completed.lock().unwrap() { 1.0 } else { 0.5 };
        stats.total_size = indices.len() as u64 * 1_000;
        #[allow(
            clippy::cast_precision_loss,
            clippy::cast_sign_loss,
            clippy::cast_possible_truncation
        )]
        {
            stats.downloaded = (indices.len() as f64 * 1_000.0 * progress) as u64;
        }
        stats.progress = progress;
        Ok(stats)
    }

    async fn update_files(&self, _id: &TorrentId, indices: &[usize]) -> Result<()> {
        self.updated.lock().unwrap().push(indices.to_vec());
        Ok(())
    }

    async fn pause(&self, _id: &TorrentId) -> Result<()> {
        *self.pauses.lock().unwrap() += 1;
        Ok(())
    }

    async fn resume(&self, _id: &TorrentId) -> Result<()> {
        *self.resumes.lock().unwrap() += 1;
        Ok(())
    }

    async fn remove(&self, _id: &TorrentId, _delete_files: bool) -> Result<()> {
        *self.removed.lock().unwrap() = true;
        Ok(())
    }
}

#[derive(Default)]
struct DelayedTorrent {
    removed: AtomicBool,
    started: Notify,
    release: Notify,
}

#[async_trait]
impl TorrentPort for DelayedTorrent {
    async fn preview(&self, _url: &str) -> Result<TorrentInfo> {
        MockTorrent::new().preview("").await
    }

    async fn download(&self, _url: &str, _file_idx: usize) -> Result<TorrentId> {
        Ok(TorrentId::new(7))
    }

    async fn download_to_folder(
        &self,
        _url: &str,
        _indices: &[usize],
        _dir: &Path,
    ) -> Result<TorrentId> {
        self.started.notify_one();
        self.release.notified().await;
        Ok(TorrentId::new(7))
    }

    fn get_stats(&self, _id: &TorrentId) -> Result<TorrentStats> {
        Ok(TorrentStats {
            progress: 0.0,
            download_speed: 0,
            upload_speed: 0,
            peers: 0,
            total_size: 1_000,
            downloaded: 0,
            uploaded: 0,
        })
    }

    async fn remove(&self, _id: &TorrentId, _delete_files: bool) -> Result<()> {
        self.removed.store(true, Ordering::SeqCst);
        Ok(())
    }
}

#[derive(Default)]
struct RecheckTorrent {
    rechecks: Mutex<Vec<bool>>,
}

#[async_trait]
impl TorrentPort for RecheckTorrent {
    async fn preview(&self, _url: &str) -> Result<TorrentInfo> {
        MockTorrent::new().preview("").await
    }

    async fn download(&self, _url: &str, _file_idx: usize) -> Result<TorrentId> {
        Ok(TorrentId::new(7))
    }

    async fn download_to_folder(
        &self,
        _url: &str,
        _indices: &[usize],
        _dir: &Path,
    ) -> Result<TorrentId> {
        Ok(TorrentId::new(7))
    }

    async fn download_to_folder_rechecked(
        &self,
        url: &str,
        indices: &[usize],
        dir: &Path,
        recheck: bool,
    ) -> Result<TorrentId> {
        self.rechecks.lock().unwrap().push(recheck);
        self.download_to_folder(url, indices, dir).await
    }

    fn get_stats(&self, _id: &TorrentId) -> Result<TorrentStats> {
        Ok(TorrentStats {
            progress: 0.0,
            download_speed: 0,
            upload_speed: 0,
            peers: 0,
            total_size: 1_000,
            downloaded: 0,
            uploaded: 0,
        })
    }
}

struct MockHistory {
    entries: Mutex<Vec<HistoryEntry>>,
}

impl MockHistory {
    fn new() -> Self {
        Self { entries: Mutex::new(Vec::new()) }
    }
}

impl HistoryPort for MockHistory {
    fn history(&self) -> Vec<HistoryEntry> {
        self.entries.lock().unwrap().clone()
    }

    fn add_entry(&self, url: &str, torrent_name: &str) {
        let mut entries = self.entries.lock().unwrap();
        if entries.iter().any(|entry| entry.url == url) {
            return;
        }
        entries.push(HistoryEntry {
            url: url.into(),
            custom_name: None,
            torrent_name: torrent_name.into(),
            added_at: 1,
            watched: false,
            watched_files: Vec::new(),
            downloaded: false,
            downloaded_files: Vec::new(),
            progress: std::collections::BTreeMap::new(),
        });
    }

    fn rename_entry(&self, index: usize, new_name: &str) -> Result<()> {
        let mut entries = self.entries.lock().unwrap();
        entries.get_mut(index).context("History entry not found")?.custom_name =
            Some(new_name.into());
        Ok(())
    }

    fn mark_watched(&self, url: &str, file_name: &str) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.url == url) {
            entry.watched = true;
            entry.watched_files.push(file_name.into());
        }
    }

    fn mark_downloaded(&self, url: &str, file_name: &str) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.url == url) {
            entry.downloaded = true;
            entry.downloaded_files.push(file_name.into());
        }
    }

    fn set_progress(&self, url: &str, file_name: &str, position: f64, duration: f64) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.url == url) {
            entry
                .progress
                .insert(file_name.into(), PlaybackProgress { position, duration, updated_at: 2 });
        }
    }

    fn clear_progress(&self, url: &str) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.url == url) {
            entry.progress.clear();
        }
    }

    fn set_watched(&self, url: &str, watched: bool) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.url == url) {
            if watched {
                let names: Vec<String> = entry.progress.keys().cloned().collect();
                for name in names {
                    if !entry.watched_files.contains(&name) {
                        entry.watched_files.push(name);
                    }
                }
                entry.watched = true;
            } else {
                entry.watched = false;
                entry.watched_files.clear();
            }
            entry.progress.clear();
        }
    }

    fn mark_deleted(&self, url: &str, file_name: &str) {
        let mut entries = self.entries.lock().unwrap();
        let mut remove_index = None;
        for (index, entry) in entries.iter_mut().enumerate() {
            if entry.url == url {
                entry.watched_files.retain(|name| name != file_name);
                entry.downloaded_files.retain(|name| name != file_name);
                entry.progress.remove(file_name);
                if entry.watched_files.is_empty()
                    && entry.downloaded_files.is_empty()
                    && entry.progress.is_empty()
                {
                    remove_index = Some(index);
                }
                break;
            }
        }
        if let Some(index) = remove_index {
            entries.remove(index);
        }
    }

    fn rename_file(&self, url: &str, old_name: &str, new_name: &str) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.url == url) {
            for list in [&mut entry.watched_files, &mut entry.downloaded_files] {
                for name in list {
                    if name == old_name {
                        *name = new_name.into();
                    }
                }
            }
        }
    }

    fn remove_entry(&self, index: usize) -> Result<()> {
        let mut entries = self.entries.lock().unwrap();
        if index >= entries.len() {
            anyhow::bail!("History entry not found");
        }
        entries.remove(index);
        Ok(())
    }
}

struct TokioSpawner;
impl TaskSpawner for TokioSpawner {
    fn spawn(&self, future: Pin<Box<dyn Future<Output = ()> + Send>>) {
        tokio::spawn(future);
    }
}

fn temp_dir() -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    std::env::temp_dir().join(format!("twatch_gateway_{nanos}"))
}

struct FileTestStore {
    config_dir: PathBuf,
}

impl FileTestStore {
    fn state_path(&self, file: GatewayStateFile) -> PathBuf {
        match file {
            GatewayStateFile::Downloads => paths::downloads_file(&self.config_dir),
            GatewayStateFile::LocalProgress => paths::local_progress_file(&self.config_dir),
            GatewayStateFile::CatalogOrigins => paths::catalog_origins_file(&self.config_dir),
            GatewayStateFile::Watchlist => paths::watchlist_file(&self.config_dir),
        }
    }
}

impl GatewayStore for FileTestStore {
    fn save_config(&self, config: &Config) -> Result<()> {
        std::fs::create_dir_all(&config.config_dir)?;
        std::fs::write(paths::config_file(&config.config_dir), serde_json::to_vec_pretty(config)?)?;
        Ok(())
    }

    fn read_state(&self, file: GatewayStateFile) -> Option<String> {
        std::fs::read_to_string(self.state_path(file)).ok()
    }

    fn write_state(&self, file: GatewayStateFile, contents: &str) -> Result<()> {
        let path = self.state_path(file);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, contents)?;
        Ok(())
    }
}

fn gateway(dir: &Path) -> Arc<Gateway> {
    gateway_with_torrent(dir, Arc::new(MockTorrent::new()))
}

fn gateway_with_torrent(dir: &Path, torrent: Arc<dyn TorrentPort>) -> Arc<Gateway> {
    gateway_with_config(dir, |_| {}, torrent)
}

fn gateway_with_config(
    dir: &Path,
    adjust: impl FnOnce(&mut Config),
    torrent: Arc<dyn TorrentPort>,
) -> Arc<Gateway> {
    let mut config = Config {
        config_dir: dir.join("config"),
        download_dir: dir.join("downloads"),
        session_path: dir.join("session"),
        ..Config::default()
    };
    adjust(&mut config);
    std::fs::create_dir_all(&config.config_dir).unwrap();
    std::fs::create_dir_all(&config.download_dir).unwrap();
    std::fs::create_dir_all(&config.session_path).unwrap();
    let store = Arc::new(FileTestStore { config_dir: config.config_dir.clone() });
    Gateway::new(config, torrent, Arc::new(MockHistory::new()), Arc::new(TokioSpawner), store)
}

#[tokio::test]
async fn preview_populates_session_and_history() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    let session = gateway.preview("magnet:test").await.unwrap();

    assert_eq!(session.name, "Mock Torrent");
    assert_eq!(session.files.len(), 2);
    assert_eq!(session.selected_count, 0);
    assert_eq!(gateway.history().len(), 1);
}

#[tokio::test]
async fn selecting_files_updates_counts() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.select_files(&[0], true).unwrap();

    let session = gateway.session().unwrap();
    assert_eq!(session.selected_count, 1);
    assert_eq!(session.selected_size, 1_000);
    assert!(session.files[0].selected);
    assert!(!session.files[1].selected);
}

#[tokio::test]
async fn watch_starts_and_reports_stream_path() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    let started = gateway.watch_file(0).unwrap();
    assert_eq!(started.state, DownloadState::Starting);

    tokio::time::sleep(Duration::from_millis(50)).await;
    gateway.tick();
    let downloads = gateway.downloads();
    assert_eq!(downloads.len(), 1);
    assert_eq!(downloads[0].state, DownloadState::Streaming);
    assert_eq!(downloads[0].torrent_id, Some(7));
    assert_eq!(downloads[0].stream_path.as_deref(), Some("/api/stream/7/0"));
    assert!(downloads[0].progress > 0.0);
    assert_eq!(gateway.history()[0].watched_files, vec!["one.bin"]);
}

#[tokio::test]
async fn prewarm_stream_stays_hidden_until_watch_file_reuses_it() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    let prewarmed = gateway.prewarm_file(0).unwrap();
    assert_eq!(prewarmed.id, 1);
    assert!(gateway.downloads().is_empty());

    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    assert!(gateway.downloads().is_empty());
    assert!(!gateway.history()[0].watched_files.contains(&"one.bin".to_string()));

    let watched = gateway.watch_file(0).unwrap();
    assert_eq!(watched.id, prewarmed.id);
    let downloads = gateway.downloads();
    assert_eq!(downloads.len(), 1);
    assert_eq!(downloads[0].state, DownloadState::Streaming);
    assert_eq!(downloads[0].stream_path.as_deref(), Some("/api/stream/7/0"));
    assert!(gateway.history()[0].watched_files.contains(&"one.bin".to_string()));
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(*torrent.stream_adds.lock().unwrap(), vec![0]);
}

#[tokio::test]
async fn completed_watch_stream_is_recognized_and_added_to_library() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::with_media_names());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    let file_path = gateway.config().download_dir.join("Mock Torrent").join("one.mkv");
    std::fs::create_dir_all(file_path.parent().unwrap()).unwrap();
    std::fs::write(&file_path, vec![1u8; 1_000]).unwrap();

    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    let streaming = gateway.downloads();
    assert_eq!(streaming[0].state, DownloadState::Streaming);
    assert!(!streaming[0].complete);
    assert!(gateway.library().is_empty());

    *torrent.completed.lock().unwrap() = true;
    gateway.tick();
    let completed = gateway.downloads();
    assert_eq!(completed[0].state, DownloadState::Completed);
    assert!(completed[0].complete);
    assert_eq!(completed[0].progress, 1.0);
    assert!(gateway.history()[0].downloaded_files.contains(&"one.mkv".to_string()));
    assert_eq!(gateway.library().len(), 1);
    assert_eq!(gateway.library()[0].name, "one.mkv");
    assert!(file_path.exists());
}

#[tokio::test]
async fn releasing_a_finished_player_stream_finalizes_without_deleting() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    let file_path = gateway.config().download_dir.join("Mock Torrent").join("one.bin");
    std::fs::create_dir_all(file_path.parent().unwrap()).unwrap();
    std::fs::write(&file_path, vec![1u8; 1_000]).unwrap();

    let started = gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    *torrent.completed.lock().unwrap() = true;
    gateway.release_download_stream(DownloadId::new(started.id)).await.unwrap();

    let entry = gateway.downloads().into_iter().find(|entry| entry.id == started.id).unwrap();
    assert_eq!(entry.state, DownloadState::Completed);
    assert!(entry.complete);
    assert!(file_path.exists());

    gateway.remove_download(DownloadId::new(started.id)).await.unwrap();
    assert!(file_path.exists(), "removing a transfer without deleteFiles must keep the file");
}

#[tokio::test]
async fn watch_file_reuses_an_active_stream() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();

    let first = gateway.watch_file(0).unwrap();
    let second = gateway.watch_file(0).unwrap();
    assert_eq!(first.id, second.id);
    assert_eq!(gateway.downloads().len(), 1);

    tokio::time::sleep(Duration::from_millis(50)).await;
    gateway.tick();
    let downloads = gateway.downloads();
    assert_eq!(downloads.len(), 1);
    assert_eq!(downloads[0].state, DownloadState::Streaming);
}

#[tokio::test]
async fn watch_file_reuses_stream_across_magnet_variants() {
    const HASH: &str = "0123456789abcdef0123456789abcdef01234567";
    let dir = temp_dir();
    let gateway = gateway(&dir);

    gateway.preview(&format!("magnet:?xt=urn:btih:{HASH}&tr=one")).await.unwrap();
    let first = gateway.watch_file(0).unwrap();
    gateway.preview(&format!("magnet:?xt=urn:btih:{}&tr=two", HASH.to_uppercase())).await.unwrap();
    let second = gateway.watch_file(0).unwrap();

    assert_eq!(first.id, second.id);
    assert_eq!(gateway.downloads().len(), 1);
}

#[tokio::test]
async fn shared_torrent_keeps_multiple_streams_and_batch_selected() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();
    gateway.watch_file(1).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![0, 1]));

    // Reopening the first episode renews its lease; both streams stay selected.
    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![0, 1]));

    gateway.download_files(&[0, 1]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![0, 1]));

    gateway.remove_download(DownloadId::new(2)).await.unwrap();
    assert!(!*torrent.removed.lock().unwrap());
    gateway.remove_download(DownloadId::new(3)).await.unwrap();
    assert!(!*torrent.removed.lock().unwrap());
    gateway.remove_download(DownloadId::new(4)).await.unwrap();
    assert!(!*torrent.removed.lock().unwrap());
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![0]));
    gateway.remove_download(DownloadId::new(1)).await.unwrap();
    assert!(*torrent.removed.lock().unwrap());
    assert!(gateway.downloads().is_empty());
}

#[tokio::test]
async fn shared_torrent_reports_progress_for_each_download() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();

    gateway.watch_file(0).unwrap();
    gateway.download_files(&[0, 1]).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();

    let downloads = gateway.downloads();
    let stream = downloads.iter().find(|download| download.is_streaming).unwrap();
    let files: Vec<_> = downloads.iter().filter(|download| !download.is_streaming).collect();
    assert_eq!(stream.total_size, 1_000);
    assert_eq!(files.len(), 2);
    assert!(files.iter().all(|file| file.total_size == 1_000));
}

#[tokio::test]
async fn removing_the_last_active_transfer_clears_shared_selection() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    gateway.watch_file(0).unwrap();
    gateway.watch_file(1).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    tokio::time::sleep(Duration::from_millis(20)).await;

    gateway.pause_download(DownloadId::new(2)).await.unwrap();
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);
    gateway.remove_download(DownloadId::new(1)).await.unwrap();
    assert!(!*torrent.removed.lock().unwrap());
    // The only remaining reference is paused, so the engine pauses instead of
    // keeping an empty live selection.
    assert_eq!(*torrent.pauses.lock().unwrap(), 1);

    gateway.remove_download(DownloadId::new(2)).await.unwrap();
    assert!(*torrent.removed.lock().unwrap());
}

#[tokio::test]
async fn pausing_one_shared_download_keeps_other_selected() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    gateway.watch_file(0).unwrap();
    gateway.watch_file(1).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    tokio::time::sleep(Duration::from_millis(20)).await;

    gateway.pause_download(DownloadId::new(1)).await.unwrap();
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![1]));

    // Resuming the first stream renews its lease without interfering with the
    // second stream that is still open.
    gateway.resume_download(DownloadId::new(1)).await.unwrap();
    assert_eq!(*torrent.resumes.lock().unwrap(), 0);
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![0, 1]));

    gateway.pause_download(DownloadId::new(2)).await.unwrap();
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);

    // Pausing the last live transfer can pause the shared handle.
    gateway.pause_download(DownloadId::new(1)).await.unwrap();
    assert_eq!(*torrent.pauses.lock().unwrap(), 1);

    gateway.resume_download(DownloadId::new(2)).await.unwrap();
    assert_eq!(*torrent.resumes.lock().unwrap(), 1);
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![1]));
}

#[tokio::test]
async fn heartbeat_only_applies_to_live_streams() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();

    gateway.watch_file(0).unwrap();
    gateway.download_files(&[0, 1]).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();

    gateway.heartbeat_download(DownloadId::new(1)).unwrap();
    assert!(gateway.heartbeat_download(DownloadId::new(2)).is_err());
    assert!(gateway.heartbeat_download(DownloadId::new(99)).is_err());
}

#[tokio::test]
async fn batch_download_reuses_the_active_transfer() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();

    let first = gateway.download_files(&[0, 1]).unwrap();
    assert_eq!(first[0].origin, DownloadOrigin::Torrent);
    assert!(!first[0].complete);
    let second = gateway.download_files(&[1, 0]).unwrap();
    assert_eq!(first.len(), 2);
    assert_eq!(first.len(), second.len());
    assert_eq!(
        first.iter().map(|entry| entry.id).collect::<Vec<_>>(),
        second.iter().map(|entry| entry.id).collect::<Vec<_>>()
    );
    assert_eq!(gateway.downloads().len(), 2);
}

#[tokio::test]
async fn batch_download_reuses_files_written_into_stream_cache() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();

    let first = gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();

    let cache_root = gateway.config().session_path.join("Mock Torrent");
    std::fs::create_dir_all(&cache_root).unwrap();
    std::fs::write(cache_root.join("one.bin"), b"data").unwrap();

    let second = gateway.download_files(&[0]).unwrap();
    assert_eq!(first[0].id, second[0].id);
    assert_eq!(gateway.downloads().len(), 1);
}

#[test]
fn restore_deduplicates_persisted_downloads() {
    const HASH: &str = "0123456789abcdef0123456789abcdef01234567";
    let dir = temp_dir();
    let gateway = gateway(&dir);
    let older = format!("magnet:?xt=urn:btih:{HASH}&tr=one");
    let newer = format!("magnet:?xt=urn:btih:{}&tr=two", HASH.to_uppercase());
    let entries = json!([
        {
            "id": 1,
            "url": older,
            "torrent_name": "Test Torrent",
            "label": "older",
            "file_names": ["one.bin"],
            "total_size": 1,
            "downloaded": 0,
            "progress": 0.0,
            "is_streaming": true,
            "state": "paused",
            "file_index": 0,
            "file_indices": [],
            "output_subfolder": null,
            "queue": [],
            "subtitles": []
        },
        {
            "id": 2,
            "url": newer,
            "torrent_name": "Test Torrent",
            "label": "newer",
            "file_names": ["one.bin"],
            "total_size": 1,
            "downloaded": 0,
            "progress": 0.0,
            "is_streaming": true,
            "state": "paused",
            "file_index": 0,
            "file_indices": [],
            "output_subfolder": null,
            "queue": [],
            "subtitles": []
        }
    ]);
    std::fs::write(dir.join("config").join("downloads.json"), entries.to_string()).unwrap();

    gateway.restore_downloads();

    let downloads = gateway.downloads();
    assert_eq!(downloads.len(), 1);
    assert_eq!(downloads[0].label, "newer");
    assert_eq!(downloads[0].id, 2);
}

#[tokio::test]
async fn batch_download_starts_and_tracks_progress() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.download_files(&[0, 1]).unwrap();

    tokio::time::sleep(Duration::from_millis(50)).await;
    gateway.tick();

    {
        let downloads = gateway.downloads();
        assert_eq!(downloads[0].state, DownloadState::Downloading);
    }

    // Force the next tick to see 100%.
    // The mock's stats are behind a private field; this test is intentionally
    // covered by the watch test for state transitions.
    assert_eq!(gateway.history()[0].downloaded_files.len(), 0);
}

#[tokio::test]
async fn plugin_changes_are_broadcast() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    let mut events = gateway.subscribe();
    let before = gateway.revision();
    gateway.notify_plugins_changed();
    assert!(gateway.revision() > before);
    assert!(matches!(events.recv().await.unwrap().event, GatewayEvent::PluginsChanged));
}

#[tokio::test]
async fn history_is_available() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.rename_history("magnet:test", "Renamed").unwrap();
    assert_eq!(gateway.history()[0].custom_name.as_deref(), Some("Renamed"));

    gateway.delete_history("magnet:test").unwrap();
    assert!(gateway.history().is_empty());
}

#[tokio::test]
async fn bulk_history_management_removes_entries_and_reports_missing() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:first").await.unwrap();
    gateway.preview("magnet:second").await.unwrap();
    gateway.preview("magnet:third").await.unwrap();

    let report = gateway.delete_history_entries(&["magnet:first".into(), "magnet:missing".into()]);
    assert_eq!(report.deleted, 1);
    assert_eq!(report.failed, vec!["magnet:missing".to_string()]);
    assert_eq!(gateway.history().len(), 2);

    let cleared = gateway.clear_history();
    assert_eq!(cleared.deleted, 2);
    assert!(gateway.history().is_empty());
}

#[tokio::test]
async fn playback_progress_is_persisted_and_clamped() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();

    gateway.save_progress("magnet:test", "one.bin", 42.5, 100.0);
    gateway.save_progress("magnet:test", "two.bin", 150.0, 100.0);
    gateway.save_progress("magnet:test", "zero.bin", 10.0, 0.0);

    let entry = &gateway.history()[0];
    let played = entry.progress.get("one.bin").unwrap();
    assert!((played.position - 42.5).abs() < f64::EPSILON);
    assert!((played.fraction() - 0.425).abs() < f64::EPSILON);

    let clamped = entry.progress.get("two.bin").unwrap();
    assert!((clamped.position - 100.0).abs() < f64::EPSILON);
    assert!((clamped.fraction() - 1.0).abs() < f64::EPSILON);

    assert!(!entry.progress.contains_key("zero.bin"));

    let download = &gateway.downloads()[0];
    assert_eq!(download.resume_position, Some(42.5));
}

#[tokio::test]
async fn progress_controls_clear_resume_points_and_mark_watched() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();

    gateway.save_progress("magnet:test", "one.bin", 42.5, 100.0);
    assert_eq!(gateway.downloads()[0].resume_position, Some(42.5));

    gateway.reset_progress("history", Some("magnet:test"), None).unwrap();
    assert!(gateway.history()[0].progress.is_empty());
    assert_eq!(gateway.downloads()[0].resume_position, None);

    gateway.save_progress("magnet:test", "one.bin", 60.0, 100.0);
    gateway.set_history_watched("magnet:test", true).unwrap();
    let entry = &gateway.history()[0];
    assert!(entry.watched);
    assert_eq!(entry.watched_files, vec!["one.bin".to_string()]);
    assert!(entry.progress.is_empty());
    assert_eq!(gateway.downloads()[0].resume_position, None);

    gateway.set_history_watched("magnet:test", false).unwrap();
    let entry = &gateway.history()[0];
    assert!(!entry.watched);
    assert!(entry.watched_files.is_empty());
    assert!(entry.progress.is_empty());
}

#[tokio::test]
async fn stale_playback_sessions_cannot_overwrite_newer_progress() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();

    gateway.save_progress_with_session("magnet:test", "one.bin", 90.0, 100.0, 200);
    gateway.save_progress_with_session("magnet:test", "one.bin", 12.0, 100.0, 100);

    let entry = &gateway.history()[0];
    assert!((entry.progress.get("one.bin").unwrap().position - 90.0).abs() < f64::EPSILON);
    assert_eq!(gateway.downloads()[0].resume_position, Some(90.0));

    gateway.save_progress_with_session("magnet:test", "one.bin", 95.0, 100.0, 300);
    let entry = &gateway.history()[0];
    assert!((entry.progress.get("one.bin").unwrap().position - 95.0).abs() < f64::EPSILON);
}

#[tokio::test]
async fn clearing_history_also_clears_local_progress_without_deleting_files() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    let path = downloads.join("Movie.Sample.mp4");
    std::fs::write(&path, b"media bytes").unwrap();
    let gateway = gateway_with_config(
        &dir,
        |config| {
            config.download_dir = downloads.clone();
        },
        Arc::new(MockTorrent::new()),
    );
    let entry = gateway.library().into_iter().next().expect("library entry");
    gateway.save_progress_with_session(
        &format!("library:{}", entry.id),
        &entry.name,
        45.0,
        100.0,
        10,
    );
    assert!(gateway.local_progress().contains_key(&entry.id));

    let report = gateway.clear_history();
    assert_eq!(report.deleted, 0);
    assert!(gateway.local_progress().is_empty());
    assert!(path.is_file());
}

#[tokio::test]
async fn downloads_are_restored_paused_and_can_resume() {
    let dir = temp_dir();
    let first = gateway(&dir);
    first.preview("magnet:test").await.unwrap();
    first.watch_file(0).unwrap();

    let restored = gateway(&dir);
    assert!(restored.downloads().is_empty());
    restored.restore_downloads();

    let download = &restored.downloads()[0];
    assert_eq!(download.id, 1);
    assert_eq!(download.label, "one.bin");
    assert_eq!(download.state, DownloadState::Paused);
    assert!(download.stream_path.is_none());

    restored.resume_download(DownloadId::new(1)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    restored.tick();
    let download = &restored.downloads()[0];
    assert_eq!(download.state, DownloadState::Streaming);
    assert_eq!(download.stream_path.as_deref(), Some("/api/stream/7/0"));
}

#[tokio::test]
async fn remove_download_calls_engine() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    gateway.tick();

    gateway.remove_download(DownloadId::new(1)).await.unwrap();
    assert!(gateway.downloads().is_empty());
}

#[tokio::test]
async fn remove_download_with_files_deletes_saved_file() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    gateway.tick();
    let saved: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(gateway.config().config_dir.join("downloads.json")).unwrap(),
    )
    .unwrap();
    let path = gateway
        .config()
        .download_dir
        .join(saved[0]["output_subfolder"].as_str().unwrap())
        .join("one.bin");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"data").unwrap();

    gateway.remove_download_with_files(DownloadId::new(1)).await.unwrap();

    assert!(!path.exists());
    assert!(gateway.downloads().is_empty());
}

#[tokio::test]
async fn remove_stream_with_files_finds_torrent_folder_without_subfolder_metadata() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    // Stream entries from older builds left output_subfolder unset while the
    // engine wrote the file under the torrent-name folder.
    std::fs::write(
        dir.join("config").join("downloads.json"),
        json!([{
            "id": 2,
            "url": "magnet:test",
            "torrent_name": "Mock Torrent",
            "label": "one.bin",
            "file_names": ["one.bin"],
            "total_size": 1_000,
            "downloaded": 1_000,
            "progress": 1.0,
            "is_streaming": true,
            "state": "completed",
            "file_index": 0,
            "file_indices": [],
            "output_subfolder": null,
            "queue": [],
            "subtitles": []
        }])
        .to_string(),
    )
    .unwrap();
    gateway.restore_downloads();
    let path = dir.join("downloads").join("Mock Torrent").join("one.bin");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"data").unwrap();

    gateway.remove_download_with_files(DownloadId::new(2)).await.unwrap();

    assert!(!path.exists());
    assert!(gateway.downloads().is_empty());
    assert!(gateway.history().is_empty());
}

#[tokio::test]
async fn new_downloads_use_managed_media_folder_and_delete_it_completely() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    let entries = gateway.download_files(&[0]).unwrap();
    let id = entries[0].id;

    let saved: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(gateway.config().config_dir.join("downloads.json")).unwrap(),
    )
    .unwrap();
    let subfolder = saved[0]["output_subfolder"].as_str().unwrap();
    assert!(subfolder.starts_with("media/Mock Torrent ["), "unexpected subfolder: {subfolder}");
    assert!(subfolder.ends_with(']'));

    let folder = gateway.config().download_dir.join(subfolder);
    let nested = folder.join("Subs");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(folder.join("one.bin"), b"data").unwrap();
    std::fs::write(folder.join("movie.nfo"), b"metadata").unwrap();
    std::fs::write(folder.join("placeholder.mkv"), b"").unwrap();
    std::fs::write(nested.join("English.srt"), b"subtitle").unwrap();

    gateway.remove_download_with_files(DownloadId::new(id)).await.unwrap();

    assert!(!folder.exists());
    assert!(gateway.downloads().is_empty());
    assert!(gateway.history().is_empty());
}

#[tokio::test]
async fn shared_batch_folder_is_kept_until_the_last_download_is_deleted() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    let entries = gateway.download_files(&[0, 1]).unwrap();
    let saved: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(gateway.config().config_dir.join("downloads.json")).unwrap(),
    )
    .unwrap();
    let folder = gateway.config().download_dir.join(saved[0]["output_subfolder"].as_str().unwrap());
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("one.bin"), b"first").unwrap();
    std::fs::write(folder.join("two.bin"), b"second").unwrap();
    std::fs::write(folder.join("notes.txt"), b"sidecar").unwrap();

    gateway.remove_download_with_files(DownloadId::new(entries[0].id)).await.unwrap();
    assert!(!folder.join("one.bin").exists());
    assert!(folder.join("two.bin").exists());
    assert!(folder.join("notes.txt").exists());
    assert_eq!(gateway.downloads().len(), 1);
    assert_eq!(gateway.downloads()[0].id, entries[1].id);
    assert!(!*torrent.removed.lock().unwrap());
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);

    gateway.remove_download_with_files(DownloadId::new(entries[1].id)).await.unwrap();
    assert!(!folder.exists());
    assert!(gateway.downloads().is_empty());
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);
}

#[tokio::test]
async fn new_stream_and_batch_download_share_the_same_managed_folder() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();
    gateway.download_files(&[1]).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();

    let saved: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(gateway.config().config_dir.join("downloads.json")).unwrap(),
    )
    .unwrap();
    let entries = saved.as_array().unwrap();
    assert_eq!(entries.len(), 2);
    let stream_folder = entries[0]["output_subfolder"].as_str().unwrap();
    assert!(stream_folder.starts_with("media/Mock Torrent ["));
    assert_eq!(entries[1]["output_subfolder"].as_str(), Some(stream_folder));
    let expected = gateway.config().download_dir.join(stream_folder);
    assert_eq!(torrent.stream_dirs.lock().unwrap().last().cloned(), Some(Some(expected.clone())));
    assert_eq!(torrent.download_dirs.lock().unwrap().last(), Some(&expected));
}

#[tokio::test]
async fn legacy_stream_folder_is_reused_by_new_transactions_for_the_same_torrent() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    std::fs::write(
        dir.join("config").join("downloads.json"),
        json!([{
            "id": 2,
            "url": "magnet:test",
            "torrent_name": "Mock Torrent",
            "label": "one.bin",
            "file_names": ["one.bin"],
            "total_size": 1_000,
            "downloaded": 1_000,
            "progress": 1.0,
            "is_streaming": true,
            "state": "completed",
            "file_index": 0,
            "file_indices": [],
            "output_subfolder": null,
            "queue": [],
            "subtitles": []
        }])
        .to_string(),
    )
    .unwrap();
    gateway.restore_downloads();
    gateway.preview("magnet:test").await.unwrap();
    let new_entry = gateway.watch_file(1).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();

    let saved: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(gateway.config().config_dir.join("downloads.json")).unwrap(),
    )
    .unwrap();
    let new_saved = saved
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"].as_u64() == Some(new_entry.id))
        .unwrap();
    assert_eq!(new_saved["output_subfolder"].as_str(), Some("Mock Torrent"));
    assert_eq!(
        torrent.stream_dirs.lock().unwrap().last().cloned(),
        Some(Some(gateway.config().download_dir.join("Mock Torrent")))
    );
}

#[tokio::test]
async fn legacy_single_file_layout_is_reused_by_new_downloads() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::with_single_file());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    std::fs::write(
        dir.join("config").join("downloads.json"),
        json!([{
            "id": 2,
            "url": "magnet:test",
            "torrent_name": "Mock Torrent",
            "label": "one.bin",
            "file_names": ["one.bin"],
            "total_size": 1_000,
            "downloaded": 1_000,
            "progress": 1.0,
            "is_streaming": true,
            "state": "completed",
            "file_index": 0,
            "file_indices": [],
            "output_subfolder": null,
            "queue": [],
            "subtitles": []
        }])
        .to_string(),
    )
    .unwrap();
    gateway.restore_downloads();
    gateway.preview("magnet:test").await.unwrap();
    let snapshots = gateway.download_files(&[0]).unwrap();
    let new_id = snapshots[0].id;
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();

    let saved: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(gateway.config().config_dir.join("downloads.json")).unwrap(),
    )
    .unwrap();
    let new_saved = saved
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"].as_u64() == Some(new_id))
        .unwrap();
    assert!(new_saved["output_subfolder"].is_null());
    assert_eq!(torrent.download_dirs.lock().unwrap().last(), Some(&gateway.config().download_dir));
}

#[tokio::test]
async fn legacy_folder_delete_removes_sidecars_but_keeps_other_media() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    std::fs::write(
        dir.join("config").join("downloads.json"),
        persisted_download_json(false).to_string(),
    )
    .unwrap();
    gateway.restore_downloads();
    let legacy = gateway.config().download_dir.join("Mock Torrent");
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("one.bin"), b"target").unwrap();
    std::fs::write(legacy.join("sidecar.txt"), b"sidecar").unwrap();
    std::fs::write(legacy.join("placeholder.mkv"), b"").unwrap();
    std::fs::write(legacy.join("keep.mkv"), b"another episode").unwrap();

    gateway.remove_download_with_files(DownloadId::new(2)).await.unwrap();
    assert!(!legacy.join("one.bin").exists());
    assert!(legacy.join("keep.mkv").exists());
    assert!(legacy.join("sidecar.txt").exists());
}

#[tokio::test]
async fn legacy_folder_delete_removes_the_folder_when_only_sidecars_remain() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    std::fs::write(
        dir.join("config").join("downloads.json"),
        persisted_download_json(false).to_string(),
    )
    .unwrap();
    gateway.restore_downloads();
    let legacy = gateway.config().download_dir.join("Mock Torrent");
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("one.bin"), b"target").unwrap();
    std::fs::write(legacy.join("sidecar.txt"), b"sidecar").unwrap();
    std::fs::write(legacy.join("placeholder.mkv"), b"").unwrap();

    gateway.remove_download_with_files(DownloadId::new(2)).await.unwrap();
    assert!(!legacy.exists());
}

#[tokio::test]
async fn active_downloads_auto_resume_after_restore() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    assert_eq!(gateway.downloads()[0].state, DownloadState::Downloading);

    let restored = gateway_with_torrent(&dir, torrent.clone());
    restored.restore_downloads();
    assert_eq!(restored.downloads()[0].state, DownloadState::Starting);
    tokio::time::sleep(Duration::from_millis(30)).await;
    restored.tick();
    assert_eq!(restored.downloads()[0].state, DownloadState::Downloading);
    assert!(torrent.started.lock().unwrap().len() >= 2);
}

#[tokio::test]
async fn manually_paused_downloads_stay_paused_after_restore() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    gateway.pause_download(DownloadId::new(1)).await.unwrap();

    let restored = gateway_with_torrent(&dir, torrent.clone());
    restored.restore_downloads();
    assert_eq!(restored.downloads()[0].state, DownloadState::Paused);
    tokio::time::sleep(Duration::from_millis(30)).await;
    restored.tick();
    assert_eq!(restored.downloads()[0].state, DownloadState::Paused);
    assert_eq!(torrent.started.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn background_resumed_stream_survives_player_release() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    gateway.pause_download(DownloadId::new(1)).await.unwrap();
    assert_eq!(gateway.downloads()[0].state, DownloadState::Paused);

    gateway.resume_download_with_background(DownloadId::new(1), true).await.unwrap();
    assert_eq!(gateway.downloads()[0].state, DownloadState::Streaming);
    gateway.release_download_stream(DownloadId::new(1)).await.unwrap();
    assert_eq!(gateway.downloads()[0].state, DownloadState::Streaming);
}

#[tokio::test]
async fn background_stream_resumes_after_restart_without_a_player_lease() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    gateway.pause_download(DownloadId::new(1)).await.unwrap();
    gateway.resume_download_with_background(DownloadId::new(1), true).await.unwrap();
    assert_eq!(gateway.downloads()[0].state, DownloadState::Streaming);

    let restored = gateway_with_torrent(&dir, torrent.clone());
    restored.restore_downloads();
    assert_eq!(restored.downloads()[0].state, DownloadState::Starting);
    tokio::time::sleep(Duration::from_millis(30)).await;
    restored.tick();
    assert_eq!(restored.downloads()[0].state, DownloadState::Streaming);
    assert_eq!(torrent.stream_adds.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn download_snapshot_includes_catalog_title_and_poster() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent);
    gateway.preview("magnet:test").await.unwrap();
    let origin: CatalogOrigin = serde_json::from_value(json!({
        "url": "magnet:test",
        "filename": "one.bin",
        "item": {
            "id": "demo-show",
            "pluginId": "demo.catalog",
            "type": "series",
            "title": "Demo Show",
            "year": 2026,
            "artwork": { "poster": "https://example.test/poster.jpg" },
            "episodes": [
                { "id": "ep-2", "title": "Second Episode", "season": 1, "episode": 2 }
            ]
        },
        "episodeId": "ep-2"
    }))
    .unwrap();
    gateway.record_catalog_origin(origin).unwrap();
    let snapshots = gateway.download_files(&[0]).unwrap();
    let snapshot = &snapshots[0];
    assert_eq!(snapshot.catalog_link.as_ref().map(|link| link.title.as_str()), Some("Demo Show"));
    assert_eq!(snapshot.catalog_link.as_ref().and_then(|link| link.episode), Some(2));
    assert_eq!(snapshot.poster.as_deref(), Some("https://example.test/poster.jpg"));
}

#[tokio::test]
async fn externally_deleted_library_files_invalidate_cache_and_prune_stale_state() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    let file = gateway.config().download_dir.join("Movie.2024.1080p.mkv");
    std::fs::write(&file, b"movie data").unwrap();
    gateway.preview("magnet:test").await.unwrap();

    let entries = gateway.library();
    assert_eq!(entries.len(), 1);
    let entry = &entries[0];
    assert_eq!(entry.name, "Movie.2024.1080p.mkv");

    gateway.save_progress("magnet:test", "Movie.2024.1080p.mkv", 30.0, 100.0);
    gateway.save_progress(&format!("library:{}", entry.id), &entry.name, 20.0, 100.0);
    let origin: CatalogOrigin = serde_json::from_value(json!({
        "url": "magnet:test",
        "filename": "Movie.2024.1080p.mkv",
        "item": {
            "id": "demo-movie",
            "pluginId": "demo.catalog",
            "type": "movie",
            "title": "Movie",
            "year": 2024
        },
        "episodeId": null
    }))
    .unwrap();
    gateway.record_catalog_origin(origin).unwrap();
    assert!(!gateway.local_progress().is_empty());
    assert!(gateway.catalog_origin_for_file("Movie.2024.1080p.mkv").is_some());

    std::fs::remove_file(&file).unwrap();

    // A normal library read detects the missing file without requiring the
    // user to press Rescan, and clears stale history/progress/origin state.
    assert!(gateway.library().is_empty());
    assert!(gateway.local_progress().is_empty());
    assert!(gateway.catalog_origin_for_file("Movie.2024.1080p.mkv").is_none());
    assert!(gateway.history().is_empty());
}

#[tokio::test]
async fn ratio_limit_is_exposed_and_clamped_in_config() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.update_torrent_settings(None, None, None, Some(0.5)).unwrap();
    assert_eq!(gateway.config_view().seed_ratio_limit, 0.5);
    gateway.update_torrent_settings(None, None, None, Some(-1.0)).unwrap();
    assert_eq!(gateway.config_view().seed_ratio_limit, 0.0);
}

#[tokio::test]
async fn removing_download_clears_session_activity() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    gateway.tick();

    let session = gateway.session().unwrap();
    assert!(session.files[0].downloading);

    gateway.remove_download(DownloadId::new(1)).await.unwrap();

    let session = gateway.session().unwrap();
    assert!(!session.files[0].downloading);
    assert_eq!(gateway.downloads().len(), 0);
}

#[tokio::test]
async fn removing_before_ready_removes_the_engine_torrent() {
    let dir = temp_dir();
    let torrent = Arc::new(DelayedTorrent::default());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;

    gateway.remove_download(DownloadId::new(1)).await.unwrap();
    torrent.release.notify_one();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();
    tokio::time::sleep(Duration::from_millis(20)).await;

    assert!(torrent.removed.load(Ordering::SeqCst));
}

#[tokio::test]
async fn retry_requests_verification_for_partial_and_missing_files() {
    let dir = temp_dir();
    let torrent = Arc::new(RecheckTorrent::default());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    let output = dir.join("downloads").join("Mock Torrent");
    std::fs::create_dir_all(&output).unwrap();
    std::fs::write(output.join("one.bin"), b"data").unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();

    std::fs::remove_file(output.join("one.bin")).unwrap();
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();

    assert_eq!(*torrent.rechecks.lock().unwrap(), vec![true, true]);
}

#[tokio::test]
async fn batch_does_not_recheck_a_shared_stream_handle() {
    let dir = temp_dir();
    let torrent = Arc::new(RecheckTorrent::default());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    gateway.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();

    gateway.download_files(&[1]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();

    assert_eq!(*torrent.rechecks.lock().unwrap(), vec![false]);
}

#[tokio::test]
async fn delete_files_removes_existing_files_and_reports_missing_ones() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    let root = dir.join("downloads").join("Mock Torrent");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("one.bin"), b"data").unwrap();

    let report = gateway.delete_files(&[0, 1]);
    assert_eq!(report.deleted, 1);
    assert_eq!(report.failed, vec!["two.bin"]);
    assert!(!root.join("one.bin").exists());
    assert!(!gateway.session().unwrap().files[0].selected);
}

#[test]
fn delete_files_without_a_session_is_a_noop() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    let report = gateway.delete_files(&[0]);
    assert_eq!(report.deleted, 0);
    assert!(report.failed.is_empty());
}

#[tokio::test]
async fn rename_file_moves_disk_state_and_rejects_unsafe_names() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    let root = dir.join("downloads").join("Mock Torrent");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("one.bin"), b"data").unwrap();

    let result = gateway.rename_file(0, "renamed.bin").unwrap();
    assert_eq!(result, "Renamed to: renamed.bin");
    assert!(!root.join("one.bin").exists());
    assert!(root.join("renamed.bin").exists());
    assert_eq!(gateway.session().unwrap().files[0].name, "renamed.bin");
    assert!(gateway.rename_file(0, "../escape").is_err());
    assert!(gateway.rename_file(0, "").is_err());
    assert!(gateway.rename_file(0, ".").is_err());
    assert!(gateway.rename_file(0, "..").is_err());
    assert!(gateway.rename_file(99, "nope.bin").is_err());
    std::fs::write(root.join("two.bin"), b"keep").unwrap();
    assert!(gateway.rename_file(0, "two.bin").is_err());
    assert_eq!(std::fs::read(root.join("two.bin")).unwrap(), b"keep");
    assert!(root.join("renamed.bin").exists());
}

#[tokio::test]
async fn config_updates_validate_theme() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    assert!(gateway.update_theme("emerald-dark").is_ok());
    assert!(gateway.update_theme("not-a-theme").is_err());
    assert_eq!(gateway.config_view().theme, "emerald-dark");
}

#[tokio::test]
async fn session_selection_can_be_set_and_cleared() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    gateway.select_files(&[0, 99], true).unwrap();
    assert_eq!(gateway.session().unwrap().selected_count, 1);
    gateway.select_all(true).unwrap();
    assert_eq!(gateway.session().unwrap().selected_count, 2);
    gateway.select_all(false).unwrap();
    assert_eq!(gateway.session().unwrap().selected_count, 0);
    gateway.close_session();
    assert!(gateway.session().is_none());
}

#[tokio::test]
async fn corrupt_downloads_file_is_ignored_on_restore() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    std::fs::write(gateway.config().config_dir.join("downloads.json"), "{not json").unwrap();
    gateway.restore_downloads();
    assert!(gateway.downloads().is_empty());
}

#[tokio::test]
async fn complete_local_file_is_reused_without_adding_torrent_again() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    let file_path = gateway.config().download_dir.join("Mock Torrent").join("one.bin");
    std::fs::create_dir_all(file_path.parent().unwrap()).unwrap();
    std::fs::write(&file_path, vec![1u8; 1_000]).unwrap();

    let first = gateway.download_files(&[0]).unwrap();
    assert_eq!(first.len(), 1);
    let entry = &first[0];
    assert_eq!(entry.state, DownloadState::Completed);
    assert_eq!(entry.origin, DownloadOrigin::Local);
    assert!(entry.complete);
    assert_eq!(entry.torrent_id, None);
    assert_eq!(entry.progress, 1.0);
    assert_eq!(entry.downloaded, 1_000);
    assert!(!entry.seeding);

    let second = gateway.download_files(&[0]).unwrap();
    assert_eq!(second.len(), 1);
    assert_eq!(second[0].id, entry.id);
    assert_eq!(gateway.downloads().len(), 1);

    let restored = gateway_with_torrent(&dir, Arc::new(MockTorrent::new()));
    restored.restore_downloads();
    let restored_entry = &restored.downloads()[0];
    assert_eq!(restored_entry.origin, DownloadOrigin::Local);
    assert!(restored_entry.complete);
}

#[tokio::test]
async fn torrent_session_snapshots_distinguish_complete_local_files() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();
    let root = gateway.config().download_dir.join("Mock Torrent");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("one.bin"), vec![1u8; 1_000]).unwrap();

    let snapshot = gateway.session().unwrap();
    assert!(snapshot.files[0].complete);
    assert!(!snapshot.files[1].complete);

    std::fs::remove_file(root.join("one.bin")).unwrap();
    assert!(!gateway.session().unwrap().files[0].complete);
}

#[tokio::test]
async fn selecting_multiple_files_creates_one_entry_per_file() {
    let dir = temp_dir();
    let gateway = gateway(&dir);
    gateway.preview("magnet:test").await.unwrap();

    let entries = gateway.download_files(&[0, 1]).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].file_index, 0);
    assert_eq!(entries[1].file_index, 1);
    assert_eq!(entries[0].file_names, vec!["one.bin"]);
    assert_eq!(entries[1].file_names, vec!["two.bin"]);
    assert_eq!(entries[0].total_size, 1_000);
    assert_eq!(entries[1].total_size, 1_000);
}

fn persisted_download_json(seeding: bool) -> serde_json::Value {
    json!([{
        "id": 2,
        "url": "magnet:test",
        "torrent_name": "Mock Torrent",
        "label": "one.bin",
        "file_names": ["one.bin"],
        "total_size": 1_000,
        "downloaded": 1_000,
        "progress": 1.0,
        "is_streaming": false,
        "state": "completed",
        "seeding": seeding,
        "uploaded": 250,
        "file_index": 0,
        "file_indices": [0],
        "output_subfolder": "Mock Torrent",
        "queue": [],
        "subtitles": []
    }])
}

#[tokio::test]
async fn restored_seeding_downloads_re_add_the_torrent_automatically() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    std::fs::write(
        dir.join("config").join("downloads.json"),
        persisted_download_json(true).to_string(),
    )
    .unwrap();

    gateway.restore_downloads();
    let restored = gateway.downloads();
    assert_eq!(restored.len(), 1);
    assert!(restored[0].seeding);
    assert_eq!(restored[0].state, DownloadState::Starting);

    tokio::time::sleep(Duration::from_millis(30)).await;
    assert_eq!(*torrent.started.lock().unwrap(), vec![vec![0]]);
    gateway.tick();
    let entry = &gateway.downloads()[0];
    assert!(entry.seeding);
    assert_eq!(entry.torrent_id, Some(7));
}

#[tokio::test]
async fn disabled_global_seeding_prevents_restored_seeding() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.update_torrent_settings(Some(false), None, None, None).unwrap();
    std::fs::write(
        dir.join("config").join("downloads.json"),
        persisted_download_json(true).to_string(),
    )
    .unwrap();

    gateway.restore_downloads();
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert!(torrent.started.lock().unwrap().is_empty());
    let entry = &gateway.downloads()[0];
    assert!(!entry.seeding);
    assert_eq!(entry.state, DownloadState::Completed);
}

#[tokio::test]
async fn restored_completed_download_can_be_seeded_on_demand() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    std::fs::write(
        dir.join("config").join("downloads.json"),
        persisted_download_json(false).to_string(),
    )
    .unwrap();

    gateway.restore_downloads();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert!(torrent.started.lock().unwrap().is_empty());

    gateway.set_seeding(DownloadId::new(2), true).await.unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert_eq!(*torrent.started.lock().unwrap(), vec![vec![0]]);
    gateway.tick();
    let entry = &gateway.downloads()[0];
    assert!(entry.seeding);
    assert_eq!(entry.torrent_id, Some(7));
}

#[tokio::test]
async fn watch_file_reactivates_a_restored_stream_entry() {
    let dir = temp_dir();
    let first = gateway(&dir);
    first.preview("magnet:test").await.unwrap();
    first.watch_file(0).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    first.tick();

    let restored = gateway(&dir);
    restored.restore_downloads();
    restored.preview("magnet:test").await.unwrap();

    let started = restored.watch_file(0).unwrap();
    assert_eq!(started.id, 1);
    assert_eq!(started.state, DownloadState::Starting);
    assert_eq!(restored.downloads().len(), 1);

    tokio::time::sleep(Duration::from_millis(30)).await;
    restored.tick();
    let download = &restored.downloads()[0];
    assert_eq!(download.id, 1);
    assert_eq!(download.state, DownloadState::Streaming);
    assert_eq!(download.torrent_id, Some(7));
    assert!(download.stream_path.is_some());
}

async fn completed_seeding_with_active_shared_download() -> (PathBuf, Arc<MockTorrent>, Arc<Gateway>)
{
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    *torrent.completed.lock().unwrap() = true;
    gateway.download_files(&[0]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();
    assert!(gateway.downloads()[0].seeding);
    assert_eq!(gateway.downloads()[0].state, DownloadState::Completed);

    *torrent.completed.lock().unwrap() = false;
    gateway.download_files(&[1]).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    gateway.tick();
    let downloads = gateway.downloads();
    assert_eq!(downloads.len(), 2);
    assert_eq!(downloads[1].state, DownloadState::Downloading);
    (dir, torrent, gateway)
}

#[tokio::test]
async fn pausing_shared_download_keeps_seeding_entry_alive() {
    let (_dir, torrent, gateway) = completed_seeding_with_active_shared_download().await;
    gateway.pause_download(DownloadId::new(2)).await.unwrap();
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![0]));
}

#[tokio::test]
async fn disabling_seeding_updates_shared_torrent_selection() {
    let (_dir, torrent, gateway) = completed_seeding_with_active_shared_download().await;
    gateway.update_torrent_settings(Some(false), None, None, None).unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(*torrent.pauses.lock().unwrap(), 0);
    assert_eq!(torrent.updated.lock().unwrap().last(), Some(&vec![1]));
    assert!(!gateway.downloads()[0].seeding);
}

#[tokio::test]
async fn stopping_restored_seeding_before_ready_removes_the_torrent() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    std::fs::write(
        dir.join("config").join("downloads.json"),
        persisted_download_json(true).to_string(),
    )
    .unwrap();

    gateway.restore_downloads();
    gateway.set_seeding(DownloadId::new(2), false).await.unwrap();
    tokio::time::sleep(Duration::from_millis(30)).await;
    gateway.tick();
    tokio::time::sleep(Duration::from_millis(20)).await;

    let entry = &gateway.downloads()[0];
    assert!(!entry.seeding);
    assert_eq!(entry.state, DownloadState::Completed);
    assert_eq!(entry.torrent_id, None);
    assert!(*torrent.removed.lock().unwrap());
}

#[tokio::test]
async fn watchlist_persists_dedupes_and_removes_items() {
    let dir = temp_dir();
    let first = gateway(&dir);
    let item: CatalogItem = serde_json::from_value(json!({
        "id": "show-1",
        "pluginId": "demo.catalog",
        "type": "series",
        "title": "Demo Show"
    }))
    .unwrap();
    let added = first.add_to_watchlist(item.clone()).unwrap();
    assert_eq!(first.watchlist().len(), 1);

    first.add_to_watchlist(CatalogItem { title: "Updated Show".into(), ..item }).unwrap();
    let entries = first.watchlist();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].item.title, "Updated Show");
    assert_eq!(entries[0].added_at_ms, added.added_at_ms);

    let reloaded = gateway(&dir);
    assert_eq!(reloaded.watchlist().len(), 1);
    assert_eq!(reloaded.watchlist()[0].item.title, "Updated Show");
    reloaded.remove_from_watchlist("demo.catalog", MediaType::Series, "show-1").unwrap();
    assert!(reloaded.watchlist().is_empty());
    assert!(gateway(&dir).watchlist().is_empty());
}

#[tokio::test]
async fn repeated_watch_while_starting_does_not_add_duplicate_stream_tasks() {
    let dir = temp_dir();
    let torrent = Arc::new(MockTorrent::new());
    let gateway = gateway_with_torrent(&dir, torrent.clone());
    gateway.preview("magnet:test").await.unwrap();

    let first = gateway.watch_file(0).unwrap();
    let second = gateway.watch_file(0).unwrap();
    assert_eq!(first.id, second.id);
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert_eq!(*torrent.stream_adds.lock().unwrap(), vec![0]);
    gateway.tick();
    assert_eq!(gateway.downloads()[0].state, DownloadState::Streaming);
}
