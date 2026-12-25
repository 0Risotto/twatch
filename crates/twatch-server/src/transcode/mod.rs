//! On-demand HLS transcoding for browser playback.
//!
//! Browser-friendly files still use the direct range stream.  Files that
//! Chromium cannot decode reliably (MKV/HEVC, DTS, …) are fed to a local
//! ffmpeg process and exposed as an HLS event playlist.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

mod ffmpeg;
mod validation;

use ffmpeg::{AudioStream, Chapter, playlist_ready, probe_media};
use validation::{valid_file, valid_key};

const START_TIMEOUT: Duration = Duration::from_secs(45);
const POLL_INTERVAL: Duration = Duration::from_millis(30);
const SESSION_IDLE_TTL: Duration = Duration::from_secs(90);
const CLIENT_LEASE_TTL: Duration = Duration::from_secs(120);
const FORCE_KEYFRAMES_EXPR: &str = "expr:gte(t,1+n_forced*1)";
const PROBE_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_PROBE_CACHE: usize = 256;
/// Keep the number of concurrent ffmpeg jobs bounded.  Multi-stream playback
/// can legitimately need several sessions from one torrent or across tabs;
/// older idle sessions are still evicted first.
const MAX_SESSIONS: usize = 4;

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

#[derive(Debug, Clone, PartialEq, Eq)]
enum HardwareEncoder {
    Nvenc,
    Qsv,
    Vaapi(PathBuf),
    VideoToolbox,
}

impl HardwareEncoder {
    fn input_args(&self) -> Vec<String> {
        match self {
            Self::Nvenc => vec!["-hwaccel".into(), "cuda".into()],
            Self::Vaapi(device) => vec!["-vaapi_device".into(), device.display().to_string()],
            _ => Vec::new(),
        }
    }

    fn video_args(&self) -> Vec<String> {
        match self {
            Self::Nvenc => vec![
                "-c:v".into(),
                "h264_nvenc".into(),
                "-preset".into(),
                "p1".into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                "23".into(),
                "-b:v".into(),
                "0".into(),
                "-maxrate".into(),
                "12M".into(),
                "-bufsize".into(),
                "24M".into(),
                "-forced-idr".into(),
                "1".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ],
            Self::Qsv => vec![
                "-c:v".into(),
                "h264_qsv".into(),
                "-preset".into(),
                "veryfast".into(),
                "-global_quality".into(),
                "23".into(),
                "-maxrate".into(),
                "12M".into(),
                "-bufsize".into(),
                "24M".into(),
                "-pix_fmt".into(),
                "nv12".into(),
            ],
            Self::Vaapi(_) => vec![
                "-vf".into(),
                "format=nv12,hwupload".into(),
                "-c:v".into(),
                "h264_vaapi".into(),
                "-qp".into(),
                "23".into(),
                "-maxrate".into(),
                "12M".into(),
                "-bufsize".into(),
                "24M".into(),
            ],
            Self::VideoToolbox => vec![
                "-c:v".into(),
                "h264_videotoolbox".into(),
                "-b:v".into(),
                "6M".into(),
                "-maxrate".into(),
                "12M".into(),
                "-bufsize".into(),
                "24M".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ],
        }
    }

    async fn works(&self) -> bool {
        let mut command = Command::new("ffmpeg");
        command.kill_on_drop(true);
        command.args(["-hide_banner", "-loglevel", "error"]);
        for arg in self.input_args() {
            command.arg(arg);
        }
        command.args(["-f", "lavfi", "-i", "color=c=black:s=256x256:r=10:d=0.2", "-frames:v", "2"]);
        for arg in self.video_args() {
            command.arg(arg);
        }
        command.args(["-f", "null", "-"]);
        command.stdout(Stdio::null()).stderr(Stdio::null());
        matches!(
            tokio::time::timeout(Duration::from_secs(5), command.status()).await,
            Ok(Ok(status)) if status.success()
        )
    }
}

fn first_vaapi_device() -> Option<PathBuf> {
    let entries = std::fs::read_dir("/dev/dri").ok()?;
    let mut devices: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("renderD"))
        })
        .collect();
    devices.sort();
    devices.into_iter().next()
}

fn software_video_args() -> Vec<String> {
    vec![
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "ultrafast".into(),
        "-tune".into(),
        "zerolatency".into(),
        "-crf".into(),
        "22".into(),
        "-maxrate".into(),
        "12M".into(),
        "-bufsize".into(),
        "24M".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-force_key_frames".into(),
        FORCE_KEYFRAMES_EXPR.into(),
    ]
}

fn hardware_encoder_candidates() -> Vec<HardwareEncoder> {
    let requested =
        std::env::var("TWATCH_VIDEO_ENCODER").ok().map(|value| value.to_ascii_lowercase());
    match requested.as_deref() {
        Some("libx264" | "software" | "off") => return Vec::new(),
        Some("nvenc" | "h264_nvenc") => return vec![HardwareEncoder::Nvenc],
        Some("qsv" | "h264_qsv") => return vec![HardwareEncoder::Qsv],
        Some("vaapi" | "h264_vaapi") => {
            return first_vaapi_device().map(HardwareEncoder::Vaapi).into_iter().collect();
        }
        Some("videotoolbox" | "h264_videotoolbox") => return vec![HardwareEncoder::VideoToolbox],
        _ => {}
    }
    let mut candidates = Vec::new();
    #[cfg(target_os = "macos")]
    candidates.push(HardwareEncoder::VideoToolbox);
    candidates.push(HardwareEncoder::Nvenc);
    candidates.push(HardwareEncoder::Qsv);
    if let Some(device) = first_vaapi_device() {
        candidates.push(HardwareEncoder::Vaapi(device));
    }
    candidates
}

