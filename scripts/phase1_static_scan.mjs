#!/usr/bin/env node
/**
 * Phase 1: Static physics, Rapier3D tensor, bug classification, analytical lifespan,
 * symmetry, convexity, and 360-degree outer-contour contact envelope sweep across all glyphs.
 */

import fs from 'fs';
import path from 'path';
import { loadMojiBladeEngine, listSupportedChars } from './node_env.mjs';

function parseArgs(argv) {
  const args = {
    engine: '/content/moji_blade_v4',
    font: 'gothic',
    start: 0,
    limit: 0,
    out: '',
    legacyCsv: '',
    listCount: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--engine') args.engine = argv[++i];
    else if (a === '--font') args.font = argv[++i];
    else if (a === '--start') args.start = Number(argv[++i]);
    else if (a === '--limit') args.limit = Number(argv[++i]);
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--legacy-csv') args.legacyCsv = argv[++i];
    else if (a === '--list-count') args.listCount = true;
  }
  return args;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

function loadLegacyCsv(csvPath) {
  const map = new Map();
  if (!csvPath || !fs.existsSync(csvPath)) return map;
  const text = fs.readFileSync(csvPath, 'utf-8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return map;

  const hdr = parseCsvLine(lines[0]);
  const idx = {
    char: hdr.indexOf('文字'),
    mass: hdr.indexOf('質量'),
    ix: hdr.indexOf('主慣性X'),
    iy: hdr.indexOf('主慣性Y'),
    iz: hdr.indexOf('主慣性Z'),
    label: hdr.indexOf('異常ラベル'),
  };
  if (idx.char < 0 || idx.mass < 0 || idx.label < 0) return map;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = parseCsvLine(line);
    const rawCh = cols[idx.char];
    if (!rawCh) continue;
    const ch = rawCh.normalize('NFC');
    const mass = Number(cols[idx.mass]);
    const ix = Number(cols[idx.ix]);
    const iy = Number(cols[idx.iy]);
    const iz = Number(cols[idx.iz]);
    const label = (cols[idx.label] || '').trim();
    map.set(ch, { mass, ix, iy, iz, label });
  }
  return map;
}

function outerContoursCentered(metrics) {
  const cx = metrics.centroid.x;
  const cy = metrics.centroid.y;
  const contours = [];
  for (const shape of metrics.shapes) {
    const pts = shape.getPoints(1);
    if (!pts || pts.length < 3) continue;
    const poly = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (
        i === pts.length - 1 &&
        Math.hypot(p.x - pts[0].x, p.y - pts[0].y) < 1e-7
      ) {
        continue;
      }
      poly.push({ x: p.x - cx, y: p.y - cy });
    }
    if (poly.length >= 3) contours.push(poly);
  }
  return contours;
}

function convexHullArea(contours) {
  const pts = [];
  for (const poly of contours) {
    for (const p of poly) pts.push(p);
  }
  if (pts.length < 3) return 0;
  pts.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  let area2 = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area2) * 0.5;
}

function boundingRadiusFromTriangles(triangles, thickness) {
  let maxR2 = 0;
  const hz = thickness * 0.5;
  for (const tri of triangles) {
    for (const p of tri) {
      const r2 = p.x * p.x + p.y * p.y + hz * hz;
      if (r2 > maxR2) maxR2 = r2;
    }
  }
  return Math.sqrt(maxR2);
}

function tipSharpness(tip, CONFIG) {
  return Math.max(
    0,
    Math.min(
      1,
      (CONFIG.criticalSharpCornerAngle - (tip.cornerAngle ?? CONFIG.criticalSharpCornerAngle)) / (Math.PI / 4)
    )
  );
}

/**
 * Sweep an opponent probe circle (R=1.0) inward from 72 directions (every 5 deg)
 * against the glyph's centered outer contours.
 */
