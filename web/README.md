# twatch web UI

React 19 + TypeScript + Vite + Tailwind 4 + Motion. The SPA talks to the Rust
`twatchd` daemon over REST and a single WebSocket. It is built as static files
and served by Rust in release builds.

## Develop

Start the daemon first:

```bash
# from the repository root
nix develop -c cargo run -p twatchd -- --port 7878 --web-dir web/dist
```

Then start Vite:

```bash
cd web
npm ci
npm run dev
# http://localhost:5173 — /api and /api/ws proxy to 127.0.0.1:7878
```

The daemon serves the built SPA from `web/dist` when you use `--web-dir`.
Vite hot reload is used for UI work; the Rust process only needs restarting
when backend code changes.

## Build

```bash
npm run build        # tsc --noEmit && vite build -> web/dist
npm run typecheck
npm test
```

Release builds embed `web/dist` into `twatchd`:

```bash
npm run build
cd ..
cargo build --release -p twatchd --features embed-web
```

## Themes

The built-in catalogue lives in `src/styles/themes.css`: 28 base palettes, each
with a dark and light variant (56 themes). Tokyo Night, Kanagawa, Nord, Gruvbox,
Catppuccin, Emerald, Black & White and the rest are available from
Settings → Appearance. The default is Black & White dark (`mono-dark`).

`src/lib/themes.ts` owns the base list and the id splitting. The server also
exposes the catalogue at `GET /api/themes` and stores the selected variant in
`web_theme` in `config.json`. The legacy `theme` field is ignored by the
daemon and is kept only for old config compatibility.

## Cover art

Posters are resolved through `POST /api/covers` using installed plugins that
declare the `covers` resource, with a local 30-day cache. Clients load posters
lazily as rows approach the viewport via `CoverArt`; catalog metadata plugins can
also supply artwork directly on a `CatalogItem`. Cover art is purely decorative:
when no plugin resolves a title, the UI falls back to the file-type icon.

## Subtitles

There is no online subtitle provider. The player uses subtitles inside the
torrent (and embedded subtitle streams) plus local subtitle files the user loads
through the file picker or drag-and-drop. `DownloadSnapshot.subtitles` carries
the in-torrent SRT/ASS/SSA/VTT files; the player matches them to the playing
episode and attaches native `<track>` elements. Loaded local subtitle files are
remembered per playback item in `localStorage`. The gateway converts SRT and
ASS/SSA to WebVTT on demand at `/api/subtitles/{torrentId}/{fileIndex}`.

## File previews

`src/components/ui/FileIcon.tsx` and `src/lib/fileKinds.ts` map extensions and
torrent titles to Lucide icons. Preview is intentionally limited to what a
browser can render:

- video (`movie`/`tv`) → `<video>`
- audio → `<audio>`
- images → `<img>`
- PDFs, ebooks, archives, code, subtitles, apps, games and unknown files →
  open/download only

The stream endpoint still serves every file with byte-range support; the UI
only exposes the Watch/Play/Preview actions for previewable types.

## Architecture

Imports flow downward through `app -> pages -> features -> components/store/lib/types`.
Do not add cross-feature imports or feature barrel files, and never import tests
from production code. `types/` are leaves; `lib/` cannot import UI or state;
`store/` cannot import UI; `components/` are presentational; `features/` cannot
import pages or app; `pages/` cannot import app. `npm run arch:check` verifies the
encoded rules in `dependency-cruiser.cjs`.

## API

See [`../docs/web-api.md`](../docs/web-api.md) for the endpoint, WebSocket
frame, auth and range-streaming contracts.
