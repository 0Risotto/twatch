use std::path::Path;
use std::process::Stdio;

use tokio::process::Command;

use super::encoder::{FORCE_KEYFRAMES_EXPR, HardwareEncoder, software_video_args};
use super::ffmpeg::AudioStream;
use super::hls::build_var_stream_map;

pub(super) struct TranscodeCommand<'a> {
    pub(super) dir: &'a Path,
    pub(super) input_url: &'a str,
    pub(super) auth_header: Option<&'a str>,
    pub(super) start_seconds: f64,
    pub(super) audio_only: bool,
    pub(super) multi_audio: bool,
    pub(super) audio: &'a [AudioStream],
    pub(super) copy_video: bool,
    pub(super) hardware: Option<&'a HardwareEncoder>,
}

pub(super) fn should_copy_video(codec: Option<&str>, seeking: bool) -> bool {
    !seeking && codec == Some("h264")
}

pub(super) fn should_copy_audio(audio: &[AudioStream], seeking: bool) -> bool {
    if seeking {
        return false;
    }
    if audio.len() > 1 {
        audio.iter().all(|stream| stream.codec.as_deref() == Some("aac"))
    } else {
        audio.first().and_then(|stream| stream.codec.as_deref()) == Some("aac")
    }
}

pub(super) fn build_command(spec: &TranscodeCommand<'_>, log: std::fs::File) -> Command {
    let seeking = spec.start_seconds > 0.001;
    let mut command = Command::new("ffmpeg");
    command.kill_on_drop(true);
    command.arg("-hide_banner").arg("-loglevel").arg("warning").arg("-y");
    if let Some(encoder) = spec.hardware {
        command.args(encoder.input_args());
    }
    // Avoid spending several seconds probing deep into the stream before
    // the first segment can be produced.
    command.args(["-analyzeduration", "2000000", "-probesize", "2000000"]);
    if let Some(header) = spec.auth_header {
        command.args(["-headers", header]);
    }
    if spec.start_seconds > 0.001 {
        command.arg("-ss").arg(format!("{:.3}", spec.start_seconds));
    }
    command.arg("-i").arg(spec.input_url);
    if spec.audio_only {
        command.args(["-map", "0:a:0"]);
    } else if spec.multi_audio {
        command.args(["-map", "0:v:0"]);
        for audio in spec.audio {
            command.args(["-map", &format!("0:a:{}", audio.index)]);
        }
    } else {
        command.args(["-map", "0:v:0", "-map", "0:a:0?"]);
    }
    command.args(["-sn", "-dn"]);

    if spec.audio_only {
        command.args(["-vn"]);
    } else if spec.copy_video {
        command.args(["-c:v", "copy"]);
    } else if let Some(encoder) = spec.hardware {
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
    let copy_audio = should_copy_audio(spec.audio, seeking);
    if copy_audio {
        command.args(["-c:a", "copy"]);
    } else {
        command.args(["-c:a", "aac", "-b:a", "192k", "-ac", "2"]);
    }
    if spec.multi_audio {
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
            .arg(build_var_stream_map(spec.audio))
            .arg("-hls_segment_filename")
            .arg(spec.dir.join("%v-seg%05d.ts"))
            .arg(spec.dir.join("%v.m3u8"));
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
            .arg(spec.dir.join("seg%05d.ts"))
            .arg(spec.dir.join("index.m3u8"));
    }
    command.stdout(Stdio::null()).stderr(Stdio::from(log));
    command
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
