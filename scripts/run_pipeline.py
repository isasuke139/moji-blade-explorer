#!/usr/bin/env python3
"""Pipeline orchestrator for Moji Blade v4.0.0 Phase 1, Phase 2, and Dataset Build."""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import json
import math
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any


FONTS = ("gothic", "mincho", "pop", "brush")

WIKI_STARS = [
    ("伎", "brush"), ("囈", "brush"), ("}", "mincho"), ("◯", "pop"),
    ("文", "gothic"), ("攩", "pop"), ("悠", "pop"), ("疇", "pop"),
    ("衜", "mincho"), ("鼛", "mincho"), ("蒻", "mincho"), ("卍", "gothic"),
    ("卍", "mincho"), ("剣", "gothic"), ("刃", "gothic"), ("★", "gothic"),
    ("※", "gothic"), ("米", "gothic"), ("■", "gothic"), ("●", "gothic"),
    ("一", "gothic"), ("十", "gothic"), ("口", "gothic"), ("回", "gothic"),
    ("鬱", "mincho"), ("龍", "brush"), ("伎", "mincho"), ("囈", "mincho"),
    ("衜", "gothic"), ("}", "gothic"),
]

CORE_HIRAGANA = list(
    "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん"
)
CORE_KATAKANA = list("アイウエオカキクケコサシスセソタチツテトノロン")
CORE_ALNUM = list("ABCEHIKMNOSTVWXZ01238")


def find_legacy_comp_dir() -> Path | None:
    drive_root = Path("/content/drive/MyDrive")
    if not drive_root.is_dir():
        return None
    for d in drive_root.iterdir():
        if d.name.startswith("02_") and d.is_dir():
            for sub in d.iterdir():
                if sub.name.startswith("解析") and sub.is_dir():
                    cand = sub / "moji_blade_comprehensive_analysis"
                    if cand.is_dir():
                        return cand
    return None


def find_legacy_csv_for_font(comp_dir: Path | None, font: str) -> str:
    if comp_dir is None:
        return ""
    for p in comp_dir.glob(f"*_{font}.csv"):
        if "回転異常集計" in unicodedata.normalize("NFC", p.name):
            return str(p)
    return ""


def get_font_count(scripts_dir: Path, engine_dir: str, font: str) -> int:
    res = subprocess.run(
        [
            "node",
            str(scripts_dir / "phase1_static_scan.mjs"),
            "--engine",
            engine_dir,
            "--font",
            font,
            "--list-count",
        ],
        text=True,
        capture_output=True,
        check=True,
    )
    return int(json.loads(res.stdout.strip())["count"])


def run_p1_chunk(task: dict[str, Any]) -> str:
    out_file = Path(task["out"])
    if task["resume"] and out_file.is_file() and out_file.stat().st_size > 0:
        return f"[skip] {out_file.name}"
    cmd = [
        "node",
        task["script"],
        "--engine",
        task["engine"],
        "--font",
        task["font"],
        "--start",
        str(task["start"]),
        "--limit",
        str(task["limit"]),
        "--out",
        str(out_file),
    ]
    if task["legacy_csv"]:
        cmd.extend(["--legacy-csv", task["legacy_csv"]])
    res = subprocess.run(cmd, text=True, capture_output=True, check=True)
    return res.stdout.strip()


def run_phase1(base: Path, engine_dir: str, resume: bool, workers: int, chunk_size: int) -> None:
    scripts_dir = base / "scripts"
    data_dir = base / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    chunk_dir = Path("/tmp/p1_chunks")
    chunk_dir.mkdir(parents=True, exist_ok=True)

    comp_dir = find_legacy_comp_dir()
    tasks: list[dict[str, Any]] = []

    for font in FONTS:
        total = get_font_count(scripts_dir, engine_dir, font)
        legacy_csv = find_legacy_csv_for_font(comp_dir, font)
        print(f"[phase1-plan] font={font}: {total} chars, legacy_csv={Path(legacy_csv).name if legacy_csv else 'none'}")
        for start in range(0, total, chunk_size):
            out = chunk_dir / f"p1_{font}_{start:05d}.jsonl"
            tasks.append(
                {
                    "script": str(scripts_dir / "phase1_static_scan.mjs"),
                    "engine": engine_dir,
                    "font": font,
                    "start": start,
                    "limit": chunk_size,
                    "out": str(out),
                    "legacy_csv": legacy_csv,
                    "resume": resume,
                }
            )

    t0 = time.monotonic()
    with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
        for msg in ex.map(run_p1_chunk, tasks):
            print(msg, flush=True)

    merged = data_dir / "phase1_all_glyphs.jsonl"
    tmp_merged = data_dir / ".phase1_all_glyphs.jsonl.tmp"
    total_lines = 0
    with tmp_merged.open("w", encoding="utf-8") as out_f:
        for t in tasks:
            p = Path(t["out"])
            if not p.is_file():
                continue
            with p.open("r", encoding="utf-8") as in_f:
                for line in in_f:
                    if line.strip():
                        out_f.write(line)
                        total_lines += 1
    tmp_merged.replace(merged)
    print(f"[phase1-done] merged {total_lines:,} lines -> {merged} ({time.monotonic()-t0:.1f}s)")


