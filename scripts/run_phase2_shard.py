#!/usr/bin/env python3
"""Run one shard of Phase 2 Rapier3D dynamic simulations across multiple worker processes."""

from __future__ import annotations

import argparse
import gzip
import json
import subprocess
import sys
import time
from pathlib import Path


def open_text_read(path: Path):
    if path.suffix == ".gz":
        return gzip.open(path, "rt", encoding="utf-8")
    return path.open("r", encoding="utf-8")


def open_text_write(path: Path):
    if path.suffix == ".gz":
        return gzip.open(path, "wt", encoding="utf-8")
    return path.open("w", encoding="utf-8")


def load_tasks(p1_path: Path) -> list[dict]:
    items: list[dict] = []
    with open_text_read(p1_path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            if row.get("error"):
                continue
            ch = row.get("char")
            ft = row.get("font")
            if not ch or not ft:
                continue
            items.append({
                "char": ch,
                "font": ft,
                "parts_count": int(row.get("parts_count") or 0),
            })
    items.sort(key=lambda r: (-r["parts_count"], r["font"], ord(r["char"][0])))
    return items


def main() -> None:
    parser = argparse.ArgumentParser(description="Execute one Phase 2 simulation shard.")
    parser.add_argument("--p1", required=True, help="Path to phase1_all_glyphs.jsonl(.gz)")
    parser.add_argument("--engine", default="/tmp/moji_blade_v4", help="Local Moji Blade v4 engine directory")
    parser.add_argument("--shard", type=int, required=True, help="0-based shard index")
    parser.add_argument("--num-shards", type=int, default=20, help="Total number of shards")
    parser.add_argument("--workers", type=int, default=4, help="Parallel Node workers per shard")
    parser.add_argument("--out", required=True, help="Merged shard output path (.jsonl or .jsonl.gz)")
    parser.add_argument("--limit-per-worker", type=int, default=0, help="Optional cap per worker for smoke testing")
    args = parser.parse_args()

    if args.shard < 0 or args.shard >= args.num_shards:
        raise ValueError(f"--shard {args.shard} out of range [0, {args.num_shards})")

    t0 = time.monotonic()
    p1_path = Path(args.p1)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    bench_js = Path(__file__).resolve().parent / "phase2_sim_benchmark.mjs"
    if not bench_js.is_file():
        raise FileNotFoundError(f"Missing benchmark script: {bench_js}")

    all_items = load_tasks(p1_path)
    total_slots = args.num_shards * args.workers
    print(f"[shard {args.shard}/{args.num_shards}] Loaded {len(all_items):,} glyphs; workers={args.workers}; slots={total_slots}")

    procs: list[tuple[int, subprocess.Popen, Path, Path]] = []
    for w in range(args.workers):
        slot = args.shard * args.workers + w
        worker_items = [
            {"char": item["char"], "font": item["font"]}
            for idx, item in enumerate(all_items)
            if idx % total_slots == slot
        ]
        if args.limit_per_worker > 0:
            worker_items = worker_items[: args.limit_per_worker]

        tasks_file = Path(f"/tmp/p2_tasks_s{args.shard}_w{w}.json")
        worker_out = Path(f"/tmp/p2_out_s{args.shard}_w{w}.jsonl")
        tasks_file.write_text(json.dumps(worker_items, ensure_ascii=False), encoding="utf-8")

        cmd = [
            "node",
            str(bench_js),
            "--engine",
            args.engine,
            "--tasks",
            str(tasks_file),
            "--out",
            str(worker_out),
            "--label",
            f"s{args.shard}w{w}",
        ]
        print(f"  spawning s{args.shard}w{w}: {len(worker_items)} tasks -> {worker_out}")
        proc = subprocess.Popen(cmd)
        procs.append((w, proc, tasks_file, worker_out))

    failed: list[tuple[int, int]] = []
    for w, proc, _, _ in procs:
        rc = proc.wait()
        if rc != 0:
            failed.append((w, rc))

    if failed:
        print(f"ERROR: shard {args.shard} worker failures: {failed}", file=sys.stderr)
        sys.exit(1)

    ok_count = 0
    err_count = 0
    with open_text_write(out_path) as fout:
        for _, _, _, worker_out in procs:
            if not worker_out.is_file():
                continue
            with worker_out.open("r", encoding="utf-8") as fin:
                for line in fin:
                    s = line.strip()
                    if not s:
                        continue
                    rec = json.loads(s)
                    if rec.get("error"):
                        err_count += 1
                    else:
                        ok_count += 1
                    fout.write(s + "\n")

    for _, _, tasks_file, worker_out in procs:
        tasks_file.unlink(missing_ok=True)
        worker_out.unlink(missing_ok=True)

    elapsed = time.monotonic() - t0
    print(f"[shard {args.shard}] Done in {elapsed:.1f}s -> {out_path} ({out_path.stat().st_size:,} B): ok={ok_count}, errors={err_count}")

    max_err = max(5, int(0.02 * (ok_count + err_count)))
    if ok_count == 0 or err_count > max_err:
        print(f"ERROR: shard {args.shard} failed quality gate (ok={ok_count}, errors={err_count}, max_err={max_err})", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
