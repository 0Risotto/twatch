"""Shared manifest and release-note helpers for release tooling."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
RELEASES_DIR = ROOT / "docs" / "releases"
WEB_RELEASES_DIR = ROOT / "web" / "src" / "content" / "releases"
NOTES_GLOB = "v*.md"

CARGO_VERSION_RE = re.compile(r'^version\s*=\s*"([^"]+)"', re.MULTILINE)
NIX_VERSION_RE = re.compile(r'^\s*version\s*=\s*"([^"]+)"', re.MULTILINE)
NIX_INHERIT_VERSION_RE = re.compile(r'\binherit\s*\([^)]*\)\s*version\b')


def cargo_version(path: Path) -> str:
    match = CARGO_VERSION_RE.search(path.read_text())
    if not match:
        raise SystemExit(f"no version in {path}")
    return match.group(1)


def json_version(path: Path) -> str:
    return json.loads(path.read_text())["version"]


def lockfile_version(path: Path) -> str:
    data = json.loads(path.read_text())
    version = data["version"]
    root_package = data.get("packages", {}).get("", {})
    if root_package.get("version", version) != version:
        raise SystemExit(f"lockfile root version mismatch in {path}")
    return version


def nix_version(path: Path) -> str:
    text = path.read_text()
    match = NIX_VERSION_RE.search(text)
    if match:
        return match.group(1)
    if NIX_INHERIT_VERSION_RE.search(text):
        shared = path.parent / "lib.nix"
        if shared.exists():
            return nix_version(shared)
    raise SystemExit(f"no version in {path}")


def manifest_versions() -> dict[str, str]:
    """Return the version declared by every release manifest, keyed by path."""
    versions = {
        str(path.relative_to(ROOT)): cargo_version(path)
        for path in sorted((ROOT / "crates").glob("*/Cargo.toml"))
    }
    versions["electron/package.json"] = json_version(ROOT / "electron" / "package.json")
    versions["web/package.json"] = json_version(ROOT / "web" / "package.json")
    versions["electron/package-lock.json"] = lockfile_version(
        ROOT / "electron" / "package-lock.json"
    )
    versions["web/package-lock.json"] = lockfile_version(ROOT / "web" / "package-lock.json")
    for name in ("electron", "package"):
        path = ROOT / "nix" / f"{name}.nix"
        versions[f"nix/{name}.nix"] = nix_version(path)
    return versions


def msrv_versions() -> dict[str, str]:
    """Return declared Rust MSRV strings across the workspace and clippy config."""
    versions: dict[str, str] = {}
    for path in sorted((ROOT / "crates").glob("*/Cargo.toml")):
        match = re.search(r'^rust-version\s*=\s*"([^"]+)"', path.read_text(), re.MULTILINE)
        if not match:
            raise SystemExit(f"no rust-version in {path}")
        versions[str(path.relative_to(ROOT))] = match.group(1)
    clippy = ROOT / "clippy.toml"
    match = re.search(r'^msrv\s*=\s*"([^"]+)"', clippy.read_text(), re.MULTILINE)
    if not match:
        raise SystemExit(f"no msrv in {clippy}")
    versions["clippy.toml"] = match.group(1)
    return versions


def release_notes_state() -> dict[str, Any]:
    """Compare canonical release notes with the web bundle copies."""
    source = {path.name: path for path in sorted(RELEASES_DIR.glob(NOTES_GLOB))}
    web = {path.name: path for path in sorted(WEB_RELEASES_DIR.glob(NOTES_GLOB))}
    stale = sorted(set(web) - set(source))
    missing = sorted(set(source) - set(web))
    changed = sorted(
        name
        for name in set(source) & set(web)
        if source[name].read_bytes() != web[name].read_bytes()
    )
    return {
        "source": source,
        "web": web,
        "stale": stale,
        "missing": missing,
        "changed": changed,
    }


def release_notes_details(state: dict[str, Any]) -> list[str]:
    details = []
    if state["stale"]:
        details.append(f"stale web notes: {', '.join(state['stale'])}")
    if state["missing"]:
        details.append(f"missing web notes: {', '.join(state['missing'])}")
    if state["changed"]:
        details.append(f"different web notes: {', '.join(state['changed'])}")
    return details


def release_notes_error(state: dict[str, Any]) -> str:
    return (
        "release notes out of sync; run scripts/sync-release-notes.py ("
        + "; ".join(release_notes_details(state))
        + ")"
    )
