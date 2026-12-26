use super::files::{
    contains_nonempty_media, download_output_candidates, existing_output_paths, remove_output_file,
    remove_owned_directory, safe_child_path,
};
use super::*;
use crate::domain::common::routes;

fn folder_referenced_by_other_download(
    folder: &Path,
    config: &Config,
    others: &[(String, Vec<String>, Option<String>)],
) -> bool {
    others.iter().any(|(torrent_name, file_names, output_subfolder)| {
        download_output_candidates(
            &config.download_dir,
            &config.session_path,
            torrent_name,
            file_names,
            output_subfolder.as_deref(),
        )
        .iter()
        .any(|path| path.starts_with(folder))
    })
}

fn cleanup_download_folders(
    config: &Config,
    torrent_name: &str,
    output_subfolder: Option<&str>,
    others: &[(String, Vec<String>, Option<String>)],
) -> bool {
    let download_dir = &config.download_dir;
    let media_root = paths::media_dir(download_dir);
    let books_root = paths::books_dir(download_dir);
    let mut folders = Vec::new();
    if let Some(folder) = output_subfolder
        && let Some(path) = safe_child_path(download_dir, folder)
    {
        folders.push(path);
    }
    if !torrent_name.trim().is_empty()
        && let Some(path) = safe_child_path(download_dir, torrent_name)
        && !folders.contains(&path)
    {
        folders.push(path);
    }
    let mut removed = false;
    for folder in folders {
        if folder == *download_dir
            || folder == media_root
            || folder == books_root
            || !folder.starts_with(download_dir)
            || folder_referenced_by_other_download(&folder, config, others)
        {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(&folder) else {
            continue;
        };
        if !metadata.file_type().is_dir() || metadata.file_type().is_symlink() {
            continue;
        }
        let managed = folder.starts_with(&media_root);
        if !managed && contains_nonempty_media(&folder) {
            continue;
        }
        removed |= remove_owned_directory(&folder, download_dir);
    }
    removed
}

impl Gateway {
    /// Renew the player lease for a stream.  The file stays in the shared
    /// torrent selection while at least one player is still heartbeating it.
    pub fn heartbeat_download(&self, id: DownloadId) -> GatewayResult<()> {
        let torrent_id = {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let entry = downloads
                .iter_mut()
                .find(|entry| entry.id == id)
                .ok_or(GatewayError::DownloadNotFound)?;
            if !entry.touch_stream() {
                return Err(GatewayError::NotAStream);
            }
            entry.torrent_id
        };
        if let Some(torrent_id) = torrent_id {
            self.spawn_selection_update(torrent_id);
        }
        Ok(())
    }

    pub async fn pause_download(&self, id: DownloadId) -> GatewayResult<()> {
        self.pause_entry(id, false).await
    }

    /// Explicitly release a player stream when the player closes or switches away.
    pub async fn release_download_stream(&self, id: DownloadId) -> GatewayResult<()> {
        let exists = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            downloads
                .iter()
                .find(|entry| entry.id == id)
                .is_some_and(|entry| entry.kind.is_streaming())
        };
        if !exists {
            return Ok(());
        }
        self.pause_entry(id, true).await
    }

    async fn pause_entry(&self, id: DownloadId, require_stream: bool) -> GatewayResult<()> {
        let torrent_handle = self.torrent.clone();
        let mut completed_stream: Option<(String, Vec<String>, String)> = None;
        let (torrent_id, files, pause_engine) = {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let entry = downloads
                .iter_mut()
                .find(|entry| entry.id == id)
                .ok_or(GatewayError::DownloadNotFound)?;
            if require_stream && !entry.kind.is_streaming() {
                return Ok(());
            }
            if require_stream
                && entry.kind.is_streaming()
                && entry.background_download
                && entry.state != DownloadState::Completed
            {
                return Ok(());
            }
            if !require_stream {
                entry.background_download = false;
            }
            entry.last_progress_at = Instant::now();
            let is_stream = entry.kind.is_streaming();
            if is_stream && entry.state == DownloadState::Completed {
                entry.stream_lease = None;
                entry.paused_at = Some(Instant::now());
            } else {
                if is_stream
                    && let Some(active_torrent) = entry.torrent_id
                    && let Ok(stats) = torrent_handle
                        .get_stats_for(&active_torrent, std::slice::from_ref(&entry.file_index))
                {
                    apply_stats(entry, &stats);
                }
                if is_stream && entry.is_download_finished() {
                    entry.mark_completed(false);
                    entry.paused_at = Some(Instant::now());
                    completed_stream =
                        Some((entry.url.clone(), entry.file_names.clone(), entry.label.clone()));
                } else {
                    entry.mark_paused();
                }
            }
            let url = entry.url.clone();
            match entry.torrent_id {
                Some(torrent_id) => {
                    let files = desired_files(&downloads, torrent_id);
                    let now = Instant::now();
                    let has_pending = downloads.iter().any(|other| {
                        other.id != id
                            && ((other.torrent_id == Some(torrent_id)
                                && entry_needs_torrent(other, now))
                                || (other.torrent_id.is_none()
                                    && other.state == DownloadState::Starting
                                    && same_torrent(&other.url, &url)))
                    });
                    (Some(torrent_id), files, !has_pending)
                }
                None => (None, Vec::new(), false),
            }
        };

        if let Some((url, file_names, label)) = completed_stream {
            for name in &file_names {
                self.history.mark_downloaded(&url, name);
            }
            {
                let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                if let Some(session) = guard.as_mut()
                    && same_torrent(&session.url, &url)
                {
                    session.mark_downloaded(&file_names);
                }
            }
            self.emit(GatewayEvent::SessionChanged);
            self.emit(GatewayEvent::Toast {
                level: ToastLevel::Success,
                message: format!("Download complete: {label}"),
            });
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
        }

        if let Some(torrent_id) = torrent_id {
            if pause_engine {
                self.torrent.pause(&torrent_id).await?;
            } else if let Err(error) = self.torrent.update_files(&torrent_id, &files).await {
                tracing::warn!(
                    torrent = torrent_id.raw(),
                    "Could not update selected files after pause: {error:#}"
                );
            }
        }

        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();
        Ok(())
    }

    pub async fn resume_download(&self, id: DownloadId) -> GatewayResult<()> {
        self.resume_download_with_background(id, false).await
    }

    /// Resume an entry. When `background` is true, a paused stream keeps
    /// downloading without requiring an open player heartbeat.
    pub async fn resume_download_with_background(
        &self,
        id: DownloadId,
        background: bool,
    ) -> GatewayResult<()> {
        // Serialize with idle-handle cleanup and add tasks for this torrent so
        // a stale handle cannot be resumed while it is being removed.
        let url = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            downloads
                .iter()
                .find(|entry| entry.id == id)
                .ok_or(GatewayError::DownloadNotFound)?
                .url
                .clone()
        };
        let op_lock = self.torrent_op_lock(&url);
        let _op_guard = op_lock.lock_owned().await;
        let (
            torrent_id,
            kind,
            url,
            file_index,
            file_indices,
            file_names,
            subtitles,
            output_subfolder,
            was_paused,
            lookahead_file_index,
            pending_add,
        ) = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            let entry = downloads
                .iter()
                .find(|entry| entry.id == id)
                .ok_or(GatewayError::DownloadNotFound)?;
            (
                entry.torrent_id,
                entry.kind,
                entry.url.clone(),
                entry.file_index,
                entry.file_indices.clone(),
                entry.file_names.clone(),
                entry.subtitles.clone(),
                entry.output_subfolder.clone(),
                matches!(entry.state, DownloadState::Paused | DownloadState::Failed),
                entry.lookahead_file_index,
                entry.pending_add,
            )
        };
        if torrent_id.is_none() && pending_add {
            if was_paused {
                {
                    let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                    if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                        entry.state = DownloadState::Starting;
                        entry.paused_at = None;
                        entry.error = None;
                        entry.last_progress_at = Instant::now();
                        entry.last_recovery_at = None;
                        if kind.is_streaming() {
                            entry.touch_stream();
                            if background {
                                entry.background_download = true;
                            }
                        }
                    }
                }
                self.emit(GatewayEvent::DownloadsChanged);
                self.persist_downloads();
            }
            return Ok(());
        }

        if let Some(torrent_id) = torrent_id {
            let (files, needs_resume) = {
                let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                    entry.state = if kind.is_streaming() {
                        DownloadState::Streaming
                    } else {
                        DownloadState::Downloading
                    };
                    entry.paused_at = None;
                    entry.error = None;
                    entry.last_progress_at = Instant::now();
                    entry.last_recovery_at = None;
                    if kind.is_streaming() {
                        entry.stream_lease = Some(Instant::now());
                        if background {
                            entry.background_download = true;
                        }
                    }
                }
                let now = Instant::now();
                let has_other = downloads.iter().any(|other| {
                    other.id != id
                        && ((other.torrent_id == Some(torrent_id)
                            && entry_needs_torrent(other, now))
                            || (other.torrent_id.is_none()
                                && other.state == DownloadState::Starting
                                && same_torrent(&other.url, &url)))
                });
                (desired_files(&downloads, torrent_id), was_paused && !has_other)
            };

            if let Err(error) = self.torrent.update_files(&torrent_id, &files).await {
                tracing::warn!(
                    torrent = torrent_id.raw(),
                    "Could not update selected files after resume: {error:#}"
                );
            }
            if needs_resume {
                self.torrent.resume(&torrent_id).await?;
            }

            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
            return Ok(());
        }

        // A restored entry has no live torrent yet. Re-add it on demand.
        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                entry.state = DownloadState::Starting;
                entry.paused_at = None;
                entry.error = None;
                entry.pending_add = true;
                entry.last_progress_at = Instant::now();
                entry.last_recovery_at = None;
                if kind.is_streaming() && background {
                    entry.background_download = true;
                    entry.stream_lease = Some(Instant::now());
                }
            }
        }
        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();

        let config = self.config();
        let download_root = match &output_subfolder {
            Some(folder) => config.download_dir.join(folder),
            None => config.download_dir.clone(),
        };
        let cache_root = match &output_subfolder {
            Some(folder) => config.session_path.join(folder),
            None => config.session_path.clone(),
        };
        let output_dir = if !kind.is_streaming()
            && !file_names.iter().all(|name| download_root.join(name).exists())
            && file_names.iter().all(|name| cache_root.join(name).exists())
        {
            cache_root
        } else {
            download_root
        };
        if kind.is_streaming() {
            let mut extra_indices: Vec<usize> = subtitles.iter().map(|track| track.index).collect();
            if let Some(lookahead) = lookahead_file_index {
                extra_indices.push(lookahead);
                extra_indices.sort_unstable();
                extra_indices.dedup();
            }
            self.spawn_stream_add(id, url, file_index, extra_indices, output_subfolder);
        } else {
            let _ = output_dir;
            self.spawn_download_add(id, url, file_indices, output_subfolder);
        }

        Ok(())
    }

    pub(super) fn stop_all_seeding(&self) {
        let mut updates: Vec<(TorrentId, Vec<usize>, bool)> = Vec::new();
        let mut pending_cancels = Vec::new();
        let mut changed = false;
        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let mut affected = HashMap::new();
            for entry in downloads.iter_mut() {
                if entry.seeding {
                    if entry.torrent_id.is_none() && entry.state == DownloadState::Starting {
                        pending_cancels.push(entry.id);
                        entry.pending_add = false;
                    }
                    entry.seeding = false;
                    entry.state = DownloadState::Completed;
                    entry.paused_at = None;
                    entry.upload_speed = 0;
                    changed = true;
                    if let Some(torrent_id) = entry.torrent_id {
                        affected.entry(torrent_id).or_insert_with(|| entry.url.clone());
                    }
                }
            }
            for (torrent_id, url) in affected {
                let has_pending = downloads.iter().any(|entry| {
                    entry.torrent_id.is_none()
                        && entry.state == DownloadState::Starting
                        && same_torrent(&entry.url, &url)
                });
                updates.push((torrent_id, desired_files(&downloads, torrent_id), !has_pending));
            }
        }
        if !changed {
            return;
        }
        if !pending_cancels.is_empty() {
            let mut cancelled = self.cancelled.lock().unwrap_or_else(|e| e.into_inner());
            for id in pending_cancels {
                cancelled.insert(id);
            }
        }
        for (torrent_id, files, can_pause) in updates {
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                let result = if files.is_empty() && can_pause {
                    torrent.pause(&torrent_id).await
                } else {
                    torrent.update_files(&torrent_id, &files).await
                };
                if let Err(error) = result {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not stop seeding torrent: {error:#}"
                    );
                }
            }));
        }
        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();
    }

    pub(super) fn spawn_stream_add(
        &self,
        id: DownloadId,
        url: String,
        file_index: usize,
        extra_indices: Vec<usize>,
        output_subfolder: Option<String>,
    ) {
        let config = self.config();
        let output_dir = match output_subfolder {
            Some(folder) => Some(config.download_dir.join(folder)),
            None => None,
        };
        let torrent = self.torrent.clone();
        let tx = self.internal_tx.clone();
        let op_lock = self.torrent_op_lock(&url);
        self.spawner.spawn(Box::pin(async move {
            for attempt in 0..ADD_MAX_ATTEMPTS {
                let result = {
                    let _guard = op_lock.clone().lock_owned().await;
                    match output_dir.as_deref() {
                        Some(dir) => {
                            tokio::time::timeout(
                                ADD_TIMEOUT,
                                torrent.download_with_extra_to_folder(
                                    &url,
                                    file_index,
                                    &extra_indices,
                                    dir,
                                ),
                            )
                            .await
                        }
                        None => {
                            tokio::time::timeout(
                                ADD_TIMEOUT,
                                torrent.download_with_extra(&url, file_index, &extra_indices),
                            )
                            .await
                        }
                    }
                };
                match result {
                    Ok(Ok(torrent_id)) => {
                        let path = routes::api_stream_path(torrent_id.raw(), file_index);
                        let _ = tx.send(InternalEvent::Ready {
                            id,
                            torrent_id,
                            stream_path: Some(path),
                        });
                        return;
                    }
                    Ok(Err(error)) => {
                        let _ = tx.send(InternalEvent::Failed {
                            id,
                            message: format!("Stream failed: {error}"),
                        });
                        return;
                    }
                    Err(_) if attempt + 1 < ADD_MAX_ATTEMPTS => {
                        tokio::time::sleep(ADD_RETRY_DELAY * (attempt + 1)).await;
                    }
                    Err(_) => {
                        let _ = tx.send(InternalEvent::Failed {
                            id,
                            message: "Stream failed: timed out adding torrent".to_owned(),
                        });
                        return;
                    }
                }
            }
        }));
    }

    pub(super) fn spawn_download_add(
        &self,
        id: DownloadId,
        url: String,
        file_indices: Vec<usize>,
        output_subfolder: Option<String>,
    ) {
        let config = self.config();
        let output_dir = match output_subfolder {
            Some(folder) => config.download_dir.join(folder),
            None => config.download_dir.clone(),
        };
        let torrent = self.torrent.clone();
        let tx = self.internal_tx.clone();
        let op_lock = self.torrent_op_lock(&url);
        self.spawner.spawn(Box::pin(async move {
            for attempt in 0..ADD_MAX_ATTEMPTS {
                let result = {
                    let _guard = op_lock.clone().lock_owned().await;
                    tokio::time::timeout(
                        ADD_TIMEOUT,
                        torrent.download_to_folder(&url, &file_indices, &output_dir),
                    )
                    .await
                };
                match result {
                    Ok(Ok(torrent_id)) => {
                        let _ = tx.send(InternalEvent::Ready { id, torrent_id, stream_path: None });
                        return;
                    }
                    Ok(Err(error)) => {
                        let _ = tx.send(InternalEvent::Failed {
                            id,
                            message: format!("Download failed: {error}"),
                        });
                        return;
                    }
                    Err(_) if attempt + 1 < ADD_MAX_ATTEMPTS => {
                        tokio::time::sleep(ADD_RETRY_DELAY * (attempt + 1)).await;
                    }
                    Err(_) => {
                        let _ = tx.send(InternalEvent::Failed {
                            id,
                            message: "Download failed: timed out adding torrent".to_owned(),
                        });
                        return;
                    }
                }
            }
        }));
    }

    pub(super) fn spawn_seeding_add(
        &self,
        id: DownloadId,
        url: String,
        file_indices: Vec<usize>,
        output_subfolder: Option<String>,
    ) {
        self.spawn_download_add(id, url, file_indices, output_subfolder);
    }

    pub async fn set_seeding(&self, id: DownloadId, enabled: bool) -> GatewayResult<()> {
        let (torrent_id, files, url, file_indices, output_subfolder, cancel_pending, can_pause) = {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let index = downloads
                .iter()
                .position(|entry| entry.id == id)
                .ok_or(GatewayError::DownloadNotFound)?;
            let mut cancel_pending = false;
            {
                let entry = &mut downloads[index];
                if entry.kind.is_streaming() || entry.state == DownloadState::Failed {
                    return Err(GatewayError::NotAStream);
                }
                if enabled && entry.downloaded < entry.total_size && entry.progress < 1.0 {
                    return Err(GatewayError::StreamNotReady);
                }
                if enabled && entry.seeding && entry.state == DownloadState::Starting {
                    return Ok(());
                }
                if !enabled && entry.torrent_id.is_none() && entry.state == DownloadState::Starting
                {
                    entry.seeding = false;
                    entry.state = DownloadState::Completed;
                    entry.paused_at = None;
                    entry.upload_speed = 0;
                    entry.pending_add = false;
                    cancel_pending = true;
                } else {
                    entry.seeding = enabled;
                    if !enabled && entry.state == DownloadState::Completed {
                        entry.upload_speed = 0;
                    }
                }
            }
            let torrent_id = downloads[index].torrent_id;
            let url = downloads[index].url.clone();
            let files = if cancel_pending {
                Vec::new()
            } else {
                torrent_id
                    .map(|torrent_id| desired_files(&downloads, torrent_id))
                    .unwrap_or_default()
            };
            let can_pause = !downloads.iter().any(|entry| {
                entry.id != id
                    && entry.torrent_id.is_none()
                    && entry.state == DownloadState::Starting
                    && same_torrent(&entry.url, &url)
            });
            (
                torrent_id,
                files,
                url,
                downloads[index].file_indices.clone(),
                downloads[index].output_subfolder.clone(),
                cancel_pending,
                can_pause,
            )
        };
        if cancel_pending {
            self.cancelled.lock().unwrap_or_else(|e| e.into_inner()).insert(id);
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
            return Ok(());
        }
        if let Some(torrent_id) = torrent_id {
            if files.is_empty() && can_pause {
                if let Err(error) = self.torrent.pause(&torrent_id).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not pause seeding torrent: {error:#}"
                    );
                }
            } else {
                if let Err(error) = self.torrent.update_files(&torrent_id, &files).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not update seeding files: {error:#}"
                    );
                }
                if enabled && let Err(error) = self.torrent.resume(&torrent_id).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not resume seeding torrent: {error:#}"
                    );
                }
            }
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
            return Ok(());
        }
        if !enabled {
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
            return Ok(());
        }
        // Restored completed entry: re-add the torrent to seed the existing file.
        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                entry.state = DownloadState::Starting;
                entry.paused_at = None;
                entry.seeding = true;
                entry.pending_add = true;
                entry.error = None;
            }
        }
        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();
        let revived = self.cancelled.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if !revived {
            self.spawn_seeding_add(id, url, file_indices, output_subfolder);
        }
        Ok(())
    }

    /// Remove a download entry and best-effort delete its files from disk.
    pub async fn remove_download_with_files(&self, id: DownloadId) -> GatewayResult<()> {
        let (info, others) = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            let Some(target) = downloads.iter().find(|entry| entry.id == id) else {
                return Ok(());
            };
            let info = (
                target.url.clone(),
                target.torrent_name.clone(),
                target.file_names.clone(),
                target.output_subfolder.clone(),
            );
            let others = downloads
                .iter()
                .filter(|entry| entry.id != id)
                .map(|entry| {
                    (
                        entry.torrent_name.clone(),
                        entry.file_names.clone(),
                        entry.output_subfolder.clone(),
                    )
                })
                .collect::<Vec<_>>();
            (info, others)
        };
        let (url, torrent_name, file_names, output_subfolder) = info;
        // Remove/stop the engine handle before deleting files so an active
        // transfer cannot race the cleanup or recreate files in the folder.
        self.remove_download(id).await?;
        let config = self.config();
        let mut deleted = Vec::new();
        for name in &file_names {
            let mut removed = false;
            let candidates = download_output_candidates(
                &config.download_dir,
                &config.session_path,
                &torrent_name,
                std::slice::from_ref(name),
                output_subfolder.as_deref(),
            );
            let targets = existing_output_paths(
                &candidates,
                &[config.download_dir.as_path(), config.session_path.as_path()],
            );
            for (path, root) in targets {
                removed |= remove_output_file(&path, &root);
            }
            if removed {
                deleted.push(name.clone());
            }
        }
        let folder_removed =
            cleanup_download_folders(&config, &torrent_name, output_subfolder.as_deref(), &others);
        if !deleted.is_empty() || folder_removed {
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
            for name in &deleted {
                self.history.mark_deleted(&url, name);
            }
            let session_changed = {
                let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                match guard.as_mut() {
                    Some(session) if same_torrent(&session.url, &url) => {
                        session.watched_files.retain(|name| !deleted.contains(name));
                        session.downloaded_files.retain(|name| !deleted.contains(name));
                        session.downloading_files.retain(|name| !deleted.contains(name));
                        true
                    }
                    _ => false,
                }
            };
            if session_changed {
                self.emit(GatewayEvent::SessionChanged);
            }
        }
        Ok(())
    }

    pub async fn remove_download(&self, id: DownloadId) -> GatewayResult<()> {
        let entry = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            downloads.iter().find(|entry| entry.id == id).map(|entry| {
                (entry.torrent_id, entry.url.clone(), entry.file_names.clone(), entry.pending_add)
            })
        };
        let Some((torrent_id, url, file_names, pending_add)) = entry else {
            return Ok(());
        };

        let selection_update = if let Some(torrent_id) = torrent_id {
            let (has_references, files) = {
                let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                downloads.retain(|entry| entry.id != id);
                (
                    torrent_has_references(&downloads, torrent_id),
                    desired_files(&downloads, torrent_id),
                )
            };
            if has_references {
                Some((torrent_id, files))
            } else {
                if let Err(error) = self.torrent.remove(&torrent_id, false).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not remove torrent: {error:#}"
                    );
                }
                None
            }
        } else {
            // The add task may still be running. Remember the id so the
            // eventual Ready event can remove the engine torrent.
            if pending_add {
                self.cancelled.lock().unwrap_or_else(|e| e.into_inner()).insert(id);
            }
            self.downloads
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .retain(|entry| entry.id != id);
            None
        };

        if let Some((torrent_id, files)) = selection_update {
            let result = if files.is_empty() {
                self.torrent.pause(&torrent_id).await
            } else {
                self.torrent.update_files(&torrent_id, &files).await
            };
            if let Err(error) = result {
                tracing::warn!(
                    torrent = torrent_id.raw(),
                    "Could not update selected files after removal: {error:#}"
                );
            }
        }

        let session_changed = {
            let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                Some(session) if same_torrent(&session.url, &url) => {
                    let before = session.downloading_files.len();
                    session.downloading_files.retain(|name| !file_names.contains(name));
                    session.downloading_files.len() != before
                }
                _ => false,
            }
        };
        if session_changed {
            self.emit(GatewayEvent::SessionChanged);
        }

        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();
        Ok(())
    }
}
