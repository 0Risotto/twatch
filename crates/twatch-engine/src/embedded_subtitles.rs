//! Embedded subtitle discovery and extraction adapters for MKV/MP4 files.

use std::collections::HashMap;
use std::time::Duration;

use serde::Deserialize;
use tokio::process::Command;

use twatch_core::domain::media::language_label;

use crate::media::bearer_header;

const SUBTITLE_PROBE_TIMEOUT: Duration = Duration::from_secs(40);
const SUBTITLE_EXTRACT_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub enum SubtitleAdapterError {
    Timeout(&'static str),
    Failed(String),
}

#[derive(Debug, Clone)]
pub struct EmbeddedSubtitleTrack {
    pub index: usize,
    pub name: String,
    pub language: Option<String>,
    pub title: Option<String>,
    pub codec: Option<String>,
    pub default: bool,
    pub forced: bool,
    pub bitmap: bool,
}

#[derive(Deserialize)]
struct ProbeOutput {
    streams: Option<Vec<ProbeStream>>,
}

#[derive(Deserialize)]
struct ProbeStream {
    index: Option<usize>,
    codec_name: Option<String>,
    tags: Option<ProbeTags>,
    disposition: Option<ProbeDisposition>,
}

#[derive(Deserialize)]
struct ProbeTags {
    language: Option<String>,
    title: Option<String>,
}

#[derive(Deserialize, Default)]
struct ProbeDisposition {
    #[serde(default)]
    default: u8,
    #[serde(default)]
    forced: u8,
}

fn bitmap_codec(codec: &str) -> bool {
    matches!(codec, "hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle")
}

fn supported_codec(codec: &str) -> bool {
    bitmap_codec(codec)
        || matches!(codec, "subrip" | "ass" | "ssa" | "webvtt" | "mov_text" | "text")
}

fn configure_input(command: &mut Command, input: &str, token: &str) {
    if input.starts_with("http://") || input.starts_with("https://") {
        let headers = bearer_header(token);
        command.args(["-headers", &headers]);
    }
    command.arg(input);
}

fn is_flag_title(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "forced" | "sdh" | "cc" | "full" | "default" | "sub" | "subs"
    )
}

fn label(language: Option<&str>, title: Option<&str>, forced: bool, position: usize) -> String {
    let language = language_label(language);
    let title = title.map(str::trim).filter(|title| !title.is_empty());
    let mut base = match (title, language.as_deref()) {
        (Some(title), Some(language))
            if !is_flag_title(title) && !title.eq_ignore_ascii_case(language) =>
        {
            format!("{language} ({title})")
        }
        (Some(title), _) if !is_flag_title(title) => title.to_owned(),
        (_, Some(language)) => language.to_owned(),
        (Some(title), None) => title.to_owned(),
        (None, None) => format!("Subtitle {}", position + 1),
    };

    let mut flags = Vec::new();
    if forced {
        flags.push("Forced");
    }
    if title.is_some_and(|title| {
        let title = title.to_ascii_lowercase();
        title.contains("sdh") || title.contains("cc")
    }) {
        flags.push("SDH");
    }
    if !flags.is_empty() {
        base.push_str(&format!(" ({})", flags.join(", ")));
    }
    base
}

