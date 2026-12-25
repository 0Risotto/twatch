//! Platform integration helpers for the transport layer.

use std::path::Path;
use std::process::{Command, Stdio};

/// Open a folder in the platform's file explorer.
pub fn open_folder(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let candidates: &[(&str, &[&str])] = &[("explorer", &[])];
    #[cfg(target_os = "macos")]
    let candidates: &[(&str, &[&str])] = &[("open", &[])];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: &[(&str, &[&str])] = &[("xdg-open", &[]), ("gio", &["open"])];

    let mut last_error = None;
    for (program, args) in candidates {
        let result = Command::new(program)
            .args(*args)
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        match result {
            Ok(_) => return Ok(()),
            Err(error) => last_error = Some(error),
        }
    }
    Err(format!(
        "Could not open the file explorer: {}",
        last_error.map(|error| error.to_string()).unwrap_or_else(|| "no opener available".into())
    ))
}
