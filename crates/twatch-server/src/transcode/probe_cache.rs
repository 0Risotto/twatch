use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::Mutex;

use crate::config::{TRANSCODE_MAX_PROBE_CACHE, TRANSCODE_PROBE_TTL};
use crate::media::bearer_header;

use super::ffmpeg::{self, Chapter, MediaProbe, probe_media};

/// A probe that still lacks a duration may become complete once the torrent
/// stream has produced enough bytes, so do not pin it for the full TTL.
const PARTIAL_PROBE_TTL: Duration = Duration::from_secs(5);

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

fn probe_ttl(probe: &MediaProbe) -> Duration {
    if probe.duration.is_some() { TRANSCODE_PROBE_TTL } else { PARTIAL_PROBE_TTL }
}

struct CachedProbe {
    probe: ffmpeg::MediaProbe,
    cached_at: Instant,
    expires_at: Instant,
}

#[derive(Default)]
pub(super) struct ProbeCache {
    entries: Mutex<HashMap<String, CachedProbe>>,
    locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl ProbeCache {
    pub(super) async fn get(&self, input_url: &str, token: Option<&str>) -> Option<MediaProbe> {
        {
            let now = Instant::now();
            let mut probes = self.entries.lock().await;
            probes.retain(|_, entry| entry.expires_at > now);
            if let Some(entry) = probes.get(input_url) {
                return Some(entry.probe.clone());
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
            let now = Instant::now();
            let mut probes = self.entries.lock().await;
            probes.retain(|_, entry| entry.expires_at > now);
            if let Some(entry) = probes.get(input_url) {
                return Some(entry.probe.clone());
            }
        }
        let auth_header = token.map(bearer_header);
        let probe = probe_media(input_url, auth_header.as_deref()).await.ok()?;
        let useful = probe.video_codec.is_some()
            || probe.duration.is_some()
            || !probe.audio.is_empty()
            || !probe.chapters.is_empty();
        if useful {
            let now = Instant::now();
            let ttl = probe_ttl(&probe);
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
                CachedProbe { probe: probe.clone(), cached_at: now, expires_at: now + ttl },
            );
        }
        Some(probe)
    }
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    #[test]
    fn uses_a_short_ttl_for_probes_without_duration() {
        let complete = MediaProbe {
            video_codec: Some("h264".to_owned()),
            duration: Some(120.0),
            ..MediaProbe::default()
        };
        assert_eq!(probe_ttl(&complete), TRANSCODE_PROBE_TTL);

        let partial = MediaProbe {
            video_codec: Some("h264".to_owned()),
            audio: vec![ffmpeg::AudioStream {
                index: 0,
                codec: Some("aac".to_owned()),
                language: None,
                title: None,
                default: true,
            }],
            ..MediaProbe::default()
        };
        assert_eq!(probe_ttl(&partial), PARTIAL_PROBE_TTL);
        assert!(PARTIAL_PROBE_TTL < TRANSCODE_PROBE_TTL);
    }

    #[tokio::test]
    async fn failed_probes_are_not_cached() {
        let cache = ProbeCache::default();
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let missing = std::env::temp_dir()
            .join(format!("twatch-missing-probe-{}-{nanos}.mkv", std::process::id()));
        let url = missing.to_string_lossy().into_owned();

        assert!(cache.get(&url, None).await.is_none());
        assert!(cache.entries.lock().await.is_empty());
    }
}
