# Catalog and plugin architecture

This document describes twatch's media catalog and the local JavaScript plugin
contract. The catalog is separate from playback: a catalog item describes media,
a release describes where a copy can be obtained, and the existing player
contract handles playback.

## Goals

- Search local media and installed plugins from one catalog.
- Support movies, series, anime, books, music, and games.
- Let users install plugins from a local folder now and from repositories later.
- Keep indexing sources out of the twatch repository.
- Reuse the existing preview, download, and player flow for selected releases.
- Keep the protocol generic. Do not hardcode provider categories or ID systems.

## Non-goals for the first implementation

- HTTP addon compatibility.
- Running native plugins.
- Bundling an index or a content source.
- A central remote media database.
- A SQLite/FTS index before search performance requires it.
- Book, comic, or music readers beyond the existing local file support.

## Three-layer model

```text
CatalogItem     what the media is
Release         where a copy can be obtained
PlaybackTrack   how the selected file is played
```

`MediaDescriptor` remains the playback contract. It is not extended with catalog
metadata.

## Catalog types

`MediaType`:

```text
movie | series | anime | book | music | game
```

`CatalogItem` carries the common fields used by every type:

```text
id, pluginId, type, title, originalTitle, year, description,
genres, externalIds, artwork, episodes, tracks, authors, artists,
album, isbn, metadata
```

Type-specific data stays in the same normalized shape:

- series/anime: `episodes`
- music: `tracks`, `artists`, `album`
- books: `authors`, `isbn`

`CatalogRelease` carries availability:

```text
id, pluginId, itemId, episodeId, title, source, quality,
size, seeders, leechers, magnet, url
```

`source` is `torrent`, `http`, or `local`. The UI decides what can be previewed
based on the source fields available.

## Plugin discovery

Plugins live in the twatch config directory:

```text
$XDG_CONFIG_HOME/twatch/plugins/<plugin-id>/
├── manifest.json
└── index.js
```

The host scans direct child directories. A plugin with a malformed manifest is
skipped and logged; it cannot block other plugins. Disabled plugins remain on
disk but are skipped by catalog search, rows, metadata, and releases. The
enabled/disabled set is stored in `plugins-state.json` inside the plugin
directory.

A repository is a list of plugin directories. Repositories can be local paths
or HTTPS `index.json` files. HTTP is allowed only on localhost for development.

```json
[
  { "main": "plugins/anime" },
  { "main": "plugins/books" }
]
```

Each entry points to a directory containing `manifest.json` and the entry module
named by that manifest. Relative paths are resolved against the repository index.
Entries cannot escape the repository root or point to another origin.

Installing from a repository is explicit:

1. Enter a local repository path or HTTPS index URL in Settings.
2. Preview the manifests and requested permissions.
3. Select individual plugins.
4. Install selected plugins into the local plugin directory.

Installed plugins are reloaded immediately. Existing plugin directories are not
overwritten. Remote update/version pinning is future work.

## Plugin manifest

```json
{
  "apiVersion": 1,
  "id": "example.media",
  "name": "Example Media",
  "version": "1.0.0",
  "description": "Optional description",
  "main": "index.js",
  "types": ["movie", "series", "anime", "book", "music"],
  "resources": ["search", "catalog", "meta", "releases"],
  "catalogs": [
    { "id": "popular", "name": "Popular", "type": "movie" }
  ],
  "permissions": ["network"],
  "settings": [
    {
      "type": "text",
      "key": "apiKey",
      "label": "API key",
      "secret": true,
      "required": false
    }
  ]
}
```

Manifest rules:

- `id` is stable and limited to ASCII letters, numbers, `.`, `_`, and `-`.
- `main` is relative, stays inside the plugin directory, and ends in `.js` or
  `.mjs`.
- Every catalog `type` must appear in `types`.
- A manifest that declares catalogs must also declare the `catalog` resource.
- `network` must be declared before the plugin can make HTTP requests.
- Setting keys are unique; select defaults must match a declared option.

## Plugin API

The entry module exports a default class:

```js
export default class Plugin {
  async search(ctx, request) {
    return { items: [], nextPage: null }
  }

  async catalog(ctx, request) {
    return { items: [], nextPage: null }
  }

  async meta(ctx, request) {
    return { item: null }
  }

  async releases(ctx, request) {
    return { releases: [] }
  }
}
```

