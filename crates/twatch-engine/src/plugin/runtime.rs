//! Sandboxed execution of plugin entry modules.
//!
//! Provider methods use a fresh QuickJS runtime per call. Event-driven
//! playback plugins get a persistent worker thread so module state survives
//! between hooks. Plugins only receive a small context object; filesystem
//! access is not exposed. HTTP is mediated by the host so response limits and
//! timeouts are enforced in Rust.

use std::collections::{BTreeMap, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, mpsc};

use futures_util::{SinkExt, StreamExt};
use std::time::{Duration, Instant};
use tokio::sync::mpsc as tokio_mpsc;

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
const MAX_STORAGE_BYTES: usize = 512 * 1024;
const MAX_STORAGE_KEY_LEN: usize = 128;
const MAX_STORAGE_VALUE_BYTES: usize = 64 * 1024;
const MAX_UI_SLOT_VALUE_BYTES: usize = 16 * 1024;
const WORKER_CALL_TIMEOUT: Duration = Duration::from_secs(15);

pub(crate) type UiSlots = Arc<RwLock<BTreeMap<String, BTreeMap<String, Value>>>>;

pub(crate) struct HostContext {
    pub plugin_dir: PathBuf,
    pub manifest: PluginManifest,
    pub settings: BTreeMap<String, Value>,
    pub data_path: PathBuf,
    pub ui_slots: UiSlots,
    pub realtime: RealtimeHandle,
}

struct RealtimeInner {
    outbox: Option<tokio_mpsc::Sender<String>>,
    stop: Option<Arc<AtomicBool>>,
    inbox: VecDeque<String>,
    connected: bool,
}

pub(crate) struct RealtimeHandle {
    inner: Arc<Mutex<RealtimeInner>>,
}

impl RealtimeHandle {
    pub(crate) fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(RealtimeInner {
                outbox: None,
                stop: None,
                inbox: VecDeque::new(),
                connected: false,
            })),
        }
    }

    fn shared(&self) -> Arc<Mutex<RealtimeInner>> {
        Arc::clone(&self.inner)
    }
}

impl Drop for RealtimeHandle {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.inner.lock() {
            if let Some(stop) = inner.stop.take() {
                stop.store(true, Ordering::SeqCst);
            }
            inner.outbox = None;
            inner.connected = false;
        }
    }
}

const CONTEXT_JS: &str = r#"
globalThis.__twatch_host = (raw) => {
  const result = JSON.parse(raw);
  if (!result.ok) {
    throw new Error(result.error || "host error");
  }
  return result.value;
};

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
  storage: {
    get: async (key) => __twatch_host(__host_storage_get(String(key))),
    set: async (key, value) => {
      __twatch_host(__host_storage_set(JSON.stringify({ key: String(key), value })));
    },
    delete: async (key) => {
      __twatch_host(__host_storage_delete(String(key)));
    },
  },
  ui: {
    setSlot: (slot, value) => {
      __twatch_host(__host_ui_set(JSON.stringify({ slot: String(slot), value })));
    },
    clearSlot: (slot) => {
      __twatch_host(__host_ui_clear(String(slot)));
    },
  },
  realtime: {
    connect: (url) => __twatch_host(__host_realtime_connect(String(url))),
    send: (message) => {
      const text = typeof message === "string" ? message : JSON.stringify(message);
      __twatch_host(__host_realtime_send(text));
    },
    poll: () => __twatch_host(__host_realtime_poll()),
    close: () => {
      __twatch_host(__host_realtime_close());
    },
    connected: () => __twatch_host(__host_realtime_connected()),
  },
  log: (...values) => __host_log(values.map(value => String(value)).join(" ")),
};

