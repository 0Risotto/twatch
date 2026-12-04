# Catalog and addon architecture

This document describes the planned media catalog: one searchable index for
local media, torrent releases, and user-configured addons. It is intentionally
separate from the existing playback contract in `MediaDescriptor`.

## Goals

- Search local files and remote addon results from one place.
- Support movies, series, anime, books, music, and future media types.
- Attach multiple releases and local files to one catalog item.
- Keep existing torrent search, downloads, and playback working.
- Let users add and remove indexing sources without rebuilding twatch.
- Keep indexing sources out of the repository. No indexer is bundled.

## Non-goals for the first implementation

- Running untrusted native plugins.
- Bundling or naming specific content providers.
- Replacing the existing playback queue or torrent engine.
- Reading every book/comic format inside the app.
- Automatic downloading or playback of remote releases.

## Core model

Three concepts stay separate:

```text
CatalogItem     what the media is
Release         where a copy can be obtained
PlaybackTrack   how a selected file is played
```

`MediaDescriptor` remains the playback contract. It is not a catalog record.

### CatalogItem

```rust
pub enum MediaType {
    Movie,
    Series,
    Anime,
    Book,
    Music,
    Game,
}

pub struct CatalogItem {
    pub id: String,
    pub media_type: MediaType,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<u16>,
    pub description: Option<String>,
    pub genres: Vec<String>,
    pub external_ids: BTreeMap<String, String>,
    pub artwork: Option<Artwork>,
    pub metadata: CatalogMetadata,
}
```

`CatalogMetadata` is a typed enum or map for type-specific fields:

- series: seasons, episodes, status
- anime: seasons, episodes, studio
- book: authors, publisher, ISBN, page count
- music: artists, album, tracks, release date
- game: platform, developer, release date

Start with a small common model and add typed variants as the UI needs them.
Do not put arbitrary JSON into the catalog item unless it is namespaced metadata
from an addon.

### Release

```rust
pub enum ReleaseSource {
    LocalFile,
    Torrent,
    Addon,
}

pub struct Release {
    pub id: String,
    pub catalog_item_id: String,
    pub source: ReleaseSource,
    pub title: String,
    pub quality: Option<String>,
    pub size: Option<u64>,
    pub seeders: Option<u64>,
    pub leechers: Option<u64>,
    pub magnet: Option<String>,
    pub info_hash: Option<String>,
    pub local_file_id: Option<String>,
    pub addon_id: Option<String>,
}
```

A catalog item may have zero or more releases. Local files are indexed even when
no remote release exists.

### Local file

```rust
pub struct LocalMediaFile {
    pub id: String,
    pub catalog_item_id: Option<String>,
    pub root: LibraryRoot,
    pub relative_path: String,
    pub name: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
    pub media_kind: MediaKind,
}
```

The existing `LibraryEntry` can remain as the download/stream view. The catalog
stores the durable index and maps local files to catalog items.

## Identity and deduplication

Every catalog item gets a stable ID:

```text
addon:{addon_id}:{type}:{addon_item_id}
local:{sha256(canonical_path)}
```

When an addon supplies an external ID (for example an ISBN, a music release ID,
or another namespace), store it in `external_ids`. Deduplicate in this order:

1. exact external ID match
2. addon ID match
3. normalized title + year + media type
4. keep separate records

Never merge solely on a torrent name. Release names are noisy.

## Addon protocol

The first plugin type is an HTTP JSON addon. Addons do not execute inside twatch.

### Manifest

```json
{
  "id": "example.index",
  "name": "Example index",
  "version": "1.0.0",
  "description": "Optional description",
  "resources": ["catalog", "meta", "stream"],
  "types": ["movie", "series", "anime", "book", "music"],
  "idPrefixes": [],
  "catalogs": [
    {
      "type": "movie",
      "id": "popular",
      "name": "Popular"
    }
  ]
}
```

Manifest URL:

```text
GET {base_url}/manifest.json
```

### Catalog/search

```text
GET {base_url}/catalog/{type}/{catalog_id}.json?query=...&skip=...
```

Response:

```json
{
  "metas": [
    {
      "id": "item-id",
      "type": "movie",
      "name": "Title",
      "year": 2024,
      "poster": "https://...",
      "description": "...",
      "externalIds": {
        "namespace": "value"
      }
    }
  ]
}
```

### Metadata

```text
GET {base_url}/meta/{type}/{item_id}.json
```

Returns one full catalog item plus optional episodes, tracks, or chapters.

### Streams

```text
GET {base_url}/stream/{type}/{item_id}.json
```

Returns releases:

