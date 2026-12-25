use std::path::Path;

use serde::Deserialize;
use tokio::process::Command;

use crate::config::TRANSCODE_PROBE_TIMEOUT;

fn positive_extinf(playlist: &str) -> bool {
    playlist.lines().any(|line| {
        line.trim()
            .strip_prefix("#EXTINF:")
            .and_then(|value| value.split(',').next())
            .and_then(|value| value.trim().parse::<f64>().ok())
            .is_some_and(|duration| duration.is_finite() && duration > 0.0)
    })
}

fn first_segment(playlist: &str) -> Option<&str> {
    playlist.lines().map(str::trim).find(|line| !line.is_empty() && !line.starts_with('#'))
}

async fn segment_ready(dir: &Path, name: &str) -> bool {
    if name.is_empty() || name.contains("..") || name.contains(['/', '\\']) {
        return false;
    }
    tokio::fs::metadata(dir.join(name))
        .await
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
}

pub(super) async fn playlist_ready(dir: &Path) -> bool {
    let playlist = match tokio::fs::read_to_string(dir.join("index.m3u8")).await {
        Ok(playlist) => playlist,
        Err(_) => return false,
    };
    if playlist.contains("#EXT-X-STREAM-INF") {
        let mut variants: Vec<String> = Vec::new();
        for line in playlist.lines() {
            let line = line.trim();
            if let Some(start) = line.find("URI=\"") {
                let rest = &line[start + 5..];
                if let Some(end) = rest.find('"') {
                    let uri = &rest[..end];
                    if uri.ends_with(".m3u8") && !variants.iter().any(|item| item == uri) {
                        variants.push(uri.to_owned());
                    }
                }
            } else if !line.starts_with('#')
                && line.ends_with(".m3u8")
                && !variants.iter().any(|item| item == line)
            {
                variants.push(line.to_owned());
            }
        }
        if variants.is_empty() {
            variants.push("v0.m3u8".to_owned());
        }
        for variant_name in variants {
            if !variant_ready(dir, &variant_name).await {
                return false;
            }
        }
        return true;
    }
    if !positive_extinf(&playlist) {
        return false;
    }
    let Some(segment) = first_segment(&playlist) else {
        return false;
    };
    segment_ready(dir, segment).await
}

async fn variant_ready(dir: &Path, name: &str) -> bool {
    let Ok(playlist) = tokio::fs::read_to_string(dir.join(name)).await else {
        return false;
    };
    if !positive_extinf(&playlist) {
        return false;
    }
    let Some(segment) = first_segment(&playlist) else {
        return false;
    };
    segment_ready(dir, segment).await
}

#[derive(Clone)]
pub(super) struct AudioStream {
    /// Audio-relative index used by ffmpeg's `0:a:{index}` mapping.
    pub(super) index: usize,
    pub(super) codec: Option<String>,
    pub(super) language: Option<String>,
    pub(super) title: Option<String>,
    pub(super) default: bool,
}

#[derive(Clone)]
pub(super) struct Chapter {
    pub(super) start_time: f64,
    pub(super) end_time: f64,
    pub(super) title: Option<String>,
}

#[derive(Clone)]
pub(super) struct MediaProbe {
    pub(super) video_codec: Option<String>,
    pub(super) duration: Option<f64>,
    pub(super) audio: Vec<AudioStream>,
    pub(super) chapters: Vec<Chapter>,
}

