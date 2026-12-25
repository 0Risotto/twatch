use std::path::Path;

use super::ffmpeg::AudioStream;

pub(super) fn build_var_stream_map(audio: &[AudioStream]) -> String {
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

pub(super) async fn rewrite_master_names(dir: &Path, labels: &[String]) -> std::io::Result<()> {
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
