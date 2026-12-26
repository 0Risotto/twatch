//! Local media discovery for the completed-downloads root.

use super::files::{
    contains_nonempty_media, download_output_candidates, remove_output_file, remove_owned_directory,
};
use super::*;
use crate::domain::common::hash::Fnv1a64;
use crate::domain::common::routes;
use std::io::{Read, Seek, SeekFrom};
use std::time::UNIX_EPOCH;

const MAX_DEPTH: usize = 8;
const MAX_ENTRIES: usize = 10_000;

#[derive(Debug, Clone)]
pub(super) struct LibraryFile {
    pub(super) entry: LibraryEntry,
    pub(super) path: PathBuf,
}

impl Gateway {
    /// Cached local media.  The first call scans both roots; later calls
    /// reuse the result until [`Self::rescan_library`] is called.
    #[must_use]
    pub fn library(&self) -> Vec<LibraryEntry> {
        self.library_entries(false)
    }

    /// Re-scan the cache and downloads roots.
    #[must_use]
    pub fn rescan_library(&self) -> Vec<LibraryEntry> {
        self.library_entries(true)
    }

    /// Resolve an opaque library id to a file path.  The id can only come
    /// from the scan, so callers cannot request arbitrary filesystem paths.
    #[must_use]
    pub fn library_file_path(&self, id: &str) -> Option<PathBuf> {
        self.find_library_file(id).map(|file| file.path)
    }

