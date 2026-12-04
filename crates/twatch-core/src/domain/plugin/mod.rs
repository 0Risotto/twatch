//! Plugin manifests and capabilities.
//!
//! Plugins are JavaScript modules discovered from local folders.  A plugin
//! declares its media types, resources, catalogs, and permissions in a
//! `manifest.json` before the host loads its entry module.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::catalog::MediaType;

const MAX_ID_LEN: usize = 120;
const MAX_NAME_LEN: usize = 80;
const MAX_VERSION_LEN: usize = 40;
const MAX_MAIN_LEN: usize = 240;

/// A capability implemented by a plugin.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PluginResource {
    Search,
    Catalog,
    Meta,
    Releases,
}

/// Access a plugin may request from the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PluginPermission {
    Network,
    LibraryRead,
}

/// One catalog row declared by a plugin.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginCatalog {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub media_type: MediaType,
}

/// The static plugin description loaded before any JavaScript runs.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginManifest {
    #[serde(default = "default_api_version")]
    pub api_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: Option<String>,
    /// Path to the ES module entry file, relative to the plugin directory.
    pub main: String,
    pub types: Vec<MediaType>,
    pub resources: Vec<PluginResource>,
    #[serde(default)]
    pub catalogs: Vec<PluginCatalog>,
    #[serde(default)]
    pub permissions: Vec<PluginPermission>,
}

const fn default_api_version() -> u32 {
    1
}

impl PluginManifest {
    /// Validate fields that the host relies on for safe discovery and routing.
    ///
    /// This does not execute plugin code.
    pub fn validate(&self) -> Result<(), PluginManifestError> {
        if self.api_version != 1 {
            return Err(PluginManifestError::UnsupportedApiVersion(self.api_version));
        }
        if self.id.is_empty()
            || self.id.len() > MAX_ID_LEN
            || !self
                .id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
        {
            return Err(PluginManifestError::InvalidId);
        }
        if self.name.trim().is_empty() || self.name.len() > MAX_NAME_LEN {
            return Err(PluginManifestError::InvalidName);
        }
        if self.version.trim().is_empty() || self.version.len() > MAX_VERSION_LEN {
            return Err(PluginManifestError::InvalidVersion);
        }
        if self.types.is_empty() {
            return Err(PluginManifestError::NoTypes);
        }
        if self.resources.is_empty() {
            return Err(PluginManifestError::NoResources);
        }
        validate_main(&self.main)?;

        let mut catalog_ids = std::collections::HashSet::new();
        for catalog in &self.catalogs {
            if catalog.id.is_empty()
                || catalog.id.len() > MAX_ID_LEN
                || !catalog
                    .id
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
            {
                return Err(PluginManifestError::InvalidCatalogId);
            }
            if catalog.name.trim().is_empty() || catalog.name.len() > MAX_NAME_LEN {
                return Err(PluginManifestError::InvalidCatalogName);
            }
            if !self.types.contains(&catalog.media_type) {
                return Err(PluginManifestError::CatalogTypeNotDeclared);
            }
            if !catalog_ids.insert(catalog.id.as_str()) {
                return Err(PluginManifestError::DuplicateCatalog(catalog.id.clone()));
            }
        }
        if !self.catalogs.is_empty() && !self.resources.contains(&PluginResource::Catalog) {
            return Err(PluginManifestError::MissingCatalogResource);
        }
        Ok(())
    }
}

/// A parsed repository index entry. Repositories are deliberately just a list
/// of plugin paths; the plugin manifests remain the source of truth.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginRepositoryEntry {
    pub main: String,
}

/// Summary shown in Settings.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginSummary {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: Option<String>,
    pub types: Vec<MediaType>,
    pub resources: Vec<PluginResource>,
    pub catalogs: Vec<PluginCatalog>,
    pub permissions: Vec<PluginPermission>,
    pub enabled: bool,
    pub error: Option<String>,
}

