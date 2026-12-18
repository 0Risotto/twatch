# Example plugins

`demo/` is synthetic, offline test data for the plugin host. It does not query
an index and does not contain a real torrent.

Install it locally for manual testing:

```bash
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/twatch/plugins"
cp -r examples/plugins/demo "${XDG_CONFIG_HOME:-$HOME/.config}/twatch/plugins/"
```

Then open **Settings → Plugins** and press **Rescan**, or use **Catalog**.

Plugin folders contain a `manifest.json` and a JavaScript entry module. The
entry module exports a default class with optional `search`, `catalog`, `meta`,
`releases`, and `cover` methods. See `docs/catalog.md` for the contract.
