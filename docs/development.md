# Development

## Prerequisites

- Rust 1.89+ (edition 2024)
- Node.js 22+ for the web UI
- ffmpeg/ffprobe for in-app MKV/HEVC transcoding
- A C compiler and CMake for `librqbit`

The Nix dev shell provides all of the above:

```bash
nix develop
```

## Checks

Canonical local commands (the matching `Makefile.toml` tasks are available via
`cargo make`):

```bash
python3 scripts/check-architecture.py
cargo fmt --all -- --check
cargo clippy --all-targets --all-features --workspace -- -D warnings
cargo test --workspace --all-features
cargo audit
cargo llvm-cov --workspace --all-features --lcov --output-path lcov.info --fail-under-lines 50

cd web
npm ci
npm run format:check
npm run lint
npm run arch:check
npm run typecheck
npm run test:coverage
npm run build
npm audit --audit-level=moderate
npx playwright test

cd ../electron
npm ci --ignore-scripts
for file in main.js preload.js updater.js lib/*.js scripts/prepare-media.cjs; do
  node --check "$file"
done
npm test
npm audit --audit-level=moderate

cd ..
python3 scripts/check-versions.py
python3 scripts/sync-release-notes.py --check
```

For Playwright on NixOS, point it at the Nix browser bundle:

```bash
PLAYWRIGHT_BROWSERS_PATH=$(nix eval --raw nixpkgs#playwright-driver.browsers) \
  nix develop -c npx playwright test
```

GitHub Actions runs these checks. The Nix workflow builds `.#twatchd` and
`.#twatch-electron` on pushes to `main`/tags and manual dispatch, not on pull
requests.

## Web development

Run the daemon and Vite separately:

```bash
# terminal 1
cargo run -p twatchd -- --port 7878 --web-dir web/dist

# terminal 2
cd web
npm run dev
```

Vite serves <http://localhost:5173> and proxies `/api` and `/api/ws` to the
daemon. `twatchd --help` lists the bind, port, token, and web-dir options.

### Embedded build

```bash
cd web && npm run build && cd ..
cargo build --release -p twatchd --features embed-web
./target/release/twatchd --open
```

The daemon sets an HttpOnly auth cookie on the first page load. `server-token`
lives in `$XDG_CONFIG_HOME/twatch/server-token`. `twatchd` is single-instance per
config directory; a second launch opens the running console.

## NixOS

Run from the flake:

```bash
nix run github:0Risotto/twatch
nix run github:0Risotto/twatch#twatchd -- --open
```

Declarative flake input:

```nix
{
  inputs.twatch.url = "github:0Risotto/twatch";

  outputs = { self, nixpkgs, twatch, ... }: {
    nixosConfigurations.host = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ({ pkgs, ... }: {
          environment.systemPackages = [
            twatch.packages.${pkgs.stdenv.hostPlatform.system}.default
          ];
        })
      ];
    };
  };
}
```

Home Manager:

```nix
home.packages = [
  inputs.twatch.packages.${pkgs.stdenv.hostPlatform.system}.twatch-electron
];
```

Available packages: `twatch-electron` (default) and `twatchd`.

## Desktop packaging

See [`desktop.md`](desktop.md).

## Nix binary cache

The `Nix` workflow builds `.#twatchd` and `.#twatch-electron`. To publish and
serve prebuilt packages instead of rebuilding Rust/npm on each machine:

1. Create a Cachix cache (or other binary cache supported by the workflow).
2. Add a repository variable `CACHIX_CACHE` with the cache name and a
   `CACHIX_AUTH_TOKEN` secret for pushing.
3. Add the cache substituter and public key to your NixOS configuration.

When `CACHIX_CACHE` is unset the workflow still builds locally on CI but does not
push to a remote cache.

## Coverage

Rust coverage uses `cargo-llvm-cov`; CI and `cargo make coverage` enforce the
current 50% line non-regression threshold. Raise the threshold with each batch
of tests.

```bash
cargo llvm-cov --workspace --all-features --summary-only
```

## API types

The web DTOs are generated from Rust:

```bash
TS_RS_EXPORT_DIR="$PWD/web/src/types/generated" \
  cargo test -p twatch-core -p twatch-engine -p twatch-server export_bindings
```

CI fails if the generated files are stale. Do not edit them by hand.

## Versions

All manifests (including npm lockfiles) must use the same version, and every
crate plus `clippy.toml` must declare the same Rust MSRV:

```bash
python3 scripts/check-versions.py
```

When bumping, update all Cargo crate manifests, `electron/package.json`,
`web/package.json`, the npm lockfiles, `Cargo.lock`, and `nix/lib.nix` (shared by
`nix/package.nix` and `nix/electron.nix`). Add hand-written release notes at
`docs/releases/vX.Y.Z.md` (the Desktop workflow uses that file as the GitHub
release body and falls back to generated notes when it is missing) and run
`python3 scripts/sync-release-notes.py` to copy them into the web bundle's
Settings → About history; CI verifies the copy with
`python3 scripts/sync-release-notes.py --check`. Tag releases as `vX.Y.Z`; the
Desktop workflow builds the artifacts and publishes the GitHub release.