function sweep360Envelope(contours, radius, criticalTipPoints, launchOmega, CONFIG) {
  const R = 1.0;
  const R2 = R * R;
  const D = (radius || 1.0) + R + 0.5;
  const critTips = (criticalTipPoints || []).map((tip) => {
    const s = tipSharpness(tip, CONFIG);
    return {
      x: tip.x,
      y: tip.y,
      rLimit: CONFIG.criticalTipRadius + CONFIG.criticalSharpTipRadiusBonus * s,
      minSpeed: CONFIG.criticalMinTipSpeed - CONFIG.criticalSharpTipSpeedBonus * s,
    };
  });

  const verts = [];
  const edges = [];
  for (const poly of contours) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      verts.push(a);
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const L = Math.hypot(ex, ey);
      if (L > 1e-8) {
        const ux = ex / L;
        const uy = ey / L;
        edges.push({
          ax: a.x,
          ay: a.y,
          L,
          ux,
          uy,
          nx: -uy,
          ny: ux,
        });
      }
    }
  }

  const N = 72;
  const rays = new Array(N);
  let critHits = 0;
  let ccwCount = 0;
  let cwCount = 0;
  let sumLever = 0;
  let sumPosLever = 0;
  let sumNegLever = 0;

  for (let k = 0; k < N; k++) {
    const theta = (k * 2 * Math.PI) / N;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const c0x = D * cosT;
    const c0y = D * sinT;
    const dx = -cosT;
    const dy = -sinT;

    let bestT = Infinity;
    let px = 0;
    let py = 0;
    let nx = 0;
    let ny = 0;

    for (let i = 0; i < verts.length; i++) {
      const v = verts[i];
      const mx = c0x - v.x;
      const my = c0y - v.y;
      const b = mx * dx + my * dy;
      if (b >= 0) continue;
      const c = mx * mx + my * my - R2;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t >= 0 && t < bestT) {
        bestT = t;
        px = v.x;
        py = v.y;
        const cx = c0x + t * dx;
        const cy = c0y + t * dy;
        nx = (px - cx) / R;
        ny = (py - cy) / R;
      }
    }

    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const ox = c0x - e.ax;
      const oy = c0y - e.ay;
      for (const sgn of [1, -1]) {
        const sx = e.nx * sgn;
        const sy = e.ny * sgn;
        const denom = dx * sx + dy * sy;
        if (denom >= -1e-9) continue;
        const d0 = ox * sx + oy * sy;
        if (d0 <= R - 1e-9) continue;
        const t = (R - d0) / denom;
        if (t < 0 || t >= bestT) continue;
        const cx = c0x + t * dx;
        const cy = c0y + t * dy;
        const proj = (cx - e.ax) * e.ux + (cy - e.ay) * e.uy;
        if (proj >= 0 && proj <= e.L) {
          bestT = t;
          px = e.ax + proj * e.ux;
          py = e.ay + proj * e.uy;
          nx = -sx;
          ny = -sy;
        }
      }
    }

    let lever = 0;
    let critHit = 0;
    if (bestT < Infinity) {
      lever = px * ny - py * nx;
      if (Number.isFinite(launchOmega) && critTips.length > 0) {
        const r = Math.hypot(px, py);
        const speedAtP = launchOmega * r;
        for (let i = 0; i < critTips.length; i++) {
          const tip = critTips[i];
          if (Math.hypot(tip.x - px, tip.y - py) <= tip.rLimit && speedAtP >= tip.minSpeed) {
            critHit = 1;
            break;
          }
        }
      }
    }

    if (critHit) critHits++;
    if (lever > 0.08) ccwCount++;
    else if (lever < -0.08) cwCount++;
    sumLever += lever;
    if (lever > 0) sumPosLever += lever;
    if (lever < 0) sumNegLever += -lever;

    rays[k] = { lever, critHit };
  }

  const sectors36 = new Array(36);
  for (let s = 0; s < 36; s++) {
    const r0 = rays[s * 2];
    const r1 = rays[s * 2 + 1];
    const avgLever = (r0.lever + r1.lever) * 0.5;
    sectors36[s] = [Math.round(avgLever * 1000), r0.critHit || r1.critHit ? 1 : 0];
  }

  return {
    geom_crit_prob: critHits / N,
    geom_absorb_prob_ccw: ccwCount / N,
    geom_absorb_prob_cw: cwCount / N,
    sum_pos_lever: sumPosLever / N,
    sum_neg_lever: sumNegLever / N,
    geom_chirality: sumLever / N,
    sectors_36: sectors36,
  };
}

