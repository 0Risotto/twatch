#!/usr/bin/env python3
"""Enforce twatch's Rust crate layering and adapter boundaries."""

from __future__ import annotations

import re
import sys
import tomllib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent

# L4 -> L3 -> L2 -> L1 are the only allowed workspace dependency directions.
ALLOWED_WORKSPACE_DEPS: dict[str, set[str]] = {
    "twatch-core": set(),
    "twatch-party": set(),
    "twatch-engine": {"twatch-core", "twatch-party"},
    "twatch-server": {"twatch-core", "twatch-party", "twatch-engine"},
    "twatchd": {"twatch-core", "twatch-party", "twatch-engine", "twatch-server"},
}

# Adapter crates must not leak into transport/domain crates. Dev-dependencies
# (e.g. axum for engine test fixtures) are intentionally excluded.
FORBIDDEN_DEPENDENCIES: dict[str, set[str]] = {
    "twatch-core": {
        "axum",
        "tower-http",
        "rust-embed",
        "reqwest",
        "librqbit",
        "rusqlite",
        "rquickjs",
        "tokio-tungstenite",
    },
    "twatch-party": {
        "axum",
        "tower-http",
        "rust-embed",
        "reqwest",
        "librqbit",
        "rusqlite",
        "rquickjs",
        "tokio-tungstenite",
    },
    "twatch-engine": {"axum", "tower-http", "rust-embed", "twatch-server"},
    "twatch-server": {"librqbit", "rusqlite", "reqwest", "rquickjs", "tokio-tungstenite"},
    "twatchd": {
        "axum",
        "librqbit",
        "reqwest",
        "rquickjs",
        "rusqlite",
        "tokio-tungstenite",
    },
}

SOURCE_RULES: dict[str, list[tuple[re.Pattern[str], str]]] = {
    "twatch-core": [
        (re.compile(r"\btwatch_(?:engine|server|d)\b"), "core must not import adapter/server crates"),
    ],
    "twatch-party": [
        (re.compile(r"\btwatch_(?:core|engine|server|d)\b"), "party must remain independent"),
    ],
    "twatch-engine": [
        (re.compile(r"\btwatch_server\b"), "engine must not import the HTTP server"),
        (re.compile(r"\baxum::"), "engine must not depend on axum"),
    ],
    "twatch-server": [
        (re.compile(r"\b(?:std|tokio)::process\b"), "server must not spawn processes"),
        (
            re.compile(r"\b(?:reqwest|rusqlite|rquickjs|tokio_tungstenite)::"),
            "server must use engine adapters instead of adapter crates",
        ),
    ],
    "twatchd": [
        (
            re.compile(r"\b(?:reqwest|librqbit|rusqlite|rquickjs|tokio_tungstenite)::"),
            "daemon must not use adapter crates directly",
        ),
    ],
}


def dependency_names(section: dict[str, Any]) -> set[str]:
    names: set[str] = set()
    for key, value in section.items():
        if isinstance(value, dict) and isinstance(value.get("package"), str):
            names.add(value["package"])
        else:
            names.add(key)
    return names


def cargo_manifest(package: str) -> dict[str, Any]:
    path = ROOT / "crates" / package / "Cargo.toml"
    if not path.is_file():
        raise SystemExit(f"missing manifest for workspace crate {package}: {path}")
    return tomllib.loads(path.read_text())


def check_manifests(crates: list[str]) -> list[str]:
    errors: list[str] = []
    known = set(ALLOWED_WORKSPACE_DEPS)
    for package in crates:
        if package not in known:
            errors.append(
                f"{package}: no layering rule in scripts/check-architecture.py; add one before landing a new crate"
            )
            continue
        manifest = cargo_manifest(package)
        dependencies = manifest.get("dependencies", {})
        if not isinstance(dependencies, dict):
            dependencies = {}
        names = dependency_names(dependencies)
        for dependency in sorted(names):
            if dependency in known and dependency not in ALLOWED_WORKSPACE_DEPS[package]:
                errors.append(
                    f"{package}: workspace dependency on {dependency} violates the layer direction"
                )
            if dependency in FORBIDDEN_DEPENDENCIES[package]:
                errors.append(f"{package}: forbidden dependency {dependency}")
    return errors


def check_sources(crates: list[str]) -> list[str]:
    errors: list[str] = []
    for package in crates:
        rules = SOURCE_RULES.get(package)
        if not rules:
            continue
        source_root = ROOT / "crates" / package / "src"
        if not source_root.is_dir():
            errors.append(f"{package}: missing src directory")
            continue
        for path in sorted(source_root.rglob("*.rs")):
            text = path.read_text()
            relative = path.relative_to(ROOT)
            for pattern, message in rules:
                match = pattern.search(text)
                if match:
                    errors.append(f"{relative}: {message} ({match.group(0)})")
    return errors


def main() -> int:
    workspace = tomllib.loads((ROOT / "Cargo.toml").read_text())["workspace"]
    crates = sorted(Path(member).name for member in workspace.get("members", []))
    errors = check_manifests(crates) + check_sources(crates)
    if errors:
        for error in errors:
            print(f"architecture error: {error}", file=sys.stderr)
        return 1
    print(f"Rust architecture boundaries ok ({len(crates)} workspace crates)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
