//! Shared media adapter helpers.

/// Build the `-headers` value passed to ffmpeg/ffprobe for the local API token.
#[must_use]
pub fn bearer_header(token: &str) -> String {
    format!("Authorization: Bearer {token}\r\n")
}
