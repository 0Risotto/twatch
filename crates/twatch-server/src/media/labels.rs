//! Human-readable media labels shared across transcoding and subtitles.

/// Map an ISO 639-2/639-1 language code to a display label.
///
/// Unknown non-empty codes fall back to their uppercased form.
#[must_use]
pub fn language_label(code: Option<&str>) -> Option<String> {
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
