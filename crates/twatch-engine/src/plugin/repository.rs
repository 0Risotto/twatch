//! Plugin repository inspection and installation.
//!
//! A repository is an `index.json` array of plugin directories:
//!
//! ```json
//! [{ "main": "plugins/example" }]
//! ```
//!
//! Each plugin directory contains `manifest.json` and the entry module named by
//! the manifest. Repositories can be local directories or HTTPS URLs. Remote
//! plugins are downloaded into the local plugin directory only after the caller
//! explicitly selects them.

use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use futures_util::StreamExt;
use reqwest::Url;
use serde::Deserialize;

use twatch_core::domain::plugin::{
    PluginManifest, PluginSummary, RepositoryFailure, RepositoryInstallResult,
    RepositoryPluginPreview, RepositoryPreview,
};

const MAX_INDEX_BYTES: usize = 512 * 1024;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_ENTRY_BYTES: usize = 1024 * 1024;
const MAX_ENTRIES: usize = 100;
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

/// Inspects and installs plugins from a local directory or HTTPS repository.
pub struct RepositoryClient {
    client: reqwest::Client,
}

#[derive(Debug, Clone)]
enum EntryBase {
    Local(PathBuf),
    Remote(Url),
}

#[derive(Debug, Clone)]
struct RepositoryEntry {
    reference: String,
    base: EntryBase,
}

#[derive(Debug, Clone)]
struct LoadedManifest {
    entry: RepositoryEntry,
    manifest: PluginManifest,
    raw: String,
}

#[derive(Debug)]
struct PluginFiles {
    manifest_json: String,
    main: String,
    main_contents: String,
}

#[derive(Debug, Deserialize)]
struct RepositoryIndexEntry {
    main: String,
}

impl Default for RepositoryClient {
    fn default() -> Self {
        Self::new()
    }
}

