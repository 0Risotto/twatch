//! Plugin manifests and capabilities.
//!
//! Plugins are JavaScript modules discovered from local folders.  A plugin
//! declares its media types, resources, catalogs, and permissions in a
//! `manifest.json` before the host loads its entry module.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::catalog::{MediaType, ReleaseSource};
use serde_json::Value;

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
    Covers,
    /// Event-driven playback hooks (state reports, seek policy, controls).
    Playback,
}

/// Access a plugin may request from the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PluginPermission {
    Network,
    LibraryRead,
    PlaybackRead,
    PlaybackControl,
    PlaybackPolicy,
    Storage,
    Realtime,
    UiPlayer,
    UiCatalog,
}

/// One option in a select or multi-select setting.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginSettingOption {
    pub label: String,
    pub value: String,
}

/// One user-configurable plugin setting.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum PluginSetting {
    Text {
        key: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        secret: bool,
        #[serde(default)]
        required: bool,
        #[serde(default)]
        default: Option<String>,
        #[serde(default)]
        placeholder: Option<String>,
    },
    Toggle {
        key: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        default: Option<bool>,
    },
    Select {
        key: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        options: Vec<PluginSettingOption>,
        #[serde(default)]
        default: Option<String>,
    },
    MultiSelect {
        key: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        options: Vec<PluginSettingOption>,
        #[serde(default)]
        default: Vec<String>,
    },
}

impl PluginSetting {
    #[must_use]
    pub fn key(&self) -> &str {
        match self {
            Self::Text { key, .. }
            | Self::Toggle { key, .. }
            | Self::Select { key, .. }
            | Self::MultiSelect { key, .. } => key,
        }
    }

    #[must_use]
    pub fn label(&self) -> &str {
        match self {
            Self::Text { label, .. }
            | Self::Toggle { label, .. }
            | Self::Select { label, .. }
            | Self::MultiSelect { label, .. } => label,
        }
    }

    #[must_use]
    pub fn default_value(&self) -> Option<Value> {
        match self {
            Self::Text { default, .. } => {
                default.as_ref().map(|value| Value::String(value.clone()))
            }
            Self::Toggle { default, .. } => default.map(Value::Bool),
            Self::Select { default, .. } => {
                default.as_ref().map(|value| Value::String(value.clone()))
            }
            Self::MultiSelect { default, .. } => {
                Some(Value::Array(default.iter().cloned().map(Value::String).collect()))
            }
        }
    }

    pub fn validate_value(&self, value: &Value) -> Result<(), String> {
        match self {
            Self::Text { .. } => {
                if value.is_string() {
                    Ok(())
                } else {
                    Err("must be a string".into())
                }
            }
            Self::Toggle { .. } => {
                if value.is_boolean() {
                    Ok(())
                } else {
                    Err("must be a boolean".into())
                }
            }
            Self::Select { options, .. } => {
                let Some(value) = value.as_str() else {
                    return Err("must be a string".into());
                };
                if options.iter().any(|option| option.value == value) {
                    Ok(())
                } else {
                    Err("must be one of the declared options".into())
                }
            }
            Self::MultiSelect { options, .. } => {
                let Some(values) = value.as_array() else {
                    return Err("must be an array of strings".into());
                };
                let values: Vec<&str> = values.iter().filter_map(Value::as_str).collect();
                if values.len() != value.as_array().map_or(0, Vec::len) {
                    return Err("must be an array of strings".into());
                }
                if values.iter().all(|value| options.iter().any(|option| option.value == *value)) {
                    Ok(())
                } else {
                    Err("contains an undeclared option".into())
                }
            }
        }
    }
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
    /// Release sources this plugin can return. Empty means unspecified.
    #[serde(default)]
    pub release_sources: Vec<ReleaseSource>,
    #[serde(default)]
    pub permissions: Vec<PluginPermission>,
    #[serde(default)]
    pub settings: Vec<PluginSetting>,
}

const fn default_api_version() -> u32 {
    1
}

