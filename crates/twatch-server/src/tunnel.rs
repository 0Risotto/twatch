//! Provider-neutral tunnel adapter manager.
//!
//! Adapters are executable sidecars under `<config_dir>/tunnels/`. They speak a
//! tiny JSON-lines protocol:
//! - `<adapter> describe` prints one JSON descriptor
//! - `<adapter> run` reads one config JSON line on stdin and emits status lines

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex as AsyncMutex;
use twatch_core::config::paths;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TunnelField {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub secret: bool,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub placeholder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdapterDescriptor {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub fields: Vec<TunnelField>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelAdapterInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub fields: Vec<TunnelField>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TunnelState {
    Stopped,
    Starting,
    Live,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    pub state: TunnelState,
    pub adapter: Option<String>,
    pub public_url: Option<String>,
    pub message: Option<String>,
    pub adapters: Vec<TunnelAdapterInfo>,
    pub saved_adapter: Option<String>,
    pub saved_keys: Vec<String>,
    pub adapters_dir: String,
}

#[derive(Debug, Default)]
struct Inner {
    generation: u64,
    state: Option<TunnelState>,
    adapter: Option<String>,
    public_url: Option<String>,
    message: Option<String>,
    saved_adapter: Option<String>,
    saved_config: HashMap<String, String>,
    adapters: Vec<TunnelAdapterInfo>,
}

pub struct TunnelManager {
    adapters_dir: PathBuf,
    config_path: PathBuf,
    /// Loopback origin the tunnel should forward to. Passed to adapters as
    /// `localUrl` in the run config line, alongside adapter-declared fields.
    local_url: String,
    inner: Arc<Mutex<Inner>>,
    child: AsyncMutex<Option<Child>>,
    next_generation: AtomicU64,
}

impl TunnelManager {
    #[must_use]
    pub fn new(config_dir: &Path, local_url: impl Into<String>) -> Self {
        let adapters_dir = paths::tunnels_dir(config_dir);
        let config_path = paths::tunnel_config_file(config_dir);
        let mut inner = Inner { state: Some(TunnelState::Stopped), ..Inner::default() };
        if let Ok(raw) = std::fs::read_to_string(&config_path)
            && let Ok(saved) = serde_json::from_str::<SavedTunnelConfig>(&raw)
        {
            inner.saved_adapter = Some(saved.adapter);
            inner.saved_config = saved.fields;
        }
        Self {
            adapters_dir,
            config_path,
            local_url: local_url.into(),
            inner: Arc::new(Mutex::new(inner)),
            child: AsyncMutex::new(None),
            next_generation: AtomicU64::new(1),
        }
    }

    #[must_use]
    pub fn live_url(&self) -> Option<String> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (inner.state == Some(TunnelState::Live)).then(|| inner.public_url.clone()).flatten()
    }

    #[must_use]
    pub fn adapters_dir(&self) -> &Path {
        &self.adapters_dir
    }

    pub async fn scan(&self) -> Vec<TunnelAdapterInfo> {
        let entries = std::fs::read_dir(&self.adapters_dir).ok();
        let mut adapters = Vec::new();
        if let Some(entries) = entries {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let Some(id) = path.file_name().and_then(|name| name.to_str()).map(str::to_owned)
                else {
                    continue;
                };
                if id.starts_with('.') {
                    continue;
                }
                if let Some(info) = describe_adapter(&id, &path).await {
                    adapters.push(info);
                }
            }
        }
        adapters.sort_by(|left, right| {
            (!left.fields.is_empty())
                .cmp(&!right.fields.is_empty())
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.adapters = adapters.clone();
        adapters
    }

    pub async fn status(&self) -> TunnelStatus {
        let adapters = self.scan().await;
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        TunnelStatus {
            state: inner.state.unwrap_or(TunnelState::Stopped),
            adapter: inner.adapter.clone(),
            public_url: inner.public_url.clone(),
            message: inner.message.clone(),
            adapters,
            saved_adapter: inner.saved_adapter.clone(),
            saved_keys: {
                let mut keys: Vec<String> = inner
                    .saved_config
                    .iter()
                    .filter(|(_, value)| !value.is_empty())
                    .map(|(key, _)| key.clone())
                    .collect();
                keys.sort();
                keys
            },
            adapters_dir: self.adapters_dir.display().to_string(),
        }
    }

    pub async fn start(
        &self,
        adapter_id: &str,
        fields: HashMap<String, String>,
    ) -> Result<TunnelStatus, String> {
        self.stop().await;
        let adapters = self.scan().await;
        let Some(info) = adapters.into_iter().find(|adapter| adapter.id == adapter_id) else {
            return Err("Tunnel adapter not found".into());
        };
        let use_saved = fields.is_empty();
        let (fields, saved_adapter) = {
            let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (fields, inner.saved_adapter.clone())
        };
        let config = if use_saved && saved_adapter.as_deref() == Some(adapter_id) {
            self.inner.lock().unwrap_or_else(|e| e.into_inner()).saved_config.clone()
        } else {
            for field in &info.fields {
                if field.required
                    && fields.get(&field.key).is_none_or(|value| value.trim().is_empty())
                {
                    return Err(format!("{} is required", field.label));
                }
            }
            fields
        };
        self.save_config(adapter_id, &config)?;
        let path = self.adapters_dir.join(adapter_id);
        let generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
        {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.generation = generation;
            inner.state = Some(TunnelState::Starting);
            inner.adapter = Some(adapter_id.to_owned());
            inner.public_url = None;
            inner.message = None;
            inner.saved_adapter = Some(adapter_id.to_owned());
            inner.saved_config = config.clone();
        }

        let mut command = Command::new(&path);
        command.arg("run").kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        command.stdin(std::process::Stdio::piped());
        command.stdout(std::process::Stdio::piped());
        command.stderr(std::process::Stdio::piped());
        let mut child = command.spawn().map_err(|error| {
            let message = format!("Could not launch tunnel adapter: {error}");
            self.set_error(generation, message.clone());
            message
        })?;
        if let Some(mut stdin) = child.stdin.take() {
            let mut payload = serde_json::Map::new();
            payload.insert("localUrl".into(), serde_json::Value::String(self.local_url.clone()));
            for (key, value) in &config {
                payload.insert(key.clone(), serde_json::Value::String(value.clone()));
            }
            let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
            let _ = stdin.write_all(line.as_bytes()).await;
            let _ = stdin.write_all(b"\n").await;
            let _ = stdin.shutdown().await;
        }
        let stdout = child.stdout.take();
        if let Some(stderr) = child.stderr.take() {
            let inner = Arc::clone(&self.inner);
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                let mut last = String::new();
                while let Ok(Some(line)) = lines.next_line().await {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    last = redact_line(line);
                    if last.len() > 240 {
                        last.truncate(240);
                    }
                }
                if !last.is_empty() {
                    let mut inner = inner.lock().unwrap_or_else(|e| e.into_inner());
                    if inner.generation == generation && inner.state == Some(TunnelState::Starting)
                    {
                        inner.message = Some(last);
                    }
                }
            });
        }
        *self.child.lock().await = Some(child);

        if let Some(stdout) = stdout {
            let inner = Arc::clone(&self.inner);
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                loop {
                    match lines.next_line().await {
                        Ok(Some(line)) => handle_adapter_line(&inner, generation, &line),
                        Ok(None) | Err(_) => {
                            let mut inner = inner.lock().unwrap_or_else(|e| e.into_inner());
                            if inner.generation == generation
                                && matches!(
                                    inner.state,
                                    Some(TunnelState::Starting | TunnelState::Live)
                                )
                            {
                                inner.state = Some(TunnelState::Error);
                                inner.public_url = None;
                                inner.message = Some(
                                    inner
                                        .message
                                        .clone()
                                        .unwrap_or_else(|| "Tunnel adapter exited".into()),
                                );
                            }
                            break;
                        }
                    }
                }
            });
        }

        let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
        loop {
            let state = {
                let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                if inner.generation != generation {
                    return Err("Tunnel start was cancelled".into());
                }
                (inner.state, inner.public_url.clone(), inner.message.clone())
            };
            match state.0 {
                Some(TunnelState::Live) => {
                    let url = state.1.unwrap_or_default();
                    if let Err(error) = validate_public_url(&url) {
                        self.stop().await;
                        self.set_error(generation, error.clone());
                        return Err(error);
                    }
                    let health_url =
                        format!("{}{}", url.trim_end_matches('/'), crate::routes::paths::HEALTH);
                    let client = reqwest::Client::new();
                    let mut healthy = false;
                    for attempt in 0..20 {
                        if client
                            .get(&health_url)
                            .timeout(Duration::from_secs(4))
                            .send()
                            .await
                            .is_ok_and(|response| response.status().is_success())
                        {
                            healthy = true;
                            break;
                        }
                        if attempt < 19 {
                            tokio::time::sleep(Duration::from_secs(2)).await;
                        }
                    }
                    if !healthy {
                        self.stop().await;
                        let message = "Tunnel URL did not pass the public health check".to_owned();
                        self.set_error(generation, message.clone());
                        return Err(message);
                    }
                    return Ok(self.status().await);
                }
                Some(TunnelState::Error) => {
                    return Err(state.2.unwrap_or_else(|| "Tunnel adapter failed".into()));
                }
                _ if tokio::time::Instant::now() >= deadline => {
                    self.stop().await;
                    let message = "Timed out waiting for the tunnel adapter".to_owned();
                    self.set_error(generation, message.clone());
                    return Err(message);
                }
                _ => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    }

    /// Start the saved tunnel configuration if it exists, otherwise fall back
    /// to the first adapter that needs no configuration (such as quick tunnel).
    /// This keeps named-tunnel users on their stable public URL for one-click
    /// party invites without visiting Settings.
    pub async fn ensure_running(&self) -> Result<(), String> {
        if self.live_url().is_some() {
            return Ok(());
        }
        let saved_adapter = {
            let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.saved_adapter.clone()
        };
        if let Some(adapter) = saved_adapter {
            let adapters = self.scan().await;
            if adapters.iter().any(|info| info.id == adapter) {
                match self.start(&adapter, HashMap::new()).await {
                    Ok(_) => return Ok(()),
                    Err(error) => {
                        tracing::warn!(adapter = %adapter, "Saved tunnel failed: {error}");
                    }
                }
            }
        }
        let adapters = self.scan().await;
        if let Some(adapter) =
            adapters.into_iter().find(|adapter| adapter.fields.iter().all(|field| !field.required))
        {
            self.start(&adapter.id, HashMap::new()).await?;
        }
        Ok(())
    }

    pub async fn stop(&self) {
        {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
            inner.state = Some(TunnelState::Stopped);
            inner.public_url = None;
            inner.message = None;
            inner.adapter = None;
        }
        if let Some(mut child) = self.child.lock().await.take() {
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                // Adapters spawn their own connector child. Both inherit the
                // adapter's process group, so terminate the whole group first.
                let _ =
                    std::process::Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
                if tokio::time::timeout(Duration::from_secs(5), child.wait()).await.is_ok() {
                    return;
                }
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
    }

    fn set_error(&self, generation: u64, message: String) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.generation == generation {
            inner.state = Some(TunnelState::Error);
            inner.public_url = None;
            inner.message = Some(message);
        }
    }

    fn save_config(&self, adapter: &str, fields: &HashMap<String, String>) -> Result<(), String> {
        let payload =
            SerializableSavedTunnelConfig { adapter: adapter.to_owned(), fields: fields.clone() };
        let json = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
        if let Some(parent) = self.config_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = self.config_path.with_extension("tmp");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
        use std::io::Write;
        file.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.config_path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[derive(Deserialize)]
struct SavedTunnelConfig {
    adapter: String,
    #[serde(default)]
    fields: HashMap<String, String>,
}

#[derive(Serialize)]
struct SerializableSavedTunnelConfig {
    adapter: String,
    fields: HashMap<String, String>,
}

async fn describe_adapter(id: &str, path: &Path) -> Option<TunnelAdapterInfo> {
    let output =
        tokio::time::timeout(Duration::from_secs(3), Command::new(path).arg("describe").output())
            .await
            .ok()?
            .ok()?;
    if !output.status.success() {
        return None;
    }
    let descriptor: AdapterDescriptor = serde_json::from_slice(&output.stdout).ok()?;
    Some(TunnelAdapterInfo {
        id: id.to_owned(),
        name: if descriptor.name.trim().is_empty() { id.to_owned() } else { descriptor.name },
        description: descriptor.description,
        fields: descriptor.fields,
    })
}

fn handle_adapter_line(inner: &Arc<Mutex<Inner>>, generation: u64, line: &str) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };
    let mut inner = inner.lock().unwrap_or_else(|e| e.into_inner());
    if inner.generation != generation {
        return;
    }
    match value.get("type").and_then(serde_json::Value::as_str) {
        Some("status") => {
            if let Some(message) = value.get("message").and_then(serde_json::Value::as_str) {
                inner.message = Some(redact_line(message));
            }
        }
        Some("live") => {
            let Some(url) = value.get("publicUrl").and_then(serde_json::Value::as_str) else {
                return;
            };
            match validate_public_url(url) {
                Ok(url) => {
                    inner.state = Some(TunnelState::Live);
                    inner.public_url = Some(url);
                    inner.message = None;
                }
                Err(error) => {
                    inner.state = Some(TunnelState::Error);
                    inner.public_url = None;
                    inner.message = Some(error);
                }
            }
        }
        Some("error") => {
            inner.state = Some(TunnelState::Error);
            inner.public_url = None;
            inner.message = Some(
                value
                    .get("message")
                    .and_then(serde_json::Value::as_str)
                    .map(redact_line)
                    .unwrap_or_else(|| "Tunnel adapter error".into()),
            );
        }
        _ => {}
    }
}