    /// Resolve a download id to its primary file path when the file exists on
    /// disk, including sparse files for incomplete or paused streams.  This
    /// lets local probes/extractions avoid a blocking HTTP stream read.
    #[must_use]
    pub fn download_file_path(&self, id: u64) -> Option<PathBuf> {
        let config = self.config();
        let (torrent_name, file_names, output_subfolder) = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            let entry = downloads.iter().find(|entry| entry.id.raw() == id)?;
            (entry.torrent_name.clone(), entry.file_names.clone(), entry.output_subfolder.clone())
        };
        download_output_candidates(
            &config.download_dir,
            &config.session_path,
            &torrent_name,
            &file_names,
            output_subfolder.as_deref(),
        )
        .into_iter()
        .find(|path| path.is_file())
    }

    /// Delete one indexed library file from its cache or downloads root.
    pub fn delete_library_file(&self, id: &str) -> GatewayResult<DeleteReport> {
        let file = self.find_library_file(id).ok_or(GatewayError::FileNotFound)?;
        let config = self.config();
        let root = &config.download_dir;
        if !file.path.starts_with(root) {
            return Err(GatewayError::InvalidFileName);
        }
        if !file.path.is_file() {
            self.forget_library_file(id);
            return Err(GatewayError::FileNotFound);
        }

        let media_root = paths::media_dir(root);
        let managed_folder = file
            .path
            .parent()
            .filter(|parent| parent.starts_with(&media_root) && *parent != media_root)
            .map(Path::to_path_buf);
        if !remove_output_file(&file.path, root) {
            if !file.path.exists() {
                self.forget_library_file(id);
                return Err(GatewayError::FileNotFound);
            }
            return Err(GatewayError::InvalidFileName);
        }
        if let Some(folder) = managed_folder
            && !contains_nonempty_media(&folder)
        {
            remove_owned_directory(&folder, root);
        }
        self.forget_library_file(id);
        self.clear_local_progress(id);
        self.forget_history_file(&file.entry.name);

        let stale_stream = routes::library_stream_path(id);
        let cleared = {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let mut cleared = false;
            for entry in downloads.iter_mut() {
                if entry.stream_path.as_deref() == Some(stale_stream.as_str()) {
                    entry.stream_path = None;
                    cleared = true;
                }
            }
            cleared
        };
        if cleared {
            self.persist_downloads();
            self.emit(GatewayEvent::DownloadsChanged);
        }

        Ok(DeleteReport { deleted: 1, failed: Vec::new() })
    }

    /// Delete several indexed library files in one request, collecting failures.
    #[must_use]
    pub fn delete_library_files(&self, ids: &[String]) -> DeleteReport {
        let mut report = DeleteReport { deleted: 0, failed: Vec::new() };
        for id in ids {
            match self.delete_library_file(id) {
                Ok(result) => {
                    report.deleted += result.deleted;
                    report.failed.extend(result.failed);
                }
                Err(_) => report.failed.push(id.clone()),
            }
        }
        report
    }

    /// Compute the stable local-file fingerprint for an indexed library entry.
    #[must_use]
    pub fn library_fingerprint(&self, id: &str) -> Option<String> {
        let file = self.find_library_file(id)?;
        fingerprint_file(&file.path)
    }

    /// Find a local library file matching a shared fingerprint and size.
    #[must_use]
    pub fn find_local_match(&self, fingerprint: &str, size: u64) -> Option<LibraryEntry> {
        let files = self.library();
        for entry in files {
            if entry.size != size {
                continue;
            }
            let Some(path) = self.library_file_path(&entry.id) else {
                continue;
            };
            if fingerprint_file(&path).is_some_and(|candidate| candidate == fingerprint) {
                return Some(entry);
            }
        }
        None
    }

    /// Match a torrent file to an already-present local library file by path
    /// and exact size. This lets both devices reuse an existing copy before
    /// touching the BitTorrent network.
    #[must_use]
    pub fn find_library_match_by_name_size(&self, name: &str, size: u64) -> Option<LibraryEntry> {
        let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
        let entries = self.library();
        let exact = entries.iter().find(|entry| {
            entry.size == size
                && (entry.relative_path == name
                    || entry.relative_path.ends_with(&format!("/{name}")))
        });
        exact
            .or_else(|| entries.iter().find(|entry| entry.size == size && entry.name == base))
            .cloned()
    }

    fn forget_library_file(&self, id: &str) {
        let mut guard = self.library.write().unwrap_or_else(|e| e.into_inner());
        if let Some(files) = guard.as_mut() {
            files.retain(|file| file.entry.id != id);
        }
    }

    fn library_entries(&self, force: bool) -> Vec<LibraryEntry> {
        let entries = if force {
            let files = scan_library(&self.config());
            self.reconcile_library_state(&files);
            let entries = files.iter().map(|file| file.entry.clone()).collect();
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = Some(files);
            entries
        } else {
            self.ensure_library();
            self.library
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .map(|files| files.iter().map(|file| file.entry.clone()).collect())
                .unwrap_or_default()
        };
        self.decorate_entries(entries)
            .into_iter()
            .filter(|entry| !self.is_incomplete_download(entry))
            .collect()
    }

    /// Exclude files owned by a paused/active incomplete transfer. Looking at
    /// the expected size alone is unsafe because torrent engines may preallocate
    /// sparse files at their full length before the bytes are actually present.
    fn is_incomplete_download(&self, entry: &LibraryEntry) -> bool {
        let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
        downloads.iter().any(|download| {
            let incomplete = download.state != DownloadState::Completed && download.progress < 1.0;
            if !incomplete {
                return false;
            }
            let size_matches = download.total_size == 0 || download.total_size == entry.size;
            if !size_matches {
                return false;
            }
            download.file_names.iter().any(|name| {
                name == &entry.name
                    || entry.relative_path == *name
                    || entry.relative_path.ends_with(&format!("/{name}"))
            })
        })
    }

    fn decorate_entries(&self, mut entries: Vec<LibraryEntry>) -> Vec<LibraryEntry> {
        let progress = self.local_progress.read().unwrap_or_else(|e| e.into_inner()).clone();
        for entry in &mut entries {
            entry.resume_position = progress.get(&entry.id).map(|value| value.position);
            if let Some(origin) = self.catalog_origin_for_file(&entry.name) {
                let episode = origin.episode_id.as_deref().and_then(|episode_id| {
                    origin.item.episodes.iter().find(|episode| episode.id == episode_id).cloned()
                });
                entry.catalog_link = Some(LibraryCatalogLink {
                    plugin_id: origin.item.plugin_id,
                    item_id: origin.item.id,
                    media_type: origin.item.media_type,
                    title: origin.item.title,
                    year: origin.item.year,
                    episode_id: origin.episode_id,
                    season: episode.as_ref().and_then(|episode| episode.season),
                    episode: episode.as_ref().and_then(|episode| episode.episode),
                    episode_title: episode.as_ref().map(|episode| episode.title.clone()),
                    episode_description: episode
                        .as_ref()
                        .and_then(|episode| episode.description.clone()),
                    episode_thumbnail: episode
                        .as_ref()
                        .and_then(|episode| episode.thumbnail.clone()),
                });
            }
        }
        entries
    }

    fn ensure_library(&self) {
        let needs_scan = {
            let library = self.library.read().unwrap_or_else(|e| e.into_inner());
            match library.as_ref() {
                None => true,
                Some(files) => files.iter().any(|file| !library_file_is_current(file)),
            }
        };
        if !needs_scan {
            return;
        }

        let files = scan_library(&self.config());
        self.reconcile_library_state(&files);
        *self.library.write().unwrap_or_else(|e| e.into_inner()) = Some(files);
    }

    /// Drop history/progress/catalog-origin records whose files no longer
    /// exist on disk.  Incomplete downloads keep their references because the
    /// library scan intentionally skips them until they finish.
    fn reconcile_library_state(&self, files: &[LibraryFile]) {
        let valid_ids: HashSet<String> = files.iter().map(|file| file.entry.id.clone()).collect();
        let mut valid_names: HashSet<String> =
            files.iter().map(|file| normalized_file_name(&file.entry.name)).collect();
        {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            for download in
                downloads.iter().filter(|download| download.state != DownloadState::Completed)
            {
                valid_names.insert(normalized_file_name(&download.label));
                for name in &download.file_names {
                    valid_names.insert(normalized_file_name(name));
                }
            }
        }

        let stale_progress: Vec<String> = self
            .local_progress
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .filter(|id| !valid_ids.contains(*id))
            .cloned()
            .collect();
        for id in stale_progress {
            self.clear_local_progress(&id);
        }

        let stale_origins: Vec<String> = self
            .catalog_origins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .filter(|key| !valid_names.contains(*key))
            .cloned()
            .collect();
        self.forget_catalog_origin_keys(&stale_origins);

        let history = self.history.history();
        for entry in history {
            let mut names = std::collections::BTreeSet::new();
            names.extend(entry.watched_files.iter().cloned());
            names.extend(entry.downloaded_files.iter().cloned());
            names.extend(entry.progress.keys().cloned());
            for name in names {
                if !valid_names.contains(&normalized_file_name(&name)) {
                    self.history.mark_deleted(&entry.url, &name);
                }
            }
        }
    }

    fn find_library_file(&self, id: &str) -> Option<LibraryFile> {
        self.ensure_library();
        self.library
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|files| files.iter().find(|file| file.entry.id == id).cloned())
    }
}

