# twatch web API

`twatchd` is a local-only Rust daemon. The SPA is static; every operation goes
through this API.

Default address: `http://127.0.0.1:7878`

## Authentication

- Bind loopback by default. Non-loopback binds require `--allow-remote` and
  print the token.
- `GET /` sets an `HttpOnly`, `SameSite=Strict` `twatch_token` cookie.
- API requests accept either the cookie or `Authorization: Bearer <token>`.
- `GET /api/health` is public. Everything else under `/api` requires the token.
- `Host` and `Origin` are checked to block DNS rebinding and cross-origin
  mutations.

Token file: `$XDG_CONFIG_HOME/twatch/server-token` (mode `0600`).

## REST

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Public liveness probe |
| GET | `/api/bootstrap` | First paint: config, session, downloads, themes |
| GET | `/api/session` | Current torrent session or `null` |
| POST | `/api/session/preview` | `{url}` — fetch metadata and make it current |
| POST | `/api/session/close` | Close the browse session (downloads keep running) |
| POST | `/api/session/files/select` | `{indices, selected}` — toggle file selection |
| POST | `/api/session/files/watch` | `{index}` — stream one file (video/audio/image) |
| POST | `/api/session/files/prewarm` | `{index}` — start a hidden stream warm-up reused by a later `watch` |
| POST | `/api/session/files/download` | `{indices}` — start per-file downloads; returns `DownloadSnapshot[]`, reusing complete local files |
| PATCH | `/api/session/files/rename` | `{index, name}` — rename on disk + history |
| DELETE | `/api/session/files` | `{indices}` — delete files from disk |
| GET | `/api/downloads` | Active and recent downloads |
| POST | `/api/downloads/{id}/pause` | Pause |
| POST | `/api/downloads/{id}/resume` | Resume (or re-add a restored transfer) |
| POST | `/api/downloads/{id}/heartbeat` | Renew a stream's player lease |
| POST | `/api/downloads/{id}/release` | Release a stream lease immediately and pause its transfer |
| POST | `/api/downloads/{id}/seeding` | `{enabled}` — start or stop seeding a completed download |
| DELETE | `/api/downloads/{id}` | Remove torrent from the engine; `?deleteFiles=true` also deletes the entry's saved files |
| GET | `/api/library` | Indexed local media from the downloads root |
| GET | `/api/library/groups` | SQLite-backed grouped library metadata (clean titles, nested torrent files, thumbnails) |
| POST | `/api/library/thumbnails/refresh` | Clear cached thumbnails and bump thumbnail revision |
| POST | `/api/library/rescan` | Rebuild the local media index |
| GET | `/api/library/{id}/stream` | Byte-range stream for a local file |
| GET | `/api/library/{id}/thumbnail` | Cached JPEG frame thumbnail for local video/audio |
| POST | `/api/library/delete` | `{ids}` — delete multiple library files and return a `DeleteReport` |
| DELETE | `/api/library/{id}` | Delete one library file and return a `DeleteReport` |
| POST | `/api/books/import` | `{url}` — download an HTTP(S) book into the downloads root and return its `LibraryEntry` |
| GET | `/api/catalog/rows` | Manifest-declared catalog rows for enabled plugins |
| GET | `/api/catalog/row` | `?pluginId=&catalogId=&page=&query=` — one plugin catalog row |
| GET | `/api/catalog/local` | Unmatched local files as catalog items |
| GET | `/api/catalog/search` | Aggregate plugin search with merged local files; returns `nextPage`, `failures`, and per-plugin `pluginStatuses` |
| GET | `/api/catalog/item` | Full catalog item metadata |
| GET | `/api/catalog/releases` | Release list with matched local copies prepended |
| POST | `/api/catalog/origin` | `{url, filename, item, episodeId?}` — link a local file to its catalog item |
| GET/POST/DELETE | `/api/watchlist` | Saved catalog items (`POST {item}`, `DELETE {pluginId,type,id}`), persisted in `watchlist.json` |
| GET | `/api/continue-watching` | In-progress downloads and local files, newest first, deduplicated by file name; each item keeps its `source` (`download` or `library`) |
| GET | `/api/history` | History entries |
| PATCH | `/api/history` | `{url, name}` — rename a history entry |
| DELETE | `/api/history` | `{url}` — remove a history entry |
| POST | `/api/history/delete` | `{urls}` — remove multiple history entries |
| POST | `/api/history/clear` | Remove all history entries and resume points (files remain on disk) |
| POST | `/api/history/open` | `{url}` — re-preview a history entry |
| PUT | `/api/history/progress` | `{url, file, position, duration}` — persist a resume point |
| POST | `/api/progress/reset` | `{source, url?, libraryId?}` — clear saved resume points for a history entry or local library item |
| POST | `/api/history/watched` | `{url, watched}` — set watched state and clear resume points |
| GET | `/api/playback` | Live playback session snapshots |
| GET | `/api/plugins` | Installed plugins and capabilities |
| POST | `/api/plugins/rescan` | Rescan the local plugin directory |
| PATCH | `/api/plugins/{id}` | `{enabled}` — enable or disable a plugin |
| DELETE | `/api/plugins/{id}` | Remove an installed plugin |
| GET | `/api/plugins/{id}/settings` | Effective plugin settings |
| PUT | `/api/plugins/{id}/settings` | `{values}` — save plugin settings |
| POST | `/api/plugins/repository/preview` | `{url}` — preview repository manifests and permissions |
| POST | `/api/plugins/repository/install` | `{url, pluginIds}` — install selected plugins |
| GET | `/api/plugins/ui` | Declarative UI slots currently owned by plugins |
| GET | `/api/themes` | 56 built-in theme variants (28 bases × dark/light) |
| POST | `/api/covers` | `{items:[{title,kind?}]}` — batched cover lookup through installed cover plugins |
| GET/PATCH | `/api/config` | Theme, `seedAfterCompletion`, `uploadLimitKib` (0 = unlimited), `streamBufferMib` (8–2048), `seedRatioLimit` (0 = no limit), `watchPartyEnabled`, `publicPartyLinksEnabled`, and `publicBaseUrl` |
| GET | `/api/stream/{torrentId}/{fileIndex}` | Byte-range media stream |
| GET | `/api/transcode/download/{id}/meta` | `{duration, audioTracks, chapters}` — cached ffprobe metadata for a download file; returns `503` while the source probe is unavailable |
| GET | `/api/transcode/library/{id}/meta` | `{duration, audioTracks, chapters}` — cached ffprobe metadata for a library file; returns `503` while the source probe is unavailable |
| GET | `/api/transcode/download/{id}/{file}` | On-demand HLS playlist/segments for a download; `index.m3u8` accepts `clientId`, `start`, and optional `subtitleStream` |
| GET | `/api/transcode/library/{id}/{file}` | On-demand HLS playlist/segments for a library file; `index.m3u8` accepts `clientId`, `start`, and optional `subtitleStream` |
| POST | `/api/transcode/download/{id}/lease` | `{clientId}` — renew a client's transcode lease |
| POST | `/api/transcode/download/{id}/release` | `{clientId}` — release a client lease; stops ffmpeg on the last client |
| POST | `/api/transcode/download/{id}/stop` | Force-stop a download transcode session |
| POST | `/api/transcode/library/{id}/lease` | `{clientId}` — renew a library transcode lease |
| POST | `/api/transcode/library/{id}/release` | `{clientId}` — release a library transcode lease |
| POST | `/api/transcode/library/{id}/stop` | Force-stop a library transcode session |
| GET | `/api/subtitles/{torrentId}/{fileIndex}` | SRT/ASS/SSA/VTT as WebVTT (or `?format=raw`) |
| GET | `/api/embedded-subtitles/{kind}/{id}` | List embedded text and bitmap subtitle streams for a download or library item (`kind` is `download` or `library`); bitmap tracks include `bitmap: true` |
| GET | `/api/embedded-subtitles/{kind}/{id}/{streamIndex}` | Extract an embedded text subtitle stream as WebVTT (or `?format=raw`); bitmap tracks are rendered by the transcode `subtitleStream` option |
| POST | `/api/system/open-folder` | `{target}` — open the `downloads`, `config`, `plugins`, `tunnels`, or `session` folder |