```json
{
  "streams": [
    {
      "name": "Release name",
      "infoHash": "...",
      "magnet": "magnet:?xt=urn:btih:...",
      "size": 123456789,
      "seeders": 12,
      "leechers": 3,
      "quality": "1080p"
    }
  ]
}
```

The existing torrent preview/watch flow consumes the selected magnet. Addons only
return metadata and source locations; they do not download or play content.

## Storage

Use SQLite with FTS5 for the catalog index.

Proposed tables:

```text
schema_version
catalog_items
catalog_external_ids
catalog_items_fts
releases
local_media_files
addons
addon_catalog_cache
addon_failures
```

Important indexes:

```text
catalog_items(media_type, title)
catalog_items(year)
catalog_external_ids(namespace, value)
releases(catalog_item_id)
local_media_files(root, relative_path)
catalog_items_fts(title, original_title, description)
```

Migrations are versioned and run at daemon startup. The database lives under the
configured twatch config directory, not inside the torrent cache.

## Backend layers

```text
twatch-core
  catalog model
  addon protocol types
  repository and addon ports

twatch-engine
  SQLite catalog repository
  HTTP addon client
  local metadata extraction

twatch-server
  catalog routes
  addon management routes

web
  catalog search
  item detail
  source selection
  addon settings
```

The catalog is an application service. It must not depend on HTTP route types or
React state.

## API sketch

```text
GET    /api/catalog/search?q=&type=&page=
GET    /api/catalog/items/{id}
GET    /api/catalog/items/{id}/releases
POST   /api/catalog/local/rescan
GET    /api/catalog/addons
POST   /api/catalog/addons
DELETE /api/catalog/addons/{id}
POST   /api/catalog/addons/{id}/test
GET    /api/catalog/catalogs
```

Existing `/api/search`, `/api/library`, `/api/downloads`, and player routes remain
during migration.

## Search flow

1. Query the local catalog through FTS5.
2. Query enabled addons in parallel when a query or catalog is selected.
3. Normalize results into catalog items and releases.
4. Deduplicate by external ID, then addon ID, then title/year/type.
5. Rank local matches and available releases above remote-only matches.
6. Return paginated catalog items with source counts.

Addon failures are isolated. One slow or broken addon must not block local
results or other addons.

## UI plan

### Search

Tabs:

```text
All | Movies | Shows | Anime | Books | Music | Games
```

Each card represents a catalog item. Local availability is shown as a badge.

### Detail

Show:

- artwork, title, year, description
- type-specific metadata
- local files
- remote releases
- play/download actions

The existing raw torrent list remains available as a secondary "All releases"
view for users who want it.

### Settings

Add an **Indexers** section:

- add addon URL
- test connection
- show media types and capabilities
- enable/disable
- reorder
- remove

No addon is enabled by default.

## Security

- Addons are JSON-only. Do not execute remote JavaScript or native code.
- Require HTTPS by default; allow HTTP only for localhost/development.
- Apply request timeouts, redirect limits, response-size limits, and concurrency
  limits.
- Reject malformed manifests and oversized responses.
- Do not send the twatch auth token to addons.
- Treat addon URLs as user secrets when they contain tokens.
- Keep source URLs out of logs.
- Future WASM plugins need explicit filesystem/network capabilities.

## Phases

### Phase 1: Catalog foundation

- Add catalog models and generated TypeScript types.
- Add SQLite repository, migrations, and FTS5.
- Index the existing local library into the catalog.
- Extend the scanner to books and music.
- Add local catalog search API and tests.

### Phase 2: Addon protocol

- Manifest validation and addon client.
- Addon settings and test-connection flow.
- Catalog/meta/stream response normalization.
- Timeout/failure isolation.

### Phase 3: Unified search

- Merge local and addon results.
- Type filters, deduplication, pagination.
- Catalog detail page.
- Source selection into the existing preview/download/player flow.

### Phase 4: Rich media

- Seasons and episodes.
- Book authors and series.
- Music artists, albums, and tracks.
- Anime-specific filtering.
- Metadata/artwork cache.

### Phase 5: Background indexing

- Filesystem watchers.
- Incremental rescans.
- Addon refresh jobs.
- Optional WASM indexing plugins.

## Decisions still open

- Exact SQLite dependency (`rusqlite` bundled vs system SQLite).
- Whether addon manifests use a custom schema or a compatible media-center
  subset.
- How to identify local files that do not match a known catalog item.
- Whether books and music get first-class detail pages before playback support.
- When to introduce the catalog as the default search surface.

The first implementation should prove the vertical slice:

```text
local file or addon result
        ↓
normalized catalog item
        ↓
detail page with sources
        ↓
existing torrent preview or local player
```

No indexer sources are bundled with twatch. Users choose which addons to enable.