impl PluginManifest {
    /// Validate fields that the host relies on for safe discovery and routing.
    ///
    /// This does not execute plugin code.
    pub fn validate(&self) -> Result<(), PluginManifestError> {
        if !matches!(self.api_version, 1 | 2) {
            return Err(PluginManifestError::UnsupportedApiVersion(self.api_version));
        }
        if self.resources.contains(&PluginResource::Playback) && self.api_version < 2 {
            return Err(PluginManifestError::PlaybackRequiresApiV2);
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
        if !self.release_sources.is_empty() && !self.resources.contains(&PluginResource::Releases) {
            return Err(PluginManifestError::MissingReleasesResource);
        }
        let mut setting_keys = std::collections::HashSet::new();
        for setting in &self.settings {
            if setting.key().is_empty()
                || setting.key().len() > MAX_ID_LEN
                || !setting
                    .key()
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
            {
                return Err(PluginManifestError::InvalidSettingKey);
            }
            if setting.label().trim().is_empty() || setting.label().len() > MAX_NAME_LEN {
                return Err(PluginManifestError::InvalidSettingLabel);
            }
            if !setting_keys.insert(setting.key()) {
                return Err(PluginManifestError::DuplicateSetting(setting.key().into()));
            }
            match setting {
                PluginSetting::Select { options, default, .. } => {
                    if options.is_empty() {
                        return Err(PluginManifestError::InvalidSettingOptions);
                    }
                    if let Some(default) = default
                        && !options.iter().any(|option| &option.value == default)
                    {
                        return Err(PluginManifestError::InvalidSettingDefault);
                    }
                }
                PluginSetting::MultiSelect { options, default, .. } => {
                    if options.is_empty() {
                        return Err(PluginManifestError::InvalidSettingOptions);
                    }
                    if default
                        .iter()
                        .any(|value| !options.iter().any(|option| &option.value == value))
                    {
                        return Err(PluginManifestError::InvalidSettingDefault);
                    }
                }
                PluginSetting::Text { .. } | PluginSetting::Toggle { .. } => {}
            }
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
    #[serde(default)]
    pub release_sources: Vec<ReleaseSource>,
    pub permissions: Vec<PluginPermission>,
    pub settings: Vec<PluginSetting>,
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
            release_sources: manifest.release_sources.clone(),
            permissions: manifest.permissions.clone(),
            settings: manifest.settings.clone(),
            enabled: true,
            error: None,
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum PluginManifestError {
    #[error("unsupported plugin API version {0}")]
    UnsupportedApiVersion(u32),
    #[error("playback plugins require plugin API version 2")]
    PlaybackRequiresApiV2,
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
    #[error("plugin declares release sources but not the releases resource")]
    MissingReleasesResource,
    #[error("plugin setting key is missing or invalid")]
    InvalidSettingKey,
    #[error("plugin setting label is missing or too long")]
    InvalidSettingLabel,
    #[error("plugin setting has no options")]
    InvalidSettingOptions,
    #[error("plugin setting default is not one of its options")]
    InvalidSettingDefault,
    #[error("plugin setting key is duplicated: {0}")]
    DuplicateSetting(String),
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
            release_sources: Vec::new(),
            permissions: vec![PluginPermission::Network],
            settings: Vec::new(),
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

    #[test]
    fn release_sources_require_the_releases_resource() {
        let mut manifest = valid();
        manifest.release_sources = vec![ReleaseSource::Torrent];
        assert!(manifest.validate().is_ok());

        manifest.resources.retain(|resource| *resource != PluginResource::Releases);
        assert_eq!(manifest.validate(), Err(PluginManifestError::MissingReleasesResource));
    }

    #[test]
    fn playback_hooks_require_api_version_two() {
        let mut manifest = valid();
        manifest.resources = vec![PluginResource::Playback];
        assert_eq!(manifest.validate(), Err(PluginManifestError::PlaybackRequiresApiV2));

        manifest.api_version = 2;
        manifest.permissions = vec![
            PluginPermission::PlaybackRead,
            PluginPermission::PlaybackControl,
            PluginPermission::PlaybackPolicy,
        ];
        assert!(manifest.validate().is_ok());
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

/// Effective settings and declared schema for one plugin.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginSettingsView {
    pub settings: Vec<PluginSetting>,
    #[ts(type = "Record<string, unknown>")]
    pub values: BTreeMap<String, Value>,
}

/// One declarative UI slot currently owned by a plugin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginUiSlot {
    pub plugin_id: String,
    pub slot: String,
    #[ts(type = "unknown")]
    pub value: Value,
}
