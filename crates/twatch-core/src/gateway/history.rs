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
        Ok(self.history.remove_entry(index)?)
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

    /// Clear all history records without touching files on disk.
    #[must_use]
    pub fn clear_history(&self) -> DeleteReport {
        let urls: Vec<String> = self.history().into_iter().map(|entry| entry.url).collect();
        self.delete_history_entries(&urls)
    }

    /// Persist the resume position for one file in the history entry.
    pub fn save_progress(&self, url: &str, file_name: &str, position: f64, duration: f64) {
        if !position.is_finite() || !duration.is_finite() || position < 0.0 || duration <= 0.0 {
            return;
        }
        let position = position.min(duration);
        if let Some(library_id) = url.strip_prefix("library:") {
            self.save_local_progress(library_id, file_name, position, duration);
            return;
        }
        self.history.set_progress(url, file_name, position, duration);

        // Keep the live download snapshot in sync so a page reload can restore
        // playback without waiting for a new stream registration.
        let mut changed = false;
        {
            let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
            for entry in downloads.iter_mut() {
                if same_torrent(&entry.url, url)
                    && entry.label == file_name
                    && entry.resume_position != Some(position)
                {
                    entry.resume_position = Some(position);
                    changed = true;
                }
            }
        }
        if changed {
            self.emit(GatewayEvent::DownloadsChanged);
        }
    }
}
