//! Shared plugin on-disk file names and size limits.

/// Plugin manifest filename inside a plugin directory.
pub(crate) const MANIFEST_FILE: &str = "manifest.json";
/// Repository index filename.
pub(crate) const INDEX_FILE: &str = "index.json";
/// Persisted plugin enablement/settings state file.
pub(crate) const STATE_FILE: &str = "plugins-state.json";

/// Maximum plugin manifest size in bytes.
pub(crate) const MAX_MANIFEST_BYTES: usize = 256 * 1024;
/// Maximum repository index size in bytes.
pub(crate) const MAX_INDEX_BYTES: usize = 512 * 1024;
/// Maximum plugin entry module size in bytes.
pub(crate) const MAX_ENTRY_BYTES: usize = 1024 * 1024;
/// Maximum number of plugins declared by one repository index.
pub(crate) const MAX_ENTRIES: usize = 100;
