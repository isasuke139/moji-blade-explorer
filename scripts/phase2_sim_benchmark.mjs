#!/usr/bin/env node
/**
 * Phase 2: Real Rapier3D dynamic benchmark for Moji Blade v4.0.0.
 * Measures solo lifespan (no collision), 2x2x4 absorption & opponent-power
 * threshold matrix (same/reverse spin x crit/no-crit x 4 opponent power tiers),
 * empirical 12-sector contact map, and measured critical rate.
 */

import fs from 'fs';
import path from 'path';
import { loadMojiBladeEngine } from './node_env.mjs';

const POWER_TIERS = [0.25, 0.5, 0.75, 1.0];
const PHASES_BY_TIER = {
  0.25: [0],
  0.5: [(2 * Math.PI) / 3],
  0.75: [(4 * Math.PI) / 3],
  1.0: [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3],
};

function parseArgs(argv) {
  const args = {
    engine: '/content/moji_blade_v4',
    tasks: '',
    out: '',
    calibrate: false,
    append: false,
    critChar: '文',
    critFont: 'gothic',
    label: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--engine') args.engine = argv[++i];
    else if (a === '--tasks') args.tasks = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--calibrate') args.calibrate = true;
    else if (a === '--append') args.append = true;
    else if (a === '--crit-char') args.critChar = argv[++i];
    else if (a === '--crit-font') args.critFont = argv[++i];
    else if (a === '--label') args.label = argv[++i];
  }
  return args;
}

function roundNum(v, digits = 5) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function signedSpin(top, axisFromQuaternion) {
  const axis = axisFromQuaternion(top.body.rotation());
  const w = top.body.angvel();
  return w.x * axis.x + w.y * axis.y + w.z * axis.z;
}

function contactSector12(top0, top1) {
  let point = null;
  for (const c0 of top0.colliders) {
    for (const c1 of top1.colliders) {
      const contact = c0.contactCollider(c1, 0.25);
      if (contact) {
        point = contact.point1;
        break;
      }
    }
    if (point) break;
  }
  if (!point) return null;

  const p = top0.body.translation();
  const q = top0.body.rotation();
  const x = point.x - p.x;
  const y = point.y - p.y;
  const z = point.z - p.z;
  const tx = 2 * (-q.y * z + q.z * y);
  const ty = 2 * (-q.z * x + q.x * z);
  const tz = 2 * (-q.x * y + q.y * x);
  const localX = x + q.w * tx - q.y * tz + q.z * ty;
  const localZ = z + q.w * tz - q.x * ty + q.y * tx;
  // In glyph 2D coordinates: glyph.x = localX, glyph.y = -localZ
  let angle = Math.atan2(-localZ, localX);
  if (angle < 0) angle += Math.PI * 2;
  return Math.floor((angle / (Math.PI * 2)) * 12) % 12;
}

