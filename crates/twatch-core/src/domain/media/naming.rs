//! Local media filename parsing shared by catalog and library views.

use std::path::Path;

use crate::domain::catalog::MediaType;
use crate::gateway::{LibraryEntry, MediaKind};

/// A local file name parsed into title and episode coordinates.
#[derive(Debug, Clone)]
pub struct ParsedLocalName {
    pub title: String,
    pub year: Option<u16>,
    pub season: Option<u16>,
    pub episode: Option<u16>,
    pub media_type: MediaType,
}

pub fn parse_local_name(entry: &LibraryEntry) -> ParsedLocalName {
    parse_local_label(&entry.name, entry.media.kind)
}

pub fn parse_local_label(name: &str, media_kind: MediaKind) -> ParsedLocalName {
    let stem = Path::new(name).file_stem().and_then(|stem| stem.to_str()).unwrap_or(name);
    let cleaned: String = stem
        .chars()
        .map(|ch| match ch {
            '.' | '_' | '-' | '[' | ']' | '(' | ')' | '{' | '}' => ' ',
            other => other,
        })
        .collect();
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();
    let episode_info = parse_episode_tokens(&tokens);

    let mut season = episode_info.and_then(|(season, _, _)| season);
    let episode = episode_info.and_then(|(_, episode, _)| episode);
    let mut cut = episode_info.map_or(tokens.len(), |(_, _, index)| index);
    let mut year = None;
    let latest_release_year = current_year().saturating_add(1);

    for (index, token) in tokens.iter().enumerate() {
        if index > 0
            && token.len() == 4
            && token.bytes().all(|byte| byte.is_ascii_digit())
            && let Ok(value) = token.parse::<u16>()
            && (1900..=latest_release_year).contains(&value)
        {
            year.get_or_insert(value);
            cut = cut.min(index);
            continue;
        }
        if index > 0 && is_release_tag(token) {
            cut = cut.min(index);
        }
    }

    let mut title = tokens[..cut].join(" ");
    title = title.trim().to_owned();
    if title.is_empty() {
        title = tokens.join(" ");
    }
    if title.is_empty() {
        title = stem.to_owned();
    }

    let media_type = match media_kind {
        MediaKind::Audio => MediaType::Music,
        MediaKind::Book => MediaType::Book,
        MediaKind::Video if season.is_some() || episode.is_some() || looks_like_episode(name) => {
            if season.is_none() && episode.is_some() {
                season = Some(1);
            }
            MediaType::Series
        }
        _ => MediaType::Movie,
    };

    ParsedLocalName { title, year, season, episode, media_type }
}

fn current_year() -> u16 {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs());
    let days = seconds / 86_400;
    (1970 + (days as f64 / 365.2425) as u64).min(2200) as u16
}

fn parse_episode_tokens(tokens: &[&str]) -> Option<(Option<u16>, Option<u16>, usize)> {
    for (index, token) in tokens.iter().enumerate() {
        let lower = token.to_ascii_lowercase();
        if let Some((season, episode)) = parse_sxe_token(&lower) {
            return Some((Some(season), Some(episode), index));
        }
        if let Some((season, episode)) = parse_nx_token(&lower) {
            return Some((Some(season), Some(episode), index));
        }
        if lower == "season" {
            let season = tokens.get(index + 1).and_then(|value| value.parse::<u16>().ok());
            if season.is_some() {
                let mut episode = None;
                if tokens.get(index + 2).is_some_and(|value| {
                    value.eq_ignore_ascii_case("episode") || value.eq_ignore_ascii_case("ep")
                }) {
                    episode = tokens.get(index + 3).and_then(|value| value.parse::<u16>().ok());
                }
                return Some((season, episode, index));
            }
        }
        if (lower == "episode" || lower == "ep")
            && let Some(episode) = tokens.get(index + 1).and_then(|value| value.parse::<u16>().ok())
        {
            return Some((None, Some(episode), index));
        }
    }
    None
}

fn parse_sxe_token(token: &str) -> Option<(u16, u16)> {
    let rest = token.strip_prefix('s')?;
    let (season, episode) = rest.split_once('e')?;
    if season.is_empty()
        || season.len() > 2
        || episode.is_empty()
        || episode.len() > 3
        || !season.bytes().all(|byte| byte.is_ascii_digit())
        || !episode.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some((season.parse().ok()?, episode.parse().ok()?))
}

fn parse_nx_token(token: &str) -> Option<(u16, u16)> {
    let (season, episode) = token.split_once('x')?;
    if season.is_empty()
        || season.len() > 2
        || episode.is_empty()
        || episode.len() > 3
        || !season.bytes().all(|byte| byte.is_ascii_digit())
        || !episode.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some((season.parse().ok()?, episode.parse().ok()?))
}

fn is_release_tag(token: &str) -> bool {
    const TAGS: &[&str] = &[
        "2160p",
        "1440p",
        "1080p",
        "720p",
        "480p",
        "4k",
        "uhd",
        "bluray",
        "blu-ray",
        "brrip",
        "bdrip",
        "web-dl",
        "webdl",
        "webrip",
        "web",
        "hdtv",
        "dvdrip",
        "hdcam",
        "camrip",
        "x264",
        "x265",
        "h264",
        "h265",
        "hevc",
        "avc",
        "aac",
        "ac3",
        "eac3",
        "dts",
        "dtshd",
        "truehd",
        "atmos",
        "flac",
        "mp3",
        "remux",
        "hdr",
        "hdr10",
        "dv",
        "dolby",
        "10bit",
        "8bit",
        "proper",
        "repack",
        "extended",
        "unrated",
        "directors",
        "yify",
        "rarbg",
        "galaxyrg",
        "yts",
        "multi",
        "dual",
    ];
    TAGS.contains(&token.to_ascii_lowercase().as_str())
}

pub fn strip_site_prefix(value: &str) -> String {
    let trimmed = value.trim_start();
    if let Some(index) = trimmed.find(" - ") {
        let prefix = trimmed[..index].trim();
        let lower = prefix.to_ascii_lowercase();
        let looks_like_site = prefix.len() <= 80
            && (lower.contains("www.")
                || lower.contains(".com")
                || lower.contains(".org")
                || lower.contains(".net")
                || lower.contains(".de")
                || lower.contains(".tv")
                || lower.contains(".io")
                || lower.contains(".co"));
        if looks_like_site {
            return trimmed[index + 3..].trim_start().to_owned();
        }
    }
    trimmed.to_owned()
}

pub fn parse_clean_label(name: &str, kind: MediaKind) -> ParsedLocalName {
    parse_local_label(&strip_site_prefix(name), kind)
}

fn looks_like_episode(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.contains("season ") || lower.contains("episode ") {
        return true;
    }
    let bytes = lower.as_bytes();
    let mut index = 0;
    while index + 4 < bytes.len() {
        if bytes[index] == b's'
            && bytes[index + 1].is_ascii_digit()
            && bytes[index + 2].is_ascii_digit()
            && bytes[index + 3] == b'e'
            && bytes[index + 4].is_ascii_digit()
        {
            return true;
        }
        index += 1;
    }
    false
}
