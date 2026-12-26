use super::files::{
    download_lookup_candidates, download_output_candidates, managed_output_subfolder,
    output_subfolder_for_path,
};
use super::*;

impl Gateway {
    // ── Downloads ────────────────────────────────────────────────────

    /// Pick the output folder for a new transfer of `url`.  If another
    /// entry already uses this torrent, mirror its layout so every handle for
    /// the same info hash points at the same on-disk folder.  Only brand-new
    /// torrents adopt the managed `media/...` layout; legacy entries keep
    /// working without splitting streams and downloads across folders.
    fn transfer_output_subfolder(
        &self,
        url: &str,
        torrent_name: &str,
        legacy_subfolder: Option<String>,
    ) -> Option<String> {
        let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
        let existing = downloads
            .iter()
            .find(|entry| same_torrent(&entry.url, url) && entry.torrent_id.is_some())
            .or_else(|| downloads.iter().find(|entry| same_torrent(&entry.url, url)));
        match existing {
            Some(entry) => entry.output_subfolder.clone().or(legacy_subfolder),
            None => Some(managed_output_subfolder(url, torrent_name)),
        }
    }

    /// Start downloading one file for streaming.
    pub fn watch_file(&self, index: usize) -> GatewayResult<DownloadSnapshot> {
        self.open_stream(index, false)
    }

    /// Start warming the next episode without showing it in the downloads list
    /// yet.  The entry becomes visible if watch_file selects it before the
    /// prewarm lease expires.
    pub fn prewarm_file(&self, index: usize) -> GatewayResult<DownloadSnapshot> {
        self.open_stream(index, true)
    }

    fn open_stream(&self, index: usize, prewarm: bool) -> GatewayResult<DownloadSnapshot> {
        let (url, torrent_name, file, subtitles, queue, legacy_subfolder) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_ref().ok_or(GatewayError::NoSession)?;
            let file = session.files.get(index).ok_or(GatewayError::FileNotFound)?.clone();
            let subtitles = collect_subtitles(&session.files);
            let queue = playable_queue(&session.files);
            let legacy_subfolder = (session.files.len() > 1).then(|| session.name.clone());
            (session.url.clone(), session.name.clone(), file, subtitles, queue, legacy_subfolder)
        };
        let output_subfolder =
            self.transfer_output_subfolder(&url, &torrent_name, legacy_subfolder);
        // Opening the same file again should reuse the live stream instead of
        // creating a second download, a second torrent handle, and a second
        // ffmpeg transcode for the same media.  Renewing the lease also
        // re-selects the file after another episode took the shared selection.
        let next_index = next_queue_file_index(&queue, file.index);
        let reused = {
            let mut downloads = self.downloads.write().unwrap_or_else(|error| error.into_inner());
            if let Some(index) = downloads.iter().position(|entry| {
                entry.kind == TransferKind::Stream
                    && same_torrent(&entry.url, &url)
                    && entry.file_index == file.index
                    && !matches!(entry.state, DownloadState::Failed)
                    && (entry.state != DownloadState::Completed || entry.stream_path.is_some())
            }) {
                let was_paused = downloads[index].state == DownloadState::Paused;
                let was_prewarm = downloads[index].prewarm;
                let needs_torrent =
                    downloads[index].torrent_id.is_none() && !downloads[index].pending_add;
                let visible_changed = was_prewarm && !prewarm;
                if visible_changed {
                    downloads[index].prewarm = false;
                }
                downloads[index].touch_stream();
                downloads[index].error = None;
                if needs_torrent {
                    downloads[index].state = DownloadState::Starting;
                    downloads[index].paused_at = None;
                    downloads[index].pending_add = true;
                    downloads[index].subtitles = subtitles.clone();
                    downloads[index].queue = queue.clone();
                    downloads[index].lookahead_file_index = next_index;
                } else if was_paused {
                    downloads[index].state = DownloadState::Streaming;
                    downloads[index].paused_at = None;
                    if visible_changed {
                        downloads[index].lookahead_file_index = next_index;
                    }
                }
                Some((
                    self.download_snapshot(&downloads[index]),
                    downloads[index].torrent_id,
                    was_paused,
                    needs_torrent,
                    downloads[index].id,
                    visible_changed,
                    was_prewarm,
                    downloads[index].output_subfolder.clone(),
                ))
            } else {
                None
            }
        };
        if let Some((
            snapshot,
            torrent_id,
            was_paused,
            needs_torrent,
            id,
            visible_changed,
            was_prewarm,
            output_subfolder,
        )) = reused
        {
            if needs_torrent {
                let mut extra_indices: Vec<usize> =
                    subtitles.iter().map(|track| track.index).collect();
                if let Some(lookahead) = next_index {
                    extra_indices.push(lookahead);
                    extra_indices.sort_unstable();
                    extra_indices.dedup();
                }
                if (!prewarm && !was_prewarm) || visible_changed {
                    self.emit(GatewayEvent::DownloadsChanged);
                    self.persist_downloads();
                }
                self.spawn_stream_add(id, url, file.index, extra_indices, output_subfolder);
                return Ok(snapshot);
            }
            if let Some(torrent_id) = torrent_id {
                self.spawn_selection_update(torrent_id);
                if was_paused {
                    let torrent = self.torrent.clone();
                    self.spawner.spawn(Box::pin(async move {
                        if let Err(error) = torrent.resume(&torrent_id).await {
                            tracing::warn!(
                                torrent = torrent_id.raw(),
                                "Could not resume stream torrent: {error:#}"
                            );
                        }
                    }));
                }
            }
            if visible_changed {
                if snapshot.state == DownloadState::Streaming {
                    let name = file.name.clone();
                    self.history.mark_watched(&url, &name);
                    let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                    let mut session_dirty = false;
                    if let Some(session) = guard.as_mut()
                        && same_torrent(&session.url, &url)
                    {
                        session.mark_watched(&name);
                        session_dirty = true;
                    }
                    drop(guard);
                    if session_dirty {
                        self.emit(GatewayEvent::SessionChanged);
                    }
                    self.emit(GatewayEvent::Toast {
                        level: ToastLevel::Info,
                        message: format!("Streaming: {name}"),
                    });
                }
                self.emit(GatewayEvent::DownloadsChanged);
                self.persist_downloads();
            } else if was_paused {
                self.emit(GatewayEvent::DownloadsChanged);
                self.persist_downloads();
            }
            return Ok(snapshot);
        }

