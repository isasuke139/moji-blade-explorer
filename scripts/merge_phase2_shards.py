#!/usr/bin/env python3
"""Merge Phase 2 shard outputs into a deduplicated gzipped JSONL file."""

from __future__ import annotations

import argparse
import gzip
import json
import sys
from pathlib import Path


def read_lines(path: Path):
    if path.suffix == ".gz":
        with gzip.open(path, "rt", encoding="utf-8") as f:
            yield from f
    else:
        with path.open("r", encoding="utf-8") as f:
            yield from f


def main() -> None:
    parser = argparse.ArgumentParser(description="Merge Phase 2 shard JSONL(.gz) files.")
    parser.add_argument("--shards-dir", required=True, help="Directory containing shard outputs")
    parser.add_argument("--out", default="data/phase2_sim_results.jsonl.gz", help="Merged output path (.jsonl.gz)")
    parser.add_argument("--min-valid", type=int, default=0, help="Minimum required valid records")
    args = parser.parse_args()

    shards_dir = Path(args.shards_dir)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    files = sorted(
        list(shards_dir.rglob("*.jsonl.gz")) + list(shards_dir.rglob("*.jsonl")),
        key=lambda p: str(p),
    )
    if not files:
        print(f"ERROR: No shard files found under {shards_dir}", file=sys.stderr)
        sys.exit(1)

    by_key: dict[tuple[str, str], dict] = {}
    raw_lines = 0

    for fp in files:
        for line in read_lines(fp):
            s = line.strip()
            if not s:
                continue
            raw_lines += 1
            rec = json.loads(s)
            ch = rec.get("char")
            ft = rec.get("font")
            if not ch or not ft:
                continue
            key = (ft, ch)
            prev = by_key.get(key)
            if prev is None:
                by_key[key] = rec
            else:
                # Prefer non-error records over error records; overwrite if new record is valid
                prev_err = bool(prev.get("error"))
                new_err = bool(rec.get("error"))
                if not new_err or prev_err:
                    by_key[key] = rec

    valid_count = sum(1 for r in by_key.values() if not r.get("error"))
    error_count = sum(1 for r in by_key.values() if r.get("error"))

    ordered_keys = sorted(by_key.keys(), key=lambda k: (k[0], ord(k[1][0])))
    if out_path.suffix == ".gz":
        with gzip.open(out_path, "wt", encoding="utf-8") as fout:
            for k in ordered_keys:
                fout.write(json.dumps(by_key[k], ensure_ascii=False, separators=(",", ":")) + "\n")
    else:
        with out_path.open("w", encoding="utf-8") as fout:
            for k in ordered_keys:
                fout.write(json.dumps(by_key[k], ensure_ascii=False, separators=(",", ":")) + "\n")

    print(
        f"[merge] files={len(files)} raw_lines={raw_lines:,} unique={len(by_key):,} "
        f"valid={valid_count:,} errors={error_count:,} -> {out_path} ({out_path.stat().st_size:,} B)"
    )

    if valid_count < args.min_valid:
        print(f"ERROR: valid={valid_count} < --min-valid={args.min_valid}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
