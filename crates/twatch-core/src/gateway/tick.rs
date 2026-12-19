use super::*;

impl Gateway {
    /// Poll the engine.  Call this from a 250 ms ticker (daemon) or a test.
    pub fn tick(&self) {
        self.expire_stream_leases();
        let ready_torrents = self.drain_internal();
        self.spawn_selection_updates(ready_torrents);

        let mut changed = false;
        let mut completed: Vec<(String, Vec<String>, String)> = Vec::new();
        let mut unseeded_completed: Vec<(TorrentId, String)> = Vec::new();
        let mut resurfaced = false;

        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            for entry in downloads.iter_mut() {
                let is_seeding = entry.state == DownloadState::Completed && entry.seeding;
                if !matches!(entry.state, DownloadState::Downloading | DownloadState::Streaming)
                    && !is_seeding
                {
                    continue;
                }
                let Some(torrent_id) = entry.torrent_id else {
                    continue;
                };
                let file_indices: &[usize] = if entry.kind.is_streaming() {
                    std::slice::from_ref(&entry.file_index)
                } else {
                    &entry.file_indices
                };
                let Ok(stats) = self.torrent.get_stats_for(&torrent_id, file_indices) else {
                    continue;
                };
                let before = (
                    entry.progress,
                    entry.speed,
                    entry.upload_speed,
                    entry.peers,
                    entry.downloaded,
                    entry.uploaded,
                );
                apply_stats(entry, &stats);
                if before
                    != (
                        entry.progress,
                        entry.speed,
                        entry.upload_speed,
                        entry.peers,
                        entry.downloaded,
                        entry.uploaded,
                    )
                {
                    changed = true;
                }

                if !entry.kind.is_streaming()
                    && !is_seeding
                    && entry.progress >= 1.0
                    && entry.state != DownloadState::Completed
                {
                    let was_seeding = entry.seeding;
                    let seed = was_seeding || self.config().seed_after_completion;
                    entry.mark_completed(seed);
                    changed = true;
                    if !entry.seeding {
                        unseeded_completed.push((torrent_id, entry.url.clone()));
                    }
                    if was_seeding {
                        resurfaced = true;
                    } else {
                        completed.push((
                            entry.url.clone(),
                            entry.file_names.clone(),
                            entry.label.clone(),
                        ));
                    }
                }
            }
        }