impl RepositoryClient {
    #[must_use]
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::limited(3))
            .user_agent("twatch-plugin-host/0.1")
            .build()
            .unwrap_or_else(|error| {
                tracing::warn!("repository HTTP client fallback: {error}");
                reqwest::Client::new()
            });
        Self { client }
    }

    /// Fetch and validate manifests without writing anything.
    pub async fn preview(
        &self,
        source: &str,
        installed_ids: &HashSet<String>,
    ) -> RepositoryPreview {
        let mut preview = RepositoryPreview { source: source.to_owned(), ..Default::default() };
        let entries = match self.resolve_entries(source).await {
            Ok(entries) => entries,
            Err(error) => {
                preview.failures.push(RepositoryFailure {
                    reference: source.to_owned(),
                    message: error.to_string(),
                });
                return preview;
            }
        };

        for entry in entries {
            match self.load_manifest(&entry).await {
                Ok(loaded) => {
                    let installed = installed_ids.contains(&loaded.manifest.id);
                    preview.plugins.push(RepositoryPluginPreview {
                        plugin: PluginSummary::from_manifest(&loaded.manifest),
                        installed,
                        error: None,
                    });
                }
                Err(error) => preview.failures.push(RepositoryFailure {
                    reference: entry.reference,
                    message: error.to_string(),
                }),
            }
        }
        preview
    }

    /// Install the selected plugin IDs into `root`.
    pub async fn install(
        &self,
        source: &str,
        plugin_ids: &[String],
        root: &Path,
    ) -> RepositoryInstallResult {
        let mut result = RepositoryInstallResult::default();
        if plugin_ids.is_empty() {
            result.failures.push(RepositoryFailure {
                reference: source.to_owned(),
                message: "no plugins selected".into(),
            });
            return result;
        }

        let entries = match self.resolve_entries(source).await {
            Ok(entries) => entries,
            Err(error) => {
                result.failures.push(RepositoryFailure {
                    reference: source.to_owned(),
                    message: error.to_string(),
                });
                return result;
            }
        };

        let mut manifests = Vec::new();
        for entry in entries {
            match self.load_manifest(&entry).await {
                Ok(loaded) if plugin_ids.contains(&loaded.manifest.id) => manifests.push(loaded),
                Ok(_) => {}
                Err(error) => result.failures.push(RepositoryFailure {
                    reference: entry.reference,
                    message: error.to_string(),
                }),
            }
        }

        for id in plugin_ids {
            let Some(loaded) = manifests.iter().find(|loaded| &loaded.manifest.id == id) else {
                result.failures.push(RepositoryFailure {
                    reference: id.clone(),
                    message: "plugin was not found in the repository".into(),
                });
                continue;
            };
            let destination = root.join(&loaded.manifest.id);
            if destination.exists() {
                result.failures.push(RepositoryFailure {
                    reference: id.clone(),
                    message: "plugin is already installed".into(),
                });
                continue;
            }
            match self.load_files(loaded).await {
                Ok(files) => match write_plugin(root, &loaded.manifest, files) {
                    Ok(()) => result.installed.push(PluginSummary::from_manifest(&loaded.manifest)),
                    Err(error) => result.failures.push(RepositoryFailure {
                        reference: id.clone(),
                        message: error.to_string(),
                    }),
                },
                Err(error) => result
                    .failures
                    .push(RepositoryFailure { reference: id.clone(), message: error.to_string() }),
            }
        }
        result
    }

    async fn resolve_entries(&self, source: &str) -> Result<Vec<RepositoryEntry>> {
        let (index, base) = self.resolve_index(source)?;
        let (json, base) = match (index, base) {
            (IndexLocation::Local(path), EntryBase::Local(base)) => {
                let json = read_local(&path, MAX_INDEX_BYTES)?;
                (json, EntryBase::Local(base))
            }
            (IndexLocation::Remote(url), EntryBase::Remote(base)) => {
                let json = self.fetch_remote(&url, MAX_INDEX_BYTES).await?;
                (json, EntryBase::Remote(base))
            }
            _ => anyhow::bail!("repository source and index base do not match"),
        };
        let entries: Vec<RepositoryIndexEntry> =
            serde_json::from_str(&json).context("repository index is not valid JSON")?;
        if entries.len() > MAX_ENTRIES {
            anyhow::bail!("repository declares too many plugins");
        }

        let mut resolved = Vec::with_capacity(entries.len());
        for entry in entries {
            let main = entry.main.trim().trim_end_matches('/');
            validate_relative_path(main)?;
            let base = match &base {
                EntryBase::Local(base) => {
                    let path = base.join(main);
                    if !path.starts_with(base) {
                        anyhow::bail!("repository entry escapes the repository directory");
                    }
                    EntryBase::Local(path)
                }
                EntryBase::Remote(base) => {
                    let path = base.join(&format!("{main}/"))?;
                    if path.origin() != base.origin() {
                        anyhow::bail!("repository entry points to another origin");
                    }
                    EntryBase::Remote(path)
                }
            };
            resolved.push(RepositoryEntry { reference: main.to_owned(), base });
        }
        Ok(resolved)
    }

    fn resolve_index(&self, source: &str) -> Result<(IndexLocation, EntryBase)> {
        let source = source.trim();
        if source.is_empty() {
            anyhow::bail!("repository URL is empty");
        }

        if let Ok(url) = Url::parse(source)
            && matches!(url.scheme(), "http" | "https")
        {
            if url.scheme() == "http" && !is_loopback(&url) {
                anyhow::bail!("HTTP repositories are only allowed on localhost");
            }
            let index_url = if url.path().ends_with('/') {
                url.join("index.json").context("invalid repository URL")?
            } else {
                url
            };
            let base_url = index_url.join("./").context("invalid repository URL")?;
            return Ok((IndexLocation::Remote(index_url), EntryBase::Remote(base_url)));
        }

        let path = if let Ok(url) = Url::parse(source)
            && url.scheme() == "file"
        {
            url.to_file_path().map_err(|()| anyhow::anyhow!("invalid file URL"))?
        } else {
            PathBuf::from(source)
        };
        let index_path = if path.is_dir() { path.join("index.json") } else { path };
        let base = index_path
            .parent()
            .map(Path::to_path_buf)
            .context("repository path has no parent directory")?;
        Ok((IndexLocation::Local(index_path), EntryBase::Local(base)))
    }

    async fn load_manifest(&self, entry: &RepositoryEntry) -> Result<LoadedManifest> {
        let raw = match &entry.base {
            EntryBase::Local(base) => read_local(&base.join("manifest.json"), MAX_MANIFEST_BYTES)?,
            EntryBase::Remote(base) => {
                let url = base.join("manifest.json")?;
                self.fetch_remote(&url, MAX_MANIFEST_BYTES).await?
            }
        };
        let manifest: PluginManifest =
            serde_json::from_str(&raw).context("manifest is not valid JSON")?;
        manifest.validate().context("manifest validation failed")?;
        Ok(LoadedManifest { entry: entry.clone(), manifest, raw })
    }

    async fn load_files(&self, loaded: &LoadedManifest) -> Result<PluginFiles> {
        let main = loaded.manifest.main.clone();
        let main_contents = match &loaded.entry.base {
            EntryBase::Local(base) => {
                let path = base.join(&main);
                if !path.starts_with(base) {
                    anyhow::bail!("plugin entry escapes its directory");
                }
                read_local(&path, MAX_ENTRY_BYTES)?
            }
            EntryBase::Remote(base) => {
                let url = base.join(&main)?;
                if url.origin() != base.origin() {
                    anyhow::bail!("plugin entry points to another origin");
                }
                self.fetch_remote(&url, MAX_ENTRY_BYTES).await?
            }
        };
        Ok(PluginFiles { manifest_json: loaded.raw.clone(), main, main_contents })
    }

    async fn fetch_remote(&self, url: &Url, limit: usize) -> Result<String> {
        let response =
            self.client.get(url.clone()).send().await.context("repository request failed")?;
        let status = response.status();
        if !status.is_success() {
            anyhow::bail!("repository returned HTTP {status}");
        }
        if response.content_length().is_some_and(|length| length > limit as u64) {
            anyhow::bail!("repository response is too large");
        }
        let mut body = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.context("failed to read repository response")?;
            if body.len() + chunk.len() > limit {
                anyhow::bail!("repository response is too large");
            }
            body.extend_from_slice(&chunk);
        }
        String::from_utf8(body).context("repository response is not UTF-8")
    }
}