def load_p1_rows(p1_path: Path) -> list[dict[str, Any]]:
    rows = []
    with p1_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            if not obj.get("error"):
                rows.append(obj)
    return rows


def load_legacy_fly_away() -> list[tuple[str, str]]:
    comp_dir = find_legacy_comp_dir()
    out: list[tuple[str, str]] = []
    if comp_dir is None:
        return out
    for p in sorted(comp_dir.glob("*.csv")):
        if "回転異常集計" not in unicodedata.normalize("NFC", p.name):
            continue
        with p.open("r", encoding="utf-8-sig", errors="replace", newline="") as f:
            for row in csv.DictReader(f):
                lbl = (row.get("異常ラベル") or "").strip()
                if "FLY_AWAY" in lbl:
                    ch = unicodedata.normalize("NFC", row.get("文字") or "")
                    ft = (row.get("書体") or "").strip()
                    if ch and ft:
                        out.append((ch, ft))
    return out


def select_phase2_pool(
    p1_rows: list[dict[str, Any]],
    limit: int,
    extra_chars: list[str],
    run_all: bool,
) -> list[dict[str, str]]:
    by_key = {(r["char"], r["font"]): r for r in p1_rows}
    if run_all:
        return [{"char": r["char"], "font": r["font"]} for r in p1_rows]

    picked: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def add(ch: str, ft: str) -> None:
        ch_n = unicodedata.normalize("NFC", ch)
        if (ch_n, ft) in by_key and (ch_n, ft) not in seen:
            seen.add((ch_n, ft))
            picked.append((ch_n, ft))

    # 1. Extra user-specified chars across all 4 fonts
    for ch in extra_chars:
        for ft in FONTS:
            add(ch, ft)

    # 2. Wiki stars
    for ch, ft in WIKI_STARS:
        add(ch, ft)

    # 3. Bug glyphs: ALL NO_ROTATION, ALL legacy FLY_AWAY, ALL AXIS_LOCK
    for r in p1_rows:
        if r.get("bug_class_v4") == "NO_ROTATION":
            add(r["char"], r["font"])
    for ch, ft in load_legacy_fly_away():
        add(ch, ft)
    axis_locks = sorted(
        [r for r in p1_rows if r.get("bug_class_v4") == "AXIS_LOCK"],
        key=lambda r: r.get("inertia_ratio") or 0,
        reverse=True,
    )
    for r in axis_locks:
        add(r["char"], r["font"])

    # 4. Core hiragana, katakana, alphanumeric
    for ch in CORE_HIRAGANA:
        add(ch, "gothic")
    for ch in ["あ", "い", "う", "え", "お", "か", "き", "く", "の", "る", "し", "そ", "て", "ん"]:
        add(ch, "pop")
    for ch in CORE_KATAKANA:
        add(ch, "gothic")
    for ch in CORE_ALNUM:
        add(ch, "gothic")

    # 5. Top geometric discoveries from Phase 1 (normal glyphs)
    normals = [r for r in p1_rows if r.get("bug_class_v4") == "NORMAL"]
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("geom_absorb_strength_ccw") or 0, reverse=True)[:25]
    ]:
        add(ch, ft)
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("geom_absorb_strength_cw") or 0, reverse=True)[:25]
    ]:
        add(ch, ft)
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("concavity_ratio") or 0, reverse=True)[:15]
    ]:
        add(ch, ft)
    crit_cands = [r for r in normals if (r.get("crit_tip_count") or 0) >= 2]
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(crit_cands, key=lambda x: x.get("geom_crit_prob") or 0, reverse=True)[:20]
    ]:
        add(ch, ft)
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("mass") or 0, reverse=True)[:10]
    ]:
        add(ch, ft)
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("mass") or 999)[:10]
    ]:
        add(ch, ft)
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("solo_lifespan_theory_sec") or 0, reverse=True)[:10]
    ]:
        add(ch, ft)
    for ch, ft in [
        (r["char"], r["font"])
        for r in sorted(normals, key=lambda x: x.get("stat_balance") or 0, reverse=True)[:10]
    ]:
        add(ch, ft)

    if limit > 0:
        picked = picked[:limit]
    return [{"char": ch, "font": ft} for ch, ft in picked]