        if !unseeded_completed.is_empty() {
            let mut actions = Vec::new();
            {
                let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
                let now = Instant::now();
                let mut seen = HashSet::new();
                for (torrent_id, url) in unseeded_completed {
                    if !seen.insert(torrent_id) {
                        continue;
                    }
                    let has_pending = downloads.iter().any(|entry| {
                        entry.torrent_id.is_none()
                            && entry.state == DownloadState::Starting
                            && same_torrent(&entry.url, &url)
                    });
                    if torrent_needs_handle(&downloads, torrent_id, now) {
                        actions.push((torrent_id, desired_files(&downloads, torrent_id), true));
                    } else {
                        actions.push((torrent_id, Vec::new(), !has_pending));
                    }
                }
            }
            for (torrent_id, files, can_pause) in actions {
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
                            "Could not finish completed torrent: {error:#}"
                        );
                    }
                }));
            }
        }

        if changed {
            self.emit(GatewayEvent::DownloadsChanged);
        }

        let had_completed = !completed.is_empty();
        for (url, file_names, label) in completed {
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
            self.emit(GatewayEvent::DownloadsChanged);
        }
        if had_completed || resurfaced {
            // Completed or re-verified files appeared/changed under the
            // downloads root, so the local index may be stale.
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
            self.persist_downloads();
        }
    }

    fn drain_internal(&self) -> Vec<TorrentId> {
        let mut ready: Vec<(DownloadId, TorrentId, Option<String>)> = Vec::new();
        let mut failed: Vec<(DownloadId, String)> = Vec::new();
        {
            let mut rx = self.internal_rx.lock().unwrap_or_else(|e| e.into_inner());
            while let Ok(event) = rx.try_recv() {
                match event {
                    InternalEvent::Ready { id, torrent_id, stream_path } => {
                        ready.push((id, torrent_id, stream_path));
                    }
                    InternalEvent::Failed { id, message } => failed.push((id, message)),
                }
            }
        }

        let mut dirty = false;
        let mut session_dirty = false;
        let mut toasts: Vec<(ToastLevel, String)> = Vec::new();
        let mut orphaned = Vec::new();
        let mut park_torrents = Vec::new();
        let mut selection_torrents = Vec::new();
        let mut paused_ready = Vec::new();

        for (id, torrent_id, stream_path) in ready {
            let cancelled = self.cancelled.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            if cancelled {
                let (still_needed, files) = {
                    let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
                    (
                        torrent_has_references(&downloads, torrent_id),
                        desired_files(&downloads, torrent_id),
                    )
                };
                if !still_needed {
                    orphaned.push(torrent_id);
                } else if files.is_empty() {
                    park_torrents.push(torrent_id);
                } else {
                    selection_torrents.push(torrent_id);
                }
                continue;
            }
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) else {
                continue;
            };
            let was_paused = entry.state == DownloadState::Paused;
            entry.mark_ready(torrent_id, stream_path);
            selection_torrents.push(torrent_id);
            if was_paused {
                entry.state = DownloadState::Paused;
                entry.stream_lease = None;
                paused_ready.push((id, torrent_id, entry.url.clone()));
            }
            let is_streaming = entry.kind.is_streaming() && !was_paused;
            let file_names = entry.file_names.clone();
            let url = entry.url.clone();
            let label = entry.label.clone();
            drop(downloads);

            if is_streaming {
                if let Some(name) = file_names.first() {
                    self.history.mark_watched(&url, name);
                    let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                    if let Some(session) = guard.as_mut()
                        && same_torrent(&session.url, &url)
                    {
                        session.mark_watched(name);
                    }
                    session_dirty = true;
                }
                toasts.push((ToastLevel::Info, format!("Streaming: {label}")));
            }
            dirty = true;
        }

        if !paused_ready.is_empty() {
            let mut pause_torrents = HashSet::new();
            {
                let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
                let now = Instant::now();
                for (id, torrent_id, url) in paused_ready {
                    let has_pending = downloads.iter().any(|other| {
                        other.id != id
                            && ((other.torrent_id == Some(torrent_id)
                                && entry_needs_torrent(other, now))
                                || (other.torrent_id.is_none()
                                    && other.state == DownloadState::Starting
                                    && same_torrent(&other.url, &url)))
                    });
                    if !has_pending {
                        pause_torrents.insert(torrent_id);
                    }
                }
            }
            for torrent_id in pause_torrents {
                let torrent = self.torrent.clone();
                self.spawner.spawn(Box::pin(async move {
                    if let Err(error) = torrent.pause(&torrent_id).await {
                        tracing::warn!(
                            torrent = torrent_id.raw(),
                            "Could not pause torrent after startup: {error:#}"
                        );
                    }
                }));
            }
        }

        for (id, message) in failed {
            let was_cancelled =
                self.cancelled.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            let mut failed_files = Vec::new();
            let mut marked = false;
            if !was_cancelled {
                let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
                    entry.mark_failed(message.clone());
                    dirty = true;
                    marked = true;
                    if !entry.kind.is_streaming() {
                        failed_files = entry.file_names.clone();
                    }
                }
            }
            if !failed_files.is_empty() {
                let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                if let Some(session) = guard.as_mut() {
                    let before = session.downloading_files.len();
                    session.downloading_files.retain(|name| !failed_files.contains(name));
                    if session.downloading_files.len() != before {
                        session_dirty = true;
                    }
                }
            }
            if marked {
                toasts.push((ToastLevel::Error, message));
            }
        }

        for torrent_id in orphaned {
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                let _ = torrent.remove(&torrent_id, false).await;
            }));
        }
        for torrent_id in park_torrents {
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                let _ = torrent.pause(&torrent_id).await;
            }));
        }

        if dirty {
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
        }
        if session_dirty {
            self.emit(GatewayEvent::SessionChanged);
        }
        for (level, message) in toasts {
            self.emit(GatewayEvent::Toast { level, message });
        }

        selection_torrents
    }

    /// Drop player leases that stopped heartbeating.  The torrent handle and
    /// download entry stay around so the user can resume or remove them, but
    /// their files leave the shared selection.
    fn expire_stream_leases(&self) {
        let now = Instant::now();
        let mut changed = false;
        let torrents: Vec<(TorrentId, String)> = {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let mut expired = Vec::new();
            for entry in downloads.iter_mut() {
                if entry.kind.is_streaming()
                    && entry.state != DownloadState::Paused
                    && entry.stream_lease.is_some_and(|lease| {
                        now.saturating_duration_since(lease) >= STREAM_LEASE_TTL
                    })
                {
                    entry.mark_paused();
                    changed = true;
                    if let Some(torrent_id) = entry.torrent_id {
                        expired.push((torrent_id, entry.url.clone()));
                    }
                }
            }
            expired
        };
        if changed {
            self.emit(GatewayEvent::DownloadsChanged);
            self.persist_downloads();
        }
        for (torrent_id, url) in torrents {
            let (files, pause_engine) = {
                let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
                let files = desired_files(&downloads, torrent_id);
                let has_pending = downloads.iter().any(|entry| {
                    entry.torrent_id.is_none()
                        && entry.state == DownloadState::Starting
                        && same_torrent(&entry.url, &url)
                });
                let pause_engine =
                    !torrent_needs_handle(&downloads, torrent_id, now) && !has_pending;
                (files, pause_engine)
            };
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                if pause_engine {
                    if let Err(error) = torrent.pause(&torrent_id).await {
                        tracing::warn!(
                            torrent = torrent_id.raw(),
                            "Could not pause expired stream torrent: {error:#}"
                        );
                    }
                } else if let Err(error) = torrent.update_files(&torrent_id, &files).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not update selected files after lease expiry: {error:#}"
                    );
                }
            }));
        }
    }

    /// Recompute and apply the union of files each shared torrent should keep
    /// selected.  Runs in the background because the engine call is async and
    /// `tick` is synchronous.  Each task reads the latest registry when it
    /// runs, so a slower update cannot overwrite a newer one with stale files.
    pub(super) fn spawn_selection_updates(&self, torrent_ids: impl IntoIterator<Item = TorrentId>) {
        let mut seen = HashSet::new();
        for torrent_id in torrent_ids {
            if !seen.insert(torrent_id) {
                continue;
            }
            let downloads = Arc::clone(&self.downloads);
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                let files = {
                    let downloads = downloads.read().unwrap_or_else(|e| e.into_inner());
                    desired_files(&downloads, torrent_id)
                };
                if let Err(error) = torrent.update_files(&torrent_id, &files).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not update selected files: {error:#}"
                    );
                }
            }));
        }
    }

    pub(super) fn spawn_selection_update(&self, torrent_id: TorrentId) {
        self.spawn_selection_updates([torrent_id]);
    }
}
