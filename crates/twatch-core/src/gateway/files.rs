use super::*;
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

/// Candidate on-disk locations for a download entry's files.  Stream entries
/// may store a bare file name while the torrent engine writes under a
/// `torrent_name` folder, so include that folder as a fallback when no explicit
/// output subfolder was recorded.
pub(super) fn download_output_candidates(
    download_dir: &Path,
    session_path: &Path,
    torrent_name: &str,
    file_names: &[String],
    output_subfolder: Option<&str>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for root in [download_dir, session_path] {
        let base = match output_subfolder {
            Some(folder) => root.join(folder),
            None => root.to_path_buf(),
        };
        for name in file_names {
            if let Some(path) = safe_child_path(&base, name)
                && !candidates.contains(&path)
            {
                candidates.push(path);
            }
        }
        if output_subfolder.is_none() && !torrent_name.trim().is_empty() {
            let Some(folder) = safe_child_path(root, torrent_name) else {
                continue;
            };
            for name in file_names {
                if let Some(path) = safe_child_path(&folder, name)
                    && !candidates.contains(&path)
                {
                    candidates.push(path);
                }
            }
        }
    }
    candidates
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
        let download_dir = self.config().download_dir;
        let (url, files, root) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let Some(session) = guard.as_ref() else {
                return DeleteReport::default();
            };
            let files: Vec<(usize, TorrentFile)> = indices
                .iter()
                .filter_map(|index| session.files.get(*index).cloned().map(|f| (*index, f)))
                .collect();
            (session.url.clone(), files, session.download_root_dir(&download_dir))
        };

        let mut report = DeleteReport::default();
        let mut removed_names = Vec::new();
        let mut removed_indices = Vec::new();
        for (index, file) in files {
            let Some(path) = safe_child_path(&root, &file.name) else {
                report.failed.push(file.name);
                continue;
            };
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    report.deleted += 1;
                    removed_names.push(file.name.clone());
                    removed_indices.push(index);
                    self.history.mark_deleted(&url, &file.name);
                }
                Err(error) => {
                    tracing::warn!("Failed to delete {}: {error}", file.name);
                    report.failed.push(file.name);
                }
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

        let download_dir = self.config().download_dir;
        let (url, old_name, target_name, old_path, new_path, root) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_ref().ok_or(GatewayError::NoSession)?;
            let old = session.files.get(index).ok_or(GatewayError::FileNotFound)?.clone();
            let root = session.download_root_dir(&download_dir);
            let old_path =
                safe_child_path(&root, &old.name).ok_or(GatewayError::InvalidFileName)?;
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
    use super::renamed_relative_path;

    #[test]
    fn rename_preserves_the_parent_folder() {
        assert_eq!(renamed_relative_path("one.bin", "two.bin"), "two.bin");
        assert_eq!(renamed_relative_path("Season 1/ep.mkv", "new.mkv"), "Season 1/new.mkv");
        assert_eq!(renamed_relative_path("a/b/ep.mkv", "new.mkv"), "a/b/new.mkv");
    }
}
