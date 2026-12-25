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

## Provider roles

Plugins are composed through generic resources:

- **metadata**: `search`, `catalog`, and/or `meta`
- **release**: `releases`
- **cover**: `covers`
- **playback**: `playback` (event hooks, policy, and controls)

A plugin may implement one role or combine several. The host knows these
resource contracts and nothing about the services a plugin talks to. Identifier
schemes in `externalIds` are opaque plugin-defined strings; the host never
interprets their names.

### Provider composition

When releases are requested for an item, the host resolves metadata through the
owning plugin first. It then builds one generic release request containing:

- the owner-local `id` and media type (legacy compatibility)
- `episodeId` and normalized `episode` coordinates (`season`, `episode`,
  `absoluteNumber`) when an episode is selected
- the metadata item's opaque `identifiers` map

The owning plugin is queried if it also declares `releases`. In addition, any
standalone release provider (an enabled plugin with `releases` and no
`search`/`catalog`/`meta` resources) is queried with the same generic request.
Results are aggregated and each release keeps its provider's `pluginId`.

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

- series/anime: `episodes` (with normalized `season`, `episode`, and
  `absoluteNumber`, plus optional `thumbnail` and `description`; `id` remains an
  opaque plugin-local reference)
- music: `tracks`, `artists`, `album`
- books: `authors`, `isbn`

`CatalogItem.externalIds` is a map of opaque identifier schemes to values. A
metadata plugin can publish schemes that release plugins understand; the host
treats both keys and values as strings and does not interpret them.

`CatalogRelease` carries availability:

```text
id, pluginId, itemId, episodeId, title, source, quality,
size, seeders, leechers, magnet, url, fileIndex, filename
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
[{ "main": "plugins/anime" }, { "main": "plugins/books" }]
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
  "apiVersion": 2,
  "id": "example.media",
  "name": "Example Media",
  "version": "1.0.0",
  "description": "Optional description",
  "main": "index.js",
  "types": ["movie", "series", "anime", "book", "music"],
  "resources": ["search", "catalog", "meta", "releases", "covers", "playback"],
  "releaseSources": ["torrent"],
  "catalogs": [{ "id": "popular", "name": "Popular", "type": "movie" }],
  "permissions": ["network", "playbackRead", "playbackPolicy", "storage"],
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
- `releaseSources` is optional. When present, the plugin must also declare the
  `releases` resource, and every returned release must use a declared source.
  An empty or missing list leaves the source unrestricted for older plugins.
- `apiVersion` is `1` or `2`. The `playback` resource requires API version `2`.
- `network` must be declared before the plugin can make HTTP requests.
- `playbackRead` allows receiving live playback snapshots.
- `playbackControl` allows returning playback commands (`play`, `pause`, `seek`,
  `setRate`).
- `playbackPolicy` allows answering user seek requests with an allow/clamp/deny
  decision.
- `storage` allows namespaced key/value storage.
- `realtime` allows host-managed WebSocket connections.
- `uiPlayer` / `uiCatalog` allow declarative UI slot updates.
- Setting keys are unique; select defaults must match a declared option.

## Plugin API

The entry module exports a default class:

```js
export default class Plugin {
  async search(ctx, request) {
    return { items: [], nextPage: null };
  }

  async catalog(ctx, request) {
    return { items: [], nextPage: null };
  }

  async meta(ctx, request) {
    return { item: null };
  }

  async releases(ctx, request) {
    return { releases: [] };
  }

  async cover(ctx, request) {
    return { cover: null };
  }

  async onPlaybackState(ctx, state) {
    return { commands: [] };
  }

  async onSeekRequest(ctx, request) {
    return { allow: true };
  }
}
```

Every method is optional. The host returns an empty response for a missing
method. A plugin must declare the matching resource for a method to be called.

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
{
  "id": "item-id",
  "type": "series",
  "episodeId": "item-id:1:2",
  "identifiers": { "demo.show": "show-1" },
  "episode": { "season": 1, "episode": 2, "absoluteNumber": 2 }
}
```