function simSolo(glyph, eng) {
  const { Battle, CONFIG, axisFromQuaternion } = eng;
  const maxTimeSec = 60;
  const maxSteps = Math.ceil(maxTimeSec * CONFIG.simulationRate / CONFIG.step);
  const battle = new Battle([glyph], null, {
    stageId: 'standard',
    teamBattle: true,
    timeLimit: maxTimeSec,
    spawns: [{ x: 0, z: 2.8 }],
  });

  const top0 = battle.tops[0];
  const v4Mass = roundNum(top0.body.mass(), 6);
  const v4AxialInertia = roundNum(top0.inertia, 6);
  const v4PartsCount = glyph.parts ? glyph.parts.length : 0;
  const pi = top0.body.principalInertia();
  const iMin = Math.min(pi.x, pi.y, pi.z);
  const iMax = Math.max(pi.x, pi.y, pi.z);
  const v4RatioRaw = (!Number.isFinite(iMin) || !Number.isFinite(iMax))
    ? 1e12
    : (iMin > 1e-12 ? iMax / iMin : 1e12);
  let v4BugClass = 'NORMAL';
  if (!Number.isFinite(pi.x) || !Number.isFinite(pi.y) || !Number.isFinite(pi.z) || iMin <= 1e-12) {
    v4BugClass = 'NO_ROTATION';
  } else if (iMax > 1e5 || v4RatioRaw > 15) {
    v4BugClass = 'AXIS_LOCK';
  }
  const lv = eng.topLaunchValues(top0, 1);

  let maxY = -Infinity;
  let maxVy = 0;
  let maxTiltDeg = 0;

  try {
    battle.launchPair([{ angle: 0, power: 1.0, spinDirection: 1 }]);
    let step = 0;
    while (battle.running && step < maxSteps) {
      battle.step();
      step++;
      const top = battle.tops[0];
      if (step % 4 === 0 || !battle.running) {
        const pos = top.body.translation();
        const vel = top.body.linvel();
        const axis = axisFromQuaternion(top.body.rotation());
        const tilt = Math.acos(Math.max(-1, Math.min(1, axis.y))) * (180 / Math.PI);
        if (pos.y > maxY) maxY = pos.y;
        if (Math.abs(vel.y) > maxVy) maxVy = Math.abs(vel.y);
        if (tilt > maxTiltDeg) maxTiltDeg = tilt;
      }
    }
    return {
      v4_mass: v4Mass,
      v4_axial_inertia: v4AxialInertia,
      v4_principal_ix: roundNum(pi.x, 6),
      v4_principal_iy: roundNum(pi.y, 6),
      v4_principal_iz: roundNum(pi.z, 6),
      v4_inertia_ratio: roundNum(v4RatioRaw, 4),
      v4_bug_class: v4BugClass,
      v4_launch_speed: roundNum(lv.speed, 6),
      v4_launch_omega: roundNum(lv.omega, 6),
      v4_parts_count: v4PartsCount,
      solo_lifespan_sec: roundNum(battle.time, 4),
      solo_end_reason: battle.result?.reason || '時間切れ',
      solo_max_y: roundNum(maxY, 4),
      solo_max_vy: roundNum(maxVy, 4),
      solo_max_tilt_deg: roundNum(maxTiltDeg, 2),
      solo_steps: step,
    };
  } finally {
    battle.dispose();
  }
}

function runHeadOnBout(glyph0, glyph1, spinDir0, spinDir1, oppPower, phase0, eng) {
  const { Battle, axisFromQuaternion } = eng;
  const d = Math.max(1.45, ((glyph0.radius || 1.0) + (glyph1.radius || 1.0)) * 0.5 + 0.35);
  const battle = new Battle([glyph0, glyph1], null, {
    stageId: 'standard',
    spawns: [{ x: 0, z: d }, { x: 0, z: -d }],
  });
  const maxSteps = 420;

  try {
    const top0 = battle.tops[0];
    const top1 = battle.tops[1];
    if (phase0 !== 0) {
      top0.body.setRotation(
        { x: 0, y: Math.sin(phase0 * 0.5), z: 0, w: Math.cos(phase0 * 0.5) },
        true
      );
      battle.world.propagateModifiedBodyPositionsToColliders();
      top0.current = battle.readPose(top0);
      top0.previous = battle.readPose(top0);
    }

    battle.launchPair([
      { angle: 0, power: 1.0, spinDirection: spinDir0 },
      { angle: 0, power: oppPower, spinDirection: spinDir1 },
    ]);

    const launchOmega = Math.abs(top0.initialOmega || 0);
    let maxSpinSeen = launchOmega;
    const exchanges = [];
    let active = null;
    let lastContactTime = -1;

    const flushActive = () => {
      if (!active) return;
      exchanges.push({
        delta: active.lastSpin - active.entrySpin,
        entrySpin: active.entrySpin,
        lastSpin: active.lastSpin,
        sector: active.sector,
        critDealt: active.critDealt,
        critTaken: active.critTaken,
      });
      active = null;
    };

    let step = 0;
    while (battle.running && step < maxSteps) {
      const prevImpactTime = top0.lastImpactTime;
      const prevEventsLen = battle.events.length;
      const preSpin = Math.abs(signedSpin(top0, axisFromQuaternion));

      battle.step();
      step++;

      const postSpin = Math.abs(signedSpin(top0, axisFromQuaternion));
      if (postSpin > maxSpinSeen) maxSpinSeen = postSpin;

      const hadContact = top0.lastImpactTime === battle.time && prevImpactTime !== battle.time;
      if (hadContact) {
        lastContactTime = battle.time;
        if (active && battle.time - active.lastContactTime > 0.12) {
          flushActive();
        }
        if (!active) {
          active = {
            entrySpin: preSpin,
            lastSpin: postSpin,
            lastContactTime: battle.time,
            sector: contactSector12(top0, top1),
            critDealt: false,
            critTaken: false,
          };
        } else {
          active.lastSpin = postSpin;
          active.lastContactTime = battle.time;
          if (active.sector === null) active.sector = contactSector12(top0, top1);
        }
        for (let k = prevEventsLen; k < battle.events.length; k++) {
          const ev = battle.events[k];
          if (ev.criticalAttackers?.includes(0)) active.critDealt = true;
          if (ev.criticalAttackers?.includes(1)) active.critTaken = true;
        }
      } else if (active && battle.time - active.lastContactTime > 0.12) {
        flushActive();
      }
      if (exchanges.length >= 1 && lastContactTime >= 0 && battle.time - lastContactTime > 0.13) {
        break;
      }
    }
    flushActive();

    return {
      exchanges,
      maxSpinRatio: launchOmega > 1e-6 ? maxSpinSeen / launchOmega : 0,
    };
  } finally {
    battle.dispose();
  }
}