const __twatch_defaults = {
  search: { items: [], nextPage: null },
  catalog: { items: [], nextPage: null },
  meta: { item: null },
  releases: { releases: [] },
  cover: { cover: null },
  onPlaybackState: { commands: [] },
  onSeekRequest: { allow: true, position: null, reason: null },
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

globalThis.__twatch_bind = (instance) => {
  globalThis.__twatch_instance = instance;
};

globalThis.__twatch_dispatch = async (method, requestJson) =>
  __twatch_call(globalThis.__twatch_instance, method, requestJson);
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

/// The method a provider plugin entry module implements.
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

/// Execute one provider method synchronously on the calling thread.
///
/// The registry wraps this in `spawn_blocking`; QuickJS is not thread-safe and
/// each call owns its own runtime.
pub(crate) fn call(host: &HostContext, method: PluginMethod, request_json: &str) -> Result<String> {
    let source = read_source(&host.plugin_dir, &host.manifest)?;
    let client = http_client();
    let started = Arc::new(Mutex::new(Instant::now()));
    let runtime = new_runtime(Arc::clone(&started))?;
    let ctx = JsContext::full(&runtime).context("failed to create plugin context")?;
    ctx.with(|ctx| -> Result<String> {
        install_host_functions(&ctx, host, &client, &started)?;
        ctx.eval::<(), _>(CONTEXT_JS).context("failed to install plugin context")?;
        let instance = load_instance(&ctx, source)?;
        let call: Function =
            ctx.globals().get("__twatch_call").context("missing plugin call wrapper")?;
        let promise: Promise = call
            .call((instance, method.as_str(), request_json))
            .context("failed to call plugin method")?;
        let result: String = promise.finish().context("plugin method did not resolve")?;
        Ok(result)
    })
}

/// Persistent QuickJS worker used by event-driven playback plugins.
pub(crate) struct SessionWorker {
    tx: mpsc::Sender<WorkerRequest>,
}

enum WorkerRequest {
    Call { method: String, request_json: String, respond: mpsc::SyncSender<Result<String, String>> },
}

impl SessionWorker {
    pub(crate) fn spawn(host: HostContext) -> Self {
        let (tx, rx) = mpsc::channel::<WorkerRequest>();
        let thread_name = format!("twatch-plugin-{}", host.manifest.id);
        let _ = std::thread::Builder::new().name(thread_name).spawn(move || worker_loop(host, rx));
        Self { tx }
    }

    pub(crate) fn call(&self, method: &str, request_json: String) -> Result<String> {
        let (respond, response) = mpsc::sync_channel(1);
        self.tx
            .send(WorkerRequest::Call { method: method.to_owned(), request_json, respond })
            .context("plugin worker is not running")?;
        response
            .recv_timeout(WORKER_CALL_TIMEOUT)
            .context("plugin worker timed out")?
            .map_err(anyhow::Error::msg)
    }
}

fn worker_loop(host: HostContext, rx: mpsc::Receiver<WorkerRequest>) {
    let source = match read_source(&host.plugin_dir, &host.manifest) {
        Ok(source) => source,
        Err(error) => {
            reject_pending(rx, format!("{error:#}"));
            return;
        }
    };
    let client = http_client();
    let started = Arc::new(Mutex::new(Instant::now()));
    let runtime = match new_runtime(Arc::clone(&started)) {
        Ok(runtime) => runtime,
        Err(error) => {
            reject_pending(rx, format!("{error:#}"));
            return;
        }
    };
    let ctx = match JsContext::full(&runtime) {
        Ok(ctx) => ctx,
        Err(error) => {
            reject_pending(rx, format!("{error:#}"));
            return;
        }
    };
    let setup = ctx.with(|ctx| -> Result<()> {
        install_host_functions(&ctx, &host, &client, &started)?;
        ctx.eval::<(), _>(CONTEXT_JS).context("failed to install plugin context")?;
        let instance = load_instance(&ctx, source)?;
        let bind: Function = ctx.globals().get("__twatch_bind").context("missing bind wrapper")?;
        bind.call::<_, ()>((instance,)).context("failed to bind plugin instance")?;
        Ok(())
    });
    if let Err(error) = setup {
        reject_pending(rx, format!("{error:#}"));
        return;
    }

    while let Ok(request) = rx.recv() {
        let WorkerRequest::Call { method, request_json, respond } = request;
        if let Ok(mut guard) = started.lock() {
            *guard = Instant::now();
        }
        let result = ctx
            .with(|ctx| -> Result<String> {
                let dispatch: Function =
                    ctx.globals().get("__twatch_dispatch").context("missing plugin dispatch")?;
                let promise: Promise = dispatch
                    .call((method, request_json))
                    .context("failed to call plugin method")?;
                let result: String = promise.finish().context("plugin method did not resolve")?;
                Ok(result)
            })
            .map_err(|error| format!("{error:#}"));
        let _ = respond.send(result);
    }
}

fn reject_pending(rx: mpsc::Receiver<WorkerRequest>, message: String) {
    while let Ok(WorkerRequest::Call { respond, .. }) = rx.recv() {
        let _ = respond.send(Err(message.clone()));
    }
}

fn new_runtime(started: Arc<Mutex<Instant>>) -> Result<Runtime> {
    let runtime = Runtime::new().context("failed to create plugin runtime")?;
    runtime.set_memory_limit(PLUGIN_MEMORY_BYTES);
    runtime.set_max_stack_size(PLUGIN_STACK_BYTES);
    runtime.set_interrupt_handler(Some(Box::new(move || {
        started.lock().map(|guard| guard.elapsed() > PLUGIN_WALL_TIME).unwrap_or(true)
    })));
    Ok(runtime)
}

fn http_client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .user_agent("twatch-plugin-host/0.1")
        .build()
        .unwrap_or_else(|error| {
            tracing::warn!("plugin HTTP client fallback: {error}");
            reqwest::blocking::Client::new()
        })
}

