use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use tokio::process::Command;

pub(super) async fn playlist_ready(dir: &Path) -> bool {
    let playlist = match tokio::fs::read_to_string(dir.join("index.m3u8")).await {
        Ok(playlist) => playlist,
        Err(_) => return false,
    };
    if !playlist.contains("#EXTINF") {
        return false;
    }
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

pub(super) struct MediaProbe {
    pub(super) video_codec: Option<String>,
    pub(super) duration: Option<f64>,
}

pub(super) async fn probe_media(input_url: &str, auth_header: Option<&str>) -> MediaProbe {
    let output = tokio::time::timeout(Duration::from_secs(15), async {
        let mut command = Command::new("ffprobe");
        command.args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name:format=duration",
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
        return MediaProbe { video_codec: None, duration: None };
    };
    if !output.status.success() {
        return MediaProbe { video_codec: None, duration: None };
    }
    let Ok(parsed) = serde_json::from_slice::<ProbeOutput>(&output.stdout) else {
        return MediaProbe { video_codec: None, duration: None };
    };
    MediaProbe {
        video_codec: parsed
            .streams
            .into_iter()
            .next()
            .and_then(|stream| stream.codec_name)
            .filter(|codec| !codec.is_empty()),
        duration: parsed
            .format
            .and_then(|format| format.duration)
            .and_then(|duration| duration.parse::<f64>().ok())
            .filter(|duration| *duration > 0.0),
    }
}

#[derive(Deserialize)]
struct ProbeOutput {
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
}

#[derive(Deserialize)]
struct ProbeStream {
    codec_name: Option<String>,
}

#[derive(Deserialize)]
struct ProbeFormat {
    duration: Option<String>,
}