function summarizeCondition(tierStats, launchOmega) {
  const allEx = [];
  const tierMeanDelta = [];
  const tierAbsorbProb = [];
  let maxSpinRatio = 0;
  let minPowerToAbsorb = null;

  for (let i = 0; i < POWER_TIERS.length; i++) {
    const tier = POWER_TIERS[i];
    const exs = tierStats[i].exchanges;
    if (tierStats[i].maxSpinRatio > maxSpinRatio) maxSpinRatio = tierStats[i].maxSpinRatio;
    allEx.push(...exs);
    if (exs.length === 0) {
      tierMeanDelta.push(null);
      tierAbsorbProb.push(null);
      continue;
    }
    const meanD = exs.reduce((s, e) => s + e.delta, 0) / exs.length;
    const absCount = exs.filter((e) => e.delta > 0.05).length;
    const absP = absCount / exs.length;
    const maxD = Math.max(...exs.map((e) => e.delta));
    tierMeanDelta.push(roundNum(meanD, 4));
    tierAbsorbProb.push(roundNum(absP, 4));
    if (minPowerToAbsorb === null && (absP >= 0.15 || maxD > 0.2)) {
      minPowerToAbsorb = tier;
    }
  }

  if (allEx.length === 0) {
    return {
      mean_delta_spin: 0,
      max_delta_spin: 0,
      absorb_prob: 0,
      peak_spin_ratio: roundNum(maxSpinRatio, 4) || 1,
      tier_mean_delta: tierMeanDelta,
      tier_absorb_prob: tierAbsorbProb,
      min_opp_power_to_absorb: null,
      crit_dealt_count: 0,
      crit_taken_count: 0,
      mean_delta_on_crit_taken: null,
      absorb_prob_on_crit_taken: null,
      exchanges_count: 0,
    };
  }

  const meanDelta = allEx.reduce((s, e) => s + e.delta, 0) / allEx.length;
  const maxDelta = Math.max(...allEx.map((e) => e.delta));
  const absorbProb = allEx.filter((e) => e.delta > 0.05).length / allEx.length;
  const critDealtCount = allEx.filter((e) => e.critDealt).length;
  const critTakenExs = allEx.filter((e) => e.critTaken);

  return {
    mean_delta_spin: roundNum(meanDelta, 4),
    max_delta_spin: roundNum(maxDelta, 4),
    absorb_prob: roundNum(absorbProb, 4),
    peak_spin_ratio: roundNum(maxSpinRatio, 4),
    tier_mean_delta: tierMeanDelta,
    tier_absorb_prob: tierAbsorbProb,
    min_opp_power_to_absorb: minPowerToAbsorb,
    crit_dealt_count: critDealtCount,
    crit_taken_count: critTakenExs.length,
    mean_delta_on_crit_taken:
      critTakenExs.length > 0
        ? roundNum(critTakenExs.reduce((s, e) => s + e.delta, 0) / critTakenExs.length, 4)
        : null,
    absorb_prob_on_crit_taken:
      critTakenExs.length > 0
        ? roundNum(critTakenExs.filter((e) => e.delta > 0.05).length / critTakenExs.length, 4)
        : null,
    exchanges_count: allEx.length,
  };
}

