#!/usr/bin/env python3
"""Fail when the release version drifts between manifests."""

from __future__ import annotations

import sys

from release_common import manifest_versions


def main() -> int:
    versions = manifest_versions()
    unique = sorted(set(versions.values()))
    width = max(len(name) for name in versions)
    for name, version in versions.items():
        print(f"{name:<{width}}  {version}")
    if len(unique) != 1:
        print(f"\nversion mismatch: {', '.join(unique)}", file=sys.stderr)
        return 1
    print(f"\nall manifests use {unique[0]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