fn install_host_functions<'js>(
    ctx: &rquickjs::Ctx<'js>,
    host: &HostContext,
    client: &reqwest::blocking::Client,
    started: &Arc<Mutex<Instant>>,
) -> Result<()> {
    if let Ok(mut guard) = started.lock() {
        *guard = Instant::now();
    }
    ctx.globals()
        .set("__twatch_plugin_id", host.manifest.id.clone())
        .context("failed to set plugin id")?;
    ctx.globals()
        .set("__twatch_plugin_version", host.manifest.version.clone())
        .context("failed to set plugin version")?;
    ctx.globals()
        .set(
            "__twatch_settings_json",
            serde_json::to_string(&host.settings).context("failed to serialize plugin settings")?,
        )
        .context("failed to set plugin settings")?;

    let allow_network = host.manifest.permissions.contains(&PluginPermission::Network);
    let plugin_id = host.manifest.id.clone();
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

    let log_id = host.manifest.id.clone();
    ctx.globals()
        .set(
            "__host_log",
            Function::new(ctx.clone(), move |message: String| {
                tracing::debug!(target: "twatch_plugin", plugin = %log_id, "{message}");
            })
            .context("failed to expose log")?,
        )
        .context("failed to install log")?;

    let allow_storage = host.manifest.permissions.contains(&PluginPermission::Storage);
    let data_path = host.data_path.clone();
    ctx.globals()
        .set(
            "__host_storage_get",
            Function::new(ctx.clone(), move |key: String| {
                host_storage_get(&data_path, allow_storage, &key)
            })
            .context("failed to expose storage get")?,
        )
        .context("failed to install storage get")?;
    let data_path = host.data_path.clone();
    ctx.globals()
        .set(
            "__host_storage_set",
            Function::new(ctx.clone(), move |request: String| {
                host_storage_set(&data_path, allow_storage, &request)
            })
            .context("failed to expose storage set")?,
        )
        .context("failed to install storage set")?;
    let data_path = host.data_path.clone();
    ctx.globals()
        .set(
            "__host_storage_delete",
            Function::new(ctx.clone(), move |key: String| {
                host_storage_delete(&data_path, allow_storage, &key)
            })
            .context("failed to expose storage delete")?,
        )
        .context("failed to install storage delete")?;

    let can_player = host.manifest.permissions.contains(&PluginPermission::UiPlayer);
    let can_catalog = host.manifest.permissions.contains(&PluginPermission::UiCatalog);
    let ui_slots = Arc::clone(&host.ui_slots);
    let ui_plugin_id = host.manifest.id.clone();
    ctx.globals()
        .set(
            "__host_ui_set",
            Function::new(ctx.clone(), move |request: String| {
                host_ui_set(&ui_slots, &ui_plugin_id, can_player, can_catalog, &request)
            })
            .context("failed to expose ui setSlot")?,
        )
        .context("failed to install ui setSlot")?;
    let ui_slots = Arc::clone(&host.ui_slots);
    let ui_plugin_id = host.manifest.id.clone();
    ctx.globals()
        .set(
            "__host_ui_clear",
            Function::new(ctx.clone(), move |slot: String| {
                host_ui_clear(&ui_slots, &ui_plugin_id, can_player, can_catalog, &slot)
            })
            .context("failed to expose ui clearSlot")?,
        )
        .context("failed to install ui clearSlot")?;

    let allow_realtime = host.manifest.permissions.contains(&PluginPermission::Realtime);
    let realtime = host.realtime.shared();
    ctx.globals()
        .set(
            "__host_realtime_connect",
            Function::new(ctx.clone(), move |url: String| {
                host_realtime_connect(&realtime, allow_realtime, &url)
            })
            .context("failed to expose realtime connect")?,
        )
        .context("failed to install realtime connect")?;
    let realtime = host.realtime.shared();
    ctx.globals()
        .set(
            "__host_realtime_send",
            Function::new(ctx.clone(), move |message: String| {
                host_realtime_send(&realtime, allow_realtime, &message)
            })
            .context("failed to expose realtime send")?,
        )
        .context("failed to install realtime send")?;
    let realtime = host.realtime.shared();
    ctx.globals()
        .set(
            "__host_realtime_poll",
            Function::new(ctx.clone(), move || host_realtime_poll(&realtime))
                .context("failed to expose realtime poll")?,
        )
        .context("failed to install realtime poll")?;
    let realtime = host.realtime.shared();
    ctx.globals()
        .set(
            "__host_realtime_close",
            Function::new(ctx.clone(), move || host_realtime_close(&realtime))
                .context("failed to expose realtime close")?,
        )
        .context("failed to install realtime close")?;
    let realtime = host.realtime.shared();
    ctx.globals()
        .set(
            "__host_realtime_connected",
            Function::new(ctx.clone(), move || host_realtime_connected(&realtime))
                .context("failed to expose realtime connected")?,
        )
        .context("failed to install realtime connected")?;
    Ok(())
}