function simGlyphFull(glyph, noCritDummy, critDummy, eng) {
  const solo = simSolo(glyph, eng);

  const conditions = [
    { key: 'same_nocrit', spin1: 1, opp: noCritDummy },
    { key: 'same_crit', spin1: 1, opp: critDummy },
    { key: 'rev_nocrit', spin1: -1, opp: noCritDummy },
    { key: 'rev_crit', spin1: -1, opp: critDummy },
  ];

  const sectorStats = Array.from({ length: 12 }, () => ({
    hits: 0,
    absorbHits: 0,
    sumDelta: 0,
    critDealtHits: 0,
  }));

  const condOut = {};
  let totalEx = 0;
  let totalCritDealt = 0;
  let sameEx = 0;
  let sameCritDealt = 0;
  let revEx = 0;
  let revCritDealt = 0;

  for (const c of conditions) {
    const tierStats = [];
    for (const tier of POWER_TIERS) {
      const phases = PHASES_BY_TIER[tier];
      const exchanges = [];
      let maxRatio = 0;
      for (const phi of phases) {
        const bout = runHeadOnBout(glyph, c.opp, 1, c.spin1, tier, phi, eng);
        if (bout.maxSpinRatio > maxRatio) maxRatio = bout.maxSpinRatio;
        for (const ex of bout.exchanges) {
          exchanges.push(ex);
          totalEx++;
          if (ex.critDealt) totalCritDealt++;
          if (c.spin1 === 1) {
            sameEx++;
            if (ex.critDealt) sameCritDealt++;
          } else {
            revEx++;
            if (ex.critDealt) revCritDealt++;
          }
          if (ex.sector !== null && ex.sector >= 0 && ex.sector < 12) {
            const st = sectorStats[ex.sector];
            st.hits++;
            if (ex.delta > 0.05) st.absorbHits++;
            st.sumDelta += ex.delta;
            if (ex.critDealt) st.critDealtHits++;
          }
        }
      }
      tierStats.push({ exchanges, maxSpinRatio: maxRatio });
    }
    condOut[c.key] = summarizeCondition(tierStats);
  }

  const sectors12 = sectorStats.map((st) => [
    st.hits,
    st.absorbHits,
    st.hits > 0 ? roundNum(st.sumDelta / st.hits, 3) : 0,
    st.critDealtHits,
  ]);

  const absorbCandidates = [
    condOut.same_nocrit.mean_delta_spin,
    condOut.same_crit.mean_delta_spin,
    condOut.rev_nocrit.mean_delta_spin,
    condOut.rev_crit.mean_delta_spin,
  ].filter((v) => v !== null);
  const absorbBest = absorbCandidates.length ? Math.max(...absorbCandidates) : 0;

  const minPowers = [
    condOut.same_nocrit.min_opp_power_to_absorb,
    condOut.same_crit.min_opp_power_to_absorb,
    condOut.rev_nocrit.min_opp_power_to_absorb,
    condOut.rev_crit.min_opp_power_to_absorb,
  ].filter((v) => v !== null);

  return {
    char: glyph.char,
    font: glyph.fontId,
    ...solo,
    absorb_best_mean_delta: roundNum(absorbBest, 4),
    absorb_min_opp_power_any: minPowers.length ? Math.min(...minPowers) : null,
    crit_rate_measured: totalEx > 0 ? roundNum(totalCritDealt / totalEx, 4) : 0,
    crit_rate_same: sameEx > 0 ? roundNum(sameCritDealt / sameEx, 4) : 0,
    crit_rate_rev: revEx > 0 ? roundNum(revCritDealt / revEx, 4) : 0,
    total_exchanges: totalEx,
    matrix: condOut,
    sectors_12: sectors12,
  };
}

