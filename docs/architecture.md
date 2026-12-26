# Architecture

twatch is a Rust daemon plus a React SPA. The Electron shell runs `twatchd` as
a sidecar and hosts the web UI.

## Crates

```text
crates/
├── twatch-core/      Pure domain, config, themes, headless Gateway
├── twatch-party/     Pure watch-party room, timeline, and readiness logic (no I/O)
├── twatch-engine/    librqbit, JSON history, plugins, covers, streams
├── twatch-server/    axum REST/WebSocket API, auth, static SPA, Range streaming
└── twatchd/          Headless daemon binary (process entry point)
electron/             Electron shell and packaging
web/                  React 19 + TypeScript + Vite SPA
```

## Target layering

Approved target architecture; this is the direction, not a claim that every
module has already moved:

```text
L1  twatch-core + twatch-party  pure domain models, ports, use-case logic,
                                timeline/readiness logic (no I/O)
L2  twatch-engine               concrete adapters: librqbit, storage, plugins,
                                covers, SQLite library store, transcode,
                                thumbnails, tunnels, media probes, books,
                                outbound party client
L3  twatch-server               axum HTTP/WS transport, auth, static SPA,
                                range streaming, request/response mapping
L4  twatchd                     composition root, CLI, lifecycle, wiring
```

Dependencies point downward: L4 may depend on L1–L3; L3 may use L1/L2 types and
services but should not construct adapters; L2 depends on L1 (including pure
`twatch-party` for the outbound party client); L1 has no workspace dependencies
and no filesystem/network/process I/O. `scripts/check-architecture.py` enforces
the crate dependency matrix and transport/adapter dependency bans in CI.

Current status: `twatch-engine` owns the concrete adapters — librqbit stream
session, storage/plugins/covers, SQLite `LibraryStore`, HLS transcode,
thumbnails, tunnels, embedded-subtitle probing/extraction, remote book import,
and the outbound party client. `twatchd` is the composition root: it constructs
the adapters and `AppState::from_services`, starts the gateway tick, transcode
reaper, and party tick tasks, and cleans up transcoders/tunnels on shutdown.
`twatch-server` is transport and request mapping: it injects engine service
handles and keeps only serialization/projection helpers (for example
`library_groups` projects gateway snapshots before calling `LibraryStore`).

Here "gateway" refers specifically to `twatch_core::gateway::Gateway` (the
application service), not to the HTTP server crate.

## Current request path

```text
twatchd (composition root: adapters, tasks, lifecycle)
        │ injects services and starts runtime tasks
        ▼
twatch-server (axum routes, AppState, auth, transport)
        │ snapshots, commands, events       │ direct service calls
        ▼                                   ▼
twatch-core::gateway::Gateway      twatch-engine adapters (LibraryStore,
        │ ports                       transcode, thumbnails, tunnel, plugins,
        ▼                             covers, books, party client, media)
twatch-engine adapters
```

At startup `twatchd` creates the `librqbit` session (via
`twatch_engine::session`) and `StreamService`, wires
`TorrentPort`/`HistoryPort`/`TaskSpawner` through shaku, builds the `Gateway`,
constructs the remaining engine adapters, and builds `AppState::from_services`.
It spawns the gateway tick loop, transcode reaper, and party tick loops, calls
`twatch_server::serve`, and stops transcoders/tunnels on shutdown.
`twatch-server` only serves the SPA and maps requests to the `Gateway`
snapshot/command API and the injected engine services.

The `Gateway` owns the active browse session, transfers, history, local library
scanning/progress, and event stream. It is independent of HTTP and desktop UI
code. The SQLite library index (`library.db`) is owned by `LibraryStore` in
`twatch-engine`; `twatch-server::library_groups` projects gateway snapshots
before syncing and querying that store for `/api/library/groups`.

`TorrentPort`, `StreamPort`, `HistoryPort`, and `TaskSpawner` are the adapter
boundaries. Tests replace them with in-memory implementations.

## Behaviour worth knowing

- The SPA receives one bootstrap snapshot, then coalesced updates over
  `/api/ws` at roughly 4 Hz. The UI interpolates between updates.
- Transfers persist to `downloads.json`. After a restart they return paused and
  resume only when the user asks.
- Streams support `HEAD`, `Range`, `206`, `416`, MIME detection, and byte-range
  seeking.
- Playback is owned by a global dock. `/player` is a chromeless, full-viewport
  player with an in-player episode playlist and auto-fullscreen fallback;
  leaving the page keeps audio/video alive in the miniplayer.
- In-torrent and embedded subtitles are converted to WebVTT; ASS/SSA is
  rendered by libass through JASSUB. Users can also load local subtitle files;
  no online subtitle provider is contacted.
- Posters are resolved server-side through installed cover plugins, cached
  locally for 30 days, with a file-type icon fallback.
- A title pasted into Home becomes a search; a magnet or `.torrent` URL opens
  Preview.

## Data

On-disk paths are defined in `twatch-core::config::paths`.

| Data | Path |
| --- | --- |
| Config (including `web_theme`, torrent and party settings) | `$XDG_CONFIG_HOME/twatch/config.json` |
| History and resume points | `$XDG_CONFIG_HOME/twatch/history.json` |
| Download entries | `$XDG_CONFIG_HOME/twatch/downloads.json` |
| Local playback progress | `$XDG_CONFIG_HOME/twatch/local-progress.json` |
| Catalog origins | `$XDG_CONFIG_HOME/twatch/catalog-origins.json` |
| Saved catalog watchlist | `$XDG_CONFIG_HOME/twatch/watchlist.json` |
| Plugins and plugin state/settings | `$XDG_CONFIG_HOME/twatch/plugins/` (per plugin: `manifest.json`, `index.js`; shared `plugins-state.json`) |
| Cover cache | `$XDG_CONFIG_HOME/twatch/covers.json` |
| Library SQLite index | `$XDG_CONFIG_HOME/twatch/library.db` |
| Thumbnail cache | `$XDG_CONFIG_HOME/twatch/thumbnails/` |
| Transcode temp segments | `$XDG_CONFIG_HOME/twatch/transcode/` |
| Tunnel sidecars and saved adapter config | `$XDG_CONFIG_HOME/twatch/tunnels/`, `$XDG_CONFIG_HOME/twatch/tunnel-config.json` |
| Web token | `$XDG_CONFIG_HOME/twatch/server-token` (mode `0600`) |
| Daemon lock and running URL | `$XDG_CONFIG_HOME/twatch/twatchd.lock`, `$XDG_CONFIG_HOME/twatch/twatchd.url` |
| librqbit session/DHT state | `$XDG_CACHE_HOME/twatch/session/` (includes `dht.json`) |
| Downloads, streamed media, imported books | `$XDG_DOWNLOAD_DIR/twatch/` (new torrent downloads under `media/<name> [<hash>]/`, imported books under `books/`; legacy files at the root remain supported) |
| Daemon logs | stdout, or `twatchd.log` in the Electron logs directory |

## API

See [`web-api.md`](web-api.md) for REST endpoints, WebSocket frames, auth rules,
and streaming semantics.
