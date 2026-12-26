use super::*;
use crate::domain::common::hash::fnv1a64;
use crate::domain::common::routes;

pub(super) fn safe_child_path(root: &Path, relative: &str) -> Option<PathBuf> {
    if relative.is_empty() || relative.starts_with('/') || relative.starts_with('\\') {
        return None;
    }
    let mut path = root.to_path_buf();
    let mut components = 0usize;
    for component in Path::new(relative).components() {
        match component {
            std::path::Component::Normal(part) => {
                path.push(part);
                components += 1;
            }
            std::path::Component::CurDir => {}
            _ => return None,
        }
    }
    (components > 0).then_some(path)
}

fn sanitize_folder_name(raw: &str) -> String {
    let mut cleaned: String = raw
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(character, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                character
            }
        })
        .collect();
    if cleaned.chars().count() > 100 {
        cleaned = cleaned.chars().take(100).collect();
    }
    let cleaned = cleaned.trim().trim_matches(|character| character == '.' || character == ' ');
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "download".to_owned()
    } else {
        cleaned.to_owned()
    }
}

/// Stable relative folder for a torrent's downloaded files.  Keeping every
/// new transfer under `media/<name> [<hash>]/` gives twatch an owned directory
/// it can remove as a unit when the last referencing download is deleted.
pub(super) fn managed_output_subfolder(url: &str, torrent_name: &str) -> String {
    let identity = torrent_identity(url);
    let hash = fnv1a64(identity.as_bytes());
    let short = format!("{hash:016x}");
    format!("{}/{} [{short}]", paths::MEDIA_DIR, sanitize_folder_name(torrent_name))
}

/// Exact on-disk locations implied by a download entry's stored layout.  When
/// `output_subfolder` is present only that folder is considered; legacy entries
/// without it may live either in the root (single-file torrents) or in the
/// torrent-name folder (multi-file torrents), with the folder preferred.
pub(super) fn download_output_candidates(
    download_dir: &Path,
    session_path: &Path,
    torrent_name: &str,
    file_names: &[String],
    output_subfolder: Option<&str>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for root in [download_dir, session_path] {
        let mut bases = Vec::new();
        if let Some(folder) = output_subfolder {
            if let Some(base) = safe_child_path(root, folder) {
                bases.push(base);
            }
        } else {
            if !torrent_name.trim().is_empty()
                && let Some(folder) = safe_child_path(root, torrent_name)
            {
                bases.push(folder);
            }
            bases.push(root.to_path_buf());
        }
        for base in bases {
            for name in file_names {
                if let Some(path) = safe_child_path(&base, name)
                    && !candidates.contains(&path)
                {
                    candidates.push(path);
                }
            }
        }
    }
    candidates
}

/// Lookup candidates used to reuse an existing local file before adding a
/// torrent.  These include the new managed folder first and legacy placements
/// second so upgrading does not duplicate already-downloaded media.
pub(super) fn download_lookup_candidates(
    download_dir: &Path,
    session_path: &Path,
    torrent_name: &str,
    file_names: &[String],
    output_subfolder: Option<&str>,
) -> Vec<PathBuf> {
    let mut candidates = download_output_candidates(
        download_dir,
        session_path,
        torrent_name,
        file_names,
        output_subfolder,
    );
    if output_subfolder.is_some() {
        for legacy in
            download_output_candidates(download_dir, session_path, torrent_name, file_names, None)
        {
            if !candidates.contains(&legacy) {
                candidates.push(legacy);
            }
        }
    }
    candidates
}

/// First existing regular file for each root, never following a symlink.
pub(super) fn existing_output_paths(
    candidates: &[PathBuf],
    roots: &[&Path],
) -> Vec<(PathBuf, PathBuf)> {
    let mut found = Vec::new();
    for root in roots {
        let target = candidates.iter().find(|path| {
            path.starts_with(*root)
                && fs::symlink_metadata(path).is_ok_and(|metadata| {
                    metadata.file_type().is_file() && !metadata.file_type().is_symlink()
                })
        });
        if let Some(path) = target {
            found.push((path.clone(), (*root).to_path_buf()));
        }
    }
    found
}