Every method is optional. The host returns an empty response for a missing
method.

### Requests

Search:

```json
{
  "query": "dune",
  "types": ["movie", "book"],
  "page": 0,
  "limit": 50
}
```

Catalog row:

```json
{
  "catalogId": "popular",
  "type": "movie",
  "page": 0,
  "query": null
}
```

Item:

```json
{ "id": "item-id", "type": "movie" }
```

Releases:

```json
{ "id": "item-id", "type": "series", "episodeId": "item-id:1:2" }
```

### Responses

Search and catalog rows return:

```json
{
  "items": [
    {
      "id": "item-id",
      "type": "movie",
      "title": "Title",
      "year": 2025,
      "description": "Optional",
      "artwork": { "poster": "https://..." },
      "externalIds": { "isbn": "..." }
    }
  ],
  "nextPage": null
}
```

Meta returns:

```json
{ "item": { "id": "item-id", "type": "movie", "title": "Title" } }
```

Releases return:

```json
{
  "releases": [
    {
      "id": "release-id",
      "itemId": "item-id",
      "title": "Release name",
      "source": "torrent",
      "quality": "1080p",
      "size": 123456789,
      "seeders": 10,
      "magnet": "magnet:?xt=urn:btih:..."
    }
  ]
}
```

The host attaches `pluginId` to items and releases. Plugin item IDs are local to
that plugin.

### Context

The plugin receives a small context object:

```js
ctx = {
  pluginId: "example.media",
  version: "1.0.0",
  settings: {},
  fetchJson: async (url, options) => {},
  fetchText: async (url, options) => {},
  log: (...values) => {},
}
```

`ctx.settings` contains the effective values for the plugin's declared
settings. Defaults are applied automatically. Values are stored locally in
`plugins-state.json` and passed to every plugin call.

Types: `text`, `toggle`, `select`, and `multiSelect`. Text settings can be
marked `secret`, `required`, and given a placeholder. Select and multi-select
settings declare `options` with `label`/`value` pairs.

`fetchJson` and `fetchText` use the host HTTP client. Only `http` and `https`
URLs are allowed. The host applies a timeout and a response-size limit, and it
does not expose the twatch auth token.

## Runtime and security

Plugins are untrusted code even when they live on the local disk.

- Each plugin call gets a fresh JavaScript runtime.
- Execution happens on a blocking worker, not the server's async core.
- Runtime memory and stack limits are applied.
- An interrupt handler limits wall-clock execution.
- The plugin gets no filesystem API in the first version.
- The plugin gets no shell or native module access.
- Network access requires the `network` permission.
- Plugin IDs are namespaced by the host.
- Errors from one plugin are returned as failures while other plugins continue.

Remote repository installation will not be enabled until the sandbox has been
reviewed and the repository download path is pinned.

## Search flow

```text
user query
   ↓
filter enabled plugins by resource + media type
   ↓
call search on matching plugins in parallel
   ↓
normalize items with plugin IDs
   ↓
deduplicate by external ID, then title + year + type
   ↓
show one result grid with plugin source labels
```

The first implementation returns partial results on plugin failure. A failure
list is included in the API response and shown as a warning in the UI.

## Local library

The existing library scanner is the built-in local catalog source. It is not
replaced by a database in the current implementation.

- Catalog search merges matching video, audio, and book files with plugin results.
- Local items use `pluginId: "local"`.
- Detail and release requests resolve back to the library entry.
- Local releases use the existing `/player?library=<id>` flow.
- Audio files are classified as music; episode-style video names are classified
  as series; other video files are movies; book files are books.
- PDFs render through the in-app PDF canvas reader.
- EPUBs render through the in-app EPUB reader with a chapter sidebar.
- Selecting EPUB text opens a highlight/note toolbar.
- Plain text opens in the in-app text view; other formats still use the local file link.

Future work:

- EPUB rendering and document pagination
- richer local metadata and sidecar support
- match local files against plugin-provided catalog identities
- add a persistent cache only when needed

## Backend layers

```text
twatch-core
  catalog and plugin value types
  manifest validation

twatch-engine
  local plugin discovery
  JavaScript runtime
  aggregate search/meta/releases

twatch-server
  plugin and catalog routes

web
  catalog search
  item details and releases
  plugin settings
```

