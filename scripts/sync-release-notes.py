#!/usr/bin/env python3
"""Copy canonical release notes into the web bundle source."""

from __future__ import annotations

import argparse
import shutil
import sys

from release_common import (
    NOTES_GLOB,
    RELEASES_DIR,
    ROOT,
    WEB_RELEASES_DIR,
    release_notes_error,
    release_notes_state,
)


def sync() -> int:
    WEB_RELEASES_DIR.mkdir(parents=True, exist_ok=True)
    sources = {path.name: path for path in RELEASES_DIR.glob(NOTES_GLOB)}
    for stale in WEB_RELEASES_DIR.glob(NOTES_GLOB):
        if stale.name not in sources:
            stale.unlink()
    for name, path in sorted(sources.items()):
        destination = WEB_RELEASES_DIR / name
        if not destination.exists() or destination.read_bytes() != path.read_bytes():
            shutil.copyfile(path, destination)
    print(
        f"Synced {len(sources)} release notes to {WEB_RELEASES_DIR.relative_to(ROOT)}"
    )
    return 0


def check() -> int:
    state = release_notes_state()
    if state["stale"] or state["missing"] or state["changed"]:
        print(f"\n{release_notes_error(state)}", file=sys.stderr)
        return 1
    print(f"{len(state['source'])} release notes are synced")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify release notes are synced without modifying files",
    )
    args = parser.parse_args()
    return check() if args.check else sync()


if __name__ == "__main__":
    raise SystemExit(main())