fn library_file_is_current(file: &LibraryFile) -> bool {
    fs::symlink_metadata(&file.path).is_ok_and(|metadata| {
        metadata.file_type().is_file()
            && !metadata.file_type().is_symlink()
            && metadata.len() == file.entry.size
    })
}

fn normalized_file_name(name: &str) -> String {
    name.rsplit(['/', '\\']).next().unwrap_or(name).trim().to_ascii_lowercase()
}

/// Deterministic fingerprint for local file matching across devices.
///
/// It combines the exact byte length with sampled head/middle/tail chunks so
/// large media files can be recognized quickly without hashing every byte.
#[must_use]
pub fn fingerprint_file(path: &Path) -> Option<String> {
    const CHUNK: u64 = 64 * 1024;
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let size = metadata.len();
    let mut file = fs::File::open(path).ok()?;
    let mut hash = Fnv1a64::new();
    let mut feed = |bytes: &[u8]| hash.update(bytes);
    feed(&size.to_le_bytes());
    let mut count = 0u64;
    let mut chunk = vec![0u8; CHUNK as usize];
    let read_at = |file: &mut fs::File, offset: u64, buf: &mut [u8]| -> Option<usize> {
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut total = 0usize;
        while total < buf.len() {
            let read = file.read(&mut buf[total..]).ok()?;
            if read == 0 {
                break;
            }
            total += read;
        }
        Some(total)
    };
    let sample_len = size.min(CHUNK) as usize;
    if let Some(read) = read_at(&mut file, 0, &mut chunk[..sample_len]) {
        feed(&[read as u8]);
        feed(&chunk[..read]);
        count += 1;
    }
    if size > CHUNK * 2 {
        let middle = size / 2 - CHUNK / 2;
        if let Some(read) = read_at(&mut file, middle, &mut chunk[..CHUNK as usize]) {
            feed(&[read as u8]);
            feed(&chunk[..read]);
            count += 1;
        }
        let tail = size.saturating_sub(CHUNK);
        if let Some(read) = read_at(&mut file, tail, &mut chunk[..sample_len]) {
            feed(&[read as u8]);
            feed(&chunk[..read]);
            count += 1;
        }
    }
    Some(format!("{count}-{size:x}-{:016x}", hash.finish()))
}

fn scan_library(config: &Config) -> Vec<LibraryFile> {
    scan_roots(&[(LibraryRoot::Downloads, config.download_dir.as_path())])
}

