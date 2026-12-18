#![allow(clippy::unwrap_used)]

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use twatch_core::domain::catalog::MediaType;
use twatch_engine::plugin::{PluginRegistry, RepositoryClient};

fn scratch_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let dir =
        std::env::temp_dir().join(format!("twatch-plugin-{label}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_demo(root: &Path) {
    let dir = root.join("demo");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "demo.catalog",
          "name": "Demo catalog",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie", "book", "music"],
          "resources": ["search", "meta", "releases", "catalog"],
          "releaseSources": ["torrent"],
          "catalogs": [
            { "id": "popular", "name": "Popular", "type": "movie" }
          ],
          "permissions": []
        }"#,
    )
    .unwrap();
    fs::write(
        dir.join("index.js"),
        r#"
        const items = [
          {
            id: "demo-movie",
            type: "movie",
            title: "Demo Movie",
            year: 2026,
            description: "A synthetic catalog item.",
            genres: ["Demo"],
            externalIds: { demo: "movie-1" },
            artwork: { poster: null, background: null, logo: null },
            authors: [],
            artists: [],
            episodes: [],
            tracks: [],
            metadata: {}
          },
          {
            id: "demo-book",
            type: "book",
            title: "Demo Book",
            authors: ["Example Author"],
            isbn: "0000000000"
          },
          {
            id: "demo-album",
            type: "music",
            title: "Demo Album",
            artists: ["Example Artist"],
            album: "Demo Album"
          }
        ];

        export default class DemoPlugin {
          async search(ctx, request) {
            const q = request.query.toLowerCase();
            return {
              items: items.filter(item => item.title.toLowerCase().includes(q)),
              nextPage: null
            };
          }

          async catalog(ctx, request) {
            return { items, nextPage: null };
          }

          async meta(ctx, request) {
            return { item: items.find(item => item.id === request.id) ?? null };
          }

          async releases(ctx, request) {
            return {
              releases: [{
                id: "demo-release",
                itemId: request.id,
                episodeId: request.episodeId ?? null,
                title: "Demo release",
                source: "torrent",
                quality: "1080p",
                size: 123456,
                seeders: 1,
                leechers: 0,
                magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
                fileIndex: 2,
                filename: "Demo.Movie.2026.1080p.mkv"
              }]
            };
          }
        }
        "#,
    )
    .unwrap();
}

#[tokio::test]
async fn loads_and_searches_a_local_plugin() {
    let root = scratch_dir("search");
    write_demo(&root);
    let registry = PluginRegistry::load(root.clone());

    let summaries = registry.summaries();
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0].id, "demo.catalog");
    assert_eq!(summaries[0].catalogs[0].id, "popular");

    let response = registry.search("demo movie", vec![MediaType::Movie], 0).await;
    assert!(response.failures.is_empty());
    assert_eq!(response.items.len(), 1);
    assert_eq!(response.items[0].title, "Demo Movie");
    assert_eq!(response.items[0].plugin_id, "demo.catalog");

    let item =
        registry.meta("demo.catalog", "demo-movie", MediaType::Movie).await.unwrap().expect("item");
    assert_eq!(item.title, "Demo Movie");
    assert_eq!(item.plugin_id, "demo.catalog");

    let releases =
        registry.releases("demo.catalog", "demo-movie", MediaType::Movie, None).await.unwrap();
    assert_eq!(releases.releases.len(), 1);
    assert_eq!(releases.releases[0].plugin_id, "demo.catalog");
    assert_eq!(releases.releases[0].item_id, "demo-movie");
    assert_eq!(releases.releases[0].file_index, Some(2));
    assert_eq!(releases.releases[0].filename.as_deref(), Some("Demo.Movie.2026.1080p.mkv"));

    let row = registry.catalog_row("demo.catalog", "popular", 0, None).await.unwrap();
    assert_eq!(row.items.len(), 3);

    fs::remove_dir_all(root).unwrap();
}

