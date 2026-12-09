#!/usr/bin/env python3
"""Merge Phase 1 static scan, Phase 2 dynamic simulations, and legacy Drive bug CSVs
into master CSVs and compact GitHub Pages JSON datasets.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import json
import math
import unicodedata
from pathlib import Path
from typing import Any

SIM_BUCKETS = 8
TOP_SCALE = 1.24
CONFIG_DRAG_TORQUE = 0.09 * (TOP_SCALE ** 5)
CONFIG_AIR_DRAG = 0.0004
CONFIG_SIM_RATE = 2.1
CONFIG_STOP_RATE = math.pi
CONFIG_STOP_DURATION = 0.2


WIKI_WATCHLIST = {
    "伎", "囈", "}", "◯", "文", "攩", "悠", "疇", "衜", "鼛", "蒻",
    "卍", "剣", "刃", "★", "☆", "※", "米", "の", "う", "る", "鬱", "龍",
}

FONT_LABELS = {
    "gothic": "ゴシック",
    "mincho": "明朝体",
    "pop": "POP",
    "brush": "行書体",
}

CAT_LABELS = {
    "hiragana": "ひらがな",
    "katakana": "カタカナ",
    "kanji": "漢字",
    "alphanumeric": "英数字",
    "symbol": "記号",
    "emoji": "絵文字",
    "other": "その他",
}

TAG_DEFS: list[tuple[str, str]] = [
    ("実戦シミュ済み", "Phase 2 Rapier3D実戦シミュレーション計測済み"),
    ("Wiki注目文字", "Wiki・過去検証で言及された主要注目文字"),
    ("正常", "v4.0.0上でテンソル特異点・自壊・ぶっ飛び異常なし"),
    ("バグ文字", "テンソル特異点・自壊・初動ぶっ飛びのいずれかを検出"),
    ("バグ:傾かない要塞", "慣性モーメント発散により外力でほぼ傾かない (AXIS_LOCK)"),
    ("バグ:初動自壊", "主慣性ゼロ等により回転不能・開始直後に停止/転倒 (NO_ROTATION)"),
    ("バグ:初動ぶっ飛び", "単体起動時に場外・高跳ね飛びが発生 (FLY_AWAY)"),
    ("大跳躍(バウンド)", "単体起動時に高さ1.5m超まで跳ね上がる（場外には出ず着地）"),
    ("旧版バグ履歴", "過去データ(v3以前)の異常集計・バグ一覧に記録あり"),
    ("ランク戦禁止", "フリーマッチ・ランクマッチ使用制限文字（例: 疇）"),
    ("吸収系", "衝突時に自身の回転速度(スピン)が純増する挙動を確認"),
    ("順回転吸収", "同方向回転(相手+1)の衝突で回転吸収を確認"),
    ("逆回転吸収", "逆方向回転(相手-1)の衝突で回転吸収を確認"),
    ("常時吸収(低火力OK)", "相手攻撃力25%の弱ショットから回転吸収が発動"),
    ("高火力限定吸収(カウンター)", "相手攻撃力75%〜100%の高火力時のみ回転吸収が発動"),
    ("対クリティカル吸収", "相手からクリティカルヒットを受けた交換で回転純増を確認"),
    ("幾何吸収候補", "360°幾何エンベロープ解析で吸収レバーアーム効率 >= 0.55"),
    ("クリティカル特化", "実測クリティカル率 >= 30%（未計測は幾何クリ率 >= 45%かつ先端 >= 3）"),
    ("クリティカル不可", "戦闘用クリティカル先端数が0 (criticalTipPoints = 0)"),
    ("鋭利先端", "先端角度が鋭くシャープネス補正 >= 0.50"),
    ("超長寿命", "ぶつからない時の寿命 >= 30秒（または60秒時間切れ）"),
    ("短命・即転倒", "ぶつからない時の寿命 <= 5秒（単体でも転倒・場外リスク）"),
    ("高安定(丸系)", "公式バランス値 >= 0.75"),
    ("線対称", "形状の線対称判定が真 (glyphSymmetry.line)"),
    ("点対称", "形状の点対称判定が真 (glyphSymmetry.point)"),
    ("超重量", "剛体総質量 >= 2.6"),
    ("重量", "剛体総質量 >= 2.0"),
    ("軽量", "剛体総質量 <= 1.25"),
    ("超軽量", "剛体総質量 <= 1.0"),
    ("超高スピード", "公式スピード値 >= 0.85"),
    ("高パワー", "公式パワー値 >= 0.65"),
    ("穴あり(リング系)", "閉じた穴 (holes >= 1) を持つ輪郭"),
    ("分離パーツ", "複数の独立図形コンポーネント (components >= 2)"),
    ("多パーツ複雑", "凸分解パーツ数 >= 50（簡易高速衝突コライダ適用対象）"),
]


def find_legacy_analysis_dir() -> Path | None:
    """Locate 02_文字ブレード/解析・検証結果 dynamically (NFD-safe)."""
    drive_root = Path("/content/drive/MyDrive")
    if not drive_root.is_dir():
        return None
    for d in drive_root.iterdir():
        if d.name.startswith("02_") and d.is_dir():
            for sub in d.iterdir():
                if sub.name.startswith("解析") and sub.is_dir():
                    return sub
    return None


def load_legacy_anomalies(analysis_dir: Path | None) -> dict[str, dict[str, str]]:
    """Load legacy anomaly flags from comprehensive_analysis & tensor_results."""
    legacy: dict[str, dict[str, str]] = {}
    if analysis_dir is None:
        return legacy

    comp_dir = analysis_dir / "moji_blade_comprehensive_analysis"
    if comp_dir.is_dir():
        for csv_path in sorted(comp_dir.glob("*.csv")):
            if "回転異常集計" not in unicodedata.normalize("NFC", csv_path.name):
                continue
            with csv_path.open("r", encoding="utf-8-sig", errors="replace", newline="") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    ch = (row.get("文字") or "").normalize("NFC") if hasattr("", "normalize") else unicodedata.normalize("NFC", row.get("文字") or "")
                    ft = (row.get("書体") or "").strip()
                    lbl = (row.get("異常ラベル") or "").strip()
                    if not ch or not ft:
                        continue
                    if lbl and lbl not in ("NORMAL", "INCONCLUSIVE"):
                        key = f"{ch}|{ft}"
                        legacy[key] = {
                            "legacy_label": lbl,
                            "legacy_reason": (row.get("判定理由") or "").strip(),
                        }

    tensor_csv = None
    tr_dir = analysis_dir / "moji_blade_tensor_results"
    if tr_dir.is_dir():
        for p in tr_dir.glob("*.csv"):
            if "バグ文字一覧" in unicodedata.normalize("NFC", p.name):
                tensor_csv = p
                break
    if tensor_csv is not None:
        with tensor_csv.open("r", encoding="utf-8-sig", errors="replace", newline="") as f:
            reader = csv.DictReader(f)
            for row in reader:
                ch = unicodedata.normalize("NFC", row.get("char") or "")
                ft = (row.get("font") or "").strip()
                st = (row.get("status") or "").strip()
                if not ch or not ft:
                    continue
                key = f"{ch}|{ft}"
                entry = legacy.setdefault(key, {"legacy_label": "", "legacy_reason": ""})
                entry["legacy_tensor_status"] = st
                if not entry["legacy_label"]:
                    entry["legacy_label"] = st

    return legacy


def resolve_jsonl(data_dir: Path, stem: str) -> Path:
    """Choose .jsonl.gz vs .jsonl (whichever exists, preferring newer mtime if both)."""
    gz = data_dir / f"{stem}.jsonl.gz"
    raw = data_dir / f"{stem}.jsonl"
    if gz.is_file() and raw.is_file():
        return gz if gz.stat().st_mtime >= raw.stat().st_mtime else raw
    if gz.is_file():
        return gz
    return raw


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if not path.is_file():
        return rows
    opener = (
        gzip.open(path, "rt", encoding="utf-8")
        if path.suffix == ".gz"
        else path.open("r", encoding="utf-8")
    )
    with opener as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return rows


def load_or_snapshot_legacy(data_dir: Path) -> dict[str, dict[str, str]]:
    """Load legacy Drive anomalies if mounted and snapshot to data/legacy_anomalies.json."""
    snapshot = data_dir / "legacy_anomalies.json"
    analysis_dir = find_legacy_analysis_dir()
    if analysis_dir is not None:
        legacy = load_legacy_anomalies(analysis_dir)
        snapshot.write_text(
            json.dumps(legacy, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
            encoding="utf-8",
        )
        return legacy
    if snapshot.is_file():
        return json.loads(snapshot.read_text(encoding="utf-8"))
    return {}


def compute_solo_theory(axial: float | None, launch_omega: float | None) -> float:
    if (
        axial is not None
        and launch_omega is not None
        and math.isfinite(axial)
        and math.isfinite(launch_omega)
        and axial > 0
        and launch_omega > CONFIG_STOP_RATE
    ):
        val = (axial / (CONFIG_AIR_DRAG * CONFIG_SIM_RATE)) * math.log(
            (CONFIG_DRAG_TORQUE + CONFIG_AIR_DRAG * launch_omega)
            / (CONFIG_DRAG_TORQUE + CONFIG_AIR_DRAG * CONFIG_STOP_RATE)
        ) + CONFIG_STOP_DURATION
        return round(val, 4)
    return 1.2


def compact_cond(cobj: dict[str, Any]) -> list[Any]:
    return [
        cobj.get("mean_delta_spin"),
        cobj.get("max_delta_spin"),
        cobj.get("absorb_prob"),
        cobj.get("peak_spin_ratio"),
        cobj.get("min_opp_power_to_absorb"),
        cobj.get("mean_delta_on_crit_taken"),
        cobj.get("absorb_prob_on_crit_taken"),
        cobj.get("crit_dealt_count", 0),
        cobj.get("crit_taken_count", 0),
        cobj.get("exchanges_count", 0),
        cobj.get("tier_mean_delta", []),
        cobj.get("tier_absorb_prob", []),
    ]


def safe_float(val: Any, default: float | None = None) -> float | None:
    if val is None or val == "":
        return default
    try:
        v = float(val)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def build_tags(rec: dict[str, Any], sim: dict[str, Any] | None, legacy_info: dict[str, str] | None) -> list[str]:
    tags: list[str] = []
    if sim is not None:
        tags.append("実戦シミュ済み")
    if rec["char"] in WIKI_WATCHLIST:
        tags.append("Wiki注目文字")

    bug = rec["bug_status"]
    if bug == "NORMAL":
        tags.append("正常")
    else:
        tags.append("バグ文字")
        if bug == "AXIS_LOCK":
            tags.append("バグ:傾かない要塞")
        elif bug == "NO_ROTATION":
            tags.append("バグ:初動自壊")
        elif bug == "FLY_AWAY":
            tags.append("バグ:初動ぶっ飛び")

    if sim is not None and (sim.get("solo_max_y") or 0) > 1.5 and bug == "NORMAL":
        tags.append("大跳躍(バウンド)")

    if legacy_info:
        tags.append("旧版バグ履歴")
    if rec.get("restricted"):
        tags.append("ランク戦禁止")

    if sim is not None:
        mx = sim.get("matrix", {})
        s_nc = mx.get("same_nocrit", {})
        s_c = mx.get("same_crit", {})
        r_nc = mx.get("rev_nocrit", {})
        r_c = mx.get("rev_crit", {})

        same_abs = max(s_nc.get("mean_delta_spin") or 0, s_c.get("mean_delta_spin") or 0) > 0.15 or max(
            s_nc.get("absorb_prob") or 0, s_c.get("absorb_prob") or 0
        ) >= 0.15
        rev_abs = max(r_nc.get("mean_delta_spin") or 0, r_c.get("mean_delta_spin") or 0) > 0.15 or max(
            r_nc.get("absorb_prob") or 0, r_c.get("absorb_prob") or 0
        ) >= 0.15

        if same_abs or rev_abs or (sim.get("absorb_best_mean_delta") or 0) > 0.15:
            tags.append("吸収系")
        if same_abs:
            tags.append("順回転吸収")
        if rev_abs:
            tags.append("逆回転吸収")

        min_p = sim.get("absorb_min_opp_power_any")
        if min_p is not None and min_p <= 0.25 and "吸収系" in tags:
            tags.append("常時吸収(低火力OK)")
        elif min_p is not None and min_p >= 0.75 and "吸収系" in tags:
            tags.append("高火力限定吸収(カウンター)")

        crit_taken_abs = (
            (s_c.get("mean_delta_on_crit_taken") or -999) > 0.15
            or (r_c.get("mean_delta_on_crit_taken") or -999) > 0.15
        )
        if crit_taken_abs:
            tags.append("対クリティカル吸収")

    if rec["geom_absorb_best"] >= 0.55:
        tags.append("幾何吸収候補")

    crit_eff = rec["crit_effective"]
    if sim is not None:
        if (sim.get("crit_rate_measured") or 0) >= 0.30:
            tags.append("クリティカル特化")
    elif rec["geom_crit_prob"] >= 0.45 and rec["crit_tip_count"] >= 3:
        tags.append("クリティカル特化")

    if rec["crit_tip_count"] == 0:
        tags.append("クリティカル不可")
    if rec["max_tip_sharpness"] >= 0.50:
        tags.append("鋭利先端")

    life = rec["lifespan_effective"]
    if life >= 30.0 or (sim and sim.get("solo_end_reason") == "時間切れ"):
        tags.append("超長寿命")
    elif life <= 5.0 or (sim and sim.get("solo_end_reason") in ("転倒", "場外")):
        tags.append("短命・即転倒")

    if rec["stat_balance"] >= 0.75:
        tags.append("高安定(丸系)")
    if rec["sym_line"]:
        tags.append("線対称")
    if rec["sym_point"]:
        tags.append("点対称")

    mass = rec["mass"]
    if mass >= 2.6:
        tags.append("超重量")
    if mass >= 2.0:
        tags.append("重量")
    if mass <= 1.25:
        tags.append("軽量")
    if mass <= 1.0:
        tags.append("超軽量")

    if rec["stat_speed"] >= 0.85:
        tags.append("超高スピード")
    if rec["stat_power"] >= 0.65:
        tags.append("高パワー")
    if rec["holes_count"] >= 1:
        tags.append("穴あり(リング系)")
    if rec["components_count"] >= 2:
        tags.append("分離パーツ")
    if rec["parts_count"] >= 50:
        tags.append("多パーツ複雑")

    return tags


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Moji Blade master CSVs and GitHub Pages JSONs.")
    parser.add_argument(
        "--base",
        default="/content/drive/MyDrive/98_AI_Workspace/20261209/moji_blade_explorer",
        help="Explorer root directory",
    )
    args = parser.parse_args()

    base = Path(args.base)
    data_dir = base / "data"
    docs_data_dir = base / "docs" / "data"
    docs_data_dir.mkdir(parents=True, exist_ok=True)
    sim_shards_dir = docs_data_dir / "sim_details"
    sim_shards_dir.mkdir(parents=True, exist_ok=True)
    (docs_data_dir / "sim_details.json").unlink(missing_ok=True)

    p1_path = resolve_jsonl(data_dir, "phase1_all_glyphs")
    p2_path = resolve_jsonl(data_dir, "phase2_sim_results")
    p1_raw = read_jsonl(p1_path)
    p2_raw = read_jsonl(p2_path)
    legacy_map = load_or_snapshot_legacy(data_dir)

    p1_by_key: dict[str, dict[str, Any]] = {}
    for row in p1_raw:
        if row.get("error"):
            continue
        key = f"{row['char']}|{row['font']}"
        p1_by_key[key] = row

    p2_by_key: dict[str, dict[str, Any]] = {}
    for row in p2_raw:
        if row.get("error"):
            continue
        key = f"{row['char']}|{row['font']}"
        p2_by_key[key] = row

    print(
        f"Loaded Phase1={len(p1_by_key):,} ({p1_path.name}), "
        f"Phase2={len(p2_by_key):,} ({p2_path.name}), "
        f"LegacyAnomalies={len(legacy_map):,}"
    )

    tag_index = {name: i for i, (name, _) in enumerate(TAG_DEFS)}
    tag_counts = {name: 0 for name, _ in TAG_DEFS}

    cond_keys = ["same_nocrit", "same_crit", "rev_nocrit", "rev_crit"]
    master_records: list[dict[str, Any]] = []
    sim_matrices: dict[str, dict[str, Any]] = {}
    sim_shards: dict[str, list[dict[str, Any]]] = {
        f: [{} for _ in range(SIM_BUCKETS)] for f in FONT_LABELS
    }
    geom_by_font: dict[str, dict[str, Any]] = {f: {} for f in FONT_LABELS}
    sim_count = 0

    for key, r1 in sorted(p1_by_key.items(), key=lambda kv: (kv[1]["font"], ord(kv[1]["char"][0]))):
        sim = p2_by_key.get(key)
        leg = legacy_map.get(key)

        has_live_v4 = sim is not None and sim.get("v4_bug_class") is not None
        bug_v4 = sim["v4_bug_class"] if has_live_v4 else r1.get("bug_class_v4", "NORMAL")
        bug_status = bug_v4

        inertia_ratio = (
            safe_float(sim.get("v4_inertia_ratio"), safe_float(r1.get("inertia_ratio"), 1.0) or 1.0)
            if has_live_v4
            else (safe_float(r1.get("inertia_ratio"), 1.0) or 1.0)
        ) or 1.0

        axial_inertia = (
            safe_float(sim.get("v4_axial_inertia"))
            if (sim and sim.get("v4_axial_inertia") is not None)
            else (safe_float(r1.get("axial_inertia"), 0.0) or 0.0)
        )
        launch_speed = (
            safe_float(sim.get("v4_launch_speed"), safe_float(r1.get("launch_speed"), 0.0))
            if has_live_v4
            else safe_float(r1.get("launch_speed"), 0.0)
        ) or 0.0
        launch_omega = (
            safe_float(sim.get("v4_launch_omega"), safe_float(r1.get("launch_omega"), 0.0))
            if has_live_v4
            else safe_float(r1.get("launch_omega"), 0.0)
        ) or 0.0

        solo_sec = safe_float(sim.get("solo_lifespan_sec")) if sim else None
        solo_reason = sim.get("solo_end_reason") if sim else None
        solo_max_y = safe_float(sim.get("solo_max_y")) if sim else None
        solo_max_vy = safe_float(sim.get("solo_max_vy")) if sim else None
        solo_max_tilt = safe_float(sim.get("solo_max_tilt_deg")) if sim else None

        if sim is not None:
            if solo_reason == "場外" or (solo_max_y or 0) > 2.2:
                bug_status = "FLY_AWAY"
            elif bug_v4 == "NO_ROTATION" or (
                solo_sec is not None and solo_sec <= 1.25 and solo_reason in ("回転停止", "転倒") and bug_v4 != "AXIS_LOCK"
            ):
                bug_status = "NO_ROTATION"
        elif leg and "FLY_AWAY" in (leg.get("legacy_label") or "") and bug_status == "NORMAL":
            bug_status = "FLY_AWAY"

        if bug_status == "NORMAL":
            bug_severity = 0.0
        elif bug_status == "NO_ROTATION":
            bug_severity = 100.0
        elif bug_status == "FLY_AWAY":
            bug_severity = 50.0
        else:
            bug_severity = round(math.log10(max(inertia_ratio, 10.0)), 3)

        theory_sec = (
            compute_solo_theory(axial_inertia, launch_omega)
            if has_live_v4
            else (safe_float(r1.get("solo_lifespan_theory_sec"), 0.0) or 0.0)
        )
        lifespan_eff = solo_sec if solo_sec is not None else theory_sec

        geom_ccw = safe_float(r1.get("geom_absorb_strength_ccw"), 0.0) or 0.0
        geom_cw = safe_float(r1.get("geom_absorb_strength_cw"), 0.0) or 0.0
        geom_abs_best = round(max(geom_ccw, geom_cw), 5)
        geom_crit = safe_float(r1.get("geom_crit_prob"), 0.0) or 0.0

        absorb_best_meas = safe_float(sim.get("absorb_best_mean_delta")) if sim else None
        absorb_min_pow = safe_float(sim.get("absorb_min_opp_power_any")) if sim else None
        crit_meas = safe_float(sim.get("crit_rate_measured")) if sim else None
        crit_same = safe_float(sim.get("crit_rate_same")) if sim else None
        crit_rev = safe_float(sim.get("crit_rate_rev")) if sim else None

        mx = sim.get("matrix", {}) if sim else {}
        s_nc = mx.get("same_nocrit", {})
        s_c = mx.get("same_crit", {})
        r_nc = mx.get("rev_nocrit", {})
        r_c = mx.get("rev_crit", {})

        max_deltas = [safe_float(c.get("max_delta_spin")) for c in (s_nc, s_c, r_nc, r_c)]
        valid_max_deltas = [v for v in max_deltas if v is not None]
        absorb_best_max_delta = round(max(valid_max_deltas), 4) if (sim and valid_max_deltas) else None

        probs = [safe_float(c.get("absorb_prob")) for c in (s_nc, s_c, r_nc, r_c)]
        valid_probs = [v for v in probs if v is not None]
        absorb_best_prob = round(max(valid_probs), 4) if (sim and valid_probs) else None

        crit_deltas = [safe_float(c.get("mean_delta_on_crit_taken")) for c in (s_c, r_c)]
        valid_crit_deltas = [v for v in crit_deltas if v is not None]
        absorb_on_crit_best = round(max(valid_crit_deltas), 4) if (sim and valid_crit_deltas) else None

        rec = {
            "key": key,
            "char": r1["char"],
            "font": r1["font"],
            "unicode": r1["unicode"],
            "category": r1["category"],
            "restricted": bool(r1.get("restricted")),
            "simulated": sim is not None,
            "mass": safe_float(sim.get("v4_mass")) if (sim and sim.get("v4_mass") is not None) else (safe_float(r1.get("mass"), 0.0) or 0.0),
            "area": safe_float(r1.get("area"), 0.0) or 0.0,
            "radius": safe_float(r1.get("radius"), 0.0) or 0.0,
            "axial_inertia": axial_inertia if axial_inertia is not None else 0.0,
            "inertia_ratio": inertia_ratio,
            "launch_speed": launch_speed,
            "launch_omega": launch_omega,
            "stat_speed": safe_float(r1.get("stat_speed"), 0.0) or 0.0,
            "stat_power": safe_float(r1.get("stat_power"), 0.0) or 0.0,
            "stat_balance": safe_float(r1.get("stat_balance"), 0.0) or 0.0,
            "solo_lifespan_theory_sec": theory_sec,
            "solo_lifespan_sec": solo_sec,
            "solo_end_reason": solo_reason or "",
            "lifespan_effective": round(lifespan_eff, 4),
            "bug_status": bug_status,
            "bug_severity": bug_severity,
            "legacy_bug_label": leg.get("legacy_label", "") if leg else "",
            "geom_absorb_strength_ccw": geom_ccw,
            "geom_absorb_strength_cw": geom_cw,
            "geom_absorb_best": geom_abs_best,
            "geom_absorb_prob_ccw": safe_float(r1.get("geom_absorb_prob_ccw"), 0.0) or 0.0,
            "geom_absorb_prob_cw": safe_float(r1.get("geom_absorb_prob_cw"), 0.0) or 0.0,
            "geom_chirality": safe_float(r1.get("geom_chirality"), 0.0) or 0.0,
            "geom_crit_prob": geom_crit,
            "crit_tip_count": int(r1.get("crit_tip_count") or 0),
            "raw_tip_count": int(r1.get("raw_tip_count") or 0),
            "max_tip_sharpness": safe_float(r1.get("max_tip_sharpness"), 0.0) or 0.0,
            "concavity_ratio": safe_float(r1.get("concavity_ratio"), 0.0) or 0.0,
            "sym_line": bool(r1.get("sym_line")),
            "sym_point": bool(r1.get("sym_point")),
            "parts_count": int(sim.get("v4_parts_count")) if (sim and sim.get("v4_parts_count") is not None) else int(r1.get("parts_count") or 0),
            "components_count": int(r1.get("components_count") or 0),
            "holes_count": int(r1.get("holes_count") or 0),
            "absorb_best_measured": absorb_best_meas,
            "absorb_best_max_delta": absorb_best_max_delta,
            "absorb_best_prob": absorb_best_prob,
            "absorb_on_crit_best": absorb_on_crit_best,
            "absorb_same_nocrit": safe_float(s_nc.get("mean_delta_spin")) if sim else None,
            "absorb_same_crit": safe_float(s_c.get("mean_delta_spin")) if sim else None,
            "absorb_rev_nocrit": safe_float(r_nc.get("mean_delta_spin")) if sim else None,
            "absorb_rev_crit": safe_float(r_c.get("mean_delta_spin")) if sim else None,
            "absorb_min_opp_power": absorb_min_pow,
            "crit_rate_measured": crit_meas,
            "crit_rate_same": crit_same,
            "crit_rate_rev": crit_rev,
            "crit_effective": crit_meas if crit_meas is not None else geom_crit,
        }

        tags = build_tags(rec, sim, leg)
        rec["tags"] = tags
        rec["tag_ids"] = [tag_index[t] for t in tags]
        for t in tags:
            tag_counts[t] += 1

        master_records.append(rec)

        sectors36 = r1.get("sectors_36", [])
        geom_by_font[r1["font"]][r1["char"]] = sectors36

        if sim is not None:
            sim_count += 1
            sim_matrices[key] = mx
            bucket = ord(r1["char"][0]) % SIM_BUCKETS
            sim_shards[r1["font"]][bucket][r1["char"]] = {
                "s": [
                    solo_sec,
                    solo_reason,
                    solo_max_y,
                    solo_max_vy,
                    solo_max_tilt,
                    sim.get("total_exchanges", 0),
                ],
                "c": [crit_meas, crit_same, crit_rev],
                "a": [absorb_best_meas, absorb_min_pow],
                "m": [compact_cond(mx.get(ck, {})) for ck in cond_keys],
                "e": sim.get("sectors_12", []),
            }

    # 1. Write master CSV (UTF-8 BOM)
    master_cols = [
        "char", "font", "unicode", "category", "simulated", "bug_status", "bug_severity",
        "legacy_bug_label", "mass", "lifespan_effective", "solo_lifespan_sec",
        "solo_lifespan_theory_sec", "solo_end_reason", "absorb_best_measured",
        "absorb_best_max_delta", "absorb_best_prob", "absorb_on_crit_best",
        "absorb_same_nocrit", "absorb_same_crit", "absorb_rev_nocrit", "absorb_rev_crit",
        "absorb_min_opp_power", "geom_absorb_best", "geom_absorb_strength_ccw",
        "geom_absorb_strength_cw", "crit_effective", "crit_rate_measured",
        "crit_rate_same", "crit_rate_rev", "geom_crit_prob", "crit_tip_count",
        "max_tip_sharpness", "stat_speed", "stat_power", "stat_balance",
        "inertia_ratio", "launch_omega", "concavity_ratio", "holes_count",
        "components_count", "parts_count", "sym_line", "sym_point", "restricted",
    ]
    with (data_dir / "moji_blade_master_all.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(master_cols + ["tags"])
        for rec in master_records:
            w.writerow([rec.get(c, "") for c in master_cols] + [" | ".join(rec["tags"])])

    # 2. Write compressed detailed Phase-2 CSV
    detail_cols = [
        "char", "font", "unicode", "category", "bug_status", "mass",
        "solo_lifespan_sec", "solo_lifespan_theory_sec", "solo_end_reason",
        "crit_rate_measured", "crit_rate_same", "crit_rate_rev", "crit_tip_count",
        "absorb_best_mean_delta", "absorb_min_opp_power",
    ]
    cond_sub = [
        "mean_delta_spin", "max_delta_spin", "absorb_prob", "peak_spin_ratio",
        "min_opp_power_to_absorb", "mean_delta_on_crit_taken", "absorb_prob_on_crit_taken",
        "crit_taken_count", "tier_mean_delta", "tier_absorb_prob",
    ]
    sim_csv_gz = data_dir / "moji_blade_sim_detailed.csv.gz"
    with gzip.open(sim_csv_gz, "wt", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        hdr = list(detail_cols)
        for ck in cond_keys:
            for cs in cond_sub:
                hdr.append(f"{ck}__{cs}")
        hdr.append("tags")
        w.writerow(hdr)
        for rec in master_records:
            if not rec["simulated"]:
                continue
            row = [
                rec["char"], rec["font"], rec["unicode"], rec["category"],
                rec["bug_status"], rec["mass"], rec["solo_lifespan_sec"],
                rec["solo_lifespan_theory_sec"], rec["solo_end_reason"],
                rec["crit_rate_measured"], rec["crit_rate_same"], rec["crit_rate_rev"],
                rec["crit_tip_count"], rec["absorb_best_measured"], rec["absorb_min_opp_power"],
            ]
            mx = sim_matrices[rec["key"]]
            for ck in cond_keys:
                cobj = mx.get(ck, {})
                for cs in cond_sub:
                    val = cobj.get(cs)
                    if isinstance(val, list):
                        val = json.dumps(val)
                    row.append("" if val is None else val)
            row.append(" | ".join(rec["tags"]))
            w.writerow(row)

    # 3. Write compact docs/data/all_glyphs.json
    web_cols = [
        "char", "font", "unicode", "category", "simulated", "bug_status", "bug_severity",
        "mass", "lifespan_effective", "solo_lifespan_sec", "solo_lifespan_theory_sec",
        "solo_end_reason", "absorb_best_measured", "absorb_best_max_delta",
        "absorb_best_prob", "absorb_on_crit_best", "absorb_same_nocrit",
        "absorb_same_crit", "absorb_rev_nocrit", "absorb_rev_crit",
        "absorb_min_opp_power", "geom_absorb_best", "geom_absorb_strength_ccw",
        "geom_absorb_strength_cw", "crit_effective", "crit_rate_measured",
        "geom_crit_prob", "crit_tip_count", "stat_speed", "stat_power",
        "stat_balance", "inertia_ratio", "launch_omega", "concavity_ratio",
        "holes_count", "parts_count", "tag_ids",
    ]
    rows_compact = [[rec[c] for c in web_cols] for rec in master_records]
    all_json = {"columns": web_cols, "rows": rows_compact}
    (docs_data_dir / "all_glyphs.json").write_text(
        json.dumps(all_json, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # 4. Write sharded compact docs/data/sim_details/{font}_{0..7}.json
    shard_total_bytes = 0
    for font_id, buckets in sim_shards.items():
        for b_idx, b_map in enumerate(buckets):
            shard_path = sim_shards_dir / f"{font_id}_{b_idx}.json"
            shard_path.write_text(
                json.dumps(b_map, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            shard_total_bytes += shard_path.stat().st_size

    # 5. Write per-font lazy 36-sector geometric maps
    for font_id, gmap in geom_by_font.items():
        (docs_data_dir / f"sectors_geom_{font_id}.json").write_text(
            json.dumps(gmap, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )

    # 6. Write docs/data/meta.json
    meta = {
        "generated_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "game_version": "v4.0.0",
        "total_glyphs": len(master_records),
        "simulated_glyphs": sim_count,
        "sim_details_sharded": True,
        "sim_details_buckets": SIM_BUCKETS,
        "fonts": FONT_LABELS,
        "categories": CAT_LABELS,
        "opponents": {
            "non_critical": "◯ (POP体, criticalTipPoints=0)",
            "critical": "文 (ゴシック体, criticalTipPoints=5)",
            "power_tiers": [0.25, 0.5, 0.75, 1.0],
        },
        "tags": [
            {"id": i, "name": name, "desc": desc, "count": tag_counts[name]}
            for i, (name, desc) in enumerate(TAG_DEFS)
        ],
    }
    (docs_data_dir / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print("Build complete:")
    for p in [
        data_dir / "moji_blade_master_all.csv",
        sim_csv_gz,
        docs_data_dir / "meta.json",
        docs_data_dir / "all_glyphs.json",
    ]:
        print(f"  {p.relative_to(base)}: {p.stat().st_size:,} B")
    print(f"  docs/data/sim_details/* (32 shards): {shard_total_bytes:,} B total")


if __name__ == "__main__":
    main()
