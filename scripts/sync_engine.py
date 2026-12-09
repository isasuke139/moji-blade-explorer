#!/usr/bin/env python3
"""Mirror official Moji Blade v4.0.0 JS, WASM, and font assets to /content/moji_blade_v4."""

from __future__ import annotations

import argparse
import os
import posixpath
import re
import urllib.request
import zipfile
from pathlib import Path

BASE_URL = "https://tsukuruum.pages.dev/games/moji-blade"
USER_AGENT = "curl/8.5.0"

SEED_FILES = [
    "physics.js",
    "glyph.js",
    "stats.js",
    "config.js",
    "fonts.js",
    "app-collision.js",
    "glyph-symmetry.js",
    "character-category.js",
    "match-glyph-restriction.js",
    "driver.js",
    "stages.js",
    "app-outside-floor.js",
    "fonts/mplus1-medium.ttf",
    "fonts/NotoSerifJP-Regular.ttf",
    "fonts/RoundedMplus1c-ExtraBold.ttf",
    "fonts/KouzanGyousho.ttf",
]

IMPORT_RE = re.compile(
    r"""(?:from\s+|import\s*\(?\s*|new\s+URL\s*\(\s*)['"](\.[^'"]+)['"]"""
)
WASM_RE = re.compile(r"""['"]([^'"]+\.wasm(?:\?[^'"]*)?)['"]""")
QUERY_IMPORT_RE = re.compile(r"""(['"]\.[^'"]+\.(?:m?js))\?[^'"]+(['"])""")


def find_backup_zip() -> Path | None:
    """Locate backup moji-blade-all-files.zip dynamically under Drive (NFD-safe)."""
    drive_root = Path("/content/drive/MyDrive")
    if not drive_root.is_dir():
        return None
    for entry in drive_root.iterdir():
        if entry.name.startswith("02_") and entry.is_dir():
            for p in entry.rglob("moji-blade-all-files.zip"):
                if p.is_file():
                    return p
    return None


def clean_rel_path(cur_dir: str, ref: str) -> str:
    """Resolve a relative import or asset reference and strip any ?query string."""
    ref_no_q = ref.split("?", 1)[0].split("#", 1)[0]
    joined = posixpath.normpath(posixpath.join(cur_dir, ref_no_q))
    return joined.lstrip("./")


def fetch_url_bytes(rel_path: str) -> bytes:
    """Fetch an asset from tsukuruum.pages.dev with curl UA."""
    url = f"{BASE_URL}/{rel_path}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read()


def sync_engine(out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "package.json").write_text('{"type": "module"}\n', encoding="utf-8")

    backup_zip = find_backup_zip()
    zip_handle = zipfile.ZipFile(backup_zip) if backup_zip else None

    queue: list[str] = list(SEED_FILES)
    visited: set[str] = set()
    fetched = 0
    fallback_used = 0
    failures: list[str] = []

    try:
        while queue:
            rel = clean_rel_path("", queue.pop(0))
            if not rel or rel.startswith("..") or rel in visited:
                continue
            visited.add(rel)

            dest = out_dir / rel
            dest.parent.mkdir(parents=True, exist_ok=True)

            data: bytes | None = None
            try:
                data = fetch_url_bytes(rel)
                fetched += 1
            except Exception as http_err:
                if zip_handle is not None:
                    zip_member = f"games/moji-blade/{rel}"
                    try:
                        data = zip_handle.read(zip_member)
                        fallback_used += 1
                        print(f"[zip-fallback] {rel} (HTTP err: {http_err})")
                    except KeyError:
                        failures.append(f"{rel}: HTTP={http_err}, not in ZIP")
                else:
                    failures.append(f"{rel}: HTTP={http_err}")

            if data is None:
                continue

            if rel.endswith(".js") or rel.endswith(".mjs"):
                text = data.decode("utf-8", errors="replace")
                cur_dir = posixpath.dirname(rel)
                for m in IMPORT_RE.findall(text):
                    dep = clean_rel_path(cur_dir, m)
                    if dep and not dep.endswith("/") and dep not in visited:
                        queue.append(dep)
                for w in WASM_RE.findall(text):
                    dep_w = clean_rel_path(cur_dir, w)
                    if dep_w and dep_w not in visited:
                        queue.append(dep_w)
                text = QUERY_IMPORT_RE.sub(r"\1\2", text)
                dest.write_text(text, encoding="utf-8")
            else:
                dest.write_bytes(data)
    finally:
        if zip_handle is not None:
            zip_handle.close()

    print(
        f"Engine mirror ready at {out_dir}: "
        f"fetched={fetched}, zip_fallback={fallback_used}, skipped/missing={len(failures)}"
    )
    if failures:
        for f in failures[:15]:
            print("  WARN:", f)


def main() -> None:
    parser = argparse.ArgumentParser(description="Sync Moji Blade v4.0.0 files locally.")
    parser.add_argument("--out", default="/content/moji_blade_v4", help="Destination directory")
    args = parser.parse_args()
    sync_engine(Path(args.out))


if __name__ == "__main__":
    main()