async function calibrate(eng) {
  const { GlyphLibrary } = eng;
  const libs = {};
  for (const f of ['gothic', 'mincho', 'pop', 'brush']) {
    libs[f] = await GlyphLibrary.load(f);
  }

  const noCritDummy = libs.pop.get('◯', 'mixed');
  if (noCritDummy.criticalTipPoints.length !== 0) {
    throw new Error(`Expected ◯(pop) to have 0 criticalTipPoints, got ${noCritDummy.criticalTipPoints.length}`);
  }
  console.log(`Non-crit dummy verified: ◯(pop) criticalTipPoints=${noCritDummy.criticalTipPoints.length}`);

  // Compare candidate critical attackers against ◯(pop)
  const critCandidates = [
    ['★', 'gothic'],
    ['※', 'gothic'],
    ['米', 'gothic'],
    ['文', 'gothic'],
  ];
  let bestCrit = null;
  for (const [ch, ft] of critCandidates) {
    if (!libs[ft].supports(ch)) continue;
    const gOpp = libs[ft].get(ch, 'mixed');
    let crits = 0;
    let exs = 0;
    for (const spin1 of [1, -1]) {
      for (const phi of PHASES_BY_TIER[1.0]) {
        const bout = runHeadOnBout(noCritDummy, gOpp, 1, spin1, 1.0, phi, eng);
        for (const e of bout.exchanges) {
          exs++;
          if (e.critTaken) crits++;
        }
      }
    }
    const rate = exs > 0 ? crits / exs : 0;
    console.log(
      `Crit dummy candidate ${ch}(${ft}): critTipPoints=${gOpp.criticalTipPoints.length}, critTaken=${crits}/${exs} (${(rate * 100).toFixed(1)}%)`
    );
    if (!bestCrit || rate > bestCrit.rate) {
      bestCrit = { char: ch, font: ft, glyph: gOpp, rate, crits, exs };
    }
  }
  if (!bestCrit || bestCrit.crits === 0) {
    throw new Error('Calibration failed: no candidate critical dummy triggered critTaken > 0');
  }
  console.log(`Selected crit dummy: ${bestCrit.char}(${bestCrit.font}) rate=${(bestCrit.rate * 100).toFixed(1)}%`);

  const benchChars = [
    ['伎', 'brush'],
    ['◯', 'pop'],
    ['文', 'gothic'],
    ['悠', 'pop'],
  ];

  const t0 = Date.now();
  for (const [ch, ft] of benchChars) {
    const g0 = Date.now();
    const glyph = libs[ft].get(ch, 'mixed');
    const res = simGlyphFull(glyph, noCritDummy, bestCrit.glyph, eng);
    const dtMs = Date.now() - g0;
    console.log(
      `[cal] ${ch}(${ft}) ${dtMs}ms | solo=${res.solo_lifespan_sec}s (${res.solo_end_reason}) | ` +
        `ex=${res.total_exchanges} crit=${(res.crit_rate_measured * 100).toFixed(1)}% | ` +
        `absorb[same_nc=${res.matrix.same_nocrit.mean_delta_spin}, same_c=${res.matrix.same_crit.mean_delta_spin}, ` +
        `rev_nc=${res.matrix.rev_nocrit.mean_delta_spin}, rev_c=${res.matrix.rev_crit.mean_delta_spin}] | ` +
        `minP=${res.absorb_min_opp_power_any}`
    );
  }
  console.log(`Total calibration for ${benchChars.length} glyphs: ${((Date.now() - t0) / 1000).toFixed(2)}s`);
}

async function main() {
  const args = parseArgs(process.argv);
  const eng = await loadMojiBladeEngine(args.engine);

  if (args.calibrate) {
    await calibrate(eng);
    return;
  }

  if (!args.tasks || !args.out) {
    throw new Error('--tasks <json> and --out <jsonl> are required');
  }

  const { GlyphLibrary } = eng;
  const tasks = JSON.parse(fs.readFileSync(args.tasks, 'utf-8'));
  const libs = {};
  const getLib = async (font) => {
    if (!libs[font]) libs[font] = await GlyphLibrary.load(font);
    return libs[font];
  };

  const popLib = await getLib('pop');
  const critLib = await getLib(args.critFont);
  const noCritDummy = popLib.get('◯', 'mixed');
  const critDummy = critLib.get(args.critChar, 'mixed');

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  const outStream = fs.createWriteStream(args.out, {
    flags: args.append ? 'a' : 'w',
    encoding: 'utf-8',
  });

  const prefix = args.label ? `[phase2:${args.label}]` : '[phase2]';
  const t0 = Date.now();
  let ok = 0;
  let errCount = 0;

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    try {
      const lib = await getLib(t.font);
      if (i > 0 && i % 30 === 0) {
        lib.cache.clear();
        lib.measurements.clear();
      }
      const glyph = lib.get(t.char, 'mixed');
      const res = simGlyphFull(glyph, noCritDummy, critDummy, eng);
      res.dummy_nocrit = '◯|pop';
      res.dummy_crit = `${args.critChar}|${args.critFont}`;
      outStream.write(JSON.stringify(res) + '\n');
      ok++;
    } catch (err) {
      errCount++;
      outStream.write(
        JSON.stringify({
          char: t.char,
          font: t.font,
          error: String(err?.message || err),
        }) + '\n'
      );
    }
    if ((i + 1) % 25 === 0 || i + 1 === tasks.length) {
      const elapsedSec = (Date.now() - t0) / 1000;
      const done = i + 1;
      const rate = done / Math.max(elapsedSec, 0.001);
      const etaMin = ((tasks.length - done) / rate / 60).toFixed(1);
      console.log(`${prefix} ${done}/${tasks.length} ok=${ok} err=${errCount} elapsed=${elapsedSec.toFixed(1)}s eta=${etaMin}m`);
    }
  }

  await new Promise((resolve) => outStream.end(resolve));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
