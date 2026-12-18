//! Sandboxed execution of plugin entry modules.
//!
//! Each call gets a fresh QuickJS runtime.  Plugins only receive a small
//! context object; filesystem access is not exposed.  HTTP is mediated by the
//! host so response limits and timeouts are enforced in Rust.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use rquickjs::{Constructor, Context as JsContext, Function, Module, Object, Promise, Runtime};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use twatch_core::domain::catalog::{
    CatalogItemPage, CatalogItemResponse, CatalogReleasePage, CoverResponse,
};
use twatch_core::domain::plugin::{PluginManifest, PluginPermission};

const MAX_SOURCE_BYTES: usize = 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 2 * 1024 * 1024;
const PLUGIN_MEMORY_BYTES: usize = 32 * 1024 * 1024;
const PLUGIN_STACK_BYTES: usize = 512 * 1024;
const PLUGIN_WALL_TIME: Duration = Duration::from_secs(12);
const HTTP_TIMEOUT: Duration = Duration::from_secs(12);

const CONTEXT_JS: &str = r#"
globalThis.__twatch_ctx = {
  pluginId: globalThis.__twatch_plugin_id,
  version: globalThis.__twatch_plugin_version,
  settings: JSON.parse(globalThis.__twatch_settings_json),
  fetchJson: async (url, options = {}) => {
    const response = JSON.parse(__host_fetch(JSON.stringify({ url, ...options })));
    if (!response.ok) {
      throw new Error(response.body || `HTTP ${response.status}`);
    }
    return JSON.parse(response.body);
  },
  fetchText: async (url, options = {}) => {
    const response = JSON.parse(__host_fetch(JSON.stringify({ url, ...options })));
    if (!response.ok) {
      throw new Error(response.body || `HTTP ${response.status}`);
    }
    return response.body;
  },
  getText: async (url, options = {}) => {
    const response = JSON.parse(__host_fetch(JSON.stringify({ url, ...options })));
    if (!response.ok) {
      throw new Error(response.body || `HTTP ${response.status}`);
    }
    return response.body;
  },
  log: (...values) => __host_log(values.map(value => String(value)).join(" ")),
};

const __twatch_defaults = {
  search: { items: [], nextPage: null },
  catalog: { items: [], nextPage: null },
  meta: { item: null },
  releases: { releases: [] },
  cover: { cover: null },
};

globalThis.__twatch_call = async (instance, method, requestJson) => {
  const request = JSON.parse(requestJson);
  const fn = instance[method];
  if (typeof fn !== "function") {
    return JSON.stringify(__twatch_defaults[method] ?? null);
  }
  const result = await fn.call(instance, globalThis.__twatch_ctx, request);
  return JSON.stringify(result ?? null);
};
"#;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FetchRequest {
    url: String,
    #[serde(default = "default_method")]
    method: String,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    #[serde(default)]
    body: Option<String>,
}

fn default_method() -> String {
    "GET".into()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FetchResponse {
    ok: bool,
    status: u16,
    body: String,
}

/// The method a plugin entry module implements.
#[derive(Debug, Clone, Copy)]
pub(crate) enum PluginMethod {
    Search,
    Catalog,
    Meta,
    Releases,
    Cover,
}

impl PluginMethod {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Search => "search",
            Self::Catalog => "catalog",
            Self::Meta => "meta",
            Self::Releases => "releases",
            Self::Cover => "cover",
        }
    }
}

/// Execute one plugin method synchronously on the calling thread.
///
/// The registry wraps this in `spawn_blocking`; QuickJS is not thread-safe and
/// each call owns its own runtime.
pub(crate) fn call(
    plugin_dir: &Path,
    manifest: &PluginManifest,
    method: PluginMethod,
    request_json: &str,
    settings: &BTreeMap<String, Value>,
) -> Result<String> {
    let source = read_source(plugin_dir, manifest)?;
    let client = reqwest::blocking::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .user_agent("twatch-plugin-host/0.1")
        .build()
        .unwrap_or_else(|error| {
            tracing::warn!("plugin HTTP client fallback: {error}");
            reqwest::blocking::Client::new()
        });
    let started = Instant::now();
    let runtime = Runtime::new().context("failed to create plugin runtime")?;
    runtime.set_memory_limit(PLUGIN_MEMORY_BYTES);
    runtime.set_max_stack_size(PLUGIN_STACK_BYTES);
    runtime.set_interrupt_handler(Some(Box::new(move || started.elapsed() > PLUGIN_WALL_TIME)));

    let ctx = JsContext::full(&runtime).context("failed to create plugin context")?;
    ctx.with(|ctx| -> Result<String> {
        ctx.globals()
            .set("__twatch_plugin_id", manifest.id.clone())
            .context("failed to set plugin id")?;
        ctx.globals()
            .set("__twatch_plugin_version", manifest.version.clone())
            .context("failed to set plugin version")?;
        ctx.globals()
            .set(
                "__twatch_settings_json",
                serde_json::to_string(settings).context("failed to serialize plugin settings")?,
            )
            .context("failed to set plugin settings")?;

        let allow_network = manifest.permissions.contains(&PluginPermission::Network);
        let plugin_id = manifest.id.clone();
        let http = client.clone();
        ctx.globals()
            .set(
                "__host_fetch",
                Function::new(ctx.clone(), move |request: String| {
                    host_fetch(&http, &request, allow_network, &plugin_id)
                })
                .context("failed to expose fetch")?,
            )
            .context("failed to install fetch")?;

        let log_id = manifest.id.clone();
        ctx.globals()
            .set(
                "__host_log",
                Function::new(ctx.clone(), move |message: String| {
                    tracing::debug!(target: "twatch_plugin", plugin = %log_id, "{message}");
                })
                .context("failed to expose log")?,
            )
            .context("failed to install log")?;

        ctx.eval::<(), _>(CONTEXT_JS).context("failed to install plugin context")?;

        let module = Module::declare(ctx.clone(), "plugin.mjs", source)
            .context("failed to compile plugin")?;
        let (module, eval) = module.eval().context("failed to load plugin")?;
        eval.finish::<()>().context("plugin module did not initialize")?;

        let default: Constructor =
            module.get("default").context("plugin must export a default class")?;
        let instance: Object = default.construct(()).context("failed to construct plugin")?;
        let call: Function =
            ctx.globals().get("__twatch_call").context("missing plugin call wrapper")?;
        let promise: Promise = call
            .call((instance, method.as_str(), request_json))
            .context("failed to call plugin method")?;
        let result: String = promise.finish().context("plugin method did not resolve")?;
        Ok(result)
    })
}

