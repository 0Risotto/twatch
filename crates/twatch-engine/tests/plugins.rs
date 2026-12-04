#![allow(clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use twatch_core::domain::catalog::MediaType;
use twatch_engine::plugin::PluginRegistry;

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
                magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000"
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

    let row = registry.catalog_row("demo.catalog", "popular", 0, None).await.unwrap();
    assert_eq!(row.items.len(), 3);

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
