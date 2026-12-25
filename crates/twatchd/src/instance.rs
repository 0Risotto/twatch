//! Single-instance lock and running URL helpers.

use std::fs::File;
use std::path::Path;

use anyhow::{Context, Result};
use fs2::FileExt;

use twatch_core::config::paths;

pub(crate) fn acquire_lock(config_dir: &Path, open: bool) -> Result<Option<File>> {
    let lock_path = paths::lock_file(config_dir);
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&lock_path)
        .with_context(|| format!("Failed to open {}", lock_path.display()))?;
    match lock.try_lock_exclusive() {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
            match running_url(config_dir) {
                Some(url) => open_running_instance(&url, open),
                None => anyhow::bail!("twatchd is already running; its URL is not available yet"),
            }
            return Ok(None);
        }
        Err(error) => return Err(error).context("Failed to lock the twatchd instance"),
    }
    let _ = std::fs::remove_file(paths::running_url_file(config_dir));
    Ok(Some(lock))
}

fn running_url(config_dir: &Path) -> Option<String> {
    let url = std::fs::read_to_string(paths::running_url_file(config_dir)).ok()?;
    let url = url.trim();
    (!url.is_empty()).then(|| url.to_owned())
}

pub(crate) fn write_running_url(config_dir: &Path, url: &str) -> Result<()> {
    std::fs::write(paths::running_url_file(config_dir), format!("{url}\n"))
        .context("Failed to record the twatchd URL")?;
    Ok(())
}

pub(crate) fn open_running_instance(url: &str, open: bool) {
    println!("twatchd is already running at {url}");
    if open && let Err(error) = open::that(url) {
        tracing::warn!("Could not open the browser: {error}");
    }
}