fn scan_roots(roots: &[(LibraryRoot, &Path)]) -> Vec<LibraryFile> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();

    for (root, path) in roots {
        if !path.is_dir() {
            continue;
        }
        let mut state =
            ScanState { root: *root, root_path: path, files: &mut files, seen: &mut seen };
        walk(path, 0, &mut state);
    }

    files.sort_by(|left, right| {
        left.entry
            .name
            .to_ascii_lowercase()
            .cmp(&right.entry.name.to_ascii_lowercase())
            .then_with(|| left.entry.relative_path.cmp(&right.entry.relative_path))
    });
    files
}

struct ScanState<'a> {
    root: LibraryRoot,
    root_path: &'a Path,
    files: &'a mut Vec<LibraryFile>,
    seen: &'a mut HashSet<PathBuf>,
}

fn walk(directory: &Path, depth: usize, state: &mut ScanState<'_>) {
    if depth > MAX_DEPTH || state.files.len() >= MAX_ENTRIES {
        return;
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };

    for entry in entries.flatten() {
        if state.files.len() >= MAX_ENTRIES {
            return;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            walk(&path, depth + 1, state);
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        if !matches!(
            media::media_kind(&name),
            MediaKind::Video | MediaKind::Audio | MediaKind::Book
        ) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() == 0 {
            continue;
        }
        let canonical = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if !state.seen.insert(canonical) {
            continue;
        }

        let relative_path = relative_display_path(&path, state.root_path);
        let id = library_id(state.root, &relative_path);
        let stream_path = routes::library_stream_path(&id);
        let descriptor = media::descriptor(
            MediaId::Library(id.clone()),
            name.clone(),
            name.clone(),
            metadata.len(),
            Some(stream_path.clone()),
        );
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .and_then(|duration| u64::try_from(duration.as_millis()).ok());

        state.files.push(LibraryFile {
            path,
            entry: LibraryEntry {
                stream_path,
                media: descriptor,
                id,
                name,
                relative_path,
                root: state.root,
                size: metadata.len(),
                modified_ms,
                resume_position: None,
                catalog_link: None,
            },
        });
    }
}

fn relative_display_path(path: &Path, root: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .filter_map(|component| component.as_os_str().to_str())
        .collect::<Vec<_>>()
        .join("/")
}

fn library_id(root: LibraryRoot, relative_path: &str) -> String {
    let mut hex = String::with_capacity(relative_path.len() * 2);
    for byte in relative_path.as_bytes() {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    format!("{}-{hex}", root.key())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let path = std::env::temp_dir()
            .join(format!("twatch-library-{label}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&path).expect("create scratch dir");
        path
    }

    #[test]
    fn scans_media_recursively_and_skips_empty_or_hidden_files() {
        let root = scratch_dir("scan");
        let nested = root.join("Season 01");
        fs::create_dir_all(&nested).expect("create nested");
        fs::write(root.join("Movie.MKV"), b"movie").expect("write movie");
        fs::write(nested.join("Episode.mp4"), b"episode").expect("write episode");
        fs::write(root.join("empty.mp4"), b"").expect("write empty");
        fs::write(root.join(".hidden.mp4"), b"hidden").expect("write hidden");
        fs::write(root.join("notes.txt"), b"notes").expect("write notes");

        let files = scan_roots(&[(LibraryRoot::Downloads, root.as_path())]);
        let names: Vec<_> = files.iter().map(|file| file.entry.name.as_str()).collect();
        assert_eq!(names, vec!["Episode.mp4", "Movie.MKV"]);
        assert_eq!(files[0].entry.relative_path, "Season 01/Episode.mp4");
        assert_eq!(files[1].entry.media.kind, MediaKind::Video);
        assert_eq!(files[0].entry.media.playback, PlaybackMode::Direct);
        assert_eq!(files[1].entry.media.playback, PlaybackMode::Hls);
        assert!(files[0].entry.stream_path.starts_with("/api/library/"));
        assert!(files[1].entry.stream_path.starts_with("/api/library/"));
        assert!(files[0].entry.media.stream_path.as_deref().unwrap().starts_with("/api/library/"));
        assert!(
            files[1]
                .entry
                .media
                .stream_path
                .as_deref()
                .unwrap()
                .starts_with("/api/transcode/library/")
        );

        fs::remove_dir_all(root).expect("remove scratch");
    }

    #[test]
    fn ids_are_stable_and_downloads_root_qualified() {
        let downloads = library_id(LibraryRoot::Downloads, "Movie.mkv");
        assert_eq!(downloads, library_id(LibraryRoot::Downloads, "Movie.mkv"));
        assert!(downloads.starts_with("downloads-"));
    }
}
