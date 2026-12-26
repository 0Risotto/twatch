use std::collections::HashMap;

use super::*;

fn persisted_key(entry: &PersistedDownload) -> String {
    if entry.is_streaming {
        format!("stream:{}:{}", torrent_identity(&entry.url), entry.file_index)
    } else {
        let mut indices = entry.file_indices.clone();
        indices.sort_unstable();
        indices.dedup();
        format!("download:{}:{indices:?}", torrent_identity(&entry.url))
    }
}

impl Gateway {
    /// Write the durable download list next to the history file.
    pub(super) fn persist_downloads(&self) {
        let data: Vec<PersistedDownload> = {
            let downloads = self.downloads.read().unwrap_or_else(|e| e.into_inner());
            downloads.iter().filter(|entry| !entry.prewarm).map(DownloadEntry::persisted).collect()
        };
        if let Err(error) = self.write_state_json(GatewayStateFile::Downloads, &data) {
            tracing::error!("Failed to persist downloads: {error:#}");
        }
    }

    /// Restore the durable list as paused/completed entries on startup.
    pub fn restore_downloads(&self) {
        let config = self.config();
        let Some(contents) = self.store.read_state(GatewayStateFile::Downloads) else {
            return;
        };
        let Ok(entries) = serde_json::from_str::<Vec<PersistedDownload>>(&contents) else {
            tracing::warn!("Downloads file is corrupted; starting with an empty list");
            return;
        };
        if entries.is_empty() {
            return;
        }

        let mut seen: HashMap<String, usize> = HashMap::new();
        let mut deduped: Vec<PersistedDownload> = Vec::with_capacity(entries.len());
        for entry in entries {
            let key = persisted_key(&entry);
            if let Some(&index) = seen.get(&key) {
                if entry.id > deduped[index].id {
                    deduped[index] = entry;
                }
            } else {
                seen.insert(key, deduped.len());
                deduped.push(entry);
            }
        }

        let history = self.history.history();
        let mut downloads = self.downloads.write().unwrap_or_else(|e| e.into_inner());
        let mut resume_seeding = Vec::new();
        let mut resume_downloads = Vec::new();
        let mut resume_streams = Vec::new();
        for entry in deduped {
            if downloads.iter().any(|download| download.id == DownloadId::new(entry.id)) {
                continue;
            }
            let resume_position = history
                .iter()
                .find(|history| same_torrent(&history.url, &entry.url))
                .and_then(|history| history.progress.get(&entry.label))
                .map(|progress| progress.position);
            let completed = entry.state == DownloadState::Completed
                || (entry.total_size > 0
                    && (entry.downloaded >= entry.total_size || entry.progress >= 1.0));
            let id = DownloadId::new(entry.id);
            let lookahead_file_index = entry
                .is_streaming
                .then(|| super::next_queue_file_index(&entry.queue, entry.file_index))
                .flatten();
            let restore_seeding =
                !entry.is_streaming && entry.seeding && config.seed_after_completion;
            let active_normal = !entry.is_streaming
                && matches!(entry.state, DownloadState::Starting | DownloadState::Downloading);
            let background_stream = entry.is_streaming
                && entry.background_download
                && !completed
                && entry.state != DownloadState::Failed;
            let auto_resume = active_normal || background_stream;
            let background_download = background_stream;
            let resume_stream = entry.is_streaming && background_stream;
            let resume_download = !entry.is_streaming && active_normal;
            let seed_task = restore_seeding.then(|| {
                (id, entry.url.clone(), entry.file_indices.clone(), entry.output_subfolder.clone())
            });
            let download_task = resume_download.then(|| {
                (id, entry.url.clone(), entry.file_indices.clone(), entry.output_subfolder.clone())
            });
            let stream_task = resume_stream.then(|| {
                let mut extra_indices: Vec<usize> =
                    entry.subtitles.iter().map(|track| track.index).collect();
                extra_indices.sort_unstable();
                extra_indices.dedup();
                (
                    id,
                    entry.url.clone(),
                    entry.file_index,
                    extra_indices,
                    entry.output_subfolder.clone(),
                )
            });
            downloads.push(DownloadEntry {
                id,
                torrent_id: None,
                torrent_name: entry.torrent_name,
                label: entry.label,
                file_names: entry.file_names,
                url: entry.url,
                progress: if completed || restore_seeding {
                    1.0
                } else {
                    entry.progress.clamp(0.0, 1.0)
                },
                speed: 0,
                upload_speed: 0,
                peers: 0,
                total_size: entry.total_size,
                downloaded: if completed || restore_seeding {
                    entry.total_size
                } else {
                    entry.downloaded.min(entry.total_size)
                },
                speed_ema: 0.0,
                kind: if entry.is_streaming {
                    TransferKind::Stream
                } else {
                    TransferKind::Download
                },
                state: if restore_seeding || auto_resume {
                    DownloadState::Starting
                } else if completed {
                    DownloadState::Completed
                } else if entry.state == DownloadState::Failed {
                    DownloadState::Failed
                } else {
                    DownloadState::Paused
                },
                origin: entry.origin,
                seeding: restore_seeding,
                pending_add: restore_seeding || auto_resume,
                prewarm: false,
                uploaded: entry.uploaded,
                stream_lease: if background_download && auto_resume {
                    Some(Instant::now())
                } else {
                    None
                },
                paused_at: None,
                stream_position: 0,
                stream_path: None,
                subtitles: entry.subtitles,
                error: None,
                file_index: entry.file_index,
                file_indices: entry.file_indices,
                output_subfolder: entry.output_subfolder,
                queue: entry.queue,
                resume_position,
                lookahead_file_index,
                background_download,
                last_progress_at: Instant::now(),
                last_recovery_at: None,
            });
            if let Some(task) = seed_task {
                resume_seeding.push(task);
            }
            if let Some(task) = download_task {
                resume_downloads.push(task);
            }
            if let Some(task) = stream_task {
                resume_streams.push(task);
            }
            self.next_download_id.fetch_max(id.raw().saturating_add(1), Ordering::SeqCst);
        }
        drop(downloads);
        self.emit(GatewayEvent::DownloadsChanged);
        for (id, url, file_indices, output_subfolder) in resume_seeding {
            self.spawn_seeding_add(id, url, file_indices, output_subfolder);
        }
        for (id, url, file_indices, output_subfolder) in resume_downloads {
            self.spawn_download_add(id, url, file_indices, output_subfolder);
        }
        for (id, url, file_index, extra_indices, output_subfolder) in resume_streams {
            self.spawn_stream_add(id, url, file_index, extra_indices, output_subfolder);
        }
    }
}
