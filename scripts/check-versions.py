#!/usr/bin/env python3
"""Fail when the release version drifts between manifests."""

from __future__ import annotations

import sys

from release_common import manifest_versions, msrv_versions


def main() -> int:
    versions = manifest_versions()
    unique = sorted(set(versions.values()))
    width = max(len(name) for name in versions)
    for name, version in versions.items():
        print(f"{name:<{width}}  {version}")
    if len(unique) != 1:
        print(f"\nversion mismatch: {', '.join(unique)}", file=sys.stderr)
        return 1

    msrvs = msrv_versions()
    unique_msrv = sorted(set(msrvs.values()))
    width = max(len(name) for name in msrvs)
    print()
    for name, version in msrvs.items():
        print(f"{name:<{width}}  msrv {version}")
    if len(unique_msrv) != 1:
        print(f"\nMSRV mismatch: {', '.join(unique_msrv)}", file=sys.stderr)
        return 1
    print(f"\nall manifests use {unique[0]} and MSRV {unique_msrv[0]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
