# Desktop packaging

The Electron app bundles the release `twatchd` sidecar with the SPA embedded, so
an installed app needs neither Node nor a separate daemon.

## Linux

```bash
# NixOS / local development
nix build .#twatch-electron
./result/bin/twatch-electron

# AppImage + deb on a generic Linux host or CI
scripts/build-desktop.sh linux
```

On Wayland, GNOME-family desktops and Niri get the frameless in-app header.
KDE, XFCE, tiling window managers, and X11 keep the native window frame.

## Windows

Run the Bash script from Git Bash or WSL:

```bash
bash scripts/build-desktop.sh win
```

This produces a portable executable and an NSIS installer under `electron/dist`.
The GitHub **Desktop** workflow builds both on `windows-latest`.

For Bottles/Wine testing, add `--no-sandbox` if Chromium refuses to start, and
`--disable-gpu` if the window is blank. Daemon output is written to
`twatchd.log` in the Electron logs directory.

## Auto-updates

Packaged desktop builds use `electron-updater` against GitHub Releases:

- Windows NSIS and Linux AppImage/Deb packages can check, download, and install updates from Settings → About or the update banner.
- Portable Windows builds remain manual and link to the release page.
- NixOS builds explicitly set `TWATCH_DISABLE_UPDATER=1`; updates stay managed by the Nix flake/package input.
- Development builds keep the browser-style GitHub release notice.
- Release assets include the generated `latest*.yml` update manifests and `.blockmap` files alongside the installers.

The first release containing the updater bootstraps future updates; older releases without it will not self-update.

## CI and releases

The **Desktop** workflow runs on pushes, pull requests, and manual dispatch, and
uploads Linux and Windows artifacts. Pushing a `v*` tag builds the same
artifacts and publishes them to a GitHub release with `SHA256SUMS.txt`.

The builds are unsigned. Windows SmartScreen reports an unknown publisher until
code signing is configured. See [`development.md`](development.md#versions) for
versioning.
