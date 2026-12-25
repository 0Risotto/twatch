use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use tokio::sync::Mutex;

use crate::config::{TRANSCODE_MAX_PROBE_CACHE, TRANSCODE_PROBE_TTL};
use crate::media::bearer_header;

use super::ffmpeg::{self, Chapter, MediaProbe, probe_media};

/// One selectable audio stream in a source file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrackInfo {
    /// Audio-relative index used by ffmpeg's `0:a:{index}` mapping.
    pub index: usize,
    pub language: Option<String>,
    pub title: Option<String>,
    pub default: bool,
}

/// One named chapter marker in a source file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterInfo {
    pub start_time: f64,
    pub end_time: f64,
    pub title: Option<String>,
}

/// Source metadata collected before direct playback or transcoding.
#[derive(Debug, Clone, Default)]
pub struct MediaProbeInfo {
    pub duration: Option<f64>,
    pub audio: Vec<AudioTrackInfo>,
    pub chapters: Vec<ChapterInfo>,
}

pub(super) fn probe_info(probe: MediaProbe) -> MediaProbeInfo {
    MediaProbeInfo {
        duration: probe.duration,
        audio: probe
            .audio
            .into_iter()
            .map(|stream| AudioTrackInfo {
                index: stream.index,
                language: stream.language,
                title: stream.title,
                default: stream.default,
            })
            .collect(),
        chapters: probe
            .chapters
            .into_iter()
            .map(|Chapter { start_time, end_time, title }| ChapterInfo {
                start_time,
                end_time,
                title,
            })
            .collect(),
    }
}

struct CachedProbe {
    probe: ffmpeg::MediaProbe,
    cached_at: Instant,
}

#[derive(Default)]
pub(super) struct ProbeCache {
    entries: Mutex<HashMap<String, CachedProbe>>,
    locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl ProbeCache {
    pub(super) async fn get(&self, input_url: &str, token: Option<&str>) -> MediaProbe {
        {
            let mut probes = self.entries.lock().await;
            probes.retain(|_, entry| entry.cached_at.elapsed() < TRANSCODE_PROBE_TTL);
            if let Some(entry) = probes.get(input_url) {
                return entry.probe.clone();
            }
        }
        // Manifest, metadata, and transcode startup can all request a probe for
        // the same source at once. Serialize them so ffprobe runs once instead
        // of racing duplicate probes that delay playback startup.
        let probe_lock = {
            let mut locks = self.locks.lock().await;
            locks.entry(input_url.to_owned()).or_insert_with(|| Arc::new(Mutex::new(()))).clone()
        };
        let _probe_guard = probe_lock.lock().await;
        {
            let mut probes = self.entries.lock().await;
            probes.retain(|_, entry| entry.cached_at.elapsed() < TRANSCODE_PROBE_TTL);
            if let Some(entry) = probes.get(input_url) {
                return entry.probe.clone();
            }
        }
        let auth_header = token.map(bearer_header);
        let probe = probe_media(input_url, auth_header.as_deref()).await;
        let useful = probe.video_codec.is_some()
            || probe.duration.is_some()
            || !probe.audio.is_empty()
            || !probe.chapters.is_empty();
        if useful {
            let mut probes = self.entries.lock().await;
            while probes.len() >= TRANSCODE_MAX_PROBE_CACHE {
                let Some(oldest) = probes
                    .iter()
                    .min_by_key(|(_, entry)| entry.cached_at)
                    .map(|(key, _)| key.clone())
                else {
                    break;
                };
                probes.remove(&oldest);
            }
            probes.insert(
                input_url.to_owned(),
                CachedProbe { probe: probe.clone(), cached_at: Instant::now() },
            );
        }
        probe
    }
}
