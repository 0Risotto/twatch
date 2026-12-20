//! Default [`TorrentPort`](twatch_core::domain::torrent::ports::TorrentPort) and
//! [`StreamPort`](twatch_core::domain::torrent::ports::StreamPort) implementations.
//!
//! Wraps a librqbit `Session` with an embedded HTTP streaming server.

use anyhow::{Context, Result};
use async_trait::async_trait;
use librqbit::{AddTorrent, AddTorrentOptions, AddTorrentResponse, Session};
use shaku::{Component, Module, ModuleBuildContext};
use std::collections::HashSet;
use std::num::NonZeroU32;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use twatch_core::domain::torrent::TorrentId;
use twatch_core::domain::torrent::ports::{StreamPort, TorrentPort};
use twatch_core::domain::torrent::{TorrentInfo, TorrentStats};

/// The production torrent engine, backed by librqbit.
pub struct TorrentEngineImpl {
    pub session: Arc<Session>,
}

/// Shaku parameters for [`TorrentEngineImpl`].
#[derive(Default)]
pub struct TorrentEngineImplParameters {
    pub session: Option<Arc<Session>>,
}

impl<M: Module> Component<M> for TorrentEngineImpl {
    type Interface = dyn TorrentPort;
    type Parameters = TorrentEngineImplParameters;

    #[allow(clippy::expect_used)]
    fn build(
        _context: &mut ModuleBuildContext<M>,
        params: Self::Parameters,
    ) -> Box<Self::Interface> {
        Box::new(Self {
            session: params.session.expect("TorrentEngineImpl: session parameter required"),
        })
    }
}

#[async_trait]
impl TorrentPort for TorrentEngineImpl {
    async fn preview(&self, url: &str) -> Result<TorrentInfo> {
        let response = self
            .session
            .add_torrent(
                AddTorrent::from_url(url),
                Some(AddTorrentOptions { list_only: true, ..Default::default() }),
            )
            .await
            .context("Failed to fetch torrent metadata")?;

        match response {
            AddTorrentResponse::ListOnly(resp) => {
                let name = String::from_utf8_lossy(resp.info.name.as_deref().unwrap_or(b"Unknown"))
                    .into_owned();
                let files: Vec<twatch_core::model::TorrentFile> =
                    if let Some(files_list) = &resp.info.files {
                        files_list
                            .iter()
                            .enumerate()
                            .map(|(i, f)| twatch_core::model::TorrentFile {
                                index: i,
                                name: f
                                    .path
                                    .iter()
                                    .map(|p| String::from_utf8_lossy(p.as_ref()))
                                    .collect::<Vec<_>>()
                                    .join("/"),
                                size: f.length,
                            })
                            .collect()
                    } else if let Some(length) = resp.info.length {
                        vec![twatch_core::model::TorrentFile {
                            index: 0,
                            name: name.clone(),
                            size: length,
                        }]
                    } else {
                        vec![]
                    };
                Ok(TorrentInfo { name, files })
            }
            _ => anyhow::bail!("Expected list-only response"),
        }
    }

    async fn download(&self, url: &str, file_idx: usize) -> Result<TorrentId> {
        self.add_torrent_with_opts(url, vec![file_idx], None).await
    }

    async fn download_with_extra(
        &self,
        url: &str,
        file_idx: usize,
        extra_indices: &[usize],
    ) -> Result<TorrentId> {
        let mut indices = Vec::with_capacity(extra_indices.len() + 1);
        indices.push(file_idx);
        indices.extend_from_slice(extra_indices);
        indices.sort_unstable();
        indices.dedup();
        self.add_torrent_with_opts(url, indices, None).await
    }

    async fn download_to_folder(
        &self,
        url: &str,
        indices: &[usize],
        dir: &Path,
    ) -> Result<TorrentId> {
        self.add_torrent_with_opts(url, indices.to_vec(), Some(dir)).await
    }

    async fn download_to_folder_rechecked(
        &self,
        url: &str,
        indices: &[usize],
        dir: &Path,
        recheck: bool,
    ) -> Result<TorrentId> {
        let (id, already_managed) =
            self.add_torrent_with_managed(url, indices.to_vec(), Some(dir)).await?;
        // Fresh adds always run librqbit's initial integrity check over any
        // existing files. For an already-managed handle, deleting the torrent
        // record (not the files) and re-adding forces that same check so valid
        // partial pieces are reused instead of downloaded again.
        if recheck && already_managed {
            self.session
                .delete(librqbit::api::TorrentIdOrHash::Id(id.raw()), false)
                .await
                .context("Failed to reset torrent for recheck")?;
            return self.add_torrent_with_opts(url, indices.to_vec(), Some(dir)).await;
        }
        Ok(id)
    }

