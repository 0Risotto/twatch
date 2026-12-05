use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use tokio::process::Command;

pub(super) async fn playlist_ready(dir: &Path) -> bool {
    let playlist = match tokio::fs::read_to_string(dir.join("index.m3u8")).await {
        Ok(playlist) => playlist,
        Err(_) => return false,
    };
    if playlist.contains("#EXTINF") {
        return has_segment(dir).await;
    }
    if playlist.contains("#EXT-X-STREAM-INF") {
        let Ok(variant) = tokio::fs::read_to_string(dir.join("v0.m3u8")).await else {
            return false;
        };
        return variant.contains("#EXTINF")
            && tokio::fs::metadata(dir.join("v0-seg00000.ts")).await.is_ok();
    }
    false
}

async fn has_segment(dir: &Path) -> bool {
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(_) => return false,
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry.file_name().to_string_lossy().ends_with(".ts") {
            return true;
        }
    }
    false
}

pub(super) struct AudioStream {
    /// Audio-relative index used by ffmpeg's `0:a:{index}` mapping.
    pub(super) index: usize,
    pub(super) language: Option<String>,
    pub(super) title: Option<String>,
    pub(super) default: bool,
}

pub(super) struct MediaProbe {
    pub(super) video_codec: Option<String>,
    pub(super) duration: Option<f64>,
    pub(super) audio: Vec<AudioStream>,
}

pub(super) async fn probe_media(input_url: &str, auth_header: Option<&str>) -> MediaProbe {
    let output = tokio::time::timeout(Duration::from_secs(15), async {
        let mut command = Command::new("ffprobe");
        command.args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name:stream_tags=language,title:stream_disposition=default,attached_pic:format=duration",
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

    MediaProbe {
        video_codec,
        duration: parsed
            .format
            .and_then(|format| format.duration)
            .and_then(|duration| duration.parse::<f64>().ok())
            .filter(|duration| *duration > 0.0),
        audio,
    }
}

fn empty_probe() -> MediaProbe {
    MediaProbe { video_codec: None, duration: None, audio: Vec::new() }
}

#[derive(Deserialize)]
struct ProbeOutput {
    #[serde(default)]
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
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
