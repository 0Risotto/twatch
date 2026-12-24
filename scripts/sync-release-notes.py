#!/usr/bin/env python3
"""Copy canonical release notes into the web bundle source."""

from __future__ import annotations

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "docs" / "releases"
TARGET = ROOT / "web" / "src" / "content" / "releases"


def main() -> int:
    TARGET.mkdir(parents=True, exist_ok=True)
    sources = {path.name: path for path in SOURCE.glob("v*.md")}
    for stale in TARGET.glob("v*.md"):
        if stale.name not in sources:
            stale.unlink()
    for name, path in sorted(sources.items()):
        destination = TARGET / name
        if not destination.exists() or destination.read_bytes() != path.read_bytes():
            shutil.copyfile(path, destination)
    print(f"Synced {len(sources)} release notes to {TARGET.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