Watch party routes (`/api/party/*`, `/api/party/guest/*`) are listed under
[Watch parties](#watch-parties-app-to-app-metadata-only); tunnel routes
(`/api/tunnel/*`) are under [Managed tunnel adapters](#managed-tunnel-adapters).
Static routes serve the SPA shell: `/`, `/assets/*`, `/favicon.svg`,
`/theme-boot.js`, and `/tv_ghost_logo.svg`.

All response bodies are camelCase JSON. Errors use:

```json
{ "error": { "code": 400, "message": "No active torrent session" } }
```

## Cover art

`POST /api/covers` accepts up to 60 items and returns one `Cover` per item:

```json
{
  "items": [
    { "title": "Jujutsu Kaisen S03E01 1080p", "kind": "tv" },
    { "title": "Perfume - The Story of a Murderer (2006)", "kind": "movie" }
  ]
}
```

```json
[
  {
    "query": "Example Show S01E01 1080p",
    "title": "Example Show",
    "url": "https://example.test/poster.jpg",
    "provider": "example.covers",
    "year": 2026,
    "kind": "tv"
  }
]
```

Cover lookups are delegated to installed plugins that declare the `covers`
resource. The host validates the returned HTTP(S) URL, sets `provider` to the
plugin ID, and caches results for 30 days in `covers.json`; misses are cached for
one hour. twatch does not bundle or contact any cover service. A missing plugin
or failure returns `url: null`, and the SPA falls back to the file-type icon.
External poster URLs are allowed by the page CSP via `img-src https:` and
loaded with `referrerPolicy="no-referrer"`.

## Playback sessions

The browser reports live player state over `/api/ws` roughly four times per
second:

```json
{
  "type": "playback.state",
  "state": {
    "clientId": "stable-browser-id",
    "sessionId": "download:42",
    "active": true,
    "media": { "id": "download:42", "source": "download", "title": "Episode", "filename": "episode.mkv", "kind": "video", "queue": [] },
    "position": 742.5,
    "duration": 1800,
    "paused": false,
    "buffering": false,
    "rate": 1,
    "volume": 1,
    "muted": false,
    "buffered": [{ "start": 700, "end": 760 }],
    "downloadedBytes": 108000000,
    "totalBytes": 900000000,
    "downloadProgress": 0.12,
    "downloadSpeed": 4200000,
    "peers": 8,
    "subtitleTrack": null,
    "updatedAtMs": 1760000000000
  }
}
```

User seek requests are routed through the host policy pipeline:

```json
{
  "type": "playback.seekRequest",
  "requestId": "abc",
  "clientId": "stable-browser-id",
  "sessionId": "download:42",
  "from": 742.5,
  "to": 780,
  "source": "user"
}
```

The server replies with `playbackSeekDecision` (`requestId`, `allow`, `position`,
`reason`) and may push `playbackCommands` (`seek`, `play`, `pause`, `setRate`)
from plugins with `playbackControl`. Declarative UI state from `uiPlayer` /
`uiCatalog` plugins is sent as `pluginUi` frames and also exposed at
`GET /api/plugins/ui`. `GET /api/playback` returns the stored client snapshots;
stale inactive sessions expire after ten minutes.

## Subtitles

`GET /api/subtitles/{torrentId}/{fileIndex}` reads a subtitle file **already in
the torrent** and returns `text/vtt; charset=utf-8`:

- `.vtt` is passed through (with a `WEBVTT` header added if missing)
- `.srt` gets timestamps converted from comma to dot and a `WEBVTT` header
- `.ass` / `.ssa` dialogue is flattened to plain WebVTT cues; styling and
  positioning are intentionally dropped
- other subtitle formats return `415`

Add `?format=raw` to receive the original bytes with a format-specific
`Content-Type` (`text/x-ssa` for ASS/SSA, `text/plain` for SRT, `text/vtt` for
VTT). The SPA feeds ASS/SSA directly to libass via JASSUB for styled rendering
and keeps the default WebVTT form as a native `<track>` fallback. SRT and VTT
use the native WebVTT track path.

No external subtitle provider is contacted. The SPA also lets the user load
local subtitle files via the file picker or drag-and-drop and remembers them
per playback item in browser storage; they are never uploaded.
`DownloadSnapshot.subtitles` lists the torrent's convertible subtitle files,
and the SPA matches them to the playing video by episode tag or base name, then
attaches them as native `<track kind="subtitles">` elements. The player has an Off / track selector,
per-torrent track memory, a ±0.1 s / ±1 s delay control, and three cue sizes.
Delay is applied to the loaded VTT cues, so it works with the native renderer.
Embedded image-based subtitle streams (such as PGS) are listed with
`bitmap: true`; selecting one restarts the HLS transcode at the current
position with `subtitleStream` set so ffmpeg burns the bitmap subtitles into
the video. Switching tracks or turning subtitles off restarts the transcode
without the burned-in stream.

## Download persistence

`twatchd` writes active transfer metadata to `downloads.json` in the config
directory (mode `0600`). On startup entries are restored as **paused**; the
torrent is not re-added until `POST /api/downloads/{id}/resume`, which spawns
the stream or folder download again. Completed batch downloads are restored as
completed. IDs, queues, subtitle tracks and file indices are preserved so the
Downloads page and player can resume the same item.

Each selected file gets its own download entry with independent progress,
pause/resume, seeding, and removal, even when multiple files share one torrent
inside the engine. Before adding a torrent, `POST /api/session/files/download`
checks the downloads root and session cache for a complete file of the expected
size; a match is recorded as completed and opened through the local library
without re-adding the torrent. Partial files are left in place. Newly added torrents run librqbit's initial
integrity check over the existing data; when the engine already manages the
torrent and this selection is its only consumer, twatch resets the torrent
record without deleting files so those pieces are verified and reused.

Completed downloads seed by default. `Config.seedAfterCompletion` toggles
seeding globally, `Config.uploadLimitKib` sets librqbit's global upload rate
limiter, `Config.seedRatioLimit` automatically stops a completed torrent once
its uploaded/downloaded ratio reaches the configured value, and
`POST /api/downloads/{id}/seeding` starts or stops seeding for one entry.
`DownloadSnapshot` exposes `seeding`, `uploaded`, and `ratio`, plus `origin`
(`torrent` or `local`) and `complete` so completed local files can be
distinguished from torrent transfers. When global seeding is disabled, the
Downloads UI hides upload metrics until a transfer is explicitly seeded. Torrent file snapshots also report
`complete` when the full file is present locally with the expected size. Entries
that were seeding when the daemon stopped are automatically re-added on startup
when global seeding is enabled; restored completed entries can also be seeded on
demand (the torrent is re-added and existing files are verified).

The SPA separately stores the active player download in
`localStorage["twatch.active-download"]`. After a page reload it restores that
stream as a paused miniplayer at the last persisted position. If the daemon
restarted and the stream no longer exists, the key is cleared and the restored
download card is shown instead.

Idle engine handles are released after two minutes with no active user. The UI
entry stays intact and re-adds the torrent automatically when resumed or
streamed again. Per-torrent identity locks serialize add/remove operations so
an idle cleanup cannot race a new resume for the same torrent.

## Stream leases

HTTP stream reads report their consumed byte offsets back to the gateway. When
all active streams for a torrent have at least `streamBufferMib` (default 64
MiB) of verified data ahead of their read positions, the gateway pauses that
torrent and resumes it once any stream falls to roughly 3/8 of the target (24
MiB by default), preventing fast swarms from saturating disk I/O. The player
shows live read-ahead health and buffer diagnostics, and the target is
configurable in Settings. File length comes from torrent metadata instead of
seeking the stream to EOF. For HLS transcodes, AAC audio is copied through
unchanged when all mapped audio tracks are already AAC.

`POST /api/session/files/prewarm` creates a hidden stream entry (excluded from
`/api/downloads`) with a short lease. It selects the next file's pieces and
lets the player warm the HLS playlist near the end of the current episode. A
later `watch` for the same file promotes that entry to visible and reuses it;
unused warm-ups disappear when their lease expires.

A stream file stays selected while at least one player is heartbeating it.
`POST /api/downloads/{id}/heartbeat` renews the lease for 90 seconds. The player
sends it every 25 seconds while a stream is open. Closing or switching away
releases the lease immediately via `POST /api/downloads/{id}/release`; a
crashed tab expires after the TTL and also pauses the torrent when nothing else
needs it.

Multiple streams from the same torrent can hold leases at once. Their files are
combined with active batch selections in the torrent's `only_files` set, so two
tabs can watch different episodes without deselecting each other. Paused or
failed streams do not hold a lease.

## Playback progress

`PUT /api/history/progress` stores the resume point for one file:

```json
{ "url": "magnet:?xt=...", "file": "Show.S01E02.mkv", "position": 742.5, "duration": 1440 }
```

Positions are clamped to the duration and invalid/non-finite values are ignored.
`GET /api/history` includes the saved points:

```json
{
  "url": "magnet:?xt=...",
  "progress": {
    "Show.S01E02.mkv": { "position": 742.5, "duration": 1440, "updatedAt": 1795280663 }
  }
}
```

Starting a stream returns the saved point as `DownloadSnapshot.resumePosition`
and the player seeks to it after metadata loads. The player writes progress
every five seconds, on pause, on tab hide, and on unmount. `DownloadSnapshot`
also carries the current `fileIndex` and a `queue` of playable files so the
player can provide next/previous/autoplay without re-fetching the session.

Local files use the same endpoint with `url: "library:<id>"`. Their resume
points are persisted with the library state, returned as
`LibraryEntry.resumePosition`, and included in `GET /api/continue-watching`
alongside in-progress downloads. Entries that have barely started or are 95%
complete are excluded from Continue Watching.

## Local library

The library scans the downloads root:

- `Config.download_dir` (default `$XDG_DOWNLOAD_DIR/twatch`) — all new streamed
  and batch-downloaded media. New torrents are placed in an owned
  `media/<name> [<hash>]/` folder so deleting the last referencing download can
  safely remove that folder; legacy root-level files remain indexed and
  deletable.

`Config.session_path` remains available for librqbit/DHT internal state, but
legacy cache files are no longer indexed as library media.

Only non-empty video and audio files are indexed. Hidden directories, symlinks,
and temporary/partial files without a media extension are skipped. The scan is
recursive, capped at 10,000 files, and returns opaque ids. `/api/library/{id}/stream`
only resolves ids from that index; the request never supplies a filesystem path.
Responses use the same single-range semantics as torrent streams, and the
browser player opens the local range stream directly.

`GET /api/library/{id}/thumbnail` returns a small cached JPEG frame for local
videos/audio (generated on demand with ffmpeg under `$XDG_CONFIG_HOME/twatch/thumbnails/`)
and serves image files directly. The UI falls back to a file-type icon when a
thumbnail cannot be generated. `POST /api/library/thumbnails/refresh` clears the
cached thumbnails and bumps the revision returned by `/api/library/groups`, so
the UI can refetch them.

`GET /api/library/groups` stores the parsed display metadata in SQLite at
`$XDG_CONFIG_HOME/twatch/library.db`. Files inside the same torrent folder (or
linked to the same catalog item) are nested under one clean title, with display
titles such as `S01E01`, genres/description/poster from linked catalog metadata,
and file counts/sizes. It also merges active/paused Watch streams (`source:
"stream"`, `downloadId`, progress/status) and watch history (`source:
"history"` for removed files, plus `historyUrl`/`watched`/resume fractions on
matched local cards) so the Library doubles as history. The legacy cache root is
no longer scanned; only the downloads root is indexed.

Completed torrent streams and library files use direct range-capable local
streaming, so fully downloaded media can seek anywhere without piece waits.
While a Watch stream is still downloading, the player highlights the downloaded
portion and limits seeking to that available range. HLS transcode endpoints
accept `?start=<seconds>` to restart ffmpeg at a seek offset; lease/release/stop
continue to address the same download/library key.

The tunnel manager saves adapter fields in `tunnel-config.json`. When creating a
party invite without a live tunnel it first restarts the saved adapter
configuration (so a configured named connector keeps its stable public
hostname), then falls back to a fieldless adapter such as a quick tunnel.

Library entries include a parsed title/year and `resumePosition`; files whose
catalog origin was recorded also include `catalogLink` with the source item and
episode coordinates. Local files matched by origin or normalized
title/year/episode are merged into plugin search results and presented as local
releases on the plugin item. Unmatched files remain standalone `local` catalog
items, searchable in Search and manageable from the Library page.

## Transcoding

The SPA uses the direct byte-range player for MP4, M4V, WebM, and audio.
Other video containers (MKV/HEVC, and files with unsupported audio) request an
H.264/AAC HLS event playlist from `/api/transcode/...`.

Direct MP4/M4V files are first checked through the matching
`/api/transcode/{download|library}/{id}/meta` endpoint. Its response includes
`audioTracks` (index, language, title, default). If there is more than one audio
track and the browser does not expose native `HTMLMediaElement.audioTracks`
selection (Chrome/Chromium), the player switches that file to the HLS path so
the existing audio selector can switch tracks. Safari uses native direct
playback and switches tracks without transcoding. The metadata-only probe does
not start ffmpeg.

The daemon probes the source with `ffprobe` and caches the normalized metadata
(duration, audio tracks, chapters) in memory for 30 minutes so repeated
metadata, audio-probe, and transcode requests do not re-run ffprobe. H.264
video is stream-copied; other video codecs use a hardware H.264 encoder when
one is available (NVENC, QSV, VAAPI on Linux, or VideoToolbox on macOS) and
fall back to libx264. Set `TWATCH_VIDEO_ENCODER=libx264` to disable hardware
acceleration or name an encoder explicitly (`nvenc`, `qsv`, `vaapi`,
`videotoolbox`). Input probing and segment startup are tuned for a faster first
segment. Audio is transcoded to AAC when it cannot be copied. The first
playlist and segment are produced before the playlist request returns, so the
browser does not need a separate prepare call. Temporary segments live under `$XDG_CONFIG_HOME/twatch/transcode/`. The player
holds per-client transcode leases while a stream is attached (including while
paused), releases them immediately on close/switch/pagehide, and the server
kills ffmpeg when the last client leaves. Abandoned sessions are reaped after
the lease/idle TTL, and SIGTERM/SIGINT shut down the daemon gracefully after
stopping all transcoders. The web player uses
hls.js, so it remains a single browser `<video>` element with the existing
controls and subtitles.

The `meta` endpoints return `{duration, audioTracks, chapters}`; chapter
markers appear on the seekbar and in the player settings menu. Next queued
local and torrent episodes are prefetched (ffprobe metadata immediately, HLS
playlist near the end of the current episode).

The librqbit session listens on an ephemeral port range, enables UPnP port
forwarding and fast resume, uses shorter peer connect/read timeouts with a
25-second keep-alive, and polls trackers every 30 seconds for active torrents
to bring swarms online faster.

If direct video playback errors, the player automatically retries the file
through the HLS compatibility path and resumes near the previous position.
Fatal HLS media errors attempt `recoverMediaError()` once before surfacing the
retry overlay. HLS playback uses worker transmuxing, a 30s forward buffer,
30s back-buffer, a 45 MB buffer cap, and caps adaptive levels to the player
size. A dev diagnostics overlay (`D`, or `?diagnostics=1`) reports
time-to-first-frame, rebuffer count, last seek latency, and dropped frames.

## Streaming

`GET|HEAD /api/stream/{torrentId}/{fileIndex}` supports a single byte range:

```http
Range: bytes=100-199
```

- `200` full response with `Accept-Ranges: bytes`, `Content-Length`,
  `Content-Type` and `Content-Disposition: inline`.
- `206` for a range with `Content-Range` and the requested `Content-Length`.
- `416` + `Content-Range: bytes */<len>` for an invalid range.
- `503` if the streaming engine is unavailable (tests), the swarm has no peers,
  or initialization exceeds 60 seconds.
- Stream opening polls progress every 250 ms. It keeps waiting while downloaded
  bytes advance, and fails after 8 seconds of no progress with zero peers.
- Files are served only from active torrents; there is no path input.

## WebSocket

`GET /api/ws` upgrades to a live-state socket. The first frame is always a full
snapshot:

```json
{
  "type": "snapshot",
  "revision": 12,
  "session": { "...": "SessionSnapshot or null" },
  "downloads": ["DownloadSnapshot..."]
}
```

Subsequent frames:

```json
{ "type": "session", "revision": 13, "session": { "...": "or null" } }
{ "type": "downloads", "revision": 14, "downloads": ["..."] }
{ "type": "toast", "revision": 16, "level": "success", "message": "Download complete" }
```

Rules:

- `revision` is monotonic. Ignore frames with an older revision.
- On a broadcast lag the server sends a fresh `snapshot` instead of replaying
  deltas.
- Progress is coalesced at **4 Hz**. The UI interpolates between ticks.
- The client reconnects with exponential backoff and refetches `/api/bootstrap`
  if the socket is unavailable.

## File preview types

The UI decides what to do with a streamed file:

| Kind | UI |
|---|---|
| `movie`, `tv` | custom `<video>` player with seek-preview thumbnails, subtitles, queue |
| `audio` | custom player with cover art and the same controls |
| `image` | `<img>` with open-original link |
| PDF/ebook/archive/code/subtitle/app/game/other | Open file or download only |

`POST /api/session/files/watch` is the generic "open one file" endpoint; the
frontend picks the presentation from the file extension.

The standalone History page has been retired in favor of Library and Downloads.
The `/api/history/*` endpoints remain available for the Home Continue Watching
shelf, resume positions, watched state, and progress reset.

## Progress controls

Continue Watching and History expose explicit progress controls through
`POST /api/progress/reset` and `POST /api/history/watched`. Clearing history or
library progress removes the affected item from Continue Watching; marking a
history entry watched records known files as watched and clears its resume
points. Playback progress ticks update the in-memory download snapshot without
broadcasting downloads frames, avoiding UI-wide rerenders during playback.

## Watch parties (app-to-app, metadata-only)

Watch parties are disabled by default (`watchPartyEnabled`). Enable them in
Settings. The public party link carries **only coordination metadata**; media
bytes never travel through the tunnel.

### Local host API

- `POST /api/party/create` — `{ clientId, name }` creates an empty lobby room.
- `POST /api/party/attach` — `{ code, clientId, sourceId, title?, subtitle?, filename?, position?, paused?, rate? }`
  publishes the owner's current local player media descriptor. `rate` is
  clamped to the shared playback range `0.25–4.0×`. `sourceId` is the
  local playback key (`download:<id>` or `library:<id>`). For torrent media the
  descriptor carries the magnet/torrent URL, torrent name, and playable queue;
  for local files it carries filename, size, and a sampled file fingerprint.
  Never includes host filesystem paths.
- `POST /api/party/invite` — owner-only; returns `{ token, path, url }`. `url`
  is absolute when a public base URL or live managed tunnel is available.
- `POST /api/party/join` — local app joins a remote party by pasting the full
  invite link: `{ inviteUrl, clientId, name }`. The local daemon redeems the
  room-scoped invite against the remote public host, opens an outbound
  authenticated WebSocket, and keeps a local guest session.
- `POST /api/party/leave` — `{ code?, clientId }` leaves either the local host
  room or the remote guest session.
- `GET /api/party/state` — local role, room snapshot, and resolved local guest
  media state (`localMedia`).
- `POST /api/party/rescan-local` — rescans local library roots and retries the
  current guest media resolution.
- `GET /api/party/ws?code=<CODE>&clientId=<ID>` — local UI WebSocket. Runs the
  host room directly, or proxies guest commands/heartbeats to the remote host.
  Input frames are JSON-lines `heartbeat` and `command` messages; output frames
  are `snapshot` and `closed` events.

### Guest media resolution

When a guest app receives a room media descriptor it resolves locally:

- **Torrent descriptor**: first checks the local library for an exact filename +
  size match; if found, attaches that local library entry immediately (ready
  at 100%). Otherwise it adds the magnet/torrent URL to the guest's own local
  gateway and streams the requested torrent file from local `localhost`.
- **Local-file descriptor**: computes the same sampled fingerprint against the
  guest's library; a match plays immediately. If missing, the app shows a
  missing state and offers **Rescan** after the user adds the file locally.

### Readiness barrier and least-progressed display

Participant heartbeats include:

```json
{
  "type": "heartbeat",
  "position": 42.0,
  "bufferedAhead": 12.5,
  "queueIndex": 0,
  "status": "playing",
  "revision": 3,
  "localReady": true,
  "downloadProgress": 1.0,
  "rate": 1.0
}
```

`rate` is optional for older clients; when present it reports the base room
rate (not a transient drift correction) so the readiness barrier can verify the
participant actually applied speed changes.

Disruptive actions (large seeks, rate changes, next/previous, queue selection)
wait in a pending barrier until every active participant has local media ready,
is on the same queue item/revision, and is within drift tolerance. Waiting
participants are sorted with the least-progressed first and include
`downloadProgress` and `localReady`; the UI shows the slowest participant and
their percentage. Pending actions expire automatically, can be cancelled by the
requester/owner, or forced by the owner.

Sync commands are scheduled with a short shared `executeAtMs` lead time and
each timeline is anchored in host server time. Guest daemons calibrate the host
clock with WebSocket `ping`/`pong` samples and translate snapshot timestamps to
their local clock before the UI schedules the command; this removes device
clock skew and tunnel latency from drift correction.

### Public host surface (tunnel)

The public host is identified by matching the configured/live tunnel origin.
Only these room-scoped guest routes are reachable there, authenticated with an
`Authorization: Bearer <inviteToken>` guest token (or guest cookie):

- `POST /api/party/guest/join` — `{ code, clientId, name }`
- `POST /api/party/guest/leave` — `{ code, clientId }`
- `GET /api/party/guest/ws?code=<CODE>&clientId=<ID>` — WebSocket sync

The main admin token is rejected on the public host. Media streaming, HLS,
range requests, library/download listings, config, history, plugins, progress
saves, and file operations are never exposed there.

### Managed tunnel adapters

Executable sidecars live under `<config_dir>/tunnels/` and speak JSON-lines:

- `<adapter> describe` prints `{ name, description, fields: [...] }`.
- `<adapter> run` reads one JSON config line containing adapter fields plus
  `localUrl` (the local loopback origin to forward to) and emits
  `{ "type": "status" | "live" | "error", ... }` lines.

Tunnel API (local auth only):

- `GET /api/tunnel/status`
- `POST /api/tunnel/start` — `{ adapter, fields }`
- `POST /api/tunnel/stop`

A zero-field temporary quick-tunnel adapter is discovered automatically when
installed. Starting it launches the connector, captures the generated HTTPS
URL, validates it, and health-checks `/api/health` before marking it live.
Invite links automatically use the live tunnel URL. Stopping kills the child
process. Secret adapter fields are persisted locally with `0600` permissions
and are never returned by the status API.
