use super::*;

#[cfg(test)]
fn stream_pace_decision(ahead: &[u64], paced: bool, high: u64, low: u64) -> Option<bool> {
    if ahead.is_empty() {
        return None;
    }
    if !paced && ahead.iter().all(|bytes| *bytes >= high) {
        return Some(true);
    }
    if paced && ahead.iter().any(|bytes| *bytes <= low) {
        return Some(false);
    }
    None
}

impl Gateway {
    /// Poll the engine.  Call this from a 250 ms ticker (daemon) or a test.
    pub fn tick(&self) {
        self.expire_stream_leases();
        let ready_torrents = self.drain_internal();
        self.spawn_selection_updates(ready_torrents);

        let mut changed = false;
        let mut completed: Vec<(String, Vec<String>, String)> = Vec::new();
        let mut unseeded_completed: Vec<(TorrentId, String)> = Vec::new();
        let mut ratio_stopped: Vec<String> = Vec::new();
        let mut resurfaced = false;
        let mut recoveries: Vec<(TorrentId, String)> = Vec::new();
        let ratio_limit = self.config().seed_ratio_limit;
        let stall_timeout = Duration::from_secs(30);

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
                let now = Instant::now();
                let Ok(stats) = self.torrent.get_stats_for(&torrent_id, file_indices) else {
                    if !is_seeding
                        && matches!(
                            entry.state,
                            DownloadState::Downloading | DownloadState::Streaming
                        )
                        && entry
                            .last_recovery_at
                            .is_none_or(|at| now.saturating_duration_since(at) >= stall_timeout)
                    {
                        entry.last_recovery_at = Some(now);
                        recoveries.push((torrent_id, entry.url.clone()));
                    }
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
                if entry.downloaded != before.4
                    || entry.uploaded != before.5
                    || entry.speed > 0
                    || entry.upload_speed > 0
                {
                    entry.last_progress_at = now;
                    entry.last_recovery_at = None;
                } else if matches!(
                    entry.state,
                    DownloadState::Downloading | DownloadState::Streaming
                ) && now.saturating_duration_since(entry.last_progress_at)
                    >= stall_timeout
                    && entry
                        .last_recovery_at
                        .is_none_or(|at| now.saturating_duration_since(at) >= stall_timeout)
                {
                    entry.last_recovery_at = Some(now);
                    recoveries.push((torrent_id, entry.url.clone()));
                }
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

                if !is_seeding
                    && entry.state != DownloadState::Completed
                    && entry.is_download_finished()
                {
                    let was_seeding = entry.seeding;
                    if entry.kind.is_streaming() {
                        // Keep an active player lease alive so playback is not
                        // interrupted when the last byte arrives.  A later lease
                        // expiry/cleanup removes the engine handle without
                        // deleting the completed file.
                        let lease = entry.stream_lease;
                        entry.mark_completed(false);
                        entry.stream_lease = lease;
                        changed = true;
                        completed.push((
                            entry.url.clone(),
                            entry.file_names.clone(),
                            entry.label.clone(),
                        ));
                    } else {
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
                } else if is_seeding
                    && ratio_limit > 0.0
                    && entry.total_size > 0
                    && entry.uploaded as f64 / entry.total_size as f64 >= ratio_limit
                {
                    entry.seeding = false;
                    entry.state = DownloadState::Completed;
                    entry.paused_at = None;
                    entry.upload_speed = 0;
                    changed = true;
                    unseeded_completed.push((torrent_id, entry.url.clone()));
                    ratio_stopped.push(entry.label.clone());
                }
            }
        }

        for (torrent_id, url) in recoveries {
            let files = {
                let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
                desired_files(&downloads, torrent_id)
            };
            if files.is_empty() {
                continue;
            }
            let torrent = self.torrent.clone();
            let op_lock = self.torrent_op_lock(&url);
            self.spawner.spawn(Box::pin(async move {
                let _guard = op_lock.lock_owned().await;
                if let Err(error) = torrent.resume(&torrent_id).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not recover stalled torrent: {error:#}"
                    );
                    return;
                }
                if let Err(error) = torrent.update_files(&torrent_id, &files).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not restore stalled selection: {error:#}"
                    );
                }
            }));
        }

        self.update_stream_pacing();
        self.cleanup_idle_engines();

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
        for label in ratio_stopped {
            self.emit(GatewayEvent::Toast {
                level: ToastLevel::Info,
                message: format!("Stopped seeding at ratio limit: {label}"),
            });
        }
        if had_completed || resurfaced {
            // Completed or re-verified files appeared/changed under the
            // downloads root, so the local index may be stale.
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
            self.persist_downloads();
        }
        if changed {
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
                entry.paused_at = Some(Instant::now());
                entry.stream_lease = None;
                paused_ready.push((id, torrent_id, entry.url.clone()));
            }
            let is_streaming = entry.kind.is_streaming() && !was_paused;
            let prewarm = entry.prewarm;
            let file_names = entry.file_names.clone();
            let url = entry.url.clone();
            let label = entry.label.clone();
            drop(downloads);

            if is_streaming && !prewarm {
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
            if !prewarm {
                dirty = true;
            }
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
                let prewarm_failed = downloads
                    .iter()
                    .find(|entry| entry.id == id)
                    .is_some_and(|entry| entry.prewarm);
                if prewarm_failed {
                    downloads.retain(|entry| entry.id != id);
                } else if let Some(entry) = downloads.iter_mut().find(|entry| entry.id == id) {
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
        let mut cancel_ids = Vec::new();
        let mut completed_streams: Vec<(String, Vec<String>, String)> = Vec::new();
        let torrent_handle = self.torrent.clone();
        let torrents: Vec<(TorrentId, String)> = {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let mut expired = Vec::new();
            let mut remove_ids = Vec::new();
            for entry in downloads.iter_mut() {
                if entry.background_download {
                    continue;
                }
                if !(entry.kind.is_streaming()
                    && entry.state != DownloadState::Paused
                    && entry.stream_lease.is_some_and(|lease| {
                        now.saturating_duration_since(lease) >= STREAM_LEASE_TTL
                    }))
                {
                    continue;
                }
                if entry.state == DownloadState::Completed {
                    entry.stream_lease = None;
                    entry.paused_at = Some(now);
                    changed = true;
                    if let Some(torrent_id) = entry.torrent_id {
                        expired.push((torrent_id, entry.url.clone()));
                    }
                    continue;
                }
                if entry.prewarm {
                    remove_ids.push(entry.id);
                    if entry.pending_add {
                        cancel_ids.push(entry.id);
                    }
                    changed = true;
                    if let Some(torrent_id) = entry.torrent_id {
                        expired.push((torrent_id, entry.url.clone()));
                    }
                    continue;
                }
                if let Some(torrent_id) = entry.torrent_id
                    && let Ok(stats) = torrent_handle
                        .get_stats_for(&torrent_id, std::slice::from_ref(&entry.file_index))
                {
                    apply_stats(entry, &stats);
                }
                if entry.is_download_finished() {
                    entry.mark_completed(false);
                    entry.paused_at = Some(now);
                    changed = true;
                    completed_streams.push((
                        entry.url.clone(),
                        entry.file_names.clone(),
                        entry.label.clone(),
                    ));
                    if let Some(torrent_id) = entry.torrent_id {
                        expired.push((torrent_id, entry.url.clone()));
                    }
                } else {
                    entry.mark_paused();
                    changed = true;
                    if let Some(torrent_id) = entry.torrent_id {
                        expired.push((torrent_id, entry.url.clone()));
                    }
                }
            }
            if !remove_ids.is_empty() {
                downloads.retain(|entry| !remove_ids.contains(&entry.id));
            }
            expired
        };
        if !cancel_ids.is_empty() {
            let mut cancelled = self.cancelled.lock().unwrap_or_else(|e| e.into_inner());
            for id in cancel_ids {
                cancelled.insert(id);
            }
        }
        if !completed_streams.is_empty() {
            let mut session_dirty = false;
            for (url, file_names, label) in completed_streams {
                for name in &file_names {
                    self.history.mark_downloaded(&url, name);
                }
                {
                    let mut guard = self.session.write().unwrap_or_else(|e| e.into_inner());
                    if let Some(session) = guard.as_mut()
                        && same_torrent(&session.url, &url)
                    {
                        session.mark_downloaded(&file_names);
                        session_dirty = true;
                    }
                }
                self.emit(GatewayEvent::Toast {
                    level: ToastLevel::Success,
                    message: format!("Download complete: {label}"),
                });
            }
            if session_dirty {
                self.emit(GatewayEvent::SessionChanged);
            }
            *self.library.write().unwrap_or_else(|e| e.into_inner()) = None;
        }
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

    fn update_entry_stream_position(
        &self,
        torrent_id: TorrentId,
        file_index: usize,
        position: u64,
    ) {
        let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
        for entry in downloads.iter_mut() {
            if entry.kind.is_streaming()
                && entry.torrent_id == Some(torrent_id)
                && entry.file_index == file_index
            {
                entry.stream_position = position;
            }
        }
    }

    fn effective_stream_position(&self, torrent_id: TorrentId, file_index: usize) -> Option<u64> {
        let reads = self.stream_reads.lock().unwrap_or_else(|e| e.into_inner());
        reads
            .get(&(torrent_id.raw(), file_index))
            .and_then(|positions| positions.values().copied().max())
    }

    fn refresh_stream_position(&self, torrent_id: TorrentId, file_index: usize) {
        let position = self.effective_stream_position(torrent_id, file_index).unwrap_or(0);
        self.update_entry_stream_position(torrent_id, file_index, position);
    }

    /// Register an HTTP range reader and return its request id.
    pub fn begin_stream_read(
        &self,
        torrent_id: TorrentId,
        file_index: usize,
        position: u64,
    ) -> u64 {
        let id = self.next_stream_read_id.fetch_add(1, Ordering::SeqCst);
        {
            let mut reads = self.stream_reads.lock().unwrap_or_else(|e| e.into_inner());
            reads.entry((torrent_id.raw(), file_index)).or_default().insert(id, position);
        }
        self.refresh_stream_position(torrent_id, file_index);
        id
    }

    /// Record how many bytes an HTTP range reader has consumed.
    pub fn report_stream_read(
        &self,
        torrent_id: TorrentId,
        file_index: usize,
        read_id: u64,
        position: u64,
    ) {
        {
            let mut reads = self.stream_reads.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = reads.get_mut(&(torrent_id.raw(), file_index)) else {
                return;
            };
            if !entry.contains_key(&read_id) {
                return;
            }
            entry.insert(read_id, position);
        }
        self.refresh_stream_position(torrent_id, file_index);
    }

    /// Remove a finished/aborted HTTP range reader.
    pub fn end_stream_read(&self, torrent_id: TorrentId, file_index: usize, read_id: u64) {
        {
            let mut reads = self.stream_reads.lock().unwrap_or_else(|e| e.into_inner());
            let key = (torrent_id.raw(), file_index);
            if let Some(positions) = reads.get_mut(&key) {
                positions.remove(&read_id);
                if positions.is_empty() {
                    reads.remove(&key);
                }
            }
        }
        self.refresh_stream_position(torrent_id, file_index);
    }

    /// Pause a torrent when all active streams already have plenty of verified
    /// data buffered, and resume it again as the player consumes the buffer.
    fn update_stream_pacing(&self) {
        let now = Instant::now();
        let _stream_buffer_limits = self.stream_buffer_limits();
        let actions: Vec<(TorrentId, bool)> = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            let mut paced = self.paced_torrents.lock().unwrap_or_else(|e| e.into_inner());
            let active_ids: HashSet<TorrentId> = downloads
                .iter()
                .filter(|entry| {
                    entry.kind.is_streaming()
                        && entry.stream_lease_live(now)
                        && entry.torrent_id.is_some()
                })
                .filter_map(|entry| entry.torrent_id)
                .collect();
            paced.retain(|torrent_id| active_ids.contains(torrent_id));
            let mut actions = Vec::new();
            for torrent_id in active_ids {
                let shared_with_transfer = downloads.iter().any(|entry| {
                    entry.torrent_id == Some(torrent_id)
                        && !entry.kind.is_streaming()
                        && entry_needs_torrent(entry, now)
                });
                if shared_with_transfer {
                    paced.remove(&torrent_id);
                    continue;
                }
                // Pausing the torrent engine while a live HTTP stream is active
                // can strand the reader at the read-ahead frontier. Keep active
                // streams running; only resume torrents that an older daemon
                // version had paused for pacing.
                if paced.remove(&torrent_id) {
                    actions.push((torrent_id, false));
                }
            }
            actions
        };
        for (torrent_id, pause) in actions {
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                let result = if pause {
                    torrent.pause(&torrent_id).await
                } else {
                    torrent.resume(&torrent_id).await
                };
                if let Err(error) = result {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not adjust stream buffer pacing: {error:#}"
                    );
                }
            }));
        }
    }

    /// Remove engine handles for transfers that have been paused long enough
    /// with no active users. Entries stay in the UI and re-add on demand.
    fn cleanup_idle_engines(&self) {
        let now = Instant::now();
        let mut removals: Vec<(TorrentId, String)> = Vec::new();
        let mut changed = false;
        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            let mut idle_torrents: HashMap<TorrentId, String> = HashMap::new();
            for entry in downloads.iter_mut() {
                if entry.torrent_id.is_none()
                    || entry.seeding
                    || !matches!(entry.state, DownloadState::Paused | DownloadState::Completed)
                {
                    continue;
                }
                let paused_at = *entry.paused_at.get_or_insert(now);
                if now.saturating_duration_since(paused_at) >= IDLE_ENGINE_TTL
                    && let Some(torrent_id) = entry.torrent_id
                {
                    idle_torrents.entry(torrent_id).or_insert_with(|| entry.url.clone());
                }
            }
            for (torrent_id, url) in idle_torrents {
                let still_needed = downloads.iter().any(|entry| {
                    entry.torrent_id == Some(torrent_id) && entry_needs_torrent(entry, now)
                });
                if still_needed {
                    continue;
                }
                // Skip while a resume/add operation owns this torrent; it will
                // be picked up on a later tick if it stays idle.
                let Ok(_op_guard) = self.torrent_op_lock(&url).try_lock_owned() else {
                    continue;
                };
                for entry in downloads.iter_mut() {
                    if entry.torrent_id == Some(torrent_id) {
                        entry.torrent_id = None;
                        entry.stream_path = None;
                        changed = true;
                    }
                }
                removals.push((torrent_id, url));
            }
        }
        if !changed {
            return;
        }
        self.emit(GatewayEvent::DownloadsChanged);
        self.persist_downloads();
        for (torrent_id, url) in removals {
            let op_lock = self.torrent_op_lock(&url);
            let torrent = self.torrent.clone();
            self.spawner.spawn(Box::pin(async move {
                let _guard = op_lock.lock_owned().await;
                if let Err(error) = torrent.remove(&torrent_id, false).await {
                    tracing::warn!(
                        torrent = torrent_id.raw(),
                        "Could not remove idle torrent handle: {error:#}"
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

#[cfg(test)]
mod tests {
    use super::stream_pace_decision;

    #[test]
    fn paces_when_all_streams_are_buffered_and_resumes_at_low_water() {
        let high = 64 * 1024 * 1024;
        let low = 24 * 1024 * 1024;
        assert_eq!(stream_pace_decision(&[], false, high, low), None);
        assert_eq!(stream_pace_decision(&[high - 1], false, high, low), None);
        assert_eq!(stream_pace_decision(&[high, high], false, high, low), Some(true));
        assert_eq!(stream_pace_decision(&[low + 1], true, high, low), None);
        assert_eq!(stream_pace_decision(&[low], true, high, low), Some(false));
        // With multiple streams, any slow stream keeps the torrent active.
        assert_eq!(stream_pace_decision(&[high, low], false, high, low), None);
    }
}