fn load_instance<'js>(ctx: &rquickjs::Ctx<'js>, source: String) -> Result<Object<'js>> {
    let module =
        Module::declare(ctx.clone(), "plugin.mjs", source).context("failed to compile plugin")?;
    let (module, eval) = module.eval().context("failed to load plugin")?;
    eval.finish::<()>().context("plugin module did not initialize")?;
    let default: Constructor =
        module.get("default").context("plugin must export a default class")?;
    default.construct(()).context("failed to construct plugin")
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

fn host_ok(value: Value) -> String {
    serde_json::json!({ "ok": true, "value": value }).to_string()
}

fn host_empty() -> String {
    serde_json::json!({ "ok": true }).to_string()
}

fn host_err(error: impl std::fmt::Display) -> String {
    serde_json::json!({ "ok": false, "error": error.to_string() }).to_string()
}

fn storage_load(path: &Path) -> BTreeMap<String, Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str(&contents).ok())
        .unwrap_or_default()
}

fn storage_save(path: &Path, values: &BTreeMap<String, Value>) -> Result<(), String> {
    let json = serde_json::to_string_pretty(values).map_err(|error| error.to_string())?;
    if json.len() > MAX_STORAGE_BYTES {
        return Err("plugin storage limit exceeded".into());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, json).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, path).map_err(|error| error.to_string())?;
    Ok(())
}

fn validate_storage_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > MAX_STORAGE_KEY_LEN {
        return Err("storage key is missing or too long".into());
    }
    Ok(())
}

fn host_storage_get(path: &Path, allowed: bool, key: &str) -> String {
    if !allowed {
        return host_err("plugin did not declare the storage permission");
    }
    if let Err(error) = validate_storage_key(key) {
        return host_err(error);
    }
    let values = storage_load(path);
    host_ok(values.get(key).cloned().unwrap_or(Value::Null))
}

#[derive(Deserialize)]
struct StorageSetRequest {
    key: String,
    value: Value,
}