/// Relative output subfolder (from `download_dir` or `session_path`) that owns
/// `path`, or `None` when the file lives directly at the root.
pub(super) fn output_subfolder_for_path(root: &Path, path: &Path) -> Option<String> {
    let parent = path.parent()?;
    if parent == root {
        return None;
    }
    let relative = parent.strip_prefix(root).ok()?;
    let parts: Vec<&str> = relative
        .components()
        .filter_map(|component| match component {
            std::path::Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn is_within_canonical_root(root_canon: &Path, path: &Path) -> bool {
    let Ok(canonical) = fs::canonicalize(path) else {
        return false;
    };
    canonical != root_canon && canonical.starts_with(root_canon)
}

pub(super) fn prune_empty_parents(path: &Path, root: &Path) {
    let Ok(root_canon) = fs::canonicalize(root) else {
        return;
    };
    let Some(mut parent) = path.parent() else {
        return;
    };
    while parent != root && parent.starts_with(root) {
        let Ok(metadata) = fs::symlink_metadata(parent) else {
            break;
        };
        if !metadata.file_type().is_dir()
            || metadata.file_type().is_symlink()
            || !is_within_canonical_root(&root_canon, parent)
        {
            break;
        }
        if fs::remove_dir(parent).is_err() {
            break;
        }
        let Some(next) = parent.parent() else {
            break;
        };
        parent = next;
    }
}

/// Remove one regular file only when its real parent stays inside `root`.
/// Symlinks are never followed or removed.
pub(super) fn remove_output_file(path: &Path, root: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.file_type().is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    let Ok(root_canon) = fs::canonicalize(root) else {
        return false;
    };
    let Some(parent) = path.parent() else {
        return false;
    };
    let Ok(parent_canon) = fs::canonicalize(parent) else {
        return false;
    };
    if !parent_canon.starts_with(&root_canon) {
        tracing::warn!(
            path = %path.display(),
            root = %root.display(),
            "Refusing to delete file outside twatch root"
        );
        return false;
    }
    let Some(name) = path.file_name() else {
        return false;
    };
    let target = parent_canon.join(name);
    let Ok(target_metadata) = fs::symlink_metadata(&target) else {
        return false;
    };
    if !target_metadata.file_type().is_file() || target_metadata.file_type().is_symlink() {
        return false;
    }
    match fs::remove_file(&target) {
        Ok(()) => {
            prune_empty_parents(path, root);
            true
        }
        Err(error) => {
            tracing::warn!("Failed to delete {}: {error}", path.display());
            false
        }
    }
}

/// True when `directory` still contains a non-empty media file.  Sidecars
/// (`.nfo`, images, subtitle files) and zero-byte placeholders do not count.
pub(super) fn contains_nonempty_media(directory: &Path) -> bool {
    let Ok(entries) = fs::read_dir(directory) else {
        return false;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            if contains_nonempty_media(&path) {
                return true;
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if !matches!(
            media::media_kind(&name),
            MediaKind::Video | MediaKind::Audio | MediaKind::Book
        ) {
            continue;
        }
        if entry.metadata().is_ok_and(|metadata| metadata.len() > 0) {
            return true;
        }
    }
    false
}

fn remove_directory_contents(path: &Path) -> std::io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "refusing to follow symlink during delete",
        ));
    }
    if metadata.file_type().is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            remove_directory_contents(&entry.path())?;
        }
        fs::remove_dir(path)
    } else {
        fs::remove_file(path)
    }
}