async fn detect_hardware_encoder() -> Option<HardwareEncoder> {
    for candidate in hardware_encoder_candidates() {
        if candidate.works().await {
            tracing::info!(
                encoder = ?candidate,
                "Using hardware H.264 encoder for transcodes"
            );
            return Some(candidate);
        }
    }
    None
}

struct CachedProbe {
    probe: ffmpeg::MediaProbe,
    cached_at: Instant,
}

struct Session {
    dir: PathBuf,
    child: Child,
    duration: Option<f64>,
    start_seconds: f64,
    last_access: Instant,
    leases: HashMap<String, Instant>,
}

fn session_needs_reap(session: &mut Session) -> bool {
    let had_leases = !session.leases.is_empty();
    session.leases.retain(|_, seen| seen.elapsed() < CLIENT_LEASE_TTL);
    (had_leases && session.leases.is_empty()) || session.last_access.elapsed() >= SESSION_IDLE_TTL
}

async fn terminate_session(mut session: Session) {
    let _ = session.child.kill().await;
    let _ = session.child.wait().await;
    let _ = tokio::fs::remove_dir_all(&session.dir).await;
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.try_wait();
        let _ = self.child.start_kill();
    }
}

/// Owns ffmpeg sessions and their temporary HLS output.
pub struct TranscodeService {
    root: PathBuf,
    sessions: Mutex<HashMap<String, Session>>,
    probes: Mutex<HashMap<String, CachedProbe>>,
    probe_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    key_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    download_keys: Mutex<HashMap<u64, String>>,
    hardware_encoder: Mutex<Option<Option<HardwareEncoder>>>,
}

