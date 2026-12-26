use super::*;

impl Gateway {
    #[must_use]
    pub fn history(&self) -> Vec<HistoryEntry> {
        self.history.history()
    }

    pub fn rename_history(&self, url: &str, name: &str) -> GatewayResult<()> {
        let index = self
            .history
            .history()
            .iter()
            .position(|entry| same_torrent(&entry.url, url))
            .ok_or(GatewayError::HistoryNotFound)?;
        Ok(self.history.rename_entry(index, name)?)
    }

    pub fn delete_history(&self, url: &str) -> GatewayResult<()> {
        let index = self
            .history
            .history()
            .iter()
            .position(|entry| same_torrent(&entry.url, url))
            .ok_or(GatewayError::HistoryNotFound)?;
        let removed_url = self.history.history()[index].url.clone();
        self.history.remove_entry(index)?;
        let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
        for entry in downloads.iter_mut() {
            if same_torrent(&entry.url, url) {
                entry.resume_position = None;
            }
        }
        drop(downloads);
        let prefix = format!("history:{removed_url}\0");
        self.progress_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|key, _| !key.starts_with(&prefix));
        Ok(())
    }

    /// Remove references to a deleted local file from every history entry and
    /// prune entries that no longer reference any watched/downloaded file.
    pub(super) fn forget_history_file(&self, file_name: &str) {
        let base = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
        let matches: Vec<(String, String)> = self
            .history
            .history()
            .into_iter()
            .flat_map(|entry| {
                let mut keys = std::collections::BTreeSet::new();
                for name in entry
                    .watched_files
                    .iter()
                    .chain(entry.downloaded_files.iter())
                    .chain(entry.progress.keys())
                {
                    let other = name.rsplit(['/', '\\']).next().unwrap_or(name);
                    if name == file_name || other == base {
                        keys.insert(name.clone());
                    }
                }
                keys.into_iter().map(move |key| (entry.url.clone(), key)).collect::<Vec<_>>()
            })
            .collect();
        for (url, key) in matches {
            self.history.mark_deleted(&url, &key);
        }
    }

    /// Remove several history entries, collecting missing/failed URLs.
    #[must_use]
    pub fn delete_history_entries(&self, urls: &[String]) -> DeleteReport {
        let mut report = DeleteReport::default();
        for url in urls {
            match self.delete_history(url) {
                Ok(()) => report.deleted += 1,
                Err(_) => report.failed.push(url.clone()),
            }
        }
        report
    }

    /// Clear all history records and local playback progress without touching
    /// files on disk.
    #[must_use]
    pub fn clear_history(&self) -> DeleteReport {
        let urls: Vec<String> = self.history().into_iter().map(|entry| entry.url).collect();
        let report = self.delete_history_entries(&urls);
        self.clear_all_local_progress();
        self.progress_sessions.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
        for entry in downloads.iter_mut() {
            entry.resume_position = None;
        }
        report
    }

    /// Persist the resume position for one file in the history entry.
    pub fn save_progress(&self, url: &str, file_name: &str, position: f64, duration: f64) {
        self.save_progress_with_session(url, file_name, position, duration, 0);
    }

    /// Persist progress while rejecting writes from an older playback session
    /// (for example a background tab that was left on a stale position).
    pub fn save_progress_with_session(
        &self,
        url: &str,
        file_name: &str,
        position: f64,
        duration: f64,
        session_started_at: u64,
    ) {
        if !position.is_finite() || !duration.is_finite() || position < 0.0 || duration <= 0.0 {
            return;
        }
        let position = position.min(duration);
        let session_key = if let Some(library_id) = url.strip_prefix("library:") {
            format!("library:{library_id}")
        } else {
            format!("history:{url}\0{file_name}")
        };
        if session_started_at > 0 {
            let mut sessions = self.progress_sessions.lock().unwrap_or_else(|e| e.into_inner());
            if sessions.get(&session_key).is_some_and(|current| *current > session_started_at) {
                return;
            }
            sessions.insert(session_key, session_started_at);
        }
        if let Some(library_id) = url.strip_prefix("library:") {
            self.save_local_progress(library_id, file_name, position, duration);
            return;
        }
        self.history.set_progress(url, file_name, position, duration);

        // Keep the live download snapshot in sync for a future reload without
        // broadcasting a downloads frame: progress ticks happen during playback
        // and must not rerender the whole client UI every few seconds.
        let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
        for entry in downloads.iter_mut() {
            if same_torrent(&entry.url, url)
                && entry.label == file_name
                && entry.resume_position != Some(position)
            {
                entry.resume_position = Some(position);
            }
        }
    }

    /// Clear all saved resume points for one history entry or local library item.
    pub fn reset_progress(
        &self,
        source: &str,
        url: Option<&str>,
        library_id: Option<&str>,
    ) -> GatewayResult<()> {
        match source {
            "history" => {
                let url = url.ok_or(GatewayError::HistoryNotFound)?;
                let exists =
                    self.history.history().iter().any(|entry| same_torrent(&entry.url, url));
                if !exists {
                    return Err(GatewayError::HistoryNotFound);
                }
                self.history.clear_progress(url);
                let prefix = format!("history:{url}\0");
                self.progress_sessions
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .retain(|key, _| !key.starts_with(&prefix));
                let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
                for entry in downloads.iter_mut() {
                    if same_torrent(&entry.url, url) {
                        entry.resume_position = None;
                    }
                }
                Ok(())
            }
            "library" => {
                let id = library_id.ok_or(GatewayError::FileNotFound)?;
                self.clear_local_progress(id);
                Ok(())
            }
            _ => Err(GatewayError::HistoryNotFound),
        }
    }

    /// Set or clear an explicit watched state for a history entry.
    pub fn set_history_watched(&self, url: &str, watched: bool) -> GatewayResult<()> {
        let exists = self.history.history().iter().any(|entry| same_torrent(&entry.url, url));
        if !exists {
            return Err(GatewayError::HistoryNotFound);
        }
        self.history.set_watched(url, watched);
        let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
        for entry in downloads.iter_mut() {
            if same_torrent(&entry.url, url) {
                entry.resume_position = None;
            }
        }
        Ok(())
    }
}