function classifyBug(ix, iy, iz, ratio) {
  if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) {
    return 'NO_ROTATION';
  }
  const mn = Math.min(ix, iy, iz);
  const mx = Math.max(ix, iy, iz);
  if (mn <= 1e-12 || mx > 1e5 || ratio > 200) {
    return mn <= 1e-12 ? 'NO_ROTATION' : 'AXIS_LOCK';
  }
  if (ratio > 15) return 'AXIS_LOCK';
  return 'NORMAL';
}

function roundNum(v, digits = 6) {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

async function main() {
  const args = parseArgs(process.argv);
  const eng = await loadMojiBladeEngine(args.engine);
  const {
    RAPIER,
    CONFIG,
    Battle,
    GlyphLibrary,
    statGauges,
    launchValues,
    topLaunchValues,
    glyphSymmetry,
    characterCategory,
    isQuickMatchGlyphRestricted,
    getStage,
  } = eng;

  const lib = await GlyphLibrary.load(args.font);
  const chars = listSupportedChars(lib);

  if (args.listCount) {
    console.log(JSON.stringify({ font: args.font, count: chars.length }));
    return;
  }

  if (!args.out) {
    throw new Error('--out <jsonl_path> is required');
  }

  const legacyMap = loadLegacyCsv(args.legacyCsv);
  const start = Math.max(0, args.start);
  const end = args.limit > 0 ? Math.min(chars.length, start + args.limit) : chars.length;

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  const outStream = fs.createWriteStream(args.out, { flags: 'w', encoding: 'utf-8' });

  const stage = getStage('standard');
  let world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  const drag = CONFIG.dragTorque;
  const air = CONFIG.airDrag;
  const simRate = CONFIG.simulationRate;

  let processed = 0;
  let fastCount = 0;
  let liveCount = 0;
  let errors = 0;
  const t0 = Date.now();

  for (let idx = start; idx < end; idx++) {
    const ch = chars[idx];
    if (processed > 0 && processed % 200 === 0) {
      lib.cache.clear();
      lib.measurements.clear();
    }
    if (liveCount > 0 && liveCount % 150 === 0) {
      world.free();
      world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    }

    let top = null;
    try {
      const metrics = lib.measure(ch, 'mixed');
      const stats = statGauges(metrics);
      const leg = legacyMap.get(metrics.char);
      const canFast =
        leg &&
        leg.label === 'NORMAL' &&
        Number.isFinite(leg.mass) &&
        leg.mass > 0 &&
        Number.isFinite(leg.ix) &&
        leg.ix > 1e-6 &&
        Number.isFinite(leg.iy) &&
        leg.iy > 1e-6 &&
        Number.isFinite(leg.iz) &&
        leg.iz > 1e-6;

      let mass, ix, iy, iz, axial, launch, radius, bugClass, partsCount;

      if (canFast) {
        fastCount++;
        mass = leg.mass;
        ix = leg.ix;
        iy = leg.iy;
        iz = leg.iz;
        axial = Math.max(ix, iy, iz);
        launch = launchValues(mass, axial, 1, stats.speed);
        radius = boundingRadiusFromTriangles(metrics.triangles, CONFIG.thickness);
        bugClass = 'NORMAL';
        partsCount = metrics.triangles.length;
      } else {
        liveCount++;
        const glyph = lib.get(ch, 'mixed');
        top = Battle.prototype.createTop.call(
          { world, stage, owners: new Map(), readPose: Battle.prototype.readPose },
          glyph,
          0
        );
        mass = top.body.mass();
        const pi = top.body.principalInertia();
        ix = pi.x;
        iy = pi.y;
        iz = pi.z;
        axial = top.inertia;
        launch = topLaunchValues(top, 1);
        radius = glyph.radius;
        const iMin = Math.min(ix, iy, iz);
        const iMax = Math.max(ix, iy, iz);
        const rTmp = iMin > 1e-12 ? iMax / iMin : 1e12;
        bugClass = classifyBug(ix, iy, iz, rTmp);
        partsCount = glyph.parts.length;
      }

      const iMin = Math.min(ix, iy, iz);
      const iMax = Math.max(ix, iy, iz);
      const ratio = iMin > 1e-12 ? iMax / iMin : 1e12;

      let soloTheory = 1.2;
      if (Number.isFinite(launch.omega) && launch.omega > CONFIG.stopRate && Number.isFinite(axial)) {
        soloTheory =
          (axial / (air * simRate)) *
            Math.log((drag + air * launch.omega) / (drag + air * CONFIG.stopRate)) +
          CONFIG.stopDuration;
      }

      const sym = glyphSymmetry(metrics, { size: 48, axes: 15 });
      const contours = outerContoursCentered(metrics);
      const hullArea = convexHullArea(contours);
      const concavity = hullArea > 1e-10 ? Math.max(0, Math.min(1, 1 - metrics.area / hullArea)) : 0;
      const sweep = sweep360Envelope(contours, radius, metrics.criticalTipPoints, launch.omega, CONFIG);

      const denomInertia = Math.max(Number.isFinite(axial) ? axial : 0.01, 0.01);
      const absStrengthCCW = sweep.sum_pos_lever / denomInertia;
      const absStrengthCW = sweep.sum_neg_lever / denomInertia;

      let maxTipSharp = 0;
      let maxTipSpeed = 0;
      const critTips = metrics.criticalTipPoints || [];
      for (const tip of critTips) {
        const s = tipSharpness(tip, CONFIG);
        if (s > maxTipSharp) maxTipSharp = s;
        const spd = (Number.isFinite(launch.omega) ? launch.omega : 0) * Math.hypot(tip.x, tip.y);
        if (spd > maxTipSpeed) maxTipSpeed = spd;
      }

      const holesCount = metrics.shapes.reduce((acc, s) => acc + (s.holes?.length || 0), 0);
      const cp = metrics.char.codePointAt(0);
      const unicode = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

      const row = {
        char: metrics.char,
        font: args.font,
        unicode,
        category: characterCategory(metrics.char),
        restricted: Boolean(isQuickMatchGlyphRestricted(metrics.char)),
        mass: roundNum(mass, 6),
        glyph_mass: roundNum(metrics.mass, 6),
        area: roundNum(metrics.area, 6),
        radius: roundNum(radius, 6),
        principal_ix: roundNum(ix, 6),
        principal_iy: roundNum(iy, 6),
        principal_iz: roundNum(iz, 6),
        axial_inertia: roundNum(axial, 6),
        inertia_ratio: roundNum(ratio, 4),
        bug_class_v4: bugClass,
        launch_speed: roundNum(launch.speed, 6),
        launch_omega: roundNum(launch.omega, 6),
        stat_speed: roundNum(stats.speed, 6),
        stat_power: roundNum(stats.power, 6),
        stat_balance: roundNum(stats.balance, 6),
        solo_lifespan_theory_sec: roundNum(soloTheory, 4),
        sym_line: Boolean(sym.line),
        sym_point: Boolean(sym.point),
        sym_line_score: roundNum(sym.lineScore, 4),
        sym_point_score: roundNum(sym.pointScore, 4),
        concavity_ratio: roundNum(concavity, 5),
        crit_tip_count: critTips.length,
        raw_tip_count: metrics.tips || 0,
        max_tip_sharpness: roundNum(maxTipSharp, 4),
        max_tip_speed: roundNum(maxTipSpeed, 4),
        parts_count: partsCount,
        components_count: metrics.shapes.length,
        holes_count: holesCount,
        geom_crit_prob: roundNum(sweep.geom_crit_prob, 5),
        geom_absorb_prob_ccw: roundNum(sweep.geom_absorb_prob_ccw, 5),
        geom_absorb_prob_cw: roundNum(sweep.geom_absorb_prob_cw, 5),
        geom_absorb_strength_ccw: roundNum(absStrengthCCW, 5),
        geom_absorb_strength_cw: roundNum(absStrengthCW, 5),
        geom_chirality: roundNum(sweep.geom_chirality, 5),
        sectors_36: sweep.sectors_36,
      };
      outStream.write(JSON.stringify(row) + '\n');
    } catch (err) {
      errors++;
      const cp = ch.codePointAt(0);
      outStream.write(
        JSON.stringify({
          char: ch,
          font: args.font,
          unicode: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
          error: String(err?.message || err),
        }) + '\n'
      );
    } finally {
      if (top?.body) {
        try {
          world.removeRigidBody(top.body);
        } catch {}
      }
    }
    processed++;
  }

  world.free();
  await new Promise((resolve) => outStream.end(resolve));
  const sec = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(
    `[phase1] font=${args.font} range=[${start},${end}) processed=${processed} fast=${fastCount} live=${liveCount} errors=${errors} elapsed=${sec}s`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