Cover:

```json
{ "title": "Release title or title to match", "kind": "movie" }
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
      "externalIds": { "demo": "item-1" }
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
      "magnet": "magnet:?xt=urn:btih:...",
      "fileIndex": 2,
      "filename": "Show.S01E02.1080p.mkv"
    }
  ]
}
```

Cover:

```json
{
  "cover": {
    "title": "Matched title",
    "url": "https://example.test/poster.jpg",
    "year": 2026,
    "kind": "movie"
  }
}
```

The host attaches `pluginId` to items and releases. Plugin item IDs are local to
that plugin.

### Cover providers

A cover plugin declares the `covers` resource and implements `cover(ctx,
request)`. It returns either `{ "cover": null }` or a cover candidate with an
HTTP(S) image URL. The host validates the URL, sets `provider` to the plugin ID,
and caches the result. No cover provider is bundled with twatch; without one,
the UI falls back to its file-type artwork.

### Torrent releases

A torrent release is a normal catalog release with `"source": "torrent"` and a
`magnet` link or an HTTP(S) `.torrent` URL. Twatch resolves the torrent and
opens it in the player, so the plugin does not need to download or stream files
itself. The Add torrent flow keeps the preview dialog for inspecting files.

A plugin that returns torrent releases should declare the capability:

```json
"releaseSources": ["torrent"]
```

The host validates the declaration when releases are fetched. If a manifest
declares a non-empty `releaseSources` list, a release with any other source is
rejected. Torrent releases must have a `magnet` or `url`; HTTP releases must
have a `url`. Manifests that omit `releaseSources` keep the old unrestricted
behavior.

Twatch does not bundle, proxy, or scrape an index. A plugin chooses its own
source, and the user installs and enables that plugin explicitly.

### Release file hints

Torrent releases can include optional `fileIndex` and `filename` fields to
identify the intended file inside a multi-file torrent. When starting a catalog
release, the host tries the index first, then an exact filename or basename
match, then falls back to the first playable file. The preview dialog also
highlights the matching file when it is opened.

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
};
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

Playback plugins also receive:

```js
ctx.storage.get/set/delete(key, value)       // requires storage permission
ctx.ui.setSlot(slot, value)                  // requires matching ui* permission
ctx.ui.clearSlot(slot)
ctx.realtime.connect(url)                    // ws:// or wss://; requires realtime
ctx.realtime.send(message)
ctx.realtime.poll()                          // returns parsed inbound messages
ctx.realtime.connected()
ctx.realtime.close()
```

Storage is scoped per plugin and persisted under the config plugin directory.
Provider plugin calls remain stateless; plugins with the `playback` resource run
in a persistent session worker so in-memory state survives between hooks.
Playback hooks:

- `onPlaybackState(ctx, snapshot)` runs on browser state reports. It may return
  `{ commands: [...] }` when the plugin has `playbackControl`.
- `onSeekRequest(ctx, request)` runs for user seeks. It returns
  `{ allow, position?, reason? }`; any deny stops the seek, and `position` acts as
  a clamp/adjustment when allowed.

UI slots are host-rendered; plugins do not inject DOM. The first supported slot
is `player.overlay` with `{ text, tone? }`.

## Runtime and security

Plugins are untrusted code even when they live on the local disk.

- Provider plugin calls get a fresh JavaScript runtime.
- Playback plugins use a persistent, isolated worker thread with a bounded event
  queue and restart on reload/settings changes.
- Execution happens on a blocking worker, not the server's async core.
- Runtime memory and stack limits are applied.
- An interrupt handler limits wall-clock execution.
- Plugins get no raw filesystem API; storage goes through the bounded KV host.
- Plugins get no shell or native module access.
- Network access requires the `network` permission; realtime WebSockets require
  `realtime`.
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
  Unmatched files remain standalone `local` items; matched files do not create
  duplicate cards.
- Local names are parsed into title, year, season/episode, and release tags.
  Audio files are classified as music; episode-style video names as series;
  other video files as movies; book files as books.