        // If this file was already downloaded locally, open the local copy
        // instead of adding the torrent again just to stream it. Restored
        // completed entries have no saved stream_path, so resolve it through
        // the library index on demand.
        let local_candidate = {
            let downloads = self.downloads.read().unwrap_or_else(|error| error.into_inner());
            downloads
                .iter()
                .find(|entry| {
                    let matches_file = match entry.kind {
                        TransferKind::Download => entry.file_indices.contains(&file.index),
                        TransferKind::Stream => entry.file_index == file.index,
                    };
                    matches_file
                        && same_torrent(&entry.url, &url)
                        && entry.state == DownloadState::Completed
                })
                .map(|entry| {
                    (
                        entry.id,
                        entry.stream_path.clone(),
                        entry.output_subfolder.clone(),
                        entry.kind,
                    )
                })
        };
        if let Some((id, existing_path, output_subfolder, kind)) = local_candidate {
            if existing_path.is_some()
                && let Some(snapshot) =
                    self.downloads().into_iter().find(|candidate| candidate.id == id.raw())
            {
                return Ok(snapshot);
            }
            let config = self.config();
            let local_exists = download_output_candidates(
                &config.download_dir,
                &config.session_path,
                &torrent_name,
                std::slice::from_ref(&file.name),
                output_subfolder.as_deref(),
            )
            .iter()
            .any(|path| path.is_file());
            if local_exists || kind.is_streaming() {
                let base = file.name.rsplit(['/', '\\']).next().unwrap_or(&file.name);
                let library_entries = self.rescan_library();
                let library_entry = library_entries
                    .iter()
                    .find(|entry| {
                        entry.size == file.size
                            && (entry.relative_path == file.name
                                || entry.relative_path.ends_with(&format!("/{}", file.name)))
                    })
                    .or_else(|| {
                        library_entries
                            .iter()
                            .find(|entry| entry.size == file.size && entry.name == base)
                    })
                    .cloned();
                if let Some(library_entry) = library_entry {
                    let snapshot = {
                        let mut downloads =
                            self.downloads.write().unwrap_or_else(|error| error.into_inner());
                        if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                            entry.stream_path = Some(library_entry.stream_path.clone());
                            Some(self.download_snapshot(entry))
                        } else {
                            None
                        }
                    };
                    if let Some(snapshot) = snapshot {
                        if !prewarm && let Some(name) = snapshot.file_names.first() {
                            self.history.mark_watched(&url, name);
                            let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                            if let Some(session) = guard.as_mut()
                                && same_torrent(&session.url, &url)
                            {
                                session.mark_watched(name);
                                drop(guard);
                                self.emit(GatewayEvent::SessionChanged);
                            }
                        }
                        self.emit(GatewayEvent::DownloadsChanged);
                        self.persist_downloads();
                        return Ok(snapshot);
                    }
                }
            }
        }

        let resume_position = self
            .history
            .history()
            .iter()
            .find(|entry| same_torrent(&entry.url, &url))
            .and_then(|entry| entry.progress.get(&file.name))
            .map(|progress| progress.position);

        let subtitle_indices: Vec<usize> = subtitles.iter().map(|track| track.index).collect();
        let lookahead_file_index = if prewarm { None } else { next_index };
        let mut extra_indices = subtitle_indices.clone();
        if let Some(lookahead) = lookahead_file_index {
            extra_indices.push(lookahead);
            extra_indices.sort_unstable();
            extra_indices.dedup();
        }
        let id = DownloadId::new(self.next_download_id.fetch_add(1, Ordering::SeqCst));
        let entry = DownloadEntry {
            id,
            torrent_id: None,
            torrent_name,
            label: file.name.clone(),
            file_names: vec![file.name.clone()],
            url: url.clone(),
            progress: 0.0,
            speed: 0,
            upload_speed: 0,
            peers: 0,
            total_size: file.size,
            downloaded: 0,
            speed_ema: 0.0,
            kind: TransferKind::Stream,
            state: DownloadState::Starting,
            origin: DownloadOrigin::Torrent,
            seeding: false,
            pending_add: true,
            prewarm,
            uploaded: 0,
            stream_lease: Some(Instant::now()),
            paused_at: None,
            stream_position: 0,
            stream_path: None,
            subtitles,
            error: None,
            file_index: file.index,
            file_indices: Vec::new(),
            output_subfolder: output_subfolder.clone(),
            queue,
            resume_position,
            lookahead_file_index,
            background_download: false,
            last_progress_at: Instant::now(),
            last_recovery_at: None,
        };
        let snapshot = self.download_snapshot(&entry);
        self.downloads.write().unwrap_or_else(|error| error.into_inner()).push(entry);
        if !prewarm {
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
        }

        self.spawn_stream_add(id, url, file.index, extra_indices, output_subfolder);

        Ok(snapshot)
    }

    /// Start downloading the selected files. Each file gets its own progress
    /// entry; files inside one torrent share the engine handle underneath.
    pub fn download_files(&self, indices: &[usize]) -> GatewayResult<Vec<DownloadSnapshot>> {
        let mut selected = indices.to_vec();
        selected.sort_unstable();
        selected.dedup();
        if selected.is_empty() {
            return Err(GatewayError::NoFilesSelected);
        }

        let config = self.config();
        let download_dir = config.download_dir.clone();
        let cache_dir = config.session_path.clone();
        let (url, torrent_name, files, subtitles, legacy_subfolder) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_ref().ok_or(GatewayError::NoSession)?;
            let files: Vec<TorrentFile> =
                selected.iter().filter_map(|index| session.files.get(*index).cloned()).collect();
            if files.is_empty() {
                return Err(GatewayError::NoMatchingFiles);
            }
            let legacy_subfolder = (session.files.len() > 1).then(|| session.name.clone());
            (
                session.url.clone(),
                session.name.clone(),
                files,
                collect_subtitles(&session.files),
                legacy_subfolder,
            )
        };
        let output_subfolder =
            self.transfer_output_subfolder(&url, &torrent_name, legacy_subfolder);
        let output_dir = match &output_subfolder {
            Some(folder) => download_dir.join(folder),
            None => download_dir.clone(),
        };

        let mut snapshots = Vec::with_capacity(files.len());
        let mut started_names = Vec::new();
        let mut completed_names = Vec::new();
        let mut changed = false;

        for file in &files {
            // Reuse a live/completed per-file entry while its output exists.
            let existing = {
                let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
                downloads
                    .iter()
                    .find(|entry| {
                        if entry.kind != TransferKind::Download
                            || !same_torrent(&entry.url, &url)
                            || matches!(entry.state, DownloadState::Failed)
                            || entry.file_indices != vec![file.index]
                        {
                            return false;
                        }
                        if matches!(entry.state, DownloadState::Starting | DownloadState::Paused) {
                            return true;
                        }
                        download_lookup_candidates(
                            &download_dir,
                            &cache_dir,
                            &entry.torrent_name,
                            std::slice::from_ref(&file.name),
                            entry.output_subfolder.as_deref(),
                        )
                        .iter()
                        .any(|path| path.exists())
                    })
                    .map(|entry| {
                        (
                            entry.id,
                            entry.state,
                            entry.pending_add,
                            entry.output_subfolder.clone(),
                            self.download_snapshot(entry),
                        )
                    })
            };
            if let Some((id, state, pending_add, entry_output_subfolder, snapshot)) = existing {
                if state != DownloadState::Paused {
                    snapshots.push(snapshot);
                    continue;
                }
                // A paused transfer with the same file should resume instead of
                // silently returning the old paused snapshot. If an add task is
                // already in flight, only mark the entry active again.
                let resumed = {
                    let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                    if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                        entry.state = DownloadState::Starting;
                        entry.paused_at = None;
                        entry.pending_add = true;
                        entry.error = None;
                        Some(self.download_snapshot(entry))
                    } else {
                        None
                    }
                };
                if let Some(snapshot) = resumed {
                    snapshots.push(snapshot);
                    started_names.push(file.name.clone());
                    changed = true;
                    if !pending_add {
                        let torrent = self.torrent.clone();
                        let tx = self.internal_tx.clone();
                        let indices = vec![file.index];
                        let url = url.clone();
                        let output_dir = match entry_output_subfolder {
                            Some(folder) => download_dir.join(folder),
                            None => download_dir.clone(),
                        };
                        let op_lock = self.torrent_op_lock(&url);
                        self.spawner.spawn(Box::pin(async move {
                            for attempt in 0..ADD_MAX_ATTEMPTS {
                                let result = {
                                    let _guard = op_lock.clone().lock_owned().await;
                                    tokio::time::timeout(
                                        ADD_TIMEOUT,
                                        torrent.download_to_folder(&url, &indices, &output_dir),
                                    )
                                    .await
                                };
                                match result {
                                    Ok(Ok(torrent_id)) => {
                                        let _ = tx.send(InternalEvent::Ready {
                                            id,
                                            torrent_id,
                                            stream_path: None,
                                        });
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
                                            message: "Download failed: timed out adding torrent"
                                                .to_owned(),
                                        });
                                        return;
                                    }
                                }
                            }
                        }));
                    }
                    continue;
                }
            }

            // If the complete file already exists locally, reuse it without
            // adding the torrent again or resetting it to the start.
            let local_complete = download_lookup_candidates(
                &download_dir,
                &cache_dir,
                &torrent_name,
                std::slice::from_ref(&file.name),
                output_subfolder.as_deref(),
            )
            .into_iter()
            .find(|path| {
                fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == file.size)
            });
            if let Some(path) = local_complete {
                let existing_output_subfolder = output_subfolder_for_path(&download_dir, &path)
                    .or_else(|| output_subfolder_for_path(&cache_dir, &path));
                let base = file.name.rsplit(['/', '\\']).next().unwrap_or(&file.name);
                let library_entries = self.rescan_library();
                let library_entry = library_entries
                    .iter()
                    .find(|entry| {
                        entry.size == file.size
                            && (entry.relative_path == file.name
                                || entry.relative_path.ends_with(&format!("/{}", file.name)))
                    })
                    .or_else(|| {
                        library_entries
                            .iter()
                            .find(|entry| entry.size == file.size && entry.name == base)
                    })
                    .cloned();
                let id = DownloadId::new(self.next_download_id.fetch_add(1, Ordering::SeqCst));
                let entry = DownloadEntry {
                    id,
                    torrent_id: None,
                    torrent_name: torrent_name.clone(),
                    label: file.name.clone(),
                    file_names: vec![file.name.clone()],
                    url: url.clone(),
                    progress: 1.0,
                    speed: 0,
                    upload_speed: 0,
                    peers: 0,
                    total_size: file.size,
                    downloaded: file.size,
                    speed_ema: 0.0,
                    kind: TransferKind::Download,
                    state: DownloadState::Completed,
                    origin: DownloadOrigin::Local,
                    seeding: false,
                    pending_add: false,
                    prewarm: false,
                    uploaded: 0,
                    stream_lease: None,
                    paused_at: None,
                    stream_position: 0,
                    stream_path: library_entry.as_ref().map(|entry| entry.stream_path.clone()),
                    // Sidecar subtitles require a live torrent handle.
                    subtitles: Vec::new(),
                    error: None,
                    file_index: file.index,
                    file_indices: vec![file.index],
                    output_subfolder: existing_output_subfolder,
                    queue: Vec::new(),
                    resume_position: None,
                    lookahead_file_index: None,
                    background_download: false,
                    last_progress_at: Instant::now(),
                    last_recovery_at: None,
                };
                let snapshot = self.download_snapshot(&entry);
                self.downloads.write().unwrap_or_else(|e| e.into_inner()).push(entry);
                snapshots.push(snapshot);
                completed_names.push(file.name.clone());
                changed = true;
                continue;
            }

            let id = DownloadId::new(self.next_download_id.fetch_add(1, Ordering::SeqCst));
            let entry = DownloadEntry {
                id,
                torrent_id: None,
                torrent_name: torrent_name.clone(),
                label: file.name.clone(),
                file_names: vec![file.name.clone()],
                url: url.clone(),
                progress: 0.0,
                speed: 0,
                upload_speed: 0,
                peers: 0,
                total_size: file.size,
                downloaded: 0,
                speed_ema: 0.0,
                kind: TransferKind::Download,
                state: DownloadState::Starting,
                origin: DownloadOrigin::Torrent,
                seeding: false,
                pending_add: true,
                prewarm: false,
                uploaded: 0,
                stream_lease: None,
                paused_at: None,
                stream_position: 0,
                stream_path: None,
                subtitles: subtitles.clone(),
                error: None,
                file_index: file.index,
                file_indices: vec![file.index],
                output_subfolder: output_subfolder.clone(),
                queue: Vec::new(),
                resume_position: None,
                lookahead_file_index: None,
                background_download: false,
                last_progress_at: Instant::now(),
                last_recovery_at: None,
            };
            let snapshot = self.download_snapshot(&entry);
            self.downloads.write().unwrap_or_else(|e| e.into_inner()).push(entry);
            snapshots.push(snapshot);
            started_names.push(file.name.clone());
            changed = true;

            let torrent = self.torrent.clone();
            let tx = self.internal_tx.clone();
            let indices = vec![file.index];
            let shares_with_other =
                self.downloads.read().unwrap_or_else(|error| error.into_inner()).iter().any(
                    |entry| {
                        entry.id != id
                            && entry.state != DownloadState::Failed
                            && same_torrent(&entry.url, &url)
                            && entry.file_indices != indices
                    },
                );
            // librqbit verifies existing files during the initial add. When
            // this selection is the only consumer of an already-managed
            // handle, ask it to reset and recheck too, without deleting data.
            let recheck = !shares_with_other;
            let url = url.clone();
            let output_dir = output_dir.clone();
            let op_lock = self.torrent_op_lock(&url);
            self.spawner.spawn(Box::pin(async move {
                for attempt in 0..ADD_MAX_ATTEMPTS {
                    let result = {
                        let _guard = op_lock.clone().lock_owned().await;
                        tokio::time::timeout(
                            ADD_TIMEOUT,
                            torrent.download_to_folder_rechecked(
                                &url,
                                &indices,
                                &output_dir,
                                recheck,
                            ),
                        )
                        .await
                    };
                    match result {
                        Ok(Ok(torrent_id)) => {
                            let _ =
                                tx.send(InternalEvent::Ready { id, torrent_id, stream_path: None });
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

        if !started_names.is_empty() || !completed_names.is_empty() {
            {
                let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                if let Some(session) = guard.as_mut()
                    && same_torrent(&session.url, &url)
                {
                    session.mark_downloading(&started_names);
                    session.mark_downloaded(&completed_names);
                }
            }
            for name in &completed_names {
                self.history.mark_downloaded(&url, name);
            }
            self.emit(GatewayEvent::SessionChanged);
        }
        if changed {
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
        }
        Ok(snapshots)
    }
}