/// Recursively remove a twatch-owned folder while refusing to touch the root
/// itself, paths outside it, or any symlink anywhere in the tree.
pub(super) fn remove_owned_directory(directory: &Path, root: &Path) -> bool {
    if directory == root || !directory.starts_with(root) {
        return false;
    }
    let Ok(root_canon) = fs::canonicalize(root) else {
        return false;
    };
    let Ok(metadata) = fs::symlink_metadata(directory) else {
        return false;
    };
    if !metadata.file_type().is_dir() || metadata.file_type().is_symlink() {
        return false;
    }
    let Ok(directory_canon) = fs::canonicalize(directory) else {
        return false;
    };
    if directory_canon == root_canon || !directory_canon.starts_with(&root_canon) {
        tracing::warn!(
            folder = %directory.display(),
            root = %root.display(),
            "Refusing to delete folder outside twatch root"
        );
        return false;
    }
    match remove_directory_contents(directory) {
        Ok(()) => {
            prune_empty_parents(directory, root);
            true
        }
        Err(error) => {
            tracing::warn!("Failed to delete folder {}: {error}", directory.display());
            false
        }
    }
}

fn renamed_relative_path(old_name: &str, new_name: &str) -> String {
    match old_name.rsplit_once('/') {
        Some((parent, _)) if !parent.is_empty() => format!("{parent}/{new_name}"),
        _ => new_name.to_owned(),
    }
}

fn valid_rename_component(name: &str) -> bool {
    if name.is_empty() || name.len() > 256 || name.contains(['/', '\\', '\0']) {
        return false;
    }
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(std::path::Component::Normal(_)))
        && components.next().is_none()
}

impl Gateway {
    // ── Files ────────────────────────────────────────────────────────

    /// Delete selected files from disk and sync status/history.
    pub fn delete_files(&self, indices: &[usize]) -> DeleteReport {
        let config = self.config();
        let (url, torrent_name, files) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let Some(session) = guard.as_ref() else {
                return DeleteReport::default();
            };
            let files: Vec<(usize, TorrentFile)> = indices
                .iter()
                .filter_map(|index| session.files.get(*index).cloned().map(|f| (*index, f)))
                .collect();
            (session.url.clone(), session.name.clone(), files)
        };
        let managed = managed_output_subfolder(&url, &torrent_name);

        let mut report = DeleteReport::default();
        let mut removed_names = Vec::new();
        let mut removed_indices = Vec::new();
        for (index, file) in files {
            let candidates = download_lookup_candidates(
                &config.download_dir,
                &config.session_path,
                &torrent_name,
                std::slice::from_ref(&file.name),
                Some(&managed),
            );
            let targets = existing_output_paths(
                &candidates,
                &[config.download_dir.as_path(), config.session_path.as_path()],
            );
            let mut removed = false;
            for (path, root) in targets {
                removed |= remove_output_file(&path, &root);
            }
            if removed {
                report.deleted += 1;
                removed_names.push(file.name.clone());
                removed_indices.push(index);
                self.history.mark_deleted(&url, &file.name);
            } else {
                report.failed.push(file.name);
            }
        }

