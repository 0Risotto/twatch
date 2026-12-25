//! Shared atomic JSON persistence helper.
//!
//! Writes pretty JSON to a sibling `.tmp` file with `0o600` permissions,
//! flushes it, and atomically renames it into place.  Callers supply their
//! existing error contexts so behavior stays identical across stores.

use anyhow::{Context, Result};
use serde::Serialize;
use std::io::Write;
use std::path::Path;

/// Error context strings used by [`write_json_atomic`].
#[derive(Debug, Clone, Copy)]
pub struct AtomicJsonContext {
    pub serialize: &'static str,
    /// When set, create the target's parent directory using this error context.
    pub create_dir: Option<&'static str>,
    pub open_temp: &'static str,
    pub write: &'static str,
    pub flush: &'static str,
    pub rename: &'static str,
}

/// Atomically persist `value` as pretty-printed JSON at `path`.
pub fn write_json_atomic<T: Serialize + ?Sized>(
    path: &Path,
    value: &T,
    context: &AtomicJsonContext,
) -> Result<()> {
    let json = serde_json::to_string_pretty(value).context(context.serialize)?;
    if let Some(message) = context.create_dir
        && let Some(parent) = path.parent()
    {
        std::fs::create_dir_all(parent).context(message)?;
    }
    let tmp = path.with_extension("tmp");
    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)
            .context(context.open_temp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600)).ok();
        }
        file.write_all(json.as_bytes()).context(context.write)?;
        file.flush().context(context.flush)?;
    }
    std::fs::rename(&tmp, path).context(context.rename)?;
    Ok(())
}