def run_p2_chunk(args_tuple: tuple[int, str, str, list[dict[str, str]]]) -> tuple[str, list[str]]:
    idx, script, engine_dir, tasks = args_tuple
    task_file = Path(f"/tmp/p2_tasks_{idx}.json")
    out_file = Path(f"/tmp/p2_out_{idx}.jsonl")
    task_file.write_text(json.dumps(tasks, ensure_ascii=False), encoding="utf-8")
    res = subprocess.run(
        [
            "node",
            script,
            "--engine",
            engine_dir,
            "--tasks",
            str(task_file),
            "--out",
            str(out_file),
            "--crit-char",
            "文",
            "--crit-font",
            "gothic",
        ],
        text=True,
        capture_output=True,
        check=True,
    )
    lines = [l for l in out_file.read_text(encoding="utf-8").splitlines() if l.strip()]
    return res.stdout.strip(), lines


def run_phase2(
    base: Path,
    engine_dir: str,
    resume: bool,
    workers: int,
    limit: int,
    extra_chars: list[str],
    run_all: bool,
) -> None:
    scripts_dir = base / "scripts"
    data_dir = base / "data"
    p1_path = data_dir / "phase1_all_glyphs.jsonl"
    p2_path = data_dir / "phase2_sim_results.jsonl"

    p1_rows = load_p1_rows(p1_path)
    pool = select_phase2_pool(p1_rows, limit=limit, extra_chars=extra_chars, run_all=run_all)

    done_keys: set[tuple[str, str]] = set()
    if resume and p2_path.is_file():
        with p2_path.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    if not obj.get("error"):
                        done_keys.add((obj["char"], obj["font"]))
                except json.JSONDecodeError:
                    continue

    todo = [t for t in pool if (t["char"], t["font"]) not in done_keys]
    print(f"[phase2-plan] pool={len(pool)} already_done={len(done_keys)} todo={len(todo)}")
    if not todo:
        return

    chunk_size = 15
    chunks = [
        (i, str(scripts_dir / "phase2_sim_benchmark.mjs"), engine_dir, todo[s : s + chunk_size])
        for i, s in enumerate(range(0, len(todo), chunk_size))
    ]

    t0 = time.monotonic()
    with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
        for log_line, lines in ex.map(run_p2_chunk, chunks):
            with p2_path.open("a", encoding="utf-8") as out_f:
                for l in lines:
                    out_f.write(l + "\n")
            print(log_line, flush=True)

    print(f"[phase2-done] appended {len(todo)} sims -> {p2_path} ({time.monotonic()-t0:.1f}s)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Moji Blade analysis pipeline.")
    parser.add_argument(
        "--base",
        default="/content/drive/MyDrive/98_AI_Workspace/20261209/moji_blade_explorer",
    )
    parser.add_argument("--engine", default="/content/moji_blade_v4")
    parser.add_argument("--phase1", action="store_true")
    parser.add_argument("--phase2", action="store_true")
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--phase1-chunk", type=int, default=2000)
    parser.add_argument("--phase2-limit", type=int, default=150)
    parser.add_argument("--all", dest="run_all", action="store_true")
    parser.add_argument("--extra-chars", default="")
    args = parser.parse_args()

    base = Path(args.base)
    extra = [c for c in args.extra_chars.replace(" ", "").replace(",", "") if c]

    if args.phase1:
        run_phase1(base, args.engine, args.resume, args.workers, args.phase1_chunk)
    if args.phase2:
        run_phase2(base, args.engine, args.resume, args.workers, args.phase2_limit, extra, args.run_all)
    if args.build:
        subprocess.run(
            [sys.executable, str(base / "scripts" / "build_dataset.py"), "--base", str(base)],
            check=True,
        )


if __name__ == "__main__":
    main()