        if !removed_names.is_empty() {
            let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
            if let Some(session) = guard.as_mut() {
                session.watched_files.retain(|f| !removed_names.contains(f));
                session.downloaded_files.retain(|f| !removed_names.contains(f));
                session.downloading_files.retain(|f| !removed_names.contains(f));
                for index in removed_indices {
                    if let Some(slot) = session.selected.get_mut(index) {
                        *slot = false;
                    }
                }
            }
            drop(guard);
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
            for name in &removed_names {
                self.forget_history_file(name);
            }
            let mut downloads_changed = false;
            {
                let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                for entry in downloads.iter_mut() {
                    if same_torrent(&entry.url, &url)
                        && entry.file_names.iter().any(|name| removed_names.contains(name))
                        && entry.stream_path.as_deref().is_some_and(routes::is_library_stream_path)
                    {
                        entry.stream_path = None;
                        downloads_changed = true;
                    }
                }
            }
            if downloads_changed {
                self.persist_downloads();
                self.emit(GatewayEvent::DownloadsChanged);
            }
            self.emit(GatewayEvent::SessionChanged);
        }
        report
    }

    /// Rename one file on disk and in the session/history.
    pub fn rename_file(&self, index: usize, new_name: &str) -> GatewayResult<String> {
        if new_name.is_empty() || new_name.len() > 256 {
            return Err(GatewayError::InvalidFileNameLength);
        }
        if new_name.contains('/') || new_name.contains('\\') || new_name.contains('\0') {
            return Err(GatewayError::InvalidFileNameCharacters);
        }
        if !valid_rename_component(new_name) {
            return Err(GatewayError::InvalidFileName);
        }

        let config = self.config();
        let download_dir = config.download_dir.clone();
        let (url, old_name, target_name, old_path, new_path, root) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_ref().ok_or(GatewayError::NoSession)?;
            let old = session.files.get(index).ok_or(GatewayError::FileNotFound)?.clone();
            let managed = managed_output_subfolder(&session.url, &session.name);
            let managed_root =
                safe_child_path(&download_dir, &managed).ok_or(GatewayError::InvalidFileName)?;
            let old_path = download_lookup_candidates(
                &download_dir,
                &config.session_path,
                &session.name,
                std::slice::from_ref(&old.name),
                Some(&managed),
            )
            .into_iter()
            .find(|path| path.is_file())
            .or_else(|| safe_child_path(&managed_root, &old.name))
            .ok_or(GatewayError::InvalidFileName)?;
            let legacy_root = if session.files.len() > 1 {
                safe_child_path(&download_dir, &session.name)
                    .unwrap_or_else(|| download_dir.clone())
            } else {
                download_dir.clone()
            };
            let root = if old_path.starts_with(&managed_root) {
                managed_root
            } else if old_path.starts_with(&legacy_root) {
                legacy_root
            } else {
                managed_root
            };
            let target_name = renamed_relative_path(&old.name, new_name);
            let new_path =
                safe_child_path(&root, &target_name).ok_or(GatewayError::InvalidFileName)?;
            (session.url.clone(), old.name, target_name, old_path, new_path, root)
        };

        if !new_path.starts_with(&root) {
            return Err(GatewayError::InvalidFileName);
        }
        if old_path == new_path {
            return Ok(format!("Renamed to: {target_name}"));
        }
        if new_path.exists() {
            return Err(GatewayError::InvalidFileName);
        }

        if old_path.exists() {
            if let Some(parent) = new_path.parent() {
                std::fs::create_dir_all(parent).map_err(anyhow::Error::from)?;
            }
            std::fs::rename(&old_path, &new_path).map_err(anyhow::Error::from)?;
        }

        {
            let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_mut().ok_or(GatewayError::NoSession)?;
            if let Some(file) = session.files.iter_mut().find(|file| file.index == index) {
                file.name = target_name.clone();
            }
            for list in [
                &mut session.watched_files,
                &mut session.downloaded_files,
                &mut session.downloading_files,
            ] {
                for name in list.iter_mut() {
                    if *name == old_name {
                        *name = target_name.clone();
                    }
                }
            }
        }

        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            for entry in downloads.iter_mut() {
                if !same_torrent(&entry.url, &url) {
                    continue;
                }
                let mut touched = false;
                for name in &mut entry.file_names {
                    if *name == old_name {
                        *name = target_name.clone();
                        touched = true;
                    }
                }
                if entry.label == old_name {
                    entry.label = target_name.clone();
                    touched = true;
                }
                if touched
                    && entry.stream_path.as_deref().is_some_and(routes::is_library_stream_path)
                {
                    entry.stream_path = None;
                }
            }
        }
        self.history.rename_file(&url, &old_name, &target_name);
        *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
        self.persist_downloads();
        self.emit(GatewayEvent::SessionChanged);
        self.emit(GatewayEvent::DownloadsChanged);
        Ok(format!("Renamed to: {target_name}"))
    }
}