impl PluginSummary {
    #[must_use]
    pub fn from_manifest(manifest: &PluginManifest) -> Self {
        Self {
            id: manifest.id.clone(),
            name: manifest.name.clone(),
            version: manifest.version.clone(),
            description: manifest.description.clone(),
            types: manifest.types.clone(),
            resources: manifest.resources.clone(),
            catalogs: manifest.catalogs.clone(),
            permissions: manifest.permissions.clone(),
            enabled: true,
            error: None,
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum PluginManifestError {
    #[error("unsupported plugin API version {0}")]
    UnsupportedApiVersion(u32),
    #[error("plugin id is missing or invalid")]
    InvalidId,
    #[error("plugin name is missing or too long")]
    InvalidName,
    #[error("plugin version is missing or too long")]
    InvalidVersion,
    #[error("plugin must declare at least one media type")]
    NoTypes,
    #[error("plugin must declare at least one resource")]
    NoResources,
    #[error(
        "plugin entry path must be relative, below the plugin directory, and end in .js or .mjs"
    )]
    InvalidMain,
    #[error("catalog id is missing or invalid")]
    InvalidCatalogId,
    #[error("catalog name is missing or too long")]
    InvalidCatalogName,
    #[error("catalog type is not declared by the plugin")]
    CatalogTypeNotDeclared,
    #[error("catalog id is duplicated: {0}")]
    DuplicateCatalog(String),
    #[error("plugin declares catalogs but not the catalog resource")]
    MissingCatalogResource,
}

fn validate_main(main: &str) -> Result<(), PluginManifestError> {
    if main.is_empty() || main.len() > MAX_MAIN_LEN {
        return Err(PluginManifestError::InvalidMain);
    }
    let path = std::path::Path::new(main);
    if path.is_absolute() {
        return Err(PluginManifestError::InvalidMain);
    }
    if path.components().any(|component| {
        matches!(
            component,
            std::path::Component::ParentDir
                | std::path::Component::RootDir
                | std::path::Component::Prefix(_)
        )
    }) {
        return Err(PluginManifestError::InvalidMain);
    }
    if !matches!(path.extension().and_then(|ext| ext.to_str()), Some("js" | "mjs")) {
        return Err(PluginManifestError::InvalidMain);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid() -> PluginManifest {
        PluginManifest {
            api_version: 1,
            id: "example.media".into(),
            name: "Example".into(),
            version: "1.0.0".into(),
            description: None,
            main: "index.js".into(),
            types: vec![MediaType::Movie, MediaType::Book],
            resources: vec![PluginResource::Search, PluginResource::Releases],
            catalogs: Vec::new(),
            permissions: vec![PluginPermission::Network],
        }
    }

    #[test]
    fn accepts_a_minimal_manifest() {
        assert!(valid().validate().is_ok());
    }

    #[test]
    fn rejects_unsafe_entry_paths() {
        for main in ["../index.js", "/index.js", "nested/../../index.js", "index.ts"] {
            let mut manifest = valid();
            manifest.main = main.into();
            assert_eq!(manifest.validate(), Err(PluginManifestError::InvalidMain), "{main}");
        }
    }

    #[test]
    fn rejects_duplicate_catalogs_and_unknown_types() {
        let mut manifest = valid();
        manifest.resources.push(PluginResource::Catalog);
        manifest.catalogs = vec![
            PluginCatalog {
                id: "popular".into(),
                name: "Popular".into(),
                media_type: MediaType::Movie,
            },
            PluginCatalog {
                id: "popular".into(),
                name: "Again".into(),
                media_type: MediaType::Movie,
            },
        ];
        assert_eq!(
            manifest.validate(),
            Err(PluginManifestError::DuplicateCatalog("popular".into()))
        );

        manifest.catalogs[1].id = "books".into();
        manifest.catalogs[1].media_type = MediaType::Music;
        assert_eq!(manifest.validate(), Err(PluginManifestError::CatalogTypeNotDeclared));
    }
}

/// A plugin advertised by a repository before installation.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryPluginPreview {
    pub plugin: PluginSummary,
    pub installed: bool,
    pub error: Option<String>,
}

/// Result of inspecting a plugin repository without installing anything.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryPreview {
    pub source: String,
    pub plugins: Vec<RepositoryPluginPreview>,
    pub failures: Vec<RepositoryFailure>,
}

/// A repository entry or plugin that could not be inspected or installed.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryFailure {
    /// The repository entry or plugin id that failed.
    pub reference: String,
    pub message: String,
}

/// Result of installing selected plugins from a repository.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryInstallResult {
    pub installed: Vec<PluginSummary>,
    pub failures: Vec<RepositoryFailure>,
}