fn write_release_plugin(root: &Path, id: &str, release_sources: Option<&str>, release: &str) {
    let dir = root.join(id);
    fs::create_dir_all(&dir).unwrap();
    let sources = release_sources
        .map(|sources| format!(r#""releaseSources": {sources},"#))
        .unwrap_or_default();
    fs::write(
        dir.join("manifest.json"),
        format!(
            r#"{{
              "apiVersion": 1,
              "id": "{id}",
              "name": "{id}",
              "version": "1.0.0",
              "main": "index.js",
              "types": ["movie"],
              "resources": ["releases"],
              {sources}
              "permissions": []
            }}"#
        ),
    )
    .unwrap();
    fs::write(
        dir.join("index.js"),
        format!(
            r#"
            export default class ReleasePlugin {{
              async releases() {{
                return {{ releases: [{release}] }};
              }}
            }}
            "#
        ),
    )
    .unwrap();
}

#[tokio::test]
async fn validates_declared_release_sources() {
    let root = scratch_dir("release-sources");
    let release = r#"{
      "id": "release-one",
      "itemId": "movie",
      "title": "Release one",
      "source": "torrent",
      "magnet": "magnet:?xt=urn:btih:0000000000000000000000000000000000000000"
    }"#;
    write_release_plugin(&root, "declared", Some(r#"["torrent"]"#), release);
    write_release_plugin(&root, "unspecified", None, release);
    write_release_plugin(&root, "wrong-source", Some(r#"["http"]"#), release);
    write_release_plugin(
        &root,
        "missing-link",
        Some(r#"["torrent"]"#),
        r#"{
          "id": "release-two",
          "itemId": "movie",
          "title": "Release two",
          "source": "torrent"
        }"#,
    );
    let registry = PluginRegistry::load(root.clone());

    assert!(registry.releases("declared", "movie", MediaType::Movie, None).await.is_ok());
    assert!(registry.releases("unspecified", "movie", MediaType::Movie, None).await.is_ok());
    assert!(registry.releases("wrong-source", "movie", MediaType::Movie, None).await.is_err());
    assert!(registry.releases("missing-link", "movie", MediaType::Movie, None).await.is_err());

    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn rejects_invalid_release_filename_hints() {
    let root = scratch_dir("release-hints");
    write_release_plugin(
        &root,
        "empty-hint",
        Some(r#"["torrent"]"#),
        r#"{
          "id": "release-one",
          "itemId": "movie",
          "title": "Release one",
          "source": "torrent",
          "magnet": "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
          "fileIndex": 0,
          "filename": "   "
        }"#,
    );
    let registry = PluginRegistry::load(root.clone());
    assert!(registry.releases("empty-hint", "movie", MediaType::Movie, None).await.is_err());
    fs::remove_dir_all(root).unwrap();
}

fn write_cover_plugin(root: &Path) {
    let dir = root.join("cover");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("manifest.json"),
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
    fs::write(
        dir.join("index.js"),
        r#"
        export default class DemoCovers {
          async cover(ctx, request) {
            if (!request.title.toLowerCase().includes("demo")) return { cover: null };
            return {
              cover: {
                title: "Demo Movie",
                url: "https://example.test/demo.jpg",
                year: 2026,
                kind: "movie"
              }
            };
          }
        }
        "#,
    )
    .unwrap();
}

#[tokio::test]
async fn resolves_covers_through_cover_plugins() {
    use std::sync::Arc;
    use twatch_core::domain::catalog::CoverQuery;
    use twatch_engine::covers::CoverService;

    let root = scratch_dir("covers");
    write_cover_plugin(&root);
    let registry = Arc::new(PluginRegistry::load(root.clone()));
    let service = CoverService::ephemeral(Arc::clone(&registry));

    let covers = service
        .resolve_many(&[
            CoverQuery { title: "Demo Movie".into(), kind: "movie".into() },
            CoverQuery { title: "No Match".into(), kind: "movie".into() },
        ])
        .await;
    let found = covers.iter().find(|cover| cover.query == "Demo Movie").unwrap();
    assert_eq!(found.url.as_deref(), Some("https://example.test/demo.jpg"));
    assert_eq!(found.provider, "demo.covers");
    assert_eq!(found.title, "Demo Movie");
    let missing = covers.iter().find(|cover| cover.query == "No Match").unwrap();
    assert_eq!(missing.url, None);
    assert_eq!(missing.provider, "none");

    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn skips_invalid_manifests_without_breaking_discovery() {
    let root = scratch_dir("invalid");
    let invalid = root.join("broken");
    fs::create_dir_all(&invalid).unwrap();
    fs::write(invalid.join("manifest.json"), r#"{"id":"broken"}"#).unwrap();
    write_demo(&root);

    let registry = PluginRegistry::load(root.clone());
    assert_eq!(registry.summaries().len(), 1);
    assert_eq!(registry.summaries()[0].id, "demo.catalog");

    fs::remove_dir_all(root).unwrap();
}

fn write_repository(root: &Path) {
    let repo = root.join("repository");
    let plugin = repo.join("plugins").join("demo");
    fs::create_dir_all(&plugin).unwrap();
    fs::write(repo.join("index.json"), r#"[{ "main": "plugins/demo" }]"#).unwrap();
    fs::write(
        plugin.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "repo.demo",
          "name": "Repo demo",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie"],
          "resources": ["search"],
          "permissions": []
        }"#,
    )
    .unwrap();
    fs::write(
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
}

#[tokio::test]
async fn previews_and_installs_a_local_repository() {
    let root = scratch_dir("repository");
    write_repository(&root);
    let install_root = root.join("installed");
    let repository = RepositoryClient::new();

    let preview =
        repository.preview(root.join("repository").to_str().unwrap(), &HashSet::new()).await;
    assert!(preview.failures.is_empty());
    assert_eq!(preview.plugins.len(), 1);
    assert_eq!(preview.plugins[0].plugin.id, "repo.demo");
    assert!(!preview.plugins[0].installed);

    let result = repository
        .install(
            root.join("repository").to_str().unwrap(),
            &["repo.demo".to_owned()],
            &install_root,
        )
        .await;
    assert!(result.failures.is_empty());
    assert_eq!(result.installed.len(), 1);

    let installed = repository
        .preview(
            root.join("repository").to_str().unwrap(),
            &HashSet::from(["repo.demo".to_owned()]),
        )
        .await;
    assert!(installed.plugins[0].installed);

    let registry = PluginRegistry::load(install_root.clone());
    let response = registry.search("repo", vec![], 0).await;
    assert_eq!(response.items[0].title, "Repo Item");

    let second = repository
        .install(
            root.join("repository").to_str().unwrap(),
            &["repo.demo".to_owned()],
            &install_root,
        )
        .await;
    assert_eq!(second.installed.len(), 0);
    assert_eq!(second.failures.len(), 1);

    fs::remove_dir_all(root).unwrap();
}

async fn serve_repository(root: PathBuf) -> (String, tokio::task::JoinHandle<()>) {
    use axum::Router;
    use axum::extract::State;
    use axum::http::{StatusCode, Uri};
    use axum::routing::get;

    async fn file(State(root): State<PathBuf>, uri: Uri) -> (StatusCode, String) {
        let relative = uri.path().trim_start_matches('/');
        let path = root.join(relative);
        if !path.starts_with(&root) {
            return (StatusCode::FORBIDDEN, String::new());
        }
        match tokio::fs::read_to_string(path).await {
            Ok(contents) => (StatusCode::OK, contents),
            Err(_) => (StatusCode::NOT_FOUND, String::new()),
        }
    }

    let app = Router::new().fallback(get(file)).with_state(root);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{address}/index.json"), server)
}

#[tokio::test]
async fn installs_a_plugin_from_a_local_http_repository() {
    let root = scratch_dir("http-repository");
    write_repository(&root);
    let repository_root = root.join("repository");
    let (url, server) = serve_repository(repository_root).await;

    let repository = RepositoryClient::new();
    let preview = repository.preview(&url, &HashSet::new()).await;
    assert!(preview.failures.is_empty(), "{:?}", preview.failures);
    assert_eq!(preview.plugins.len(), 1);

    let install_root = root.join("installed");
    let result = repository.install(&url, &["repo.demo".to_owned()], &install_root).await;
    assert!(result.failures.is_empty(), "{:?}", result.failures);
    assert_eq!(result.installed.len(), 1);

    server.abort();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn disables_persists_and_removes_plugins() {
    let root = scratch_dir("state");
    write_demo(&root);
    let registry = PluginRegistry::load(root.clone());
    assert!(registry.summaries()[0].enabled);

    let summary = registry.set_enabled("demo.catalog", false).unwrap().expect("summary");
    assert!(!summary.enabled);
    let disabled = registry.search("demo", vec![MediaType::Movie], 0).await;
    assert!(disabled.items.is_empty());

    drop(registry);
    let reloaded = PluginRegistry::load(root.clone());
    assert!(!reloaded.summaries()[0].enabled);
    assert!(reloaded.set_enabled("demo.catalog", true).unwrap().expect("summary").enabled);
    assert_eq!(reloaded.search("demo movie", vec![MediaType::Movie], 0).await.items.len(), 1);

    assert!(reloaded.remove("demo.catalog").unwrap());
    assert!(reloaded.summaries().is_empty());
    assert!(!reloaded.remove("demo.catalog").unwrap());

    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn validates_persists_and_passes_plugin_settings() {
    let root = scratch_dir("settings");
    let plugin = root.join("configured");
    fs::create_dir_all(&plugin).unwrap();
    fs::write(
        plugin.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "configured.plugin",
          "name": "Configured plugin",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie"],
          "resources": ["search"],
          "settings": [
            { "type": "text", "key": "prefix", "label": "Prefix", "default": "hello" },
            { "type": "toggle", "key": "flag", "label": "Flag", "default": true }
          ]
        }"#,
    )
    .unwrap();
    fs::write(
        plugin.join("index.js"),
        r#"
        export default class Configured {
          async search(ctx) {
            return {
              items: [{
                id: "configured",
                type: "movie",
                title: `${ctx.settings.prefix}:${ctx.settings.flag}`
              }],
              nextPage: null
            };
          }
        }
        "#,
    )
    .unwrap();

    let registry = PluginRegistry::load(root.clone());
    let initial = registry.settings_for("configured.plugin").unwrap();
    assert_eq!(initial.values["prefix"], "hello");
    assert_eq!(initial.values["flag"], true);

    let updated = registry
        .update_settings(
            "configured.plugin",
            [
                ("prefix".to_owned(), serde_json::json!("world")),
                ("flag".to_owned(), serde_json::json!(false)),
            ]
            .into_iter()
            .collect(),
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated.values["prefix"], "world");
    assert_eq!(updated.values["flag"], false);

    let response = registry.search("anything", vec![], 0).await;
    assert_eq!(response.items[0].title, "world:false");

    assert!(
        registry
            .update_settings(
                "configured.plugin",
                [("unknown".to_owned(), serde_json::json!("x"))].into_iter().collect(),
            )
            .is_err()
    );

    drop(registry);
    let reloaded = PluginRegistry::load(root.clone());
    let restored = reloaded.settings_for("configured.plugin").unwrap();
    assert_eq!(restored.values["prefix"], "world");
    assert_eq!(restored.values["flag"], false);

    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn composes_releases_from_metadata_and_release_plugins() {
    let root = scratch_dir("provider-composition");

    let meta_dir = root.join("meta");
    fs::create_dir_all(&meta_dir).unwrap();
    fs::write(
        meta_dir.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "meta.demo",
          "name": "Demo metadata",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["series"],
          "resources": ["search", "meta"],
          "permissions": []
        }"#,
    )
    .unwrap();
    fs::write(
        meta_dir.join("index.js"),
        r#"
        const item = {
          id: "show-1",
          type: "series",
          title: "Demo Show",
          externalIds: { "demo.show": "tt-demo" },
          episodes: [
            { id: "ep-2", title: "Episode 2", season: 1, episode: 2, absoluteNumber: 2 }
          ]
        };
        export default class Meta {
          async search() { return { items: [item], nextPage: null }; }
          async meta() { return { item }; }
        }
        "#,
    )
    .unwrap();

    let release_dir = root.join("release");
    fs::create_dir_all(&release_dir).unwrap();
    fs::write(
        release_dir.join("manifest.json"),
        r#"{
          "apiVersion": 1,
          "id": "release.demo",
          "name": "Demo release provider",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["series"],
          "resources": ["releases"],
          "releaseSources": ["torrent"],
          "permissions": []
        }"#,
    )
    .unwrap();
    fs::write(
        release_dir.join("index.js"),
        r#"
        export default class Release {
          async releases(ctx, request) {
            const scheme = request.identifiers?.["demo.show"] ?? "missing";
            const episode = request.episode
              ? `S${request.episode.season}E${request.episode.episode}A${request.episode.absoluteNumber}`
              : "all";
            return {
              releases: [{
                id: "composed-release",
                itemId: request.id,
                episodeId: request.episodeId ?? null,
                title: `${scheme} ${episode}`,
                source: "torrent",
                magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
                fileIndex: 0,
                filename: "Demo.Show.S01E02.mkv"
              }]
            };
          }
        }
        "#,
    )
    .unwrap();

    let registry = PluginRegistry::load(root.clone());
    let page = registry
        .releases_for_item("meta.demo", "show-1", MediaType::Series, Some("ep-2".into()))
        .await
        .unwrap();
    assert_eq!(page.releases.len(), 1);
    assert_eq!(page.releases[0].plugin_id, "release.demo");
    assert_eq!(page.releases[0].title, "tt-demo S1E2A2");
    assert_eq!(page.releases[0].filename.as_deref(), Some("Demo.Show.S01E02.mkv"));
    assert_eq!(page.releases[0].file_index, Some(0));

    fs::remove_dir_all(root).unwrap();
}

fn write_playback_plugin(root: &Path) {
    let dir = root.join("session");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("manifest.json"),
        r#"{
          "apiVersion": 2,
          "id": "session.demo",
          "name": "Demo playback plugin",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie"],
          "resources": ["playback"],
          "permissions": ["playbackRead", "playbackControl", "playbackPolicy", "storage", "uiPlayer", "realtime"]
        }"#,
    )
    .unwrap();
    fs::write(
        dir.join("index.js"),
        r#"
        export default class SessionPlugin {
          constructor() {
            this.stateCount = 0;
          }

          async onPlaybackState(ctx, state) {
            this.stateCount += 1;
            const stored = (await ctx.storage.get("count")) ?? 0;
            const count = stored + 1;
            await ctx.storage.set("count", count);
            const realtime = `${ctx.realtime.connected()}/${ctx.realtime.poll().length}`;
            ctx.ui.setSlot("player.overlay", {
              text: `state ${this.stateCount}/${count} ${realtime}`,
              tone: "info"
            });
            const commands = [];
            if (state.position > 100) {
              commands.push({ command: "seek", position: 50 });
            }
            return { commands };
          }

          async onSeekRequest(ctx, request) {
            if (request.to > 1000) {
              return { allow: false, reason: "too far" };
            }
            if (request.to < 0) {
              return { allow: true, position: 0 };
            }
            return { allow: true };
          }
        }
        "#,
    )
    .unwrap();
}

#[tokio::test]
async fn dispatches_playback_hooks_through_a_persistent_worker() {
    use twatch_core::domain::playback::{PlaybackCommand, PlaybackSeekRequest, PlaybackSnapshot};

    let root = scratch_dir("playback-hooks");
    write_playback_plugin(&root);
    let registry = PluginRegistry::load(root.clone());

    let mut snapshot = PlaybackSnapshot::inactive("client-1", "download:1");
    snapshot.active = true;
    snapshot.position = 150.0;
    snapshot.duration = 600.0;
    let result = registry.dispatch_playback_state(&snapshot).await;
    assert_eq!(result.commands.len(), 1);
    assert!(matches!(
        result.commands[0],
        PlaybackCommand::Seek { position } if (position - 50.0).abs() < f64::EPSILON
    ));

    snapshot.position = 20.0;
    let second = registry.dispatch_playback_state(&snapshot).await;
    assert!(second.commands.is_empty());
    let slots = registry.ui_slots();
    assert_eq!(slots.len(), 1);
    assert_eq!(slots[0].plugin_id, "session.demo");
    assert_eq!(slots[0].slot, "player.overlay");
    assert_eq!(slots[0].value["text"], "state 2/2 false/0");

    // Reloading clears workers and UI slots, while persisted plugin storage
    // survives the worker restart.
    registry.reload();
    let third = registry.dispatch_playback_state(&snapshot).await;
    assert!(third.commands.is_empty());
    let slots = registry.ui_slots();
    assert_eq!(slots[0].value["text"], "state 1/3 false/0");

    let denied = registry
        .check_seek(&PlaybackSeekRequest {
            client_id: "client-1".into(),
            session_id: "download:1".into(),
            from: 0.0,
            to: 5000.0,
            source: "user".into(),
        })
        .await;
    assert!(!denied.allow);
    assert_eq!(denied.reason.as_deref(), Some("too far"));

    let clamped = registry
        .check_seek(&PlaybackSeekRequest {
            client_id: "client-1".into(),
            session_id: "download:1".into(),
            from: 0.0,
            to: -20.0,
            source: "user".into(),
        })
        .await;
    assert!(clamped.allow);
    assert_eq!(clamped.position, Some(0.0));

    let allowed = registry
        .check_seek(&PlaybackSeekRequest {
            client_id: "client-1".into(),
            session_id: "download:1".into(),
            from: 0.0,
            to: 50.0,
            source: "user".into(),
        })
        .await;
    assert!(allowed.allow);
    assert_eq!(allowed.position, None);

    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn playback_plugin_realtime_connects_sends_and_polls() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    use twatch_core::domain::playback::{PlaybackCommand, PlaybackSnapshot};

    let std_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = std_listener.local_addr().unwrap();
    std_listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async move {
            let listener = tokio::net::TcpListener::from_std(std_listener).unwrap();
            let Ok((stream, _)) = listener.accept().await else {
                return;
            };
            let Ok(ws) = tokio_tungstenite::accept_async(stream).await else {
                return;
            };
            let (mut write, mut read) = ws.split();
            while let Some(Ok(Message::Text(text))) = read.next().await {
                let reply = format!("echo:{text}");
                if write.send(Message::Text(reply.into())).await.is_err() {
                    break;
                }
            }
        });
    });

    let root = scratch_dir("playback-realtime");
    let dir = root.join("session");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("manifest.json"),
        r#"{
          "apiVersion": 2,
          "id": "session.realtime",
          "name": "Realtime test plugin",
          "version": "1.0.0",
          "main": "index.js",
          "types": ["movie"],
          "resources": ["playback"],
          "permissions": ["playbackRead", "playbackControl", "realtime"]
        }"#,
    )
    .unwrap();
    fs::write(
        dir.join("index.js"),
        format!(
            r#"
            const URL = "ws://{addr}/";
            export default class RealtimePlugin {{
              constructor() {{
                this.connected = false;
              }}

              async onPlaybackState(ctx, state) {{
                if (!this.connected) {{
                  ctx.realtime.connect(URL);
                  this.connected = true;
                }}
                const inbox = ctx.realtime.poll();
                if (inbox.length > 0) {{
                  return {{ commands: [{{ command: "seek", position: 7 }}] }};
                }}
                if (ctx.realtime.connected()) {{
                  ctx.realtime.send({{ hello: "world" }});
                }}
                return {{ commands: [] }};
              }}
            }}
            "#
        ),
    )
    .unwrap();

    let registry = PluginRegistry::load(root.clone());
    let mut snapshot = PlaybackSnapshot::inactive("client-1", "download:1");
    snapshot.active = true;
    let mut synced = false;
    for _ in 0..40 {
        let result = registry.dispatch_playback_state(&snapshot).await;
        if matches!(
            result.commands.as_slice(),
            [PlaybackCommand::Seek { position }] if (*position - 7.0).abs() < f64::EPSILON
        ) {
            synced = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(75)).await;
    }
    assert!(synced, "expected the realtime echo to be polled by the plugin");
    drop(registry);
    let _ = server.join();
    fs::remove_dir_all(root).unwrap();
}