    async fn update_files(&self, id: &TorrentId, indices: &[usize]) -> Result<()> {
        let handle = self.managed_handle(id).await?;
        let only_files: HashSet<usize> = indices.iter().copied().collect();
        self.session
            .update_only_files(&handle, &only_files)
            .await
            .context("Failed to update selected files")
    }

    fn get_stats(&self, id: &TorrentId) -> Result<TorrentStats> {
        let stats = self
            .session
            .with_torrents(|torrents| {
                for (tid, h) in torrents {
                    if tid == id.raw() {
                        return Some(h.stats());
                    }
                }
                None
            })
            .context("Torrent not found")?;
        let progress = if stats.total_bytes > 0 {
            stats.progress_bytes as f64 / stats.total_bytes as f64
        } else {
            0.0
        };

        // Speeds are MiB/s as f64; peers are the live peer count.
        #[allow(clippy::cast_sign_loss, clippy::cast_possible_truncation)]
        let mib_to_bytes = |mbps: f64| (mbps * 1024.0 * 1024.0).max(0.0) as u64;
        #[allow(clippy::cast_sign_loss)]
        Ok(TorrentStats {
            progress,
            download_speed: stats
                .live
                .as_ref()
                .map(|l| mib_to_bytes(l.download_speed.mbps))
                .unwrap_or(0),
            upload_speed: stats
                .live
                .as_ref()
                .map(|l| mib_to_bytes(l.upload_speed.mbps))
                .unwrap_or(0),
            peers: stats.live.as_ref().map(|l| l.snapshot.peer_stats.live).unwrap_or(0),
            total_size: stats.total_bytes,
            downloaded: stats.progress_bytes,
            uploaded: stats.uploaded_bytes,
        })
    }

    fn get_stats_for(&self, id: &TorrentId, indices: &[usize]) -> Result<TorrentStats> {
        if indices.is_empty() {
            return self.get_stats(id);
        }
        let (stats, file_sizes) = self
            .session
            .with_torrents(|torrents| {
                for (tid, h) in torrents {
                    if tid == id.raw() {
                        let stats = h.stats();
                        let sizes = h
                            .with_metadata(|metadata| {
                                metadata.file_infos.iter().map(|file| file.len).collect::<Vec<_>>()
                            })
                            .ok();
                        return Some((stats, sizes));
                    }
                }
                None
            })
            .context("Torrent not found")?;
        let Some(file_sizes) = file_sizes else {
            return self.get_stats(id);
        };

        let mut total_size = 0_u64;
        let mut downloaded = 0_u64;
        for index in indices {
            let Some(size) = file_sizes.get(*index) else {
                continue;
            };
            total_size += size;
            downloaded += stats.file_progress.get(*index).copied().unwrap_or(0).min(*size);
        }
        if total_size == 0 {
            return self.get_stats(id);
        }

        #[allow(clippy::cast_sign_loss, clippy::cast_possible_truncation)]
        let mib_to_bytes = |mbps: f64| (mbps * 1024.0 * 1024.0).max(0.0) as u64;
        #[allow(clippy::cast_precision_loss)]
        let progress = downloaded as f64 / total_size as f64;
        Ok(TorrentStats {
            progress,
            download_speed: stats
                .live
                .as_ref()
                .map(|l| mib_to_bytes(l.download_speed.mbps))
                .unwrap_or(0),
            upload_speed: stats
                .live
                .as_ref()
                .map(|l| mib_to_bytes(l.upload_speed.mbps))
                .unwrap_or(0),
            peers: stats.live.as_ref().map(|l| l.snapshot.peer_stats.live).unwrap_or(0),
            total_size,
            downloaded,
            uploaded: stats.uploaded_bytes,
        })
    }

    fn set_upload_limit(&self, bytes_per_sec: Option<u64>) {
        let bps = bytes_per_sec
            .map(|value| value.min(u64::from(u32::MAX)) as u32)
            .and_then(NonZeroU32::new);
        self.session.ratelimits.set_upload_bps(bps);
    }

    async fn pause(&self, id: &TorrentId) -> Result<()> {
        let handle = self.managed_handle(id).await?;
        if matches!(handle.stats().state, librqbit::TorrentStatsState::Paused) {
            return Ok(());
        }
        self.session.pause(&handle).await.context("Failed to pause torrent")
    }