fn redact_line(line: &str) -> String {
    // Never let obvious credential-shaped values leak into status messages.
    line.split_whitespace()
        .map(|part| {
            if part.len() > 24
                && part
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
                && part.chars().any(|ch| ch.is_ascii_digit())
            {
                "[redacted]"
            } else {
                part
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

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
    use super::*;
    use std::os::unix::fs::PermissionsExt;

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

    #[tokio::test]
    async fn starts_and_stops_mock_adapter() {
        let dir = std::env::temp_dir().join(format!(
            "twatch_tunnel_{}",
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let adapters = dir.join("tunnels");
        std::fs::create_dir_all(&adapters).unwrap();
        let script = adapters.join("mock");
        std::fs::write(
            &script,
            r#"#!/bin/sh
if [ "$1" = "describe" ]; then
  echo '{"name":"Mock tunnel","description":"Test adapter","fields":[{"key":"token","label":"Token","secret":true,"required":true}]}'
  exit 0
fi
read config
echo '{"type":"status","status":"starting"}'
echo '{"type":"live","publicUrl":"https://example.test"}'
sleep 30
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let manager = TunnelManager::new(&dir, "http://127.0.0.1:7890");
        let adapters = manager.scan().await;
        assert_eq!(adapters.len(), 1);
        assert_eq!(adapters[0].id, "mock");
        let mut fields = HashMap::new();
        fields.insert("token".into(), "very-secret-token-value".into());
        // Health check fails for example.test, but the adapter lifecycle state
        // should still be exercised without panicking.
        let _ = manager.start("mock", fields).await;
        manager.stop().await;
        let status = manager.status().await;
        assert_eq!(status.state, TunnelState::Stopped);
        assert!(status.public_url.is_none());
        assert!(!serde_json::to_string(&status).unwrap().contains("very-secret-token-value"));
    }
}