impl TranscodeService {
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        // Stale segments from a previous daemon are never reusable.
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::create_dir_all(&root);
        Self {
            root,
            sessions: Mutex::new(HashMap::new()),
            probes: Mutex::new(HashMap::new()),
            probe_locks: Mutex::new(HashMap::new()),
            key_locks: Mutex::new(HashMap::new()),
            download_keys: Mutex::new(HashMap::new()),
            hardware_encoder: Mutex::new(None),
        }
    }

    /// Remember which transcode key belongs to a download id so stop/lease
    /// requests still work after the download leaves the active registry.
    pub async fn remember_download_key(&self, id: u64, key: &str) {
        self.download_keys.lock().await.insert(id, key.to_owned());
    }

    pub async fn download_key(&self, id: u64) -> Option<String> {
        self.download_keys.lock().await.get(&id).cloned()
    }

    pub async fn forget_download_key(&self, id: u64) {
        self.download_keys.lock().await.remove(&id);
    }

    async fn hardware_encoder(&self) -> Option<HardwareEncoder> {
        let mut slot = self.hardware_encoder.lock().await;
        if let Some(cached) = slot.as_ref() {
            return cached.clone();
        }
        let detected = detect_hardware_encoder().await;
        *slot = Some(detected.clone());
        detected
    }

    async fn key_lock(&self, key: &str) -> Arc<Mutex<()>> {
        let mut locks = self.key_locks.lock().await;
        locks.entry(key.to_owned()).or_insert_with(|| Arc::new(Mutex::new(()))).clone()
    }

    async fn cached_probe(&self, input_url: &str, token: Option<&str>) -> ffmpeg::MediaProbe {
        {
            let mut probes = self.probes.lock().await;
            probes.retain(|_, entry| entry.cached_at.elapsed() < PROBE_TTL);
            if let Some(entry) = probes.get(input_url) {
                return entry.probe.clone();
            }
        }
        // Manifest, metadata, and transcode startup can all request a probe for
        // the same source at once. Serialize them so ffprobe runs once instead
        // of racing duplicate probes that delay playback startup.
        let probe_lock = {
            let mut locks = self.probe_locks.lock().await;
            locks.entry(input_url.to_owned()).or_insert_with(|| Arc::new(Mutex::new(()))).clone()
        };
        let _probe_guard = probe_lock.lock().await;
        {
            let mut probes = self.probes.lock().await;
            probes.retain(|_, entry| entry.cached_at.elapsed() < PROBE_TTL);
            if let Some(entry) = probes.get(input_url) {
                return entry.probe.clone();
            }
        }
        let auth_header = token.map(|token| format!("Authorization: Bearer {token}\r\n"));
        let probe = probe_media(input_url, auth_header.as_deref()).await;
        let useful = probe.video_codec.is_some()
            || probe.duration.is_some()
            || !probe.audio.is_empty()
            || !probe.chapters.is_empty();
        if useful {
            let mut probes = self.probes.lock().await;
            while probes.len() >= MAX_PROBE_CACHE {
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

    fn probe_info(probe: ffmpeg::MediaProbe) -> MediaProbeInfo {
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

    /// Start or reuse a transcode session from the beginning.
    pub async fn ensure(
        &self,
        key: &str,
        input_url: &str,
        token: Option<&str>,
        client_id: Option<&str>,
    ) -> Result<PathBuf, String> {
        self.ensure_at(key, input_url, token, client_id, 0.0).await
    }

    /// Start or reuse a transcode session beginning at `start_seconds`.
    /// Seeking restarts the session at the requested offset so completely
    /// downloaded/local files can jump anywhere without waiting for a
    /// sequential transcode to reach that timestamp.
    pub async fn ensure_at(
        &self,
        key: &str,
        input_url: &str,
        token: Option<&str>,
        client_id: Option<&str>,
        start_seconds: f64,
    ) -> Result<PathBuf, String> {
        if !valid_key(key) {
            return Err("Invalid transcode key".into());
        }
        let start_seconds =
            if start_seconds.is_finite() && start_seconds > 0.0 { start_seconds } else { 0.0 };
        let key_lock = self.key_lock(key).await;
        let _key_guard = key_lock.lock().await;
        let dir = self.root.join(key);

        // Reap stale sessions without holding the global session lock while
        // child processes are terminated or temp directories are removed.
        let stale: Vec<Session> = {
            let mut sessions = self.sessions.lock().await;
            let stale_keys: Vec<String> = sessions
                .iter_mut()
                .filter_map(|(key, session)| session_needs_reap(session).then(|| key.clone()))
                .collect();
            stale_keys.into_iter().filter_map(|key| sessions.remove(&key)).collect()
        };
        for session in stale {
            terminate_session(session).await;
        }

        let auth_header = token.map(|token| format!("Authorization: Bearer {token}\r\n"));
        let mut probe = self.cached_probe(input_url, token).await;
        if probe.video_codec.is_none() && probe.audio.is_empty() && probe.duration.is_none() {
            tokio::time::sleep(Duration::from_millis(200)).await;
            probe = self.cached_probe(input_url, token).await;
        }
        let mut start_seconds = start_seconds;
        if let Some(duration) = probe.duration
            && start_seconds > (duration - 0.5).max(0.0)
        {
            start_seconds = (duration - 0.5).max(0.0);
        }

        let existing = {
            let sessions = self.sessions.lock().await;
            sessions.get(key).map(|session| (session.dir.clone(), session.start_seconds))
        };
        if let Some((existing_dir, existing_start)) = existing {
            if (existing_start - start_seconds).abs() < 0.05 && playlist_ready(&existing_dir).await
            {
                let mut sessions = self.sessions.lock().await;
                if let Some(session) = sessions.get_mut(key) {
                    session.last_access = Instant::now();
                    if let Some(client_id) = client_id {
                        session.leases.insert(client_id.to_owned(), Instant::now());
                    }
                    return Ok(session.dir.clone());
                }
            } else {
                let old = self.sessions.lock().await.remove(key);
                if let Some(old) = old {
                    terminate_session(old).await;
                }
                let _ = tokio::fs::remove_dir_all(&existing_dir).await;
            }
        }

        loop {
            let evicted = {
                let mut sessions = self.sessions.lock().await;
                if sessions.len() < MAX_SESSIONS {
                    break;
                }
                let oldest = sessions
                    .iter()
                    .min_by_key(|(_, session)| session.last_access)
                    .map(|(key, _)| key.clone());
                oldest.and_then(|key| sessions.remove(&key))
            };
            let Some(session) = evicted else {
                break;
            };
            terminate_session(session).await;
        }

        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|error| format!("Could not create transcode directory: {error}"))?;

        let audio_only = probe.video_codec.is_none();
        if audio_only && probe.audio.is_empty() {
            let _ = tokio::fs::remove_dir_all(&dir).await;
            return Err("Could not find an audio stream to transcode".into());
        }
        let seeking = start_seconds > 0.001;
        let multi_audio = !audio_only && probe.audio.len() > 1;
        let audio_labels = if multi_audio { hls_audio_labels(&probe.audio) } else { Vec::new() };
        let log_path = dir.join("ffmpeg.log");
        let log = std::fs::File::create(&log_path)
            .map_err(|error| format!("Could not create ffmpeg log: {error}"))?;
        // H.264 sources are stream-copied from 0. On a nonzero seek they are
        // re-encoded, so allow the hardware encoder there as well.
        let copy_video = should_copy_video(probe.video_codec.as_deref(), seeking);
        let hardware = if audio_only || copy_video { None } else { self.hardware_encoder().await };
        let mut command = Command::new("ffmpeg");
        command.kill_on_drop(true);
        command.arg("-hide_banner").arg("-loglevel").arg("warning").arg("-y");
        if let Some(encoder) = &hardware {
            command.args(encoder.input_args());
        }
        // Avoid spending several seconds probing deep into the stream before
        // the first segment can be produced.
        command.args(["-analyzeduration", "2000000", "-probesize", "2000000"]);
        if let Some(header) = &auth_header {
            command.args(["-headers", header]);
        }
        if start_seconds > 0.001 {
            command.arg("-ss").arg(format!("{start_seconds:.3}"));
        }
        command.arg("-i").arg(input_url);
        if audio_only {
            command.args(["-map", "0:a:0"]);
        } else if multi_audio {
            command.args(["-map", "0:v:0"]);
            for audio in &probe.audio {
                command.args(["-map", &format!("0:a:{}", audio.index)]);
            }
        } else {
            command.args(["-map", "0:v:0", "-map", "0:a:0?"]);
        }
        command.args(["-sn", "-dn"]);

        if audio_only {
            command.args(["-vn"]);
        } else if copy_video {
            command.args(["-c:v", "copy"]);
        } else if let Some(encoder) = &hardware {
            command.args(encoder.video_args());
            command.args(["-force_key_frames", FORCE_KEYFRAMES_EXPR]);
        } else {
            command.args(software_video_args());
        }

        // Seeking with input `-ss` and stream-copied packets is not exact:
        // copied audio can start on an earlier packet/cluster and copied H.264
        // starts at the preceding keyframe. That shifts the effective HLS
        // timeline origin away from the requested offset and desyncs the
        // player clock, subtitles, and A/V. Re-encode on seek restarts so both
        // streams begin at the requested timestamp.
        let copy_audio = should_copy_audio(&probe.audio, seeking);
        if copy_audio {
            command.args(["-c:a", "copy"]);
        } else {
            command.args(["-c:a", "aac", "-b:a", "192k", "-ac", "2"]);
        }
        if multi_audio {
            command
                .args(["-max_muxing_queue_size", "1024"])
                .args([
                    "-f",
                    "hls",
                    "-hls_time",
                    "1",
                    "-hls_init_time",
                    "1",
                    "-hls_playlist_type",
                    "event",
                    "-hls_list_size",
                    "0",
                    "-hls_flags",
                    "temp_file+independent_segments",
                    "-master_pl_name",
                    "index.m3u8",
                    "-var_stream_map",
                ])
                .arg(build_var_stream_map(&probe.audio))
                .arg("-hls_segment_filename")
                .arg(dir.join("%v-seg%05d.ts"))
                .arg(dir.join("%v.m3u8"));
        } else {
            command
                .args([
                    "-f",
                    "hls",
                    "-hls_time",
                    "1",
                    "-hls_init_time",
                    "1",
                    "-hls_playlist_type",
                    "event",
                    "-hls_list_size",
                    "0",
                    "-hls_flags",
                    "temp_file+independent_segments",
                    "-hls_segment_filename",
                ])
                .arg(dir.join("seg%05d.ts"))
                .arg(dir.join("index.m3u8"));
        }
        command.stdout(Stdio::null()).stderr(Stdio::from(log));

        let child = command.spawn().map_err(|error| {
            let _ = std::fs::remove_dir_all(&dir);
            format!("Could not launch ffmpeg: {error}")
        })?;

        loop {
            let evicted = {
                let mut sessions = self.sessions.lock().await;
                if sessions.len() < MAX_SESSIONS {
                    None
                } else {
                    let oldest = sessions
                        .iter()
                        .min_by_key(|(_, session)| session.last_access)
                        .map(|(key, _)| key.clone());
                    oldest.and_then(|key| sessions.remove(&key))
                }
            };
            let Some(session) = evicted else {
                break;
            };
            terminate_session(session).await;
        }
        let mut leases = HashMap::new();
        if let Some(client_id) = client_id {
            leases.insert(client_id.to_owned(), Instant::now());
        }
        {
            let mut sessions = self.sessions.lock().await;
            sessions.insert(
                key.to_owned(),
                Session {
                    dir: dir.clone(),
                    child,
                    duration: probe.duration,
                    start_seconds,
                    last_access: Instant::now(),
                    leases,
                },
            );
        }

        let started = Instant::now();
        loop {
            if playlist_ready(&dir).await {
                if multi_audio && let Err(error) = rewrite_master_names(&dir, &audio_labels).await {
                    tracing::warn!("Could not label HLS audio tracks: {error}");
                }
                let mut sessions = self.sessions.lock().await;
                if let Some(session) = sessions.get_mut(key) {
                    session.last_access = Instant::now();
                    if let Some(client_id) = client_id {
                        session.leases.insert(client_id.to_owned(), Instant::now());
                    }
                }
                return Ok(dir);
            }

            let exit = {
                let mut sessions = self.sessions.lock().await;
                if let Some(session) = sessions.get_mut(key) {
                    match session.child.try_wait() {
                        Ok(Some(status)) => Some(Ok(status)),
                        Ok(None) => None,
                        Err(error) => Some(Err(format!("Could not check ffmpeg: {error}"))),
                    }
                } else {
                    Some(Err("Transcode session was stopped".into()))
                }
            };
            if let Some(exit) = exit {
                let _ = self.sessions.lock().await.remove(key);
                let _ = tokio::fs::remove_dir_all(&dir).await;
                return match exit {
                    Ok(status) => {
                        let log = tokio::fs::read_to_string(&log_path)
                            .await
                            .unwrap_or_else(|_| "ffmpeg exited without a log".into());
                        Err(format!("ffmpeg exited with {status}: {log}"))
                    }
                    Err(error) => Err(error),
                };
            }

            if started.elapsed() >= START_TIMEOUT {
                let _ = self.sessions.lock().await.remove(key);
                let _ = tokio::fs::remove_dir_all(&dir).await;
                return Err("Timed out waiting for ffmpeg HLS output".into());
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    /// Source duration, probed when the transcode session was created.
    pub async fn duration(&self, key: &str) -> Option<f64> {
        let sessions = self.sessions.lock().await;
        sessions.get(key)?.duration
    }

    /// Probe source metadata without starting an ffmpeg session.
    pub async fn probe(&self, input_url: &str, token: Option<&str>) -> MediaProbeInfo {
        Self::probe_info(self.cached_probe(input_url, token).await)
    }

    /// Read one HLS file.  The key must already have an active session.
    pub async fn read(&self, key: &str, file: &str) -> Option<Vec<u8>> {
        if !valid_key(key) || !valid_file(file) {
            return None;
        }
        let path = {
            let mut sessions = self.sessions.lock().await;
            let session = sessions.get_mut(key)?;
            // Reap a finished ffmpeg child so completed files do not leave zombies.
            let _ = session.child.try_wait();
            session.last_access = Instant::now();
            session.dir.join(file)
        };
        tokio::fs::read(path).await.ok()
    }

    /// Renew a client's ownership of an existing transcoder session.
    pub async fn lease(&self, key: &str, client_id: &str) -> bool {
        if !valid_key(key) || client_id.is_empty() {
            return false;
        }
        let mut sessions = self.sessions.lock().await;
        let Some(session) = sessions.get_mut(key) else {
            return false;
        };
        let now = Instant::now();
        session.leases.insert(client_id.to_owned(), now);
        session.last_access = now;
        true
    }

    /// Release one client. The ffmpeg process stops as soon as the last client leaves.
    pub async fn release(&self, key: &str, client_id: &str) {
        if !valid_key(key) || client_id.is_empty() {
            return;
        }
        let session = {
            let mut sessions = self.sessions.lock().await;
            let should_stop = if let Some(session) = sessions.get_mut(key) {
                session.leases.remove(client_id);
                session.leases.is_empty()
            } else {
                false
            };
            if should_stop { sessions.remove(key) } else { None }
        };
        if let Some(session) = session {
            terminate_session(session).await;
        }
    }

    /// Force-stop a session and remove its temporary segments.
    pub async fn stop(&self, key: &str) {
        if !valid_key(key) {
            return;
        }
        let session = { self.sessions.lock().await.remove(key) };
        if let Some(session) = session {
            terminate_session(session).await;
        }
    }

    /// Force-stop every active transcode session (used during daemon shutdown).
    pub async fn stop_all(&self) {
        let sessions: Vec<Session> = {
            let mut sessions = self.sessions.lock().await;
            sessions.drain().map(|(_, session)| session).collect()
        };
        for session in sessions {
            terminate_session(session).await;
        }
    }

    /// Kill transcodes that nobody owns or has read from for a while.
    pub async fn reap_idle(&self) {
        let stale: Vec<Session> = {
            let mut sessions = self.sessions.lock().await;
            for session in sessions.values_mut() {
                let _ = session.child.try_wait();
            }
            let stale_keys: Vec<String> = sessions
                .iter_mut()
                .filter_map(|(key, session)| session_needs_reap(session).then(|| key.clone()))
                .collect();
            stale_keys.into_iter().filter_map(|key| sessions.remove(&key)).collect()
        };
        for session in stale {
            terminate_session(session).await;
        }
    }
}

fn should_copy_video(codec: Option<&str>, seeking: bool) -> bool {
    !seeking && codec == Some("h264")
}

fn should_copy_audio(audio: &[AudioStream], seeking: bool) -> bool {
    if seeking {
        return false;
    }
    if audio.len() > 1 {
        audio.iter().all(|stream| stream.codec.as_deref() == Some("aac"))
    } else {
        audio.first().and_then(|stream| stream.codec.as_deref()) == Some("aac")
    }
}

fn build_var_stream_map(audio: &[AudioStream]) -> String {
    let default_index = audio.iter().position(|stream| stream.default).unwrap_or(0);
    let mut parts = vec!["v:0,agroup:aud,name:v0".to_owned()];
    for (position, stream) in audio.iter().enumerate() {
        let mut part = format!("a:{},agroup:aud,name:a{}", stream.index, stream.index);
        if let Some(language) = stream.language.as_deref().and_then(hls_language) {
            part.push_str(",language:");
            part.push_str(&language);
        }
        if position == default_index {
            part.push_str(",default:yes");
        }
        parts.push(part);
    }
    parts.join(" ")
}

fn hls_language(language: &str) -> Option<String> {
    let language: String =
        language.chars().filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-').collect();
    (!language.is_empty()).then_some(language)
}

fn hls_audio_labels(audio: &[AudioStream]) -> Vec<String> {
    let mut labels: Vec<String> = audio
        .iter()
        .enumerate()
        .map(|(position, stream)| {
            let title = stream.title.as_deref().map(str::trim).filter(|title| !title.is_empty());
            let language = language_label(stream.language.as_deref());
            let label = match (title, language) {
                (Some(title), Some(language)) if !title.eq_ignore_ascii_case(&language) => {
                    format!("{language} ({title})")
                }
                (Some(title), _) => title.to_owned(),
                (None, Some(language)) => language,
                (None, None) => format!("Audio {}", position + 1),
            };
            hls_name(&label)
        })
        .collect();

    let mut counts: HashMap<String, usize> = HashMap::new();
    for label in &mut labels {
        let count = counts.entry(label.clone()).or_default();
        *count += 1;
        if *count > 1 {
            *label = format!("{label} {count}");
        }
    }
    labels
}

fn language_label(code: Option<&str>) -> Option<String> {
    let code = code?.trim().to_ascii_lowercase();
    if code.is_empty() {
        return None;
    }
    let label = match code.as_str() {
        "eng" | "en" => "English",
        "jpn" | "ja" | "jp" => "Japanese",
        "spa" | "es" => "Spanish",
        "fra" | "fre" | "fr" => "French",
        "deu" | "ger" | "de" => "German",
        "ita" | "it" => "Italian",
        "por" | "pt" => "Portuguese",
        "rus" | "ru" => "Russian",
        "kor" | "ko" => "Korean",
        "zho" | "chi" | "zh" => "Chinese",
        "ara" | "ar" => "Arabic",
        "hin" | "hi" => "Hindi",
        _ => return Some(code.to_uppercase()),
    };
    Some(label.to_owned())
}

fn hls_name(value: &str) -> String {
    let mut name = String::new();
    for ch in value.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, ' ' | '-' | '_' | '(' | ')') {
            name.push(ch);
        } else {
            name.push(' ');
        }
    }
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() { "Audio".to_owned() } else { name.chars().take(60).collect() }
}

async fn rewrite_master_names(dir: &Path, labels: &[String]) -> std::io::Result<()> {
    let path = dir.join("index.m3u8");
    let text = tokio::fs::read_to_string(&path).await?;
    let mut output = String::with_capacity(text.len());
    let mut audio_index = 0usize;
    for line in text.lines() {
        if line.starts_with("#EXT-X-MEDIA:TYPE=AUDIO") {
            let label = labels
                .get(audio_index)
                .cloned()
                .unwrap_or_else(|| format!("Audio {}", audio_index + 1));
            let old = format!("NAME=\"audio_{}\"", audio_index + 1);
            let new = format!("NAME=\"{label}\"");
            output.push_str(&line.replace(&old, &new));
            audio_index += 1;
        } else {
            output.push_str(line);
        }
        output.push('\n');
    }
    let temp = dir.join("index.m3u8.tmp");
    tokio::fs::write(&temp, output).await?;
    tokio::fs::rename(&temp, &path).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static SCRATCH_SEQ: AtomicU64 = AtomicU64::new(0);

    async fn ffmpeg_available() -> bool {
        Command::new("ffmpeg")
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .is_ok_and(|status| status.success())
    }

    fn scratch_dir() -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let seq = SCRATCH_SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("twatch-transcode-{}-{nanos}-{seq}", std::process::id()))
    }

    #[test]
    fn nvenc_uses_hardware_decode_and_forced_keyframes() {
        let input = HardwareEncoder::Nvenc.input_args();
        assert!(input.windows(2).any(|pair| pair == ["-hwaccel", "cuda"]));
        let video = HardwareEncoder::Nvenc.video_args();
        assert!(video.windows(2).any(|pair| pair == ["-forced-idr", "1"]));
        assert!(video.windows(2).any(|pair| pair == ["-maxrate", "12M"]));
    }

    #[test]
    fn hardware_encoders_cap_bitrate() {
        let vaapi = HardwareEncoder::Vaapi(PathBuf::from("/dev/dri/renderD128"));
        for video in [
            HardwareEncoder::Qsv.video_args(),
            vaapi.video_args(),
            HardwareEncoder::VideoToolbox.video_args(),
        ] {
            assert!(video.windows(2).any(|pair| pair == ["-maxrate", "12M"]));
            assert!(video.windows(2).any(|pair| pair == ["-bufsize", "24M"]));
        }
    }

    #[test]
    fn software_encoder_uses_fast_preset_and_short_segments() {
        let video = software_video_args();
        assert!(video.windows(2).any(|pair| pair == ["-preset", "ultrafast"]));
        assert!(video.windows(2).any(|pair| pair == ["-tune", "zerolatency"]));
        assert!(video.windows(2).any(|pair| pair == ["-force_key_frames", FORCE_KEYFRAMES_EXPR]));
        assert_eq!(FORCE_KEYFRAMES_EXPR, "expr:gte(t,1+n_forced*1)");
    }

    #[test]
    fn disables_stream_copy_when_seeking() {
        assert!(should_copy_video(Some("h264"), false));
        assert!(!should_copy_video(Some("h264"), true));
        assert!(!should_copy_video(Some("hevc"), false));

        let aac = AudioStream {
            index: 0,
            codec: Some("aac".to_owned()),
            language: None,
            title: None,
            default: true,
        };
        assert!(should_copy_audio(std::slice::from_ref(&aac), false));
        assert!(!should_copy_audio(std::slice::from_ref(&aac), true));
        let flac = AudioStream { codec: Some("flac".to_owned()), ..aac.clone() };
        assert!(!should_copy_audio(std::slice::from_ref(&flac), false));
        assert!(!should_copy_audio(&[aac.clone(), flac.clone()], false));
        assert!(should_copy_audio(&[aac.clone(), aac], false));
    }

    #[tokio::test]
    async fn produces_hls_from_a_generated_file() {
        if !ffmpeg_available().await {
            return;
        }
        let scratch = scratch_dir();
        std::fs::create_dir_all(&scratch).expect("create scratch");
        let source = scratch.join("sample.mkv");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100",
                "-t",
                "2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
            ])
            .arg(&source)
            .status()
            .await
            .expect("run ffmpeg fixture");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }

        let service = TranscodeService::new(scratch.join("hls"));
        let result =
            service.ensure("fixture", source.to_str().expect("utf8 path"), None, None).await;
        let dir = result.expect("transcode should produce HLS");
        let playlist = std::fs::read_to_string(dir.join("index.m3u8")).expect("playlist");
        assert!(playlist.contains("#EXTINF"));
        assert!(service.duration("fixture").await.is_some_and(|duration| duration > 0.0));
        assert!(service.read("fixture", "seg00000.ts").await.is_some());

        service.stop("fixture").await;
        let _ = std::fs::remove_dir_all(scratch);
    }

    #[tokio::test]
    async fn restarts_transcode_at_requested_offset() {
        if !ffmpeg_available().await {
            return;
        }
        let scratch = scratch_dir();
        std::fs::create_dir_all(&scratch).expect("create scratch");
        let source = scratch.join("seek-sample.mka");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100",
                "-t",
                "4",
                "-c:a",
                "flac",
            ])
            .arg(&source)
            .status()
            .await
            .expect("run ffmpeg fixture");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }

        let service = TranscodeService::new(scratch.join("hls"));
        let input = source.to_str().expect("utf8 path");
        service.ensure_at("seek", input, None, None, 0.0).await.expect("start from 0");
        service.ensure_at("seek", input, None, None, 2.0).await.expect("restart at offset");
        let playlist = service.read("seek", "index.m3u8").await.expect("seek playlist");
        assert!(String::from_utf8_lossy(&playlist).contains("#EXTINF"));
        assert!(service.read("seek", "seg00000.ts").await.is_some());
        service.stop("seek").await;
        let _ = std::fs::remove_dir_all(scratch);
    }

    #[tokio::test]
    async fn releasing_the_last_client_stops_the_transcoder() {
        if !ffmpeg_available().await {
            return;
        }
        let scratch = scratch_dir();
        std::fs::create_dir_all(&scratch).expect("create scratch");
        let source = scratch.join("lease-sample.mka");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100",
                "-t",
                "2",
                "-c:a",
                "flac",
            ])
            .arg(&source)
            .status()
            .await
            .expect("run ffmpeg fixture");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }

        let service = TranscodeService::new(scratch.join("hls"));
        service
            .ensure("fixture-lease", source.to_str().expect("utf8 path"), None, Some("client-a"))
            .await
            .expect("transcode should start");
        assert!(service.lease("fixture-lease", "client-b").await);
        service.release("fixture-lease", "client-a").await;
        assert!(service.read("fixture-lease", "index.m3u8").await.is_some());
        service.release("fixture-lease", "client-b").await;
        assert!(service.read("fixture-lease", "index.m3u8").await.is_none());

        let _ = std::fs::remove_dir_all(scratch);
    }

    #[tokio::test]
    async fn produces_audio_only_hls_without_a_video_stream() {
        if !ffmpeg_available().await {
            return;
        }
        let scratch = scratch_dir();
        std::fs::create_dir_all(&scratch).expect("create scratch");
        let source = scratch.join("sample-audio.mka");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100",
                "-t",
                "2",
                "-c:a",
                "flac",
            ])
            .arg(&source)
            .status()
            .await
            .expect("run ffmpeg fixture");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }

        let service = TranscodeService::new(scratch.join("hls"));
        let dir = service
            .ensure("fixture-audio", source.to_str().expect("utf8 path"), None, None)
            .await
            .expect("audio-only transcode should produce HLS");
        let playlist = std::fs::read_to_string(dir.join("index.m3u8")).expect("playlist");
        assert!(playlist.contains("#EXTINF"));
        assert!(!playlist.contains("#EXT-X-STREAM-INF"));
        assert!(dir.join("seg00000.ts").is_file());
        assert!(service.duration("fixture-audio").await.is_some_and(|duration| duration > 0.0));

        service.stop("fixture-audio").await;
        let _ = std::fs::remove_dir_all(scratch);
    }

    #[test]
    fn rejects_invalid_session_keys_and_files() {
        assert!(valid_key("download-1"));
        assert!(!valid_key(""));
        assert!(!valid_key("../escape"));
        assert!(!valid_key(&"x".repeat(161)));

        assert!(valid_file("index.m3u8"));
        assert!(valid_file("v0.m3u8"));
        assert!(valid_file("a0.m3u8"));
        assert!(valid_file("seg00001.ts"));
        assert!(valid_file("v0-seg00001.ts"));
        assert!(valid_file("a12-seg00003.ts"));
        assert!(!valid_file("../index.m3u8"));
        assert!(!valid_file("seg00001.mp4"));
        assert!(!valid_file("nested/seg.ts"));
    }

    #[tokio::test]
    async fn playlist_waits_for_a_master_variant_and_segment() {
        let dir = scratch_dir();
        std::fs::create_dir_all(&dir).expect("create dir");

        std::fs::write(dir.join("index.m3u8"), "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv0.m3u8\n")
            .expect("write master");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(dir.join("v0.m3u8"), "#EXTM3U\n#EXTINF:4.0,\nv0-seg00000.ts\n")
            .expect("write variant");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(dir.join("v0-seg00000.ts"), b"segment").expect("write segment");
        assert!(playlist_ready(&dir).await);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn produces_multi_audio_hls_master() {
        if !ffmpeg_available().await {
            return;
        }
        let scratch = scratch_dir();
        std::fs::create_dir_all(&scratch).expect("create scratch");
        let source = scratch.join("sample-multi.mkv");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:sample_rate=44100",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-t",
                "2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-metadata:s:a:0",
                "language=eng",
                "-metadata:s:a:1",
                "language=jpn",
            ])
            .arg(&source)
            .status()
            .await
            .expect("run ffmpeg fixture");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }

        let service = TranscodeService::new(scratch.join("hls"));
        let dir = service
            .ensure("fixture-multi", source.to_str().expect("utf8 path"), None, None)
            .await
            .expect("multi-audio transcode should produce HLS");

        let master = std::fs::read_to_string(dir.join("index.m3u8")).expect("master playlist");
        assert!(master.contains("#EXT-X-STREAM-INF"));
        assert_eq!(master.matches("#EXT-X-MEDIA:TYPE=AUDIO").count(), 2);
        assert!(master.contains("NAME=\"English\""));
        assert!(master.contains("NAME=\"Japanese\""));
        assert!(dir.join("v0.m3u8").is_file());
        assert!(dir.join("a0.m3u8").is_file());
        assert!(dir.join("a1.m3u8").is_file());
        assert!(dir.join("v0-seg00000.ts").is_file());

        let probe = service.probe(source.to_str().expect("utf8 path"), None).await;
        assert_eq!(probe.audio.len(), 2);
        assert_eq!(probe.audio[0].language.as_deref(), Some("eng"));
        assert_eq!(probe.audio[1].language.as_deref(), Some("jpn"));

        service.stop("fixture-multi").await;
        let _ = std::fs::remove_dir_all(scratch);
    }

    #[tokio::test]
    async fn probes_chapters_and_caches_metadata_across_requests() {
        if !ffmpeg_available().await {
            return;
        }
        let scratch = scratch_dir();
        std::fs::create_dir_all(&scratch).expect("create scratch");
        let base = scratch.join("chapter-base.mkv");
        let source = scratch.join("chapter-source.mkv");
        let metadata = scratch.join("chapters.txt");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10",
                "-t",
                "2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&base)
            .status()
            .await
            .expect("run ffmpeg fixture");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }
        std::fs::write(
            &metadata,
            ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=Intro\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Main\n",
        )
        .expect("write chapters");
        let status = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-i"])
            .arg(&base)
            .args(["-i"])
            .arg(&metadata)
            .args(["-map_metadata", "1", "-codec", "copy"])
            .arg(&source)
            .status()
            .await
            .expect("embed chapters");
        if !status.success() {
            let _ = std::fs::remove_dir_all(&scratch);
            return;
        }

        let service = TranscodeService::new(scratch.join("hls"));
        let url = source.to_string_lossy().into_owned();
        let first = service.probe(&url, None).await;
        assert_eq!(first.chapters.len(), 2);
        assert_eq!(first.chapters[0].title.as_deref(), Some("Intro"));
        assert!(first.chapters[1].start_time >= 1.0);

        // Remove the source after the first probe: a second request must use the
        // cached metadata instead of invoking ffprobe again.
        std::fs::remove_file(&source).expect("remove source");
        let cached = service.probe(&url, None).await;
        assert_eq!(cached.chapters.len(), 2);
        assert!(cached.duration.is_some_and(|duration| duration > 0.0));

        let _ = std::fs::remove_dir_all(scratch);
    }

    #[tokio::test]
    async fn playlist_waits_for_an_extinf_and_segment() {
        let dir = scratch_dir();
        std::fs::create_dir_all(&dir).expect("create dir");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(
            dir.join("index.m3u8"),
            "#EXTM3U
",
        )
        .expect("write empty playlist");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(
            dir.join("index.m3u8"),
            "#EXTM3U
#EXTINF:4.0,
seg00000.ts
",
        )
        .expect("write playlist");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(dir.join("seg00000.ts"), b"segment").expect("write segment");
        assert!(playlist_ready(&dir).await);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn empty_or_failed_playlists_are_not_ready() {
        let dir = scratch_dir();
        std::fs::create_dir_all(&dir).expect("create dir");

        std::fs::write(
            dir.join("index.m3u8"),
            "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXTINF:0.000,\nseg00000.ts\n",
        )
        .expect("write playlist");
        std::fs::write(dir.join("seg00000.ts"), b"").expect("write empty segment");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(
            dir.join("index.m3u8"),
            "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXTINF:2.000,\nseg00000.ts\n",
        )
        .expect("write playlist");
        assert!(!playlist_ready(&dir).await);

        std::fs::write(dir.join("seg00000.ts"), b"segment").expect("write segment");
        assert!(playlist_ready(&dir).await);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn missing_inputs_and_unknown_sessions_fail_cleanly() {
        let scratch = scratch_dir();
        let service = TranscodeService::new(scratch.join("hls"));
        assert!(service.read("missing", "seg00000.ts").await.is_none());
        assert!(service.read("missing", "../escape").await.is_none());
        assert!(service.read("../escape", "seg00000.ts").await.is_none());

        let error = service
            .ensure("missing", &scratch.join("does-not-exist.mkv").to_string_lossy(), None, None)
            .await
            .expect_err("missing input should fail");
        assert!(!error.is_empty());
        service.stop("missing").await;
        let _ = std::fs::remove_dir_all(scratch);
    }
}
