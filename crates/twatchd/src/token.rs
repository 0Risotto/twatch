//! Auth token persistence and web asset directory resolution.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use twatch_core::config::paths;

pub(crate) fn load_or_create_token(config_dir: &Path) -> Result<String> {
    std::fs::create_dir_all(config_dir).context("Failed to create config directory")?;
    let path = paths::token_file(config_dir);
    if let Ok(token) = std::fs::read_to_string(&path) {
        let token = token.trim().to_owned();
        if !token.is_empty() {
            return Ok(token);
        }
    }
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    let mut file = options.open(&path).context("Failed to create token file")?;
    file.write_all(token.as_bytes()).context("Failed to write token file")?;
    Ok(token)
}

pub(crate) fn web_dir(arg: Option<PathBuf>) -> Option<PathBuf> {
    if let Some(dir) = arg {
        return Some(dir);
    }
    let fallback = PathBuf::from("web/dist");
    fallback.join("index.html").exists().then_some(fallback)
}