#[cfg(test)]
mod tests {
    use super::{
        download_lookup_candidates, download_output_candidates, managed_output_subfolder,
        prune_empty_parents, remove_output_file, remove_owned_directory, renamed_relative_path,
    };
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let path = std::env::temp_dir()
            .join(format!("twatch-files-{label}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&path).expect("create scratch");
        path
    }

    #[test]
    fn rename_preserves_the_parent_folder() {
        assert_eq!(renamed_relative_path("one.bin", "two.bin"), "two.bin");
        assert_eq!(renamed_relative_path("Season 1/ep.mkv", "new.mkv"), "Season 1/new.mkv");
        assert_eq!(renamed_relative_path("a/b/ep.mkv", "new.mkv"), "a/b/new.mkv");
    }

    #[test]
    fn managed_subfolder_is_stable_safe_and_under_media() {
        let first = managed_output_subfolder("magnet:?xt=urn:btih:abc", "../My:Show?");
        let second = managed_output_subfolder("magnet:?xt=urn:btih:abc", "../My:Show?");
        assert_eq!(first, second);
        assert!(first.starts_with("media/"));
        assert!(!first.contains(".."));
        assert!(!first.contains('?'));
        assert!(!first.contains(':'));
        assert!(first.contains("My_Show_"));
    }

    #[test]
    fn candidates_prefer_explicit_output_and_include_legacy_folders() {
        let download = PathBuf::from("/downloads");
        let cache = PathBuf::from("/cache");
        let files = ["one.bin".to_owned()];
        let exact = download_output_candidates(
            &download,
            &cache,
            "Mock Torrent",
            &files,
            Some("media/Mock Torrent [abcd1234]"),
        );
        assert_eq!(
            exact,
            vec![
                download.join("media/Mock Torrent [abcd1234]/one.bin"),
                cache.join("media/Mock Torrent [abcd1234]/one.bin")
            ]
        );
        let lookup = download_lookup_candidates(
            &download,
            &cache,
            "Mock Torrent",
            &files,
            Some("media/Mock Torrent [abcd1234]"),
        );
        assert!(lookup.contains(&download.join("media/Mock Torrent [abcd1234]/one.bin")));
        assert!(lookup.contains(&download.join("Mock Torrent/one.bin")));
        assert!(lookup.contains(&download.join("one.bin")));
        assert!(lookup.contains(&cache.join("Mock Torrent/one.bin")));
    }

    #[cfg(unix)]
    #[test]
    fn deletion_never_escapes_the_configured_root_or_follows_symlinks() {
        use std::os::unix::fs::symlink;

        let base = scratch_dir("safety");
        let root = base.join("twatch");
        let outside = base.join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(outside.join("empty-dir")).unwrap();
        std::fs::write(outside.join("keep.mkv"), b"outside").unwrap();
        std::fs::write(root.join("inside.mkv"), b"inside").unwrap();
        symlink(&outside, root.join("escape-dir")).unwrap();
        symlink(outside.join("keep.mkv"), root.join("escape-file.mkv")).unwrap();

        assert!(!remove_output_file(&root.join("escape-dir/keep.mkv"), &root));
        assert!(!remove_output_file(&root.join("escape-file.mkv"), &root));
        assert!(outside.join("keep.mkv").exists());

        assert!(remove_output_file(&root.join("inside.mkv"), &root));
        assert!(!root.join("inside.mkv").exists());

        prune_empty_parents(&root.join("escape-dir/empty-dir/missing.mkv"), &root);
        assert!(outside.join("empty-dir").exists());

        assert!(!remove_owned_directory(&root, &root));
        assert!(!remove_owned_directory(&outside, &root));
        assert!(!remove_owned_directory(&root.join("escape-dir"), &root));
        assert!(outside.join("keep.mkv").exists());

        let managed = root.join("media").join("Show [abcd1234]");
        std::fs::create_dir_all(&managed).unwrap();
        std::fs::write(managed.join("episode.mkv"), b"episode").unwrap();
        symlink(&outside, managed.join("escape")).unwrap();
        assert!(!remove_owned_directory(&managed, &root));
        assert!(outside.join("keep.mkv").exists());

        let _ = std::fs::remove_dir_all(&base);
    }
}
