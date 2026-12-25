use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

pub(super) const FORCE_KEYFRAMES_EXPR: &str = "expr:gte(t,1+n_forced*1)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum HardwareEncoder {
    Nvenc,
    Qsv,
    Vaapi(PathBuf),
    VideoToolbox,
}

impl HardwareEncoder {
    pub(super) fn input_args(&self) -> Vec<String> {
        match self {
            Self::Nvenc => vec!["-hwaccel".into(), "cuda".into()],
            Self::Vaapi(device) => vec!["-vaapi_device".into(), device.display().to_string()],
            _ => Vec::new(),
        }
    }

    pub(super) fn video_args(&self) -> Vec<String> {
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

pub(super) fn software_video_args() -> Vec<String> {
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

pub(super) async fn detect_hardware_encoder() -> Option<HardwareEncoder> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