    async fn resume(&self, id: &TorrentId) -> Result<()> {
        let handle = self.managed_handle(id).await?;
        if matches!(handle.stats().state, librqbit::TorrentStatsState::Live) {
            return Ok(());
        }
        self.session.unpause(&handle).await.context("Failed to resume torrent")
    }

    async fn remove(&self, id: &TorrentId, delete_files: bool) -> Result<()> {
        self.session
            .delete(librqbit::api::TorrentIdOrHash::Id(id.raw()), delete_files)
            .await
            .context("Failed to remove torrent")
    }
}

/// Production [`StreamPort`] that resolves URLs on the embedded
/// HTTP streaming server.
pub struct StreamUrlProvider {
    pub http_port: u16,
}

/// Shaku parameters for [`StreamUrlProvider`].
#[derive(Default)]
pub struct StreamUrlProviderParameters {
    pub http_port: Option<u16>,
}

impl<M: Module> Component<M> for StreamUrlProvider {
    type Interface = dyn StreamPort;
    type Parameters = StreamUrlProviderParameters;

    #[allow(clippy::expect_used)]
    fn build(
        _context: &mut ModuleBuildContext<M>,
        params: Self::Parameters,
    ) -> Box<Self::Interface> {
        Box::new(Self {
            http_port: params.http_port.expect("StreamUrlProvider: http_port parameter required"),
        })
    }
}

impl StreamPort for StreamUrlProvider {
    fn stream_url(&self, id: &TorrentId, file_idx: usize) -> String {
        format!("http://127.0.0.1:{}/stream/{}/{}", self.http_port, id.raw(), file_idx)
    }
}

impl TorrentEngineImpl {
    async fn managed_handle(&self, id: &TorrentId) -> Result<Arc<librqbit::ManagedTorrent>> {
        let handle = self
            .session
            .with_torrents(|torrents| {
                for (tid, h) in torrents {
                    if tid == id.raw() {
                        return Some(h.clone());
                    }
                }
                None
            })
            .context("Torrent not found")?;
        tokio::time::timeout(std::time::Duration::from_secs(60), handle.wait_until_initialized())
            .await
            .context("Timed out waiting for torrent initialization")??;
        Ok(handle)
    }

    async fn add_torrent_with_opts(
        &self,
        url: &str,
        file_indices: Vec<usize>,
        output_dir: Option<&Path>,
    ) -> Result<TorrentId> {
        Ok(self.add_torrent_with_managed(url, file_indices, output_dir).await?.0)
    }

    async fn add_torrent_with_managed(
        &self,
        url: &str,
        file_indices: Vec<usize>,
        output_dir: Option<&Path>,
    ) -> Result<(TorrentId, bool)> {
        let only_files: HashSet<usize> = file_indices.iter().copied().collect();
        let mut opts = AddTorrentOptions {
            overwrite: true,
            only_files: Some(file_indices),
            force_tracker_interval: Some(Duration::from_secs(30)),
            peer_opts: Some(librqbit::PeerConnectionOptions {
                connect_timeout: Some(Duration::from_secs(6)),
                read_write_timeout: Some(Duration::from_secs(15)),
                keep_alive_interval: Some(Duration::from_secs(25)),
            }),
            ..Default::default()
        };

        if let Some(dir) = output_dir {
            opts.output_folder = Some(dir.display().to_string());
        }

        let response = self
            .session
            .add_torrent(AddTorrent::from_url(url), Some(opts))
            .await
            .context("Failed to add torrent")?;

        let (id, handle, already_managed) = match response {
            AddTorrentResponse::Added(id, handle) => (id, handle, false),
            AddTorrentResponse::AlreadyManaged(id, handle) => (id, handle, true),
            AddTorrentResponse::ListOnly(_) => anyhow::bail!("Unexpected list-only response"),
        };

        // If this torrent was already managed, `only_files` in the add call may
        // be ignored. Newly added torrents already received it and cannot be
        // updated until initialization completes.
        if already_managed {
            if let Err(error) = self.session.update_only_files(&handle, &only_files).await {
                tracing::warn!("Could not update only_files for torrent {id}: {error:#}");
            }
            // A paused handle is not resumed by `add_torrent`. When a new
            // transfer joins it, make sure the engine starts processing the
            // combined file selection instead of leaving it stuck paused.
            if matches!(handle.stats().state, librqbit::TorrentStatsState::Paused) {
                self.session
                    .unpause(&handle)
                    .await
                    .context("Failed to resume existing paused torrent")?;
            }
        }

        Ok((TorrentId::new(id), already_managed))
    }
}