## API

```text
GET  /api/plugins
POST /api/plugins/rescan
PATCH /api/plugins/{id}
DELETE /api/plugins/{id}
GET /api/plugins/{id}/settings
PUT /api/plugins/{id}/settings
POST /api/plugins/repository/preview
POST /api/plugins/repository/install
GET  /api/catalog/rows
GET  /api/catalog/row?pluginId=&catalogId=&page=
GET  /api/catalog/local?types=
GET  /api/catalog/search?q=&types=&page=
GET  /api/catalog/item?pluginId=&type=&id=
GET  /api/catalog/releases?pluginId=&type=&id=&episodeId=
```

Existing torrent search, library, downloads, and player routes are unchanged.

## UI

- **Catalog** page: query, media-type filters, merged plugin/local results, source labels, a local library shelf, and browse shelves from manifest-declared catalog rows.
- **Item detail**: artwork, description, creators, episodes/tracks, releases.
- **Book reader**: custom shell with compact title bar, contents/notes and the reading surface combined in one card, a collapsible chapter pane with active-section highlighting and auto-expansion, scrollable EPUB/PDF stages, a translucent bottom-center page navigator, a full-width bottom progress line, EPUB selections with highlights/notes/copy, PDF text selection and page notes, accelerated keyboard scrolling, font sizing, two-page EPUB mode, and resumable local state.
- **Book import**: HTTP book releases are downloaded into `downloads/books` and
  opened through the local reader.
- **Release preview**: torrent releases use the existing preview dialog and
  player flow.
- **Settings → Plugins**: local plugin list, capabilities, permission labels,
  repository install, enable/disable, removal, and per-plugin settings forms.

There are no provider categories in the UI. Plugin manifests define their own
catalog rows.

## Testing

The example plugin is synthetic and offline:

```text
examples/plugins/demo/
├── manifest.json
└── index.js
```

Install it locally:

```bash
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/twatch/plugins"
cp -r examples/plugins/demo "${XDG_CONFIG_HOME:-$HOME/.config}/twatch/plugins/"
```

Then press **Rescan** in Settings.

Tests use temporary plugin directories. Real indexes, tokens, and private
sources are never committed. No repository is configured by default; remote
repository code is fetched only when the user previews and installs it.

## Phases

### Phase 1: Foundation

- catalog and manifest types
- local plugin discovery
- JavaScript runtime and host HTTP bridge
- search/meta/releases API
- Catalog page and plugin settings
- demo plugin and integration tests

### Phase 2: Repository installation

- local and HTTPS repository indexes
- manifest preview and permission display
- selected plugin installation
- path and origin validation
- rescan after install
- enable/disable and removal controls
- declared plugin settings and local persistence

### Phase 3: Local media

- local video/audio/book catalog search and local releases
- dedicated book reader and document navigation
- local file metadata and sidecar support
- match local files against plugin metadata

### Phase 4: Book reading

- PDF, plain-text, and EPUB readers
- import remote book releases into the local library
- chapter sidebar and reading progress
- EPUB highlights and notes
- PDF page notes
- scrollable reading stages
- nested chapter navigation that opens the current branch
- a merged contents/notes pane that collapses into the reader card
- an in-card keyboard shortcut panel and key legend
- translucent page navigation at the bottom center of the reading card
- progress as a full-width bottom line with no numeric percentage
- focusable content with accelerated ArrowUp/ArrowDown or J/K scrolling
- PageUp/PageDown, Space, or N/P page turns; Home/End jump to book boundaries
- an in-reader keyboard shortcut panel
- EPUB two-page mode and PDF text selection
- future: PDF two-page mode, PDF text highlights, multi-book tabs, bookmarks

### Phase 5: Rich metadata

- series/anime episode selection
- book authors, ISBN, and reading action
- music artist, album, and track playback
- artwork and metadata caching

### Phase 6: Background indexing

- filesystem watchers
- incremental local scans
- plugin refresh jobs
- optional sandboxed WASM plugins

## Deferred decisions

- Persistent local index (SQLite/FTS) and its migration path.
- Remote repository hosting and update policy.
- Package signing and integrity verification.
- Whether plugin code should run in a dedicated process rather than an embedded
  runtime.
- How local files are matched to plugin-provided catalog identities.
