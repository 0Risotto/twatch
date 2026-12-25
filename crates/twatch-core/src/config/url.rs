//! Public URL validation and normalization helpers.

/// Validate and normalize a public tunnel or party base URL.
///
/// Only a base `https://host[:port]` URL is accepted; trailing slashes are
/// trimmed.
pub fn validate_public_url(raw: &str) -> Result<String, String> {
    let url = raw.trim().trim_end_matches('/');
    let Some(rest) = url.strip_prefix("https://") else {
        return Err("Public tunnel URL must start with https://".into());
    };
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', ' ']) || rest.starts_with('.') {
        return Err("Public tunnel URL must be a base https://host[:port] URL".into());
    }
    Ok(url.to_owned())
}

#[cfg(test)]
mod tests {
    use super::validate_public_url;

    #[test]
    fn validates_public_urls() {
        assert_eq!(
            validate_public_url("https://party.example.com/").unwrap(),
            "https://party.example.com"
        );
        assert!(validate_public_url("http://party.example.com").is_err());
        assert!(validate_public_url("https://party.example.com/path").is_err());
        assert!(validate_public_url("https://user@party.example.com").is_err());
    }
}
