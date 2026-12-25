use std::collections::HashMap;

use super::ffmpeg::AudioStream;
use twatch_core::domain::media::language_label;

pub(super) fn hls_audio_labels(audio: &[AudioStream]) -> Vec<String> {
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