enum IndexLocation {
    Local(PathBuf),
    Remote(Url),
}

fn read_local(path: &Path, limit: usize) -> Result<String> {
    let metadata = fs::metadata(path).with_context(|| format!("missing {}", path.display()))?;
    if metadata.len() > limit as u64 {
        anyhow::bail!("{} is too large", path.display());
    }
    fs::read_to_string(path).with_context(|| format!("could not read {}", path.display()))
}

fn validate_relative_path(value: &str) -> Result<()> {
    if value.is_empty() || value.contains('\\') {
        anyhow::bail!("repository entry path is invalid");
    }
    let path = Path::new(value);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_) | Component::CurDir))
    {
        anyhow::bail!("repository entry path is invalid");
    }
    Ok(())
}

fn is_loopback(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
}

fn write_plugin(root: &Path, manifest: &PluginManifest, files: PluginFiles) -> Result<()> {
    fs::create_dir_all(root).context("failed to create plugin directory")?;
    let nanos =
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |duration| duration.as_nanos());
    let temp = root.join(format!(".install-{}-{nanos}", manifest.id));
    let result = (|| -> Result<()> {
        fs::create_dir_all(&temp).context("failed to create temporary plugin directory")?;
        fs::write(temp.join("manifest.json"), files.manifest_json)
            .context("failed to write plugin manifest")?;
        let main_path = temp.join(&files.main);
        if !main_path.starts_with(&temp) {
            anyhow::bail!("plugin entry escapes its directory");
        }
        if let Some(parent) = main_path.parent() {
            fs::create_dir_all(parent).context("failed to create plugin entry directory")?;
        }
        fs::write(&main_path, files.main_contents).context("failed to write plugin entry")?;
        let destination = root.join(&manifest.id);
        if destination.exists() {
            anyhow::bail!("plugin is already installed");
        }
        fs::rename(&temp, &destination).context("failed to move plugin into place")?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_repository_paths() {
        for value in ["../plugin", "/plugin", "nested/../../plugin", "plugin\\child"] {
            assert!(validate_relative_path(value).is_err(), "{value}");
        }
        assert!(validate_relative_path("plugins/example").is_ok());
    }

    #[test]
    fn resolves_local_repository_paths() {
        let client = RepositoryClient::new();
        let (index, base) = client.resolve_index("/tmp/plugins").unwrap();
        assert!(matches!(index, IndexLocation::Local(_)));
        assert!(matches!(base, EntryBase::Local(_)));
    }

    #[test]
    fn allows_http_only_on_loopback() {
        let client = RepositoryClient::new();
        assert!(client.resolve_index("http://127.0.0.1:8080/index.json").is_ok());
        assert!(client.resolve_index("http://localhost:8080/index.json").is_ok());
        assert!(client.resolve_index("http://example.com/index.json").is_err());
        assert!(client.resolve_index("https://example.com/index.json").is_ok());
    }
}