fn host_storage_set(path: &Path, allowed: bool, request: &str) -> String {
    if !allowed {
        return host_err("plugin did not declare the storage permission");
    }
    let request: StorageSetRequest = match serde_json::from_str(request) {
        Ok(request) => request,
        Err(error) => return host_err(format!("invalid storage request: {error}")),
    };
    if let Err(error) = validate_storage_key(&request.key) {
        return host_err(error);
    }
    let encoded = match serde_json::to_string(&request.value) {
        Ok(encoded) => encoded,
        Err(error) => return host_err(error),
    };
    if encoded.len() > MAX_STORAGE_VALUE_BYTES {
        return host_err("storage value is too large");
    }
    let mut values = storage_load(path);
    values.insert(request.key, request.value);
    match storage_save(path, &values) {
        Ok(()) => host_empty(),
        Err(error) => host_err(error),
    }
}

fn host_storage_delete(path: &Path, allowed: bool, key: &str) -> String {
    if !allowed {
        return host_err("plugin did not declare the storage permission");
    }
    if let Err(error) = validate_storage_key(key) {
        return host_err(error);
    }
    let mut values = storage_load(path);
    if values.remove(key).is_some() {
        match storage_save(path, &values) {
            Ok(()) => return host_empty(),
            Err(error) => return host_err(error),
        }
    }
    host_empty()
}

#[derive(Deserialize)]
struct UiSetRequest {
    slot: String,
    value: Value,
}

fn can_write_slot(slot: &str, can_player: bool, can_catalog: bool) -> bool {
    if slot.starts_with("player.") {
        can_player
    } else if slot.starts_with("catalog.") {
        can_catalog
    } else {
        false
    }
}

fn host_ui_set(
    slots: &UiSlots,
    plugin_id: &str,
    can_player: bool,
    can_catalog: bool,
    request: &str,
) -> String {
    let request: UiSetRequest = match serde_json::from_str(request) {
        Ok(request) => request,
        Err(error) => return host_err(format!("invalid UI slot request: {error}")),
    };
    if !can_write_slot(&request.slot, can_player, can_catalog) {
        return host_err("plugin is not permitted to write this UI slot");
    }
    let encoded = match serde_json::to_string(&request.value) {
        Ok(encoded) => encoded,
        Err(error) => return host_err(error),
    };
    if encoded.len() > MAX_UI_SLOT_VALUE_BYTES {
        return host_err("UI slot value is too large");
    }
    let mut guard = slots.write().unwrap_or_else(|e| e.into_inner());
    guard.entry(plugin_id.to_owned()).or_default().insert(request.slot, request.value);
    host_empty()
}

fn host_ui_clear(
    slots: &UiSlots,
    plugin_id: &str,
    can_player: bool,
    can_catalog: bool,
    slot: &str,
) -> String {
    if !can_write_slot(slot, can_player, can_catalog) {
        return host_err("plugin is not permitted to write this UI slot");
    }
    let mut guard = slots.write().unwrap_or_else(|e| e.into_inner());
    if let Some(plugin_slots) = guard.get_mut(plugin_id) {
        plugin_slots.remove(slot);
    }
    host_empty()
}

fn host_realtime_connect(state: &Arc<Mutex<RealtimeInner>>, allowed: bool, url: &str) -> String {
    if !allowed {
        return host_err("plugin did not declare the realtime permission");
    }
    let parsed = match reqwest::Url::parse(url) {
        Ok(url) => url,
        Err(_) => return host_err("invalid realtime URL"),
    };
    if !matches!(parsed.scheme(), "ws" | "wss") {
        return host_err("realtime URLs must use ws:// or wss://");
    }
    {
        let Ok(mut inner) = state.lock() else {
            return host_err("realtime state is unavailable");
        };
        if let Some(stop) = inner.stop.take() {
            stop.store(true, Ordering::SeqCst);
        }
        inner.outbox = None;
        inner.connected = false;
        let (outbox, outbox_rx) = tokio_mpsc::channel(256);
        let stop = Arc::new(AtomicBool::new(false));
        inner.outbox = Some(outbox);
        inner.stop = Some(Arc::clone(&stop));
        let state = Arc::clone(state);
        let url = parsed.to_string();
        let _ = std::thread::Builder::new()
            .name("twatch-plugin-realtime".into())
            .spawn(move || realtime_thread(state, url, outbox_rx, stop));
    }
    host_ok(Value::Bool(true))
}