pub(super) async fn probe_media(input_url: &str, auth_header: Option<&str>) -> MediaProbe {
    let output = tokio::time::timeout(TRANSCODE_PROBE_TIMEOUT, async {
        let mut command = Command::new("ffprobe");
        command.kill_on_drop(true);
        command.args([
            "-v",
            "error",
            "-probesize",
            "4194304",
            "-analyzeduration",
            "3000000",
            "-show_entries",
            "stream=codec_type,codec_name:stream_tags=language,title:stream_disposition=default,attached_pic:format=duration:chapter=start_time,end_time:chapter_tags=title",
            "-of",
            "json",
        ]);
        if let Some(header) = auth_header {
            command.args(["-headers", header]);
        }
        command.arg(input_url).output().await
    })
    .await
    .ok()
    .and_then(Result::ok);

    let Some(output) = output else {
        return empty_probe();
    };
    if !output.status.success() {
        return empty_probe();
    }
    let Ok(parsed) = serde_json::from_slice::<ProbeOutput>(&output.stdout) else {
        return empty_probe();
    };

    let mut video_codec = None;
    let mut audio = Vec::new();
    for stream in &parsed.streams {
        let Some(stream_type) = stream.codec_type.as_deref() else {
            continue;
        };
        match stream_type {
            "video" => {
                if stream
                    .disposition
                    .as_ref()
                    .is_some_and(|disposition| disposition.attached_pic != 0)
                {
                    continue;
                }
                if video_codec.is_none() {
                    video_codec = stream.codec_name.clone().filter(|codec| !codec.is_empty());
                }
            }
            "audio" => {
                let index = audio.len();
                audio.push(AudioStream {
                    index,
                    codec: stream.codec_name.clone().filter(|codec| !codec.is_empty()),
                    language: stream
                        .tags
                        .as_ref()
                        .and_then(|tags| tags.language.clone())
                        .filter(|language| !language.trim().is_empty()),
                    title: stream
                        .tags
                        .as_ref()
                        .and_then(|tags| tags.title.clone())
                        .filter(|title| !title.trim().is_empty()),
                    default: stream
                        .disposition
                        .as_ref()
                        .is_some_and(|disposition| disposition.default != 0),
                });
            }
            _ => {}
        }
    }

    let mut chapters: Vec<Chapter> = parsed
        .chapters
        .into_iter()
        .filter_map(|chapter| {
            let start_time = chapter.start_time.parse::<f64>().ok()?;
            if !start_time.is_finite() || start_time < 0.0 {
                return None;
            }
            let end_time = chapter
                .end_time
                .parse::<f64>()
                .ok()
                .filter(|end| end.is_finite() && *end >= start_time)
                .unwrap_or(start_time);
            let title = chapter
                .tags
                .and_then(|tags| tags.title)
                .map(|title| title.trim().to_owned())
                .filter(|title| !title.is_empty());
            Some(Chapter { start_time, end_time, title })
        })
        .collect();
    chapters.sort_by(|left, right| left.start_time.total_cmp(&right.start_time));

    MediaProbe {
        video_codec,
        duration: parsed
            .format
            .and_then(|format| format.duration)
            .and_then(|duration| duration.parse::<f64>().ok())
            .filter(|duration| *duration > 0.0),
        audio,
        chapters,
    }
}

fn empty_probe() -> MediaProbe {
    MediaProbe { video_codec: None, duration: None, audio: Vec::new(), chapters: Vec::new() }
}

#[derive(Deserialize)]
struct ProbeOutput {
    #[serde(default)]
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
    #[serde(default)]
    chapters: Vec<ProbeChapterOutput>,
}

#[derive(Deserialize)]
struct ProbeChapterOutput {
    start_time: String,
    end_time: String,
    #[serde(default)]
    tags: Option<ProbeTags>,
}

#[derive(Deserialize)]
struct ProbeStream {
    #[serde(default)]
    codec_type: Option<String>,
    #[serde(default)]
    codec_name: Option<String>,
    #[serde(default)]
    tags: Option<ProbeTags>,
    #[serde(default)]
    disposition: Option<ProbeDisposition>,
}

#[derive(Deserialize)]
struct ProbeTags {
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize, Default)]
struct ProbeDisposition {
    #[serde(default)]
    default: u8,
    #[serde(default)]
    attached_pic: u8,
}

#[derive(Deserialize)]
struct ProbeFormat {
    duration: Option<String>,
}