fn read_source(plugin_dir: &Path, manifest: &PluginManifest) -> Result<String> {
    let path = safe_entry_path(plugin_dir, &manifest.main)?;
    let metadata = std::fs::metadata(&path).context("plugin entry file is missing")?;
    if metadata.len() > MAX_SOURCE_BYTES as u64 {
        anyhow::bail!("plugin entry file is too large");
    }
    std::fs::read_to_string(&path).context("failed to read plugin entry file")
}

fn safe_entry_path(plugin_dir: &Path, main: &str) -> Result<PathBuf> {
    let path = plugin_dir.join(main);
    if !path.starts_with(plugin_dir) {
        anyhow::bail!("plugin entry path escapes its directory");
    }
    Ok(path)
}

fn host_fetch(
    client: &reqwest::blocking::Client,
    request_json: &str,
    allow_network: bool,
    plugin_id: &str,
) -> String {
    let response = match fetch_inner(client, request_json, allow_network, plugin_id) {
        Ok(response) => response,
        Err(error) => FetchResponse { ok: false, status: 0, body: error.to_string() },
    };
    serde_json::to_string(&response)
        .unwrap_or_else(|_| r#"{"ok":false,"status":0,"body":"serialization failed"}"#.into())
}

fn fetch_inner(
    client: &reqwest::blocking::Client,
    request_json: &str,
    allow_network: bool,
    plugin_id: &str,
) -> Result<FetchResponse> {
    if !allow_network {
        anyhow::bail!("plugin did not declare the network permission");
    }
    let request: FetchRequest =
        serde_json::from_str(request_json).context("invalid fetch request")?;
    let url = reqwest::Url::parse(&request.url).context("invalid URL")?;
    if !matches!(url.scheme(), "http" | "https") {
        anyhow::bail!("only HTTP(S) URLs are allowed");
    }

    let method = if request.method.trim().is_empty() {
        "GET".to_owned()
    } else {
        request.method.trim().to_ascii_uppercase()
    };
    let method = reqwest::Method::from_bytes(method.as_bytes()).context("invalid HTTP method")?;
    let mut builder = client.request(method, url);
    for (key, value) in &request.headers {
        builder = builder.header(key.as_str(), value.as_str());
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let response = builder.send().map_err(|error| {
        tracing::debug!(target: "twatch_plugin", plugin = %plugin_id, "fetch failed: {error}");
        anyhow::anyhow!("request failed")
    })?;
    let status = response.status();
    if response.content_length().is_some_and(|length| length > MAX_RESPONSE_BYTES) {
        anyhow::bail!("response is too large");
    }
    let mut body = String::new();
    response
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_string(&mut body)
        .context("failed to read response")?;
    if body.len() as u64 > MAX_RESPONSE_BYTES {
        anyhow::bail!("response is too large");
    }
    Ok(FetchResponse { ok: status.is_success(), status: status.as_u16(), body })
}

/// Parse a serialized request into JSON for the plugin.  Kept here so all
/// plugin calls use the same encoding.
pub(crate) fn request_json<T: Serialize>(request: &T) -> Result<String> {
    serde_json::to_string(request).context("failed to serialize plugin request")
}

/// Parse a plugin result.  The caller supplies the expected response type.
pub(crate) fn parse_result<T: for<'de> Deserialize<'de>>(value: &str) -> Result<T> {
    serde_json::from_str(value).context("plugin returned an invalid response")
}

pub(crate) fn parse_page(value: &str) -> Result<CatalogItemPage> {
    parse_result(value)
}

pub(crate) fn parse_item(value: &str) -> Result<CatalogItemResponse> {
    parse_result(value)
}

pub(crate) fn parse_releases(value: &str) -> Result<CatalogReleasePage> {
    parse_result(value)
}

pub(crate) fn parse_cover(value: &str) -> Result<CoverResponse> {
    parse_result(value)
}