/// Probe embedded subtitle streams in `input_url`.
pub async fn probe_embedded_subtitles(
    input_url: &str,
    token: &str,
) -> Result<Vec<EmbeddedSubtitleTrack>, SubtitleAdapterError> {
    let mut command = Command::new("ffprobe");
    command.kill_on_drop(true);
    command.args([
        "-v",
        "error",
        "-probesize",
        "2097152",
        "-analyzeduration",
        "2000000",
        "-select_streams",
        "s",
        "-show_entries",
        "stream=index,codec_name:stream_tags=language,title:stream_disposition=default,forced",
        "-of",
        "json",
    ]);
    configure_input(&mut command, input_url, token);

    let output = tokio::time::timeout(SUBTITLE_PROBE_TIMEOUT, command.output())
        .await
        .map_err(|_| SubtitleAdapterError::Timeout("Subtitle probe timed out"))?
        .map_err(|error| SubtitleAdapterError::Failed(error.to_string()))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(SubtitleAdapterError::Failed(if message.is_empty() {
            "Could not probe subtitles".into()
        } else {
            message
        }));
    }

    let parsed: ProbeOutput = serde_json::from_slice(&output.stdout)
        .map_err(|error| SubtitleAdapterError::Failed(error.to_string()))?;
    let mut tracks: Vec<EmbeddedSubtitleTrack> = parsed
        .streams
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .filter_map(|(position, stream)| {
            let index = stream.index?;
            let codec = stream.codec_name.clone()?;
            if !supported_codec(&codec) {
                return None;
            }
            let language = stream.tags.as_ref().and_then(|tags| tags.language.clone());
            let title = stream.tags.as_ref().and_then(|tags| tags.title.clone());
            let forced = stream.disposition.as_ref().is_some_and(|value| value.forced != 0)
                || title
                    .as_deref()
                    .is_some_and(|title| title.to_ascii_lowercase().contains("forced"));
            let default = stream.disposition.as_ref().is_some_and(|value| value.default != 0);
            let bitmap = bitmap_codec(&codec);
            Some(EmbeddedSubtitleTrack {
                index,
                name: label(language.as_deref(), title.as_deref(), forced, position),
                language,
                title,
                codec: Some(codec),
                default,
                forced,
                bitmap,
            })
        })
        .collect();

    let mut counts: HashMap<String, usize> = HashMap::new();
    for track in &mut tracks {
        let count = counts.entry(track.name.clone()).or_default();
        *count += 1;
        if *count > 1 {
            track.name = format!("{} {}", track.name, count);
        }
    }
    Ok(tracks)
}

/// Extract one embedded subtitle stream as raw ASS or WebVTT bytes.
pub async fn extract_embedded_subtitle(
    input_url: &str,
    token: &str,
    stream_index: usize,
    raw: bool,
) -> Result<Vec<u8>, SubtitleAdapterError> {
    let mut command = Command::new("ffmpeg");
    command.kill_on_drop(true);
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    if input_url.starts_with("http://") || input_url.starts_with("https://") {
        let headers = bearer_header(token);
        command.args(["-headers", &headers]);
    }
    command.args(["-i", input_url, "-map", &format!("0:{stream_index}")]);
    if raw {
        command.args(["-c:s", "copy", "-f", "ass", "pipe:1"]);
    } else {
        command.args(["-c:s", "webvtt", "-f", "webvtt", "pipe:1"]);
    }

    let output = tokio::time::timeout(SUBTITLE_EXTRACT_TIMEOUT, command.output())
        .await
        .map_err(|_| SubtitleAdapterError::Timeout("Subtitle extraction timed out"))?
        .map_err(|error| SubtitleAdapterError::Failed(error.to_string()))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(SubtitleAdapterError::Failed(if message.is_empty() {
            "Could not extract subtitle".into()
        } else {
            message
        }));
    }
    Ok(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_text_and_bitmap_subtitle_codecs() {
        assert!(supported_codec("subrip"));
        assert!(supported_codec("ass"));
        assert!(supported_codec("webvtt"));
        assert!(supported_codec("hdmv_pgs_subtitle"));
        assert!(supported_codec("dvd_subtitle"));
        assert!(supported_codec("dvb_subtitle"));
        assert!(bitmap_codec("hdmv_pgs_subtitle"));
        assert!(!bitmap_codec("subrip"));
        assert!(!supported_codec("hdmv_text_subtitle"));
    }

    #[test]
    fn pins_subtitle_timeouts() {
        assert_eq!(SUBTITLE_PROBE_TIMEOUT, Duration::from_secs(40));
        assert_eq!(SUBTITLE_EXTRACT_TIMEOUT, Duration::from_secs(60));
    }
}
