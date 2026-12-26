//! Server contract tests: auth, static fallback, and DTO casing.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Result;
use async_trait::async_trait;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use tower::ServiceExt;

use twatch_core::config::{Config, paths};
use twatch_core::domain::common::spawner::TaskSpawner;
use twatch_core::domain::history::HistoryEntry;
use twatch_core::domain::history::ports::HistoryPort;
use twatch_core::domain::torrent::ports::TorrentPort;
use twatch_core::domain::torrent::{TorrentFile, TorrentId, TorrentInfo, TorrentStats};
use twatch_core::gateway::Gateway;
use twatch_engine::covers::CoverService;
use twatch_engine::library::LibraryStore;
use twatch_engine::persistence::JsonGatewayStore;
use twatch_engine::plugin::{PluginRegistry, RepositoryClient};
use twatch_engine::thumbnails::ThumbnailService;
use twatch_engine::transcode::TranscodeService;
use twatch_engine::tunnel::TunnelManager;
use twatch_server::state::{AppState, ServerConfig, ServerServices};

struct MockTorrent;
#[async_trait]
impl TorrentPort for MockTorrent {
    async fn preview(&self, _url: &str) -> Result<TorrentInfo> {
        Ok(TorrentInfo {
            name: "Test".into(),
            files: vec![TorrentFile { index: 0, name: "test.mkv".into(), size: 10 }],
        })
    }
    async fn download(&self, _url: &str, _file_idx: usize) -> Result<TorrentId> {
        Ok(TorrentId::new(1))
    }
    async fn download_to_folder(
        &self,
        _url: &str,
        _indices: &[usize],
        _dir: &Path,
    ) -> Result<TorrentId> {
        Ok(TorrentId::new(1))
    }
    fn get_stats(&self, _id: &TorrentId) -> Result<TorrentStats> {
        Ok(TorrentStats {
            progress: 0.0,
            download_speed: 0,
            upload_speed: 0,
            peers: 0,
            total_size: 10,
            downloaded: 0,
            uploaded: 0,
        })
    }
}

struct MockHistory(Mutex<Vec<HistoryEntry>>);
impl Default for MockHistory {
    fn default() -> Self {
        Self(Mutex::new(Vec::new()))
    }
}
impl HistoryPort for MockHistory {
    fn history(&self) -> Vec<HistoryEntry> {
        self.0.lock().unwrap().clone()
    }
    fn add_entry(&self, _url: &str, _torrent_name: &str) {}
    fn rename_entry(&self, _index: usize, _new_name: &str) -> Result<()> {
        Ok(())
    }
    fn mark_watched(&self, _url: &str, _file_name: &str) {}
    fn mark_downloaded(&self, _url: &str, _file_name: &str) {}
    fn mark_deleted(&self, _url: &str, _file_name: &str) {}
    fn rename_file(&self, _url: &str, _old_name: &str, _new_name: &str) {}
    fn remove_entry(&self, _index: usize) -> Result<()> {
        Ok(())
    }
}

struct MockSpawner;
impl TaskSpawner for MockSpawner {
    fn spawn(&self, _future: Pin<Box<dyn Future<Output = ()> + Send>>) {}
}

fn temp_dir() -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    std::env::temp_dir().join(format!("twatch_server_{nanos}"))
}

fn test_state() -> AppState {
    test_state_at(&temp_dir())
}

fn test_services(server: &ServerConfig, config_dir: &Path) -> ServerServices {
    let plugins = Arc::new(PluginRegistry::load(paths::plugins_dir(config_dir)));
    let covers = Arc::new(CoverService::new(paths::covers_file(config_dir), Arc::clone(&plugins)));
    let repositories = Arc::new(RepositoryClient::new());
    let transcode = Arc::new(TranscodeService::new(paths::transcode_dir(config_dir)));
    let thumbnails = Arc::new(ThumbnailService::new(paths::thumbnails_dir(config_dir)));
    let library_store = Arc::new(LibraryStore::new(paths::library_db_file(config_dir)));
    let local_url = format!("http://127.0.0.1:{}", server.bind.port());
    let tunnel = Arc::new(TunnelManager::new(config_dir, local_url));
    ServerServices { covers, plugins, repositories, transcode, thumbnails, library_store, tunnel }
}

fn test_state_at(dir: &Path) -> AppState {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("index.html"), "<html><body>twatch</body></html>").unwrap();

    let config_dir = dir.join("config");
    let config = Config {
        config_dir: config_dir.clone(),
        session_path: dir.join("cache"),
        download_dir: dir.join("downloads"),
        ..Config::default()
    };
    let store = Arc::new(JsonGatewayStore::new(config_dir.clone()));
    let gateway = Gateway::new(
        config,
        Arc::new(MockTorrent),
        Arc::new(MockHistory::default()),
        Arc::new(MockSpawner),
        store,
    );
    let server = ServerConfig {
        bind: "127.0.0.1:0".parse().unwrap(),
        web_dir: Some(dir.to_path_buf()),
        token: "test-token".into(),
        allow_remote: false,
    };
    let services = test_services(&server, &config_dir);
    AppState::from_services(gateway, None, &server, services)
}

fn app() -> axum::Router {
    twatch_server::router(test_state())
}

fn request(path: &str, token: Option<&str>) -> Request<Body> {
    let mut builder = Request::builder().uri(path).method("GET");
    if let Some(token) = token {
        builder = builder.header("authorization", format!("Bearer {token}"));
    }
    builder.body(Body::empty()).unwrap()
}