- When a catalog release starts playing or a book is imported, the host records
  a provider-neutral catalog origin for the local file. Search and release
  requests merge that local file into the plugin item as a `local` release.
  Files without a recorded origin also match by normalized title/year/episode.
- Detail and release requests resolve back to the library entry; local releases
  use `/player?library=<id>`.
- Local files persist the same resume points as downloads and appear in the
  Home Continue Watching shelf. Linked local episodes form an episode queue in
  the player.
- The Library page remains the storage manager for scanning, opening, sorting,
  and deleting files, and shows linked catalog context.
- PDFs render through the in-app PDF canvas reader.
- EPUBs render through the in-app EPUB reader with a chapter sidebar.
- Selecting EPUB text opens a highlight/note toolbar.
- Plain text opens the in-app text view; other formats still use the local file link.

Future work:

- EPUB rendering and document pagination
- richer local metadata and sidecar support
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
  provider-neutral cover route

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
POST /api/catalog/origin
GET  /api/continue-watching
GET  /api/playback
GET  /api/plugins/ui
```

### Aggregated search and caching

`GET /api/catalog/search` queries enabled search plugins concurrently with a
per-plugin timeout, merges local matches on the first page, and returns:

- `nextPage`: the lowest non-null plugin `nextPage` so clients can request the
  next aggregate page and deduplicate items.
- `failures`: plugins that failed or timed out.
- `pluginStatuses`: one entry per queried plugin with `pluginId`, `ok`,
  `durationMs`, `itemCount`, `timedOut`, and optional error `message`.

The host caches plugin metadata and catalog rows for 5 minutes and release
responses for 2 minutes, and clears those caches on plugin rescan, enable/disable,
removal, or settings changes. Covers remain cached persistently for 30 days.

## UI

- **Home** page: unified catalog browsing with the shared search experience, media-type/source/year/genre filters, client-side result sorting, pagination, merged plugin/local results, source labels, per-plugin search status, a Continue Watching shelf built from saved download and local progress with resume/mark-watched/clear-progress actions, and browse shelves from manifest-declared catalog rows. `/catalog` redirects here for compatibility.
- **Library** page: SQLite-backed poster rows that double as watch history — one horizontal row per media category (Movies, TV Shows, Anime, Books, Music, Games), a filter box with search/source/link/sort and genre chips, clean poster cards with only the title underneath (no badges, indicators, progress bars, or descriptions on cards), and a Home-style detail dialog showing poster/metadata/genres/description plus episode lists with thumbnails, season switching, and Play/Delete/Remove history actions. Also includes thumbnail refresh, multi-select local/history removal, rescan, and clear history.
- **Downloads** page: dedicated transfer management tab with search filter, active/seeding/completed/failed tabs, grouped torrent files, progress/speed/ETA/size metrics, pause/resume, remove with Keep files/Delete files, error display, seeding controls, multi-select clearing, sorting (largest/fastest/name), preview/copy/open-in-library actions, and failed download cleanup. Finished Watch streams are recognized as completed and kept on disk; only explicit Delete files removes media.
- **Shared UI primitives**: consistent search inputs, toolbar selects, selection checkboxes, segmented tabs, panel/card radii, and modal chrome across Home, Search, Library, Downloads, Settings, Torrent, and Book views.
- **Player**: direct and HLS playback share one chromeless surface; HLS transcode sessions can restart at the requested seek offset so downloaded/local files seek anywhere immediately while incomplete streams stay clamped to downloaded progress; direct failures fall back to compatibility HLS, high-frequency playback time is isolated from React context updates, transfer-stat snapshots are stabilized so progress ticks do not rerender the player, direct playback starts immediately while the optional audio-track probe runs, HLS transcoding uses short keyframe-aligned segments for faster startup/seeking, linked local episodes join a rich episode queue with thumbnails/overviews, next-up autoplay offers a 10-second countdown, settings expose HLS quality levels (manual-level aware), audio tracks, chapters, subtitle size/delay/background/outline (including ASS/JASSUB overrides), and a persistent speed chip/popover exposes 0.25×–4× presets plus a 0.25× fine slider with `[`/`]` stepping, `\` reset, live status announcements, and speed preservation across HLS/direct source swaps, retries, and watch-party drift correction; touch mode supports single/double tap, volume swipe, hold-for-speed (never lowering already-faster playback, non-persistent), dragged subtitle files, a `?` shortcuts overlay, mini-player edge snapping/speed control and keyboard focus, copyable playback error details, a dev diagnostics overlay, and remembered volume/rate/HLS/subtitle preferences per series/file. Watch parties share the same 0.25×–4× speed range and verify reported participant rates during readiness checks.
- **Streaming**: ffprobe metadata and chapters are cached, next queued local episodes and HLS playlists are prefetched, and live stream selections include a lookahead for the next queued torrent file while librqbit prioritizes pieces around the current stream position.
- **Search** page: the same shared search experience as Home, with query/type/filter state, URL-synced queries, Load more pagination, recent searches and recent filter chips, plugin status latencies, and item/release details. Both surfaces share one component and code path.
- **Add torrent** dialog: opened from Home, History, or the command palette on any page; previews magnet/`.torrent` links and routes plain titles to Search.
- **Item detail**: artwork, description, creators, visual episodes/tracks, and releases with file hints.
- **Book reader**: custom shell with compact title bar, contents/notes/bookmarks and the reading surface combined in one card, a collapsible chapter pane with active-section highlighting and auto-expansion, scrollable EPUB/PDF stages, a translucent bottom-center page navigator, a full-width bottom progress line, EPUB selections with highlights/notes/copy, PDF text selection and page notes, accelerated keyboard scrolling, font sizing, two-page EPUB/PDF modes, multi-book tabs, bookmarks, and resumable local state.
- **Book import**: HTTP book releases are downloaded into `downloads/books` and
  opened through the local reader.
- **Release playback**: torrent releases start the intended file directly in
  the player and expose a direct Download action alongside Watch; Add torrent keeps the preview file picker.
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

Repositories are local directories or HTTPS `index.json` files. Each entry
points to a plugin directory containing `manifest.json` and its entry module.
See the plugin discovery and manifest sections above for the full layout.

### Porting a torrent source

A catalog plugin can add torrent releases without changing the host contract.
The same plugin directory can implement `releases(ctx, request)`, return
`CatalogRelease` values with `source: "torrent"`, and declare
`"releaseSources": ["torrent"]` in its manifest.

Extensions written for another host use a different, torrent-source-oriented
API. To port one locally:

- map its single-episode, batch, and movie lookups to one `releases` method;
- derive titles and episode numbers from the catalog item, or re-fetch them
  from the provider;
- map each result to a `CatalogRelease` with a magnet or `.torrent` URL, size,
  seeders, and quality.

Unmodified multi-file extensions from other ecosystems, and `gh:` repository
entries, are not supported. Use a local repository path or an HTTPS
`index.json` with `manifest.json` plugin directories, and check the source
project's license before copying code.

Install the synthetic demo locally:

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
- declared release sources with torrent/HTTP validation
- Home catalog page and plugin settings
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
- PDF text highlights and notes with hover previews
- scrollable reading stages
- nested chapter navigation that opens the current branch
- a merged contents/notes pane that collapses into the reader card
- translucent page navigation at the bottom center of the reading card
- progress as a full-width bottom line with no numeric percentage
- focusable content with accelerated ArrowUp/ArrowDown or J/K scrolling
- PageUp/PageDown, Space, or N/P page turns; Home/End jump to book boundaries
- EPUB two-page mode, PDF text selection, PDF text highlights, PDF two-page mode
- multi-book tabs and per-location bookmarks
- future: EPUB pagination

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
- Heuristic matching beyond recorded origins and normalized title/year/episode
  (for example provider-specific external IDs discovered from file sidecars).
