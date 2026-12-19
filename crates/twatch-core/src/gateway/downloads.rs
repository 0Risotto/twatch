use super::*;

impl Gateway {
    // ── Downloads ────────────────────────────────────────────────────

    /// Start downloading one file for streaming.
    pub fn watch_file(&self, index: usize) -> GatewayResult<DownloadSnapshot> {
        let (url, torrent_name, file, subtitles, queue) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_ref().ok_or(GatewayError::NoSession)?;
            let file = session.files.get(index).ok_or(GatewayError::FileNotFound)?.clone();
            let subtitles = collect_subtitles(&session.files);
            let queue = playable_queue(&session.files);
            (session.url.clone(), session.name.clone(), file, subtitles, queue)
        };
        // Opening the same file again should reuse the live stream instead of
        // creating a second download, a second torrent handle, and a second
        // ffmpeg transcode for the same media.  Renewing the lease also
        // re-selects the file after another episode took the shared selection.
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
                downloads[index].touch_stream();
                if was_paused {
                    downloads[index].state = DownloadState::Streaming;
                }
                Some((downloads[index].snapshot(), downloads[index].torrent_id, was_paused))
            } else {
                None
            }
        };
        if let Some((snapshot, torrent_id, was_paused)) = reused {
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
            if was_paused {
                self.emit(GatewayEvent::DownloadsChanged);
                self.persist_downloads();
            }
            return Ok(snapshot);
        }

        let resume_position = self
            .history
            .history()
            .iter()
            .find(|entry| same_torrent(&entry.url, &url))
            .and_then(|entry| entry.progress.get(&file.name))
            .map(|progress| progress.position);

        let subtitle_indices: Vec<usize> = subtitles.iter().map(|track| track.index).collect();
        let lookahead_file_index = next_queue_file_index(&queue, file.index);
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
            stream_lease: Some(Instant::now()),
            stream_path: None,
            subtitles,
            error: None,
            file_index: file.index,
            file_indices: Vec::new(),
            output_subfolder: None,
            queue,
            resume_position,
            lookahead_file_index,
        };
        let snapshot = entry.snapshot();
        self.downloads.write().unwrap_or_else(|error| error.into_inner()).push(entry);
        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();

        let torrent = self.torrent.clone();
        let tx = self.internal_tx.clone();
        let file_index = file.index;
        self.spawner.spawn(Box::pin(async move {
            match torrent.download_with_extra(&url, file_index, &extra_indices).await {
                Ok(torrent_id) => {
                    let path = format!("/api/stream/{}/{}", torrent_id.raw(), file_index);
                    let _ =
                        tx.send(InternalEvent::Ready { id, torrent_id, stream_path: Some(path) });
                }
                Err(error) => {
                    let _ = tx.send(InternalEvent::Failed {
                        id,
                        message: format!("Stream failed: {error}"),
                    });
                }
            }
        }));

        Ok(snapshot)
    }

    /// Start a batch download of the selected files.
    pub fn download_files(&self, indices: &[usize]) -> GatewayResult<DownloadSnapshot> {
        let mut selected = indices.to_vec();
        selected.sort_unstable();
        selected.dedup();
        if selected.is_empty() {
            return Err(GatewayError::NoFilesSelected);
        }

        let config = self.config();
        let download_dir = config.download_dir;
        let cache_dir = config.session_path;
        let (url, torrent_name, output_dir, output_subfolder, file_names, total_size, subtitles) = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
            let session = guard.as_ref().ok_or(GatewayError::NoSession)?;
            let files: Vec<TorrentFile> =
                selected.iter().filter_map(|index| session.files.get(*index).cloned()).collect();
            if files.is_empty() {
                return Err(GatewayError::NoMatchingFiles);
            }
            let names: Vec<String> = files.iter().map(|f| f.name.clone()).collect();
            let total: u64 = files.iter().map(|f| f.size).sum();
            (
                session.url.clone(),
                session.name.clone(),
                session.download_root_dir(&download_dir),
                session.download_root().map(ToOwned::to_owned),
                names,
                total,
                collect_subtitles(&session.files),
            )
        };

        let label = if file_names.len() == 1 {
            file_names[0].clone()
        } else {
            format!("{} files", file_names.len())
        };

        // Starting the same batch again should return the existing transfer.
        if let Some(existing) =
            self.downloads.read().unwrap_or_else(|error| error.into_inner()).iter().find(|entry| {
                if entry.kind != TransferKind::Download
                    || !same_torrent(&entry.url, &url)
                    || matches!(entry.state, DownloadState::Failed)
                {
                    return false;
                }
                let mut existing_indices = entry.file_indices.clone();
                existing_indices.sort_unstable();
                existing_indices.dedup();
                if existing_indices != selected {
                    return false;
                }
                // A missing output file means the user is retrying, so let the
                // caller re-add the torrent and recheck it.
                if entry.state == DownloadState::Starting {
                    return true;
                }
                let output_root = match &entry.output_subfolder {
                    Some(folder) => download_dir.join(folder),
                    None => download_dir.clone(),
                };
                // A stream may share the same torrent handle, in which case
                // its files live under the session cache instead.
                let cache_root = match &entry.output_subfolder {
                    Some(folder) => cache_dir.join(folder),
                    None => cache_dir.clone(),
                };
                entry
                    .file_names
                    .iter()
                    .all(|name| output_root.join(name).exists() || cache_root.join(name).exists())
            })
        {
            return Ok(existing.snapshot());
        }

        let id = DownloadId::new(self.next_download_id.fetch_add(1, Ordering::SeqCst));
        let entry = DownloadEntry {
            id,
            torrent_id: None,
            torrent_name,
            label,
            file_names: file_names.clone(),
            url: url.clone(),
            progress: 0.0,
            speed: 0,
            upload_speed: 0,
            peers: 0,
            total_size,
            downloaded: 0,
            speed_ema: 0.0,
            kind: TransferKind::Download,
            state: DownloadState::Starting,
            stream_lease: None,
            stream_path: None,
            subtitles,
            error: None,
            file_index: 0,
            file_indices: selected.clone(),
            output_subfolder,
            queue: Vec::new(),
            resume_position: None,
            lookahead_file_index: None,
        };
        let snapshot = entry.snapshot();
        self.downloads.write().unwrap_or_else(|e| e.into_inner()).push(entry);
        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();

        {
            let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
            if let Some(session) = guard.as_mut() {
                session.mark_downloading(&file_names);
            }
        }
        self.emit(GatewayEvent::SessionChanged);

        let torrent = self.torrent.clone();
        let tx = self.internal_tx.clone();
        let indices = selected;
        // Deleting an already managed torrent to force a recheck would also
        // tear down a stream or another batch sharing the same handle.  Only
        // recheck when this selection is the sole consumer of the torrent.
        let shares_with_other =
            self.downloads.read().unwrap_or_else(|error| error.into_inner()).iter().any(|entry| {
                entry.id != id
                    && entry.state != DownloadState::Failed
                    && same_torrent(&entry.url, &url)
                    && !same_batch_selection(entry, &indices)
            });
        let recheck =
            !shares_with_other && file_names.iter().any(|name| !output_dir.join(name).exists());
        self.spawner.spawn(Box::pin(async move {
            match torrent.download_to_folder_rechecked(&url, &indices, &output_dir, recheck).await {
                Ok(torrent_id) => {
                    let _ = tx.send(InternalEvent::Ready { id, torrent_id, stream_path: None });
                }
                Err(error) => {
                    let _ = tx.send(InternalEvent::Failed {
                        id,
                        message: format!("Download failed: {error}"),
                    });
                }
            }
        }));

        Ok(snapshot)
    }
}