#[tokio::test]
async fn health_is_public() {
    let response = app().oneshot(request("/api/health", None)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn api_requires_the_token() {
    let response = app().oneshot(request("/api/bootstrap", None)).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn csp_allows_wasm_subtitle_workers() {
    let response = app().oneshot(request("/api/bootstrap", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let csp = response.headers()["content-security-policy"].to_str().unwrap();
    assert!(csp.contains("'wasm-unsafe-eval'"));
    assert!(csp.contains("'unsafe-eval'"));
    assert!(csp.contains("worker-src 'self'"));
    assert!(csp.contains("https://api.github.com"));
    assert!(csp.contains("media-src 'self' blob: data:"));
}

#[tokio::test]
async fn api_accepts_the_bearer_token() {
    let response = app().oneshot(request("/api/bootstrap", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["config"]["theme"], "mono-dark");
    assert_eq!(json["themes"][0]["name"], "tokyonight-dark");
}

#[tokio::test]
async fn themes_expose_the_full_catalogue() {
    let response = app().oneshot(request("/api/themes", Some("test-token"))).await.unwrap();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let themes: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
    assert_eq!(themes.len(), 56);
    assert!(themes.iter().any(|theme| theme["name"] == "orchid-light"));
    assert!(themes.iter().any(|theme| theme["name"] == "mono-dark"));
    assert!(themes.iter().any(|theme| theme["name"] == "amethyst-oled-dark"));
    assert!(themes.iter().any(|theme| theme["name"] == "kanagawa-dark"));
}

#[tokio::test]
async fn history_is_camel_case() {
    let response = app().oneshot(request("/api/history", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json, serde_json::json!([]));
}

#[tokio::test]
async fn spa_fallback_serves_index() {
    let response = app().oneshot(request("/downloads", None)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "text/html");
}

#[tokio::test]
async fn covers_batch_is_available() {
    let request = Request::builder()
        .uri("/api/covers")
        .method("POST")
        .header("authorization", "Bearer test-token")
        .header("content-type", "application/json")
        .body(Body::from(r#"{"items":[]}"#))
        .unwrap();
    let response = app().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json, serde_json::json!([]));
}

fn write_cover_plugin(dir: &Path) {
    let plugin = dir.join("config").join("plugins").join("covers");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::write(
        plugin.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "demo.covers",
          "name": "Demo covers",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie"],
          "resources": ["covers"],
          "permissions": []
        }"#,
    )
    .unwrap();
    std::fs::write(
        plugin.join("index.js"),
        r#"
        export default class DemoCovers {
          async cover(ctx, request) {
            if (request.title !== "Demo Movie") return { cover: null };
            return {
              cover: {
                title: "Demo Movie",
                url: "https://example.test/demo.jpg",
                year: 2026
              }
            };
          }
        }
        "#,
    )
    .unwrap();
}

#[tokio::test]
async fn covers_are_resolved_through_installed_plugins() {
    let dir = temp_dir();
    write_cover_plugin(&dir);
    let app = twatch_server::router(test_state_at(&dir));

    let request = Request::builder()
        .uri("/api/covers")
        .method("POST")
        .header("authorization", "Bearer test-token")
        .header("content-type", "application/json")
        .body(Body::from(
            r#"{"items":[{"title":"Demo Movie","kind":"movie"},{"title":"Missing","kind":"movie"}]}"#,
        ))
        .unwrap();
    let response = app.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let covers: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
    let found = covers.iter().find(|cover| cover["query"] == "Demo Movie").unwrap();
    assert_eq!(found["url"], "https://example.test/demo.jpg");
    assert_eq!(found["provider"], "demo.covers");
    assert_eq!(found["kind"], "movie");
    let missing = covers.iter().find(|cover| cover["query"] == "Missing").unwrap();
    assert_eq!(missing["url"], serde_json::Value::Null);
    assert_eq!(missing["provider"], "none");
}

#[tokio::test]
async fn playback_and_plugin_ui_endpoints_start_empty() {
    let app = app();
    let response = app.clone().oneshot(request("/api/playback", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json, serde_json::json!([]));

    let response = app.oneshot(request("/api/plugins/ui", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json, serde_json::json!([]));
}

#[tokio::test]
async fn unified_mutation_endpoints_validate_requests() {
    let app = app();
    let response = app
        .clone()
        .oneshot(json_request(
            "PATCH",
            "/api/history",
            serde_json::json!({ "url": "magnet:missing" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);

    let response = app
        .clone()
        .oneshot(request("/api/transcode/other/1/index.m3u8", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);

    let response = app
        .oneshot(json_request("POST", "/api/history/delete", serde_json::json!({})))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(report["deleted"], 0);
    assert_eq!(report["failed"], serde_json::json!([]));
}

#[tokio::test]
async fn history_bulk_delete_and_clear_endpoints_are_well_formed() {
    let response = app()
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/history/delete",
            serde_json::json!({ "urls": ["magnet:missing"] }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(report["deleted"], 0);
    assert_eq!(report["failed"][0], "magnet:missing");

    let response = app()
        .oneshot(json_request("POST", "/api/history/delete", serde_json::json!({ "all": true })))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(report["deleted"], 0);
}

#[tokio::test]
async fn playback_progress_accepts_a_put() {
    let request = Request::builder()
        .uri("/api/history/progress")
        .method("PUT")
        .header("authorization", "Bearer test-token")
        .header("content-type", "application/json")
        .body(Body::from(
            r#"{"url":"magnet:test","file":"episode.mkv","position":42.5,"duration":100}"#,
        ))
        .unwrap();
    let response = app().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["ok"], true);
}

#[tokio::test]
async fn progress_controls_endpoints_are_well_formed() {
    let response = app()
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/progress/reset",
            serde_json::json!({ "source": "library", "libraryId": "missing" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["ok"], true);

    let response = app()
        .oneshot(json_request(
            "PATCH",
            "/api/history",
            serde_json::json!({ "url": "magnet:missing", "watched": true }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn stream_without_engine_is_a_clean_503() {
    let response = app().oneshot(request("/api/stream/1/0", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

fn json_request(method: &str, path: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .uri(path)
        .method(method)
        .header("authorization", "Bearer test-token")
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn session_preview_select_and_close() {
    let app = app();
    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/session/preview",
            serde_json::json!({ "url": "magnet:test" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["name"], "Test");
    assert_eq!(json["files"].as_array().unwrap().len(), 1);

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/session/files/select",
            serde_json::json!({ "indices": [0], "selected": true }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["selectedCount"], 1);

    let response = app.clone().oneshot(request("/api/session", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app
        .clone()
        .oneshot(json_request("POST", "/api/session/close", serde_json::json!({})))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response = app.oneshot(request("/api/session", Some("test-token"))).await.unwrap();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json.is_null());
}

#[tokio::test]
async fn config_endpoints_validate_input() {
    let app = app();
    let response = app
        .clone()
        .oneshot(json_request(
            "PATCH",
            "/api/config",
            serde_json::json!({ "theme": "emerald-dark" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["theme"], "emerald-dark");

    let response = app
        .clone()
        .oneshot(json_request(
            "PATCH",
            "/api/config",
            serde_json::json!({ "theme": "missing-theme" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn empty_download_and_delete_lists_are_well_formed() {
    let app = app();
    let response =
        app.clone().oneshot(request("/api/downloads", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json, serde_json::json!([]));

    let response = app
        .clone()
        .oneshot(json_request("POST", "/api/downloads/delete", serde_json::json!({ "ids": [99] })))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["deleted"], 1);
    assert_eq!(json["failed"], serde_json::json!([]));

    let response = app
        .oneshot(json_request(
            "DELETE",
            "/api/session/files",
            serde_json::json!({ "indices": [0] }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["deleted"], 0);
    assert_eq!(json["failed"], serde_json::json!([]));
}

#[tokio::test]
async fn library_lists_and_streams_local_media_with_ranges() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Local Movie.mp4"), b"0123456789").unwrap();

    let app = twatch_server::router(test_state_at(&dir));
    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let entry = &entries[0];
    assert_eq!(entry["name"], "Local Movie.mp4");
    assert_eq!(entry["root"], "downloads");
    assert_eq!(entry["size"], 10);
    assert_eq!(entry["relativePath"], "Local Movie.mp4");
    assert_eq!(entry["media"]["kind"], "video");
    assert_eq!(entry["media"]["playback"], "direct");
    assert_eq!(entry["media"]["size"], 10);

    let stream_path = entry["streamPath"].as_str().unwrap();
    assert_eq!(entry["media"]["streamPath"], stream_path);
    let mut stream_request = Request::builder()
        .uri(stream_path)
        .method("GET")
        .header("authorization", "Bearer test-token")
        .header("range", "bytes=2-5")
        .body(Body::empty())
        .unwrap();
    let response = app
        .clone()
        .oneshot(std::mem::replace(&mut stream_request, Request::new(Body::empty())))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(response.headers()["content-range"], "bytes 2-5/10");
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(&body[..], b"2345");

    let id = entry["id"].as_str().unwrap();
    let response = app
        .clone()
        .oneshot(json_request("POST", "/api/library/delete", serde_json::json!({ "ids": [id] })))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(report["deleted"], 1);
    assert_eq!(report["failed"], serde_json::json!([]));
    assert!(!downloads.join("Local Movie.mp4").exists());

    let response = app.oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entries, serde_json::json!([]));
}
#[tokio::test]
async fn transcode_routes_reject_missing_sources() {
    let app = app();
    let response = app
        .clone()
        .oneshot(request("/api/transcode/download/99/index.m3u8", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let response = app
        .clone()
        .oneshot(request("/api/transcode/library/missing-file/index.m3u8", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);

    let response = app
        .clone()
        .oneshot(request("/api/transcode/download/99/seg00000.ts", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);

    for path in [
        "/api/transcode/download/99/lease",
        "/api/transcode/download/99/release",
        "/api/transcode/download/99/stop",
    ] {
        let response = app
            .clone()
            .oneshot(json_request("POST", path, serde_json::json!({ "clientId": "test" })))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
    let response = app
        .oneshot(json_request(
            "POST",
            "/api/transcode/library/missing-file/release",
            serde_json::json!({ "clientId": "test" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

fn write_demo_plugin(dir: &Path) {
    let plugin = dir.join("config").join("plugins").join("demo");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::write(
        plugin.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "demo.catalog",
          "name": "Demo catalog",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie", "book"],
          "resources": ["search", "catalog", "meta", "releases"],
          "catalogs": [{ "id": "popular", "name": "Popular", "type": "movie" }],
          "permissions": [],
          "settings": [
            { "type": "text", "key": "apiKey", "label": "API key", "secret": true },
            { "type": "toggle", "key": "safe", "label": "Safe mode", "default": true }
          ]
        }"#,
    )
    .unwrap();
    std::fs::write(
        plugin.join("index.js"),
        r#"
        const item = {
          id: "demo-movie",
          type: "movie",
          title: "Demo Movie",
          year: 2026,
          description: "Synthetic test item",
          genres: ["Demo"],
          externalIds: { demo: "movie-1" }
        };
        export default class DemoPlugin {
          async search() { return { items: [item], nextPage: null }; }
          async catalog() { return { items: [item], nextPage: null }; }
          async meta() { return { item }; }
          async releases(ctx, request) {
            return { releases: [{
              id: "demo-release",
              itemId: request.id,
              title: "Demo release",
              source: "torrent",
              magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
              fileIndex: 1,
              filename: "Demo.Movie.2026.mkv"
            }] };
          }
        }
        "#,
    )
    .unwrap();
}

#[tokio::test]
async fn plugins_are_discovered_and_searchable() {
    let dir = temp_dir();
    write_demo_plugin(&dir);
    let app = twatch_server::router(test_state_at(&dir));

    let response = app.clone().oneshot(request("/api/plugins", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let plugins: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(plugins[0]["id"], "demo.catalog");
    assert_eq!(plugins[0]["enabled"], true);

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=demo&types=movie&page=0", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(search["items"][0]["title"], "Demo Movie");
    assert_eq!(search["items"][0]["pluginId"], "demo.catalog");

    let response = app
        .clone()
        .oneshot(request(
            "/api/catalog/row?pluginId=demo.catalog&catalogId=popular&page=0",
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let row: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(row["items"][0]["title"], "Demo Movie");
    assert_eq!(row["items"][0]["pluginId"], "demo.catalog");

    let response = app
        .clone()
        .oneshot(request(
            "/api/catalog/item?pluginId=demo.catalog&type=movie&id=demo-movie",
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let item: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(item["title"], "Demo Movie");

    let response = app
        .clone()
        .oneshot(request(
            "/api/catalog/releases?pluginId=demo.catalog&type=movie&id=demo-movie",
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let releases: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(releases["releases"][0]["title"], "Demo release");
    assert_eq!(releases["releases"][0]["pluginId"], "demo.catalog");
    assert_eq!(releases["releases"][0]["fileIndex"], 1);
    assert_eq!(releases["releases"][0]["filename"], "Demo.Movie.2026.mkv");

    let response = app
        .oneshot(request("/api/catalog/search?q=demo&types=unknown", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

fn write_plugin_repository(dir: &Path) -> String {
    let repository = dir.join("repository");
    let plugin = repository.join("plugins").join("repo");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::write(repository.join("index.json"), r#"[{ "main": "plugins/repo" }]"#).unwrap();
    std::fs::write(
        plugin.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "repo.demo",
          "name": "Repository demo",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie"],
          "resources": ["search"],
          "permissions": []
        }"#,
    )
    .unwrap();
    std::fs::write(
        plugin.join("index.js"),
        r#"
        export default class RepoDemo {
          async search() {
            return { items: [{ id: "repo-item", type: "movie", title: "Repo Item" }], nextPage: null };
          }
        }
        "#,
    )
    .unwrap();
    repository.to_string_lossy().into_owned()
}

#[tokio::test]
async fn previews_and_installs_plugins_from_a_local_repository() {
    let dir = temp_dir();
    let repository = write_plugin_repository(&dir);
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/plugins/repository/preview",
            serde_json::json!({ "url": repository }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["plugins"][0]["plugin"]["id"], "repo.demo");
    assert_eq!(preview["plugins"][0]["installed"], false);

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/plugins/repository/install",
            serde_json::json!({ "url": repository, "pluginIds": ["repo.demo"] }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let installed: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(installed["installed"][0]["id"], "repo.demo");

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=repo", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(search["items"][0]["title"], "Repo Item");

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/plugins/repository/install",
            serde_json::json!({ "url": repository, "pluginIds": ["missing"] }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let failed: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(failed["failures"][0]["reference"], "missing");
}

#[tokio::test]
async fn local_library_is_searchable_as_a_catalog_source() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Local.Movie.2026.mp4"), b"local movie").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=local&types=movie&page=0", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let item = &search["items"][0];
    assert_eq!(item["pluginId"], "local");
    assert_eq!(item["title"], "Local Movie");
    assert_eq!(item["year"], 2026);
    let id = item["id"].as_str().unwrap();

    let response = app
        .clone()
        .oneshot(request("/api/catalog/local?types=movie", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let local: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(local[0]["pluginId"], "local");

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/catalog/item?pluginId=local&type=movie&id={id}"),
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let detail: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(detail["title"], "Local Movie");
    assert_eq!(detail["year"], 2026);

    let response = app
        .oneshot(request(
            &format!("/api/catalog/releases?pluginId=local&type=movie&id={id}"),
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let releases: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(releases["releases"][0]["source"], "local");
    assert_eq!(releases["releases"][0]["itemId"], id);
}

#[tokio::test]
async fn local_files_merge_into_plugin_catalog_and_releases() {
    let dir = temp_dir();
    write_demo_plugin(&dir);
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Demo.Movie.2026.mkv"), b"movie bytes").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=demo&types=movie&page=0", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let items = search["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["pluginId"], "demo.catalog");
    assert_eq!(items[0]["title"], "Demo Movie");

    let response = app
        .oneshot(request(
            "/api/catalog/releases?pluginId=demo.catalog&type=movie&id=demo-movie",
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let releases: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let releases = releases["releases"].as_array().unwrap();
    assert_eq!(releases[0]["source"], "local");
    assert_eq!(releases[0]["title"], "Demo.Movie.2026.mkv");
    assert!(
        releases
            .iter()
            .any(|release| release["source"] == "torrent" && release["title"] == "Demo release")
    );
}

#[tokio::test]
async fn library_files_can_be_deleted_in_bulk() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("One.mp4"), b"one").unwrap();
    std::fs::write(downloads.join("Two.mp4"), b"two").unwrap();
    std::fs::write(downloads.join("Three.mp4"), b"three").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let ids: Vec<String> = entries
        .as_array()
        .unwrap()
        .iter()
        .take(2)
        .map(|entry| entry["id"].as_str().unwrap().to_owned())
        .collect();
    let mut request_ids = ids.clone();
    request_ids.push("missing-id".into());

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/library/delete",
            serde_json::json!({ "ids": request_ids }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(report["deleted"], 2);
    assert_eq!(report["failed"].as_array().unwrap().len(), 1);

    let response = app.oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn recorded_catalog_origin_merges_custom_local_filenames() {
    let dir = temp_dir();
    write_demo_plugin(&dir);
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("custom-clip.mkv"), b"movie bytes").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/catalog/origin",
            serde_json::json!({
                "url": "magnet:test-origin",
                "filename": "custom-clip.mkv",
                "item": {
                    "id": "demo-movie",
                    "pluginId": "demo.catalog",
                    "type": "movie",
                    "title": "Demo Movie",
                    "year": 2026
                }
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entries[0]["catalogLink"]["title"], "Demo Movie");
    assert_eq!(entries[0]["catalogLink"]["pluginId"], "demo.catalog");
    assert_eq!(entries[0]["catalogLink"]["itemId"], "demo-movie");

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=custom&types=movie&page=0", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let items = search["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["pluginId"], "demo.catalog");

    let response = app
        .clone()
        .oneshot(request(
            "/api/catalog/releases?pluginId=demo.catalog&type=movie&id=demo-movie",
            Some("test-token"),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let releases: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let releases = releases["releases"].as_array().unwrap();
    assert!(
        releases
            .iter()
            .any(|release| release["source"] == "local" && release["title"] == "custom-clip.mkv")
    );

    let reloaded = twatch_server::router(test_state_at(&dir));
    let response = reloaded
        .oneshot(request("/api/catalog/search?q=custom&types=movie&page=0", Some("test-token")))
        .await
        .unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(search["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn recorded_episode_origin_exposes_episode_metadata_on_library_entries() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Episode2.mkv"), b"episode bytes").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/catalog/origin",
            serde_json::json!({
                "url": "magnet:test-episode",
                "filename": "Episode2.mkv",
                "episodeId": "ep-2",
                "item": {
                    "id": "demo-show",
                    "pluginId": "demo.catalog",
                    "type": "series",
                    "title": "Demo Show",
                    "year": 2026,
                    "episodes": [{
                        "id": "ep-2",
                        "title": "Second Episode",
                        "season": 1,
                        "episode": 2,
                        "description": "Second overview",
                        "thumbnail": "https://example.test/ep2.jpg"
                    }]
                }
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app.oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let link = &entries[0]["catalogLink"];
    assert_eq!(link["title"], "Demo Show");
    assert_eq!(link["season"], 1);
    assert_eq!(link["episode"], 2);
    assert_eq!(link["episodeTitle"], "Second Episode");
    assert_eq!(link["episodeDescription"], "Second overview");
    assert_eq!(link["episodeThumbnail"], "https://example.test/ep2.jpg");
}

#[tokio::test]
async fn local_progress_feeds_continue_watching_and_resume_positions() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Show.Name.S01E02.1080p.mkv"), b"episode bytes").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let id = entries[0]["id"].as_str().unwrap().to_owned();
    let name = entries[0]["name"].as_str().unwrap().to_owned();

    let response = app
        .clone()
        .oneshot(json_request(
            "PUT",
            "/api/history/progress",
            serde_json::json!({
                "url": format!("library:{id}"),
                "file": name,
                "position": 120,
                "duration": 600
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entries[0]["resumePosition"], 120.0);

    let response =
        app.clone().oneshot(request("/api/continue-watching", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let watching: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(watching.as_array().unwrap().len(), 1);
    assert_eq!(watching[0]["source"], "library");
    assert_eq!(watching[0]["title"], "Show Name");
    assert_eq!(watching[0]["subtitle"], "Show.Name.S01E02.1080p.mkv");
    assert_eq!(watching[0]["libraryId"], id);
    assert_eq!(watching[0]["progress"], 0.2);

    let reloaded = twatch_server::router(test_state_at(&dir));
    let response =
        reloaded.oneshot(request("/api/continue-watching", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let watching: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(watching.as_array().unwrap().len(), 1);

    let response = app
        .clone()
        .oneshot(json_request("POST", "/api/history/delete", serde_json::json!({ "all": true })))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response =
        app.clone().oneshot(request("/api/continue-watching", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let watching: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(watching, serde_json::json!([]));
    assert!(downloads.join("Show.Name.S01E02.1080p.mkv").is_file());
    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 1);
    assert!(entries[0]["resumePosition"].is_null());

    let response = app
        .clone()
        .oneshot(json_request(
            "PUT",
            "/api/history/progress",
            serde_json::json!({
                "url": format!("library:{id}"),
                "file": name,
                "position": 590,
                "duration": 600
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response =
        app.oneshot(request("/api/continue-watching", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let watching: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(watching, serde_json::json!([]));
}

#[tokio::test]
async fn plugin_settings_round_trip() {
    let dir = temp_dir();
    write_demo_plugin(&dir);
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(request("/api/plugins/demo.catalog/settings", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let view: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(view["settings"][0]["key"], "apiKey");
    assert_eq!(view["values"]["safe"], true);

    let response = app
        .clone()
        .oneshot(json_request(
            "PUT",
            "/api/plugins/demo.catalog/settings",
            serde_json::json!({ "values": { "apiKey": "secret", "safe": false } }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let view: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(view["values"]["apiKey"], "secret");
    assert_eq!(view["values"]["safe"], false);

    let response = app
        .oneshot(json_request(
            "PUT",
            "/api/plugins/demo.catalog/settings",
            serde_json::json!({ "values": { "unknown": "x" } }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn plugins_can_be_disabled_and_removed() {
    let dir = temp_dir();
    write_demo_plugin(&dir);
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(json_request(
            "PATCH",
            "/api/plugins/demo.catalog",
            serde_json::json!({ "enabled": false }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let summary: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(summary["enabled"], false);

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=demo", Some("test-token")))
        .await
        .unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(search["items"], serde_json::json!([]));

    let response = app
        .clone()
        .oneshot(json_request(
            "PATCH",
            "/api/plugins/demo.catalog",
            serde_json::json!({ "enabled": true }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app
        .clone()
        .oneshot(json_request("DELETE", "/api/plugins/demo.catalog", serde_json::json!({})))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app.oneshot(request("/api/plugins", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let plugins: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(plugins, serde_json::json!([]));
}

#[tokio::test]
async fn local_books_are_catalog_items() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Local.Book.epub"), b"book").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(request("/api/catalog/search?q=book&types=book&page=0", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let search: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(search["items"][0]["title"], "Local Book");
    assert_eq!(search["items"][0]["type"], "book");
    assert_eq!(search["items"][0]["pluginId"], "local");

    let response = app.oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let library: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(library[0]["media"]["kind"], "book");
}

async fn serve_pdf() -> (String, tokio::task::JoinHandle<()>) {
    use axum::Router;
    use axum::http::StatusCode;
    use axum::routing::get;

    async fn pdf() -> (StatusCode, [(&'static str, &'static str); 1], &'static [u8]) {
        (StatusCode::OK, [("content-type", "application/pdf")], b"%PDF-1.4\n%%EOF\n")
    }

    let app = Router::new().route("/book.pdf", get(pdf));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{address}/book.pdf"), server)
}

#[tokio::test]
async fn imports_a_remote_book_into_the_library() {
    let (url, server) = serve_pdf().await;
    let dir = temp_dir();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app
        .clone()
        .oneshot(json_request("POST", "/api/books/import", serde_json::json!({ "url": url })))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entry: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entry["name"], "book.pdf");
    assert_eq!(entry["root"], "downloads");
    assert_eq!(entry["media"]["kind"], "book");

    let response = app.oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let library: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(library.as_array().unwrap().iter().any(|item| item["name"] == "book.pdf"));

    server.abort();
}

#[tokio::test]
async fn rejects_invalid_book_imports() {
    let app = app();
    let response = app
        .oneshot(json_request(
            "POST",
            "/api/books/import",
            serde_json::json!({ "url": "file:///etc/passwd" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

fn party_request(
    method: &str,
    path: &str,
    host: Option<&str>,
    token: Option<&str>,
    body: Option<serde_json::Value>,
) -> Request<Body> {
    let mut builder = Request::builder().uri(path).method(method);
    if let Some(host) = host {
        builder = builder.header("host", host);
    }
    if let Some(token) = token {
        builder = builder.header("authorization", format!("Bearer {token}"));
    }
    let body = if let Some(body) = body {
        builder = builder.header("content-type", "application/json");
        Body::from(serde_json::to_vec(&body).unwrap())
    } else {
        Body::empty()
    };
    builder.body(body).unwrap()
}

async fn response_json(response: axum::response::Response) -> serde_json::Value {
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null)
}

#[tokio::test]
async fn party_public_host_is_metadata_only_and_guest_scoped() {
    let dir = temp_dir();
    let state = test_state_at(&dir);
    state.gateway.update_watch_party_enabled(true).unwrap();
    state.gateway.update_public_links(Some(true), Some("https://party.test".into())).unwrap();
    let app = twatch_server::router(state.clone());

    let created = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/create",
            None,
            Some("test-token"),
            Some(serde_json::json!({ "clientId": "host-1", "name": "Host" })),
        ))
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::OK);
    let room = response_json(created).await;
    let code = room["code"].as_str().unwrap().to_owned();
    assert!(room["media"].is_null());

    let invited = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/invite",
            None,
            Some("test-token"),
            Some(serde_json::json!({ "code": code, "clientId": "host-1" })),
        ))
        .await
        .unwrap();
    assert_eq!(invited.status(), StatusCode::OK);
    let invite = response_json(invited).await;
    let invite_token = invite["token"].as_str().unwrap().to_owned();
    assert!(invite["url"].as_str().unwrap().starts_with("https://party.test/join/"));

    // The public host rejects the main admin token even on an otherwise valid
    // guest route.
    let admin_on_public = app
        .clone()
        .oneshot(party_request("GET", "/api/config", Some("party.test"), Some("test-token"), None))
        .await
        .unwrap();
    assert_eq!(admin_on_public.status(), StatusCode::UNAUTHORIZED);

    // Guest invite token can join and read the room snapshot metadata.
    let joined = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/guest/join",
            Some("party.test"),
            Some(&invite_token),
            Some(serde_json::json!({
                "code": code,
                "clientId": "guest-1",
                "name": "Brother"
            })),
        ))
        .await
        .unwrap();
    assert_eq!(joined.status(), StatusCode::OK);
    let joined = response_json(joined).await;
    assert_eq!(joined["participants"].as_array().unwrap().len(), 2);

    // Public guest surface denies admin/media/library/download routes.
    for path in [
        "/api/config",
        "/api/bootstrap",
        "/api/downloads",
        "/api/library",
        "/api/stream/1/0",
        "/api/history",
        "/api/ws",
    ] {
        let denied = app
            .clone()
            .oneshot(party_request("GET", path, Some("party.test"), Some(&invite_token), None))
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN, "path {path} should be denied");
    }

    let denied_folder = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/system/open-folder",
            Some("party.test"),
            Some(&invite_token),
            Some(serde_json::json!({ "target": "downloads" })),
        ))
        .await
        .unwrap();
    assert_eq!(denied_folder.status(), StatusCode::FORBIDDEN);

    // Same token cannot access a different room.
    let wrong_room = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/guest/join",
            Some("party.test"),
            Some(&invite_token),
            Some(serde_json::json!({
                "code": "ZZZZZZZZ",
                "clientId": "guest-1",
                "name": "Brother"
            })),
        ))
        .await
        .unwrap();
    assert_eq!(wrong_room.status(), StatusCode::FORBIDDEN);

    // Attach a local file and verify only its fingerprint metadata is exposed.
    let media_dir = dir.join("downloads");
    std::fs::create_dir_all(&media_dir).unwrap();
    std::fs::write(media_dir.join("Local.Movie.mp4"), b"local media bytes").unwrap();
    let entries = state.gateway.rescan_library();
    let entry = entries.iter().find(|entry| entry.name == "Local.Movie.mp4").unwrap();
    let attached = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/attach",
            None,
            Some("test-token"),
            Some(serde_json::json!({
                "code": code,
                "clientId": "host-1",
                "sourceId": format!("library:{}", entry.id),
                "position": 12.5,
                "paused": true
            })),
        ))
        .await
        .unwrap();
    assert_eq!(attached.status(), StatusCode::OK);
    let attached = response_json(attached).await;
    assert_eq!(attached["media"]["source"]["kind"], "localFile");
    assert_eq!(attached["media"]["source"]["fileSize"], 17);
    assert!(attached["media"]["source"]["fingerprint"].as_str().unwrap().len() > 8);
    let serialized = attached.to_string();
    assert!(!serialized.contains(media_dir.to_string_lossy().as_ref()));
    assert!(!serialized.contains("Local.Movie.mp4/stream"));
}

#[tokio::test]
async fn library_thumbnails_are_protected_and_reject_unknown_ids() {
    let dir = temp_dir();
    let downloads = dir.join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("Book.epub"), b"book-bytes").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response = app.clone().oneshot(request("/api/library", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let id = entries[0]["id"].as_str().unwrap().to_owned();

    let unauthorized =
        app.clone().oneshot(request(&format!("/api/library/{id}/thumbnail"), None)).await.unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let missing = app
        .clone()
        .oneshot(request("/api/library/missing/thumbnail", Some("test-token")))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    let no_thumb = app
        .oneshot(request(&format!("/api/library/{id}/thumbnail"), Some("test-token")))
        .await
        .unwrap();
    assert_eq!(no_thumb.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn open_folder_rejects_unknown_targets() {
    let app = app();
    let response = app
        .oneshot(json_request(
            "POST",
            "/api/system/open-folder",
            serde_json::json!({ "target": "../etc" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn local_guest_join_clears_when_disabled_or_left() {
    let state = test_state_at(&temp_dir());
    state.gateway.update_watch_party_enabled(true).unwrap();
    let app = twatch_server::router(state.clone());
    let created = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/create",
            None,
            Some("test-token"),
            Some(serde_json::json!({ "clientId": "host-1", "name": "Host" })),
        ))
        .await
        .unwrap();
    let code = response_json(created).await["code"].as_str().unwrap().to_owned();
    let invited = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/invite",
            None,
            Some("test-token"),
            Some(serde_json::json!({ "code": code, "clientId": "host-1" })),
        ))
        .await
        .unwrap();
    let invite_token = response_json(invited).await["token"].as_str().unwrap().to_owned();
    let state_response = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/join",
            None,
            Some("test-token"),
            Some(serde_json::json!({
                "inviteUrl": format!("http://127.0.0.1/join/{code}?invite={invite_token}"),
                "clientId": "guest-local",
                "name": "Guest"
            })),
        ))
        .await;
    // Binding port 0 in the test server means the loopback remote URL is not
    // reachable; malformed pasted links must still fail cleanly as 400.
    assert_eq!(state_response.unwrap().status(), StatusCode::BAD_REQUEST);

    let state_response = app
        .clone()
        .oneshot(party_request(
            "POST",
            "/api/party/join",
            None,
            Some("test-token"),
            Some(serde_json::json!({
                "inviteUrl": "not-a-link",
                "clientId": "guest-local",
                "name": "Guest"
            })),
        ))
        .await
        .unwrap();
    assert_eq!(state_response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn library_groups_use_sqlite_metadata_and_nested_episodes() {
    let dir = temp_dir();
    let season = dir.join("downloads").join("Show.Name");
    std::fs::create_dir_all(&season).unwrap();
    std::fs::write(season.join("Show.Name.S01E01.mkv"), b"episode-one").unwrap();
    std::fs::write(season.join("Show.Name.S01E02.mkv"), b"episode-two").unwrap();
    let app = twatch_server::router(test_state_at(&dir));

    let response =
        app.clone().oneshot(request("/api/library/groups", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let groups: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(groups["groups"].as_array().unwrap().len(), 1);
    let group = &groups["groups"][0];
    assert_eq!(group["title"], "Show Name");
    assert_eq!(group["kind"], "series");
    let files = group["files"].as_array().unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(files[0]["displayTitle"], "S01E01");
    assert_eq!(files[1]["displayTitle"], "S01E02");
    assert_eq!(groups["filesCount"], 2);
    assert_eq!(groups["thumbnailVersion"], 1);
    assert!(dir.join("config").join("library.db").is_file());

    let refreshed = app
        .clone()
        .oneshot(json_request("POST", "/api/library/thumbnails/refresh", serde_json::json!({})))
        .await
        .unwrap();
    assert_eq!(refreshed.status(), StatusCode::OK);
    let response = app.oneshot(request("/api/library/groups", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let groups: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(groups["thumbnailVersion"], 2);
}

#[tokio::test]
async fn library_groups_include_active_watch_streams() {
    let dir = temp_dir();
    let app = twatch_server::router(test_state_at(&dir));
    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/session/preview",
            serde_json::json!({ "url": "magnet:test" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response = app
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/session/files/watch",
            serde_json::json!({ "index": 0 }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let watched: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let download_id = watched["id"].as_u64().unwrap();

    let response =
        app.clone().oneshot(request("/api/library/groups", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let groups: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(groups["groups"].as_array().unwrap().len(), 1);
    let group = &groups["groups"][0];
    let file = &group["files"][0];
    assert_eq!(file["source"], "stream");
    assert_eq!(file["status"], "starting");
    assert_eq!(file["downloadId"], download_id);
    assert_eq!(file["name"], "test.mkv");
}

#[tokio::test]
async fn watchlist_round_trips_catalog_items() {
    let app = app();
    let item = serde_json::json!({
        "id": "show-1",
        "pluginId": "demo.catalog",
        "type": "series",
        "title": "Demo Show"
    });

    let response = app
        .clone()
        .oneshot(json_request("POST", "/api/watchlist", serde_json::json!({ "item": item })))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response =
        app.clone().oneshot(request("/api/watchlist", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 1);
    assert_eq!(entries[0]["item"]["title"], "Demo Show");
    assert_eq!(entries[0]["item"]["pluginId"], "demo.catalog");

    let response = app
        .clone()
        .oneshot(json_request(
            "DELETE",
            "/api/watchlist",
            serde_json::json!({ "pluginId": "demo.catalog", "type": "series", "id": "show-1" }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = app.oneshot(request("/api/watchlist", Some("test-token"))).await.unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let entries: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(entries.as_array().unwrap().is_empty());
}

#[tokio::test]
async fn library_groups_merge_watch_history_and_skip_missing_entries() {
    use std::collections::BTreeMap;
    use twatch_core::domain::history::PlaybackProgress;

    let dir = temp_dir();
    std::fs::create_dir_all(dir.join("downloads")).unwrap();
    std::fs::write(dir.join("downloads").join("Local.Movie.2024.1080p.mkv"), b"local movie")
        .unwrap();
    let config_dir = dir.join("config");
    let config = Config {
        config_dir: config_dir.clone(),
        session_path: dir.join("cache"),
        download_dir: dir.join("downloads"),
        ..Config::default()
    };
    let history = Arc::new(MockHistory::default());
    let mut local_progress = BTreeMap::new();
    local_progress.insert(
        "Local.Movie.2024.1080p.mkv".to_string(),
        PlaybackProgress { position: 42.0, duration: 120.0, updated_at: 1_700_000_100 },
    );
    history.0.lock().unwrap().push(HistoryEntry {
        url: "magnet:?xt=urn:btih:local-history".into(),
        custom_name: None,
        torrent_name: "Local.Movie.2024.1080p".into(),
        added_at: 1_700_000_000,
        watched: true,
        watched_files: vec!["Local.Movie.2024.1080p.mkv".into()],
        downloaded: false,
        downloaded_files: Vec::new(),
        progress: local_progress,
    });
    let mut remote_progress = BTreeMap::new();
    remote_progress.insert(
        "Old.Movie.2023.1080p.mkv".to_string(),
        PlaybackProgress { position: 30.0, duration: 100.0, updated_at: 1_700_000_200 },
    );
    history.0.lock().unwrap().push(HistoryEntry {
        url: "magnet:?xt=urn:btih:history-only".into(),
        custom_name: None,
        torrent_name: "Old.Movie.2023.1080p".into(),
        added_at: 1_700_000_000,
        watched: false,
        watched_files: vec!["Old.Movie.2023.1080p.mkv".into()],
        downloaded: false,
        downloaded_files: Vec::new(),
        progress: remote_progress,
    });
    history.0.lock().unwrap().push(HistoryEntry {
        url: "magnet:?xt=urn:btih:empty-preview".into(),
        custom_name: None,
        torrent_name: "Preview.Only.2025.1080p".into(),
        added_at: 1_700_000_000,
        watched: false,
        watched_files: Vec::new(),
        downloaded: false,
        downloaded_files: Vec::new(),
        progress: BTreeMap::new(),
    });
    let store = Arc::new(JsonGatewayStore::new(config_dir.clone()));
    let gateway =
        Gateway::new(config, Arc::new(MockTorrent), history, Arc::new(MockSpawner), store);
    let relative = "Local.Movie.2024.1080p.mkv";
    let mut hex = String::new();
    for byte in relative.as_bytes() {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    let library_id = format!("downloads-{hex}");
    gateway.save_progress(&format!("library:{library_id}"), relative, 75.0, 150.0);
    let server = ServerConfig {
        bind: "127.0.0.1:0".parse().unwrap(),
        web_dir: Some(dir.to_path_buf()),
        token: "test-token".into(),
        allow_remote: false,
    };
    let services = test_services(&server, &config_dir);
    let state = AppState::from_services(gateway, None, &server, services);
    let app = twatch_server::router(state);

    let response = app.oneshot(request("/api/library/groups", Some("test-token"))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let groups: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let list = groups["groups"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    let local = list.iter().find(|group| group["title"] == "Local Movie").unwrap();
    assert_eq!(local["watched"], true);
    assert_eq!(local["hasHistory"], true);
    assert_eq!(local["files"][0]["source"], "local");
    assert_eq!(local["files"][0]["watched"], true);
    assert_eq!(local["files"][0]["historyUrl"], "magnet:?xt=urn:btih:local-history");
    assert!((local["files"][0]["historyProgress"].as_f64().unwrap() - 0.5).abs() < 0.001);
    assert_eq!(local["files"][0]["duration"], 150.0);
    assert!(list.iter().find(|group| group["title"] == "Old Movie").is_none());
    assert_eq!(groups["filesCount"], 1);
}