fn realtime_thread(
    state: Arc<Mutex<RealtimeInner>>,
    url: String,
    mut outbox_rx: tokio_mpsc::Receiver<String>,
    stop: Arc<AtomicBool>,
) {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else {
        return;
    };
    runtime.block_on(async move {
        let mut backoff = Duration::from_millis(500);
        while !stop.load(Ordering::SeqCst) {
            let connect = tokio::time::timeout(
                Duration::from_secs(8),
                tokio_tungstenite::connect_async(url.as_str()),
            )
            .await;
            if let Ok(Ok((ws, _))) = connect {
                if let Ok(mut inner) = state.lock() {
                    inner.connected = true;
                }
                backoff = Duration::from_millis(500);
                let (mut write, mut read) = ws.split();
                let mut outbox_open = true;
                loop {
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(150)) => {}
                        incoming = read.next() => {
                            match incoming {
                                Some(Ok(tokio_tungstenite::tungstenite::Message::Text(text))) => {
                                    if let Ok(mut inner) = state.lock()
                                        && inner.inbox.len() < 256
                                    {
                                        inner.inbox.push_back(text.to_string());
                                    }
                                }
                                Some(Ok(tokio_tungstenite::tungstenite::Message::Close(_)))
                                | None
                                | Some(Err(_)) => break,
                                _ => {}
                            }
                        }
                        outbound = outbox_rx.recv(), if outbox_open => {
                            match outbound {
                                Some(text) => {
                                    let message =
                                        tokio_tungstenite::tungstenite::Message::Text(text.into());
                                    if write.send(message).await.is_err() {
                                        break;
                                    }
                                }
                                None => outbox_open = false,
                            }
                        }
                    }
                }
                if let Ok(mut inner) = state.lock() {
                    inner.connected = false;
                }
            }
            if stop.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(10));
        }
        if let Ok(mut inner) = state.lock() {
            inner.connected = false;
        }
    });
}

fn host_realtime_send(state: &Arc<Mutex<RealtimeInner>>, allowed: bool, message: &str) -> String {
    if !allowed {
        return host_err("plugin did not declare the realtime permission");
    }
    if message.len() > 64 * 1024 {
        return host_err("realtime message is too large");
    }
    let Ok(inner) = state.lock() else {
        return host_err("realtime state is unavailable");
    };
    let Some(outbox) = inner.outbox.as_ref() else {
        return host_err("realtime is not connected");
    };
    match outbox.try_send(message.to_owned()) {
        Ok(()) => host_empty(),
        Err(tokio_mpsc::error::TrySendError::Full(_)) => {
            host_err("realtime outbound queue is full")
        }
        Err(tokio_mpsc::error::TrySendError::Closed(_)) => host_err("realtime is not connected"),
    }
}

fn host_realtime_poll(state: &Arc<Mutex<RealtimeInner>>) -> String {
    let Ok(mut inner) = state.lock() else {
        return host_err("realtime state is unavailable");
    };
    let messages: Vec<Value> = inner
        .inbox
        .drain(..)
        .map(|text| serde_json::from_str(&text).unwrap_or(Value::String(text)))
        .collect();
    host_ok(Value::Array(messages))
}

fn host_realtime_close(state: &Arc<Mutex<RealtimeInner>>) -> String {
    let Ok(mut inner) = state.lock() else {
        return host_err("realtime state is unavailable");
    };
    if let Some(stop) = inner.stop.take() {
        stop.store(true, Ordering::SeqCst);
    }
    inner.outbox = None;
    inner.connected = false;
    inner.inbox.clear();
    host_empty()
}

fn host_realtime_connected(state: &Arc<Mutex<RealtimeInner>>) -> String {
    let Ok(inner) = state.lock() else {
        return host_ok(Value::Bool(false));
    };
    host_ok(Value::Bool(inner.connected && inner.outbox.is_some()))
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

/// Parse a serialized request into JSON for the plugin. Kept here so all
/// plugin calls use the same encoding.
pub(crate) fn request_json<T: Serialize>(request: &T) -> Result<String> {
    serde_json::to_string(request).context("failed to serialize plugin request")
}

/// Parse a plugin result. The caller supplies the expected response type.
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
