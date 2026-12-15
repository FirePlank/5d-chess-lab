import { writeFileSync } from 'node:fs';
// Kairos's rules for the variants it plays (Atomic 5D, Duck 5D, Hex 5D: the `variants` part of
// the core, its vmoves/vplay/vperft/vsearch commands) against the variant core, which is the
// source of truth. Random games are played by the core; at every position, at the start of a
// turn and part way through one, the engine must agree on:
//   - every step the seat may take (each move from each of its latest boards, or the duck's
//     squares), whether the turn may be submitted, the present, the active timelines and which
//     timelines must and may move;
//   - the position after each of a sample of steps, and after the submit (explosions, ducks,
//     new timelines, sleeping losses, mate and stalemate at the next turn's start);
//   - perft-style counts of step sequences (moves, placements and submits) to a small depth;
// and every turn the engine's search plays must be legal for the core. Atomic and Duck games
// also start from the site's other start positions (Turn Zero, Two Timelines, small boards).
//
//   node tests/variants-engine.mjs [seconds per variant=5] [seed=random] [variant]
import * as R from '../static/js/variants/core/rules.js';
import { atomic } from '../static/js/variants/atomic/ruleset.js';
import { duck } from '../static/js/variants/duck/ruleset.js';
import { hex } from '../static/js/variants/hex/ruleset.js';
import { four } from '../static/js/variants/four/ruleset.js';
import { withPosition } from '../static/js/variants/core/positions.js';
import { engineState, stateKey } from '../static/js/variants/engine.js';
import { loadCore } from './core.mjs';

// A short run by default, from a new seed each time (so runs cover new games); a failure is
// replayed with the seed and seconds printed below. Before a release, or after changing these
// rules, run it longer: node tests/variants-engine.mjs 60
const SECONDS = Number(process.argv[2] || 5);
const SEED = Number(process.argv[3]) || Math.floor(Math.random() * 2 ** 31);
console.log(`seed ${SEED}, ${SECONDS} s per variant (to replay: node tests/variants-engine.mjs ${SECONDS} ${SEED})`);
const ONLY = process.argv[4] || null;
const STEP_SAMPLE = 4; // steps per position whose resulting position is compared
const SEARCH_RATE = 0.12; // positions where the engine's turn is played by the core
const PERFT_NODES = 1500; // the largest perft (by the core's count) compared per position

const k = await loadCore();
const call = (req) => {
  const t1 = Date.now();
  if (process.env.VE_TRACE) writeFileSync(process.env.VE_TRACE, JSON.stringify(req));
  const r = k.call(req);
  if (process.env.VE_TRACE && Date.now() - t1 > 3000) console.error("slow", req.cmd, Date.now() - t1, req.depth ?? "", JSON.stringify(req).length);
  if (!r.ok) throw new Error(`${req.cmd}: ${r.error}`);
  return r;
};

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = mulberry32(SEED);
const pick = (a) => a[Math.floor(random() * a.length)];

const diffs = [];
function diff(kind, detail) {
  const n = diffs.filter((d) => d.kind === kind).length;
  diffs.push({ kind, detail });
  if (n < 3) console.log('DIFF', kind, JSON.stringify(detail).slice(0, 1500));
  // The whole first difference, for a closer look (VE_DUMP=file).
  if (diffs.length === 1 && process.env.VE_DUMP) writeFileSync(process.env.VE_DUMP, JSON.stringify({ kind, detail }));
  if (n < 3 && detail.undo) console.log('UNDO', JSON.stringify(detail.undo).slice(0, 4000));
  if (n < 3 && detail.divide) { const { state, ...rest } = detail.divide; console.log('DIVIDE', JSON.stringify(rest), JSON.stringify(state)); }
}

/** The core's steps of `seat` now (as the engine lists them) and whether it may submit. */
function coreSteps(st, seat) {
  if (st.over) return { steps: [], submit: false };
  if (st.pending.length) return { steps: R.placeOptions(st).map((p) => p.slice()), submit: false };
  const steps = R.seatMoves(st, seat).map((m) => R.stepRecord(m));
  const submit = R.toMove(st) !== seat && R.submitStatus(st, seat).ok;
  return { steps, submit };
}
const playCore = (st, seat, r) => (r === 'submit' ? R.submitTurn(st, seat) : R.playStep(st, seat, r));

function perft(st, seat, d, budget) {
  if (d === 0 || st.over) return 1;
  if (budget.n-- <= 0) throw budget;
  const { steps, submit } = coreSteps(st, seat);
  let n = 0;
  for (const r of steps) n += perft(R.playStep(st, seat, r), seat, d - 1, budget);
  if (submit) {
    const s1 = R.submitTurn(st, seat);
    n += perft(s1, s1.over ? seat : R.toMove(s1), d - 1, budget);
  }
  return n;
}

/**
 * Where a perft count differs: down the first child whose counts differ, to the position whose
 * step lists differ (or a submit or end that differs), as the path and both lists' differences.
 */
function divide(v, st, seat, d, path = []) {
  const state = engineState(st);
  const e = call({ cmd: 'vmoves', variant: v, state, seat });
  const core = coreSteps(st, seat);
  const cs = core.steps.map((r) => JSON.stringify(r)), es = e.steps.map((r) => JSON.stringify(r));
  const coreOnly = cs.filter((x) => !es.includes(x)), engineOnly = es.filter((x) => !cs.includes(x));
  if (coreOnly.length || engineOnly.length || core.submit !== e.submit) return { path, coreOnly, engineOnly, submit: [core.submit, e.submit], state };
  if (d <= 1) return { path, same: true };
  const kids = core.steps.map((r) => [r, R.playStep(st, seat, r), seat]);
  if (core.submit) { const s1 = R.submitTurn(st, seat); kids.push(['submit', s1, s1.over ? seat : R.toMove(s1)]); }
  const counts = [];
  for (const [r, s1, seat1] of kids) {
    let n;
    try { n = perft(s1, seat1, d - 1, { n: 200000 }); } catch { counts.push([r, 'budget']); continue; }
    // The engine's own child (its step), not the core's child read by the engine.
    const own = call({ cmd: 'vplay', variant: v, state, seat, steps: [r] }).state;
    const en = call({ cmd: 'vperft', variant: v, state: own, seat: seat1, depth: d - 1 }).count;
    if (n !== en) {
      const a = stateKey(engineState(s1)), b = stateKey(own);
      if (a !== b) return { path: [...path, r], childDiffers: true, core: JSON.parse(a), engine: JSON.parse(b) };
      return divide(v, s1, seat1, d - 1, [...path, r]);
    }
    counts.push([r, n]);
  }
  return { path, unresolved: true, d, counts, total: counts.reduce((a, c) => a + (typeof c[1] === 'number' ? c[1] : 0), 0) };
}

const stats = {};
const bump = (v, key, n = 1) => { stats[v] ||= {}; stats[v][key] = (stats[v][key] || 0) + n; };

/** Compare one position of variant `v` where `seat` is moving. */
function compare(v, rs, st, seat, ctx) {
  const state = engineState(st);
  bump(v, 'positions');
  if (st.lines.size > 1) bump(v, 'multiTimeline');
  stats[v].maxLines = Math.max(stats[v].maxLines || 1, st.lines.size);
  const e = call({ cmd: 'vmoves', variant: v, state, seat });
  const core = coreSteps(st, seat);
  const cs = core.steps.map((r) => JSON.stringify(r)).sort();
  const es = e.steps.map((r) => JSON.stringify(r)).sort();
  bump(v, 'steps', cs.length);
  const ce = new Set(es), cc = new Set(cs);
  const coreOnly = cs.filter((x) => !ce.has(x)), engineOnly = es.filter((x) => !cc.has(x));
  if (coreOnly.length || engineOnly.length) diff(`${v} steps`, { ...ctx, coreOnly: coreOnly.slice(0, 8), engineOnly: engineOnly.slice(0, 8), state });
  if (core.submit !== e.submit) diff(`${v} submit`, { ...ctx, core: core.submit, engine: e.submit, state });
  if (!st.over && !st.pending.length) {
    if (e.toMove !== R.toMove(st) || e.present !== R.presentV(st)) diff(`${v} present`, { ...ctx, core: [R.toMove(st), R.presentV(st)], engine: [e.toMove, e.present] });
    const { must, may } = R.playable(st, seat);
    if (JSON.stringify(must) !== JSON.stringify(e.must) || JSON.stringify(may) !== JSON.stringify(e.may)) diff(`${v} playable`, { ...ctx, core: { must, may }, engine: { must: e.must, may: e.may } });
    const act = [...st.lines.keys()].filter((l) => R.isActive(st, l)).sort((a, b) => a - b);
    if (JSON.stringify(act) !== JSON.stringify(e.active)) diff(`${v} active`, { ...ctx, core: act, engine: e.active });
  }
  // The positions after a sample of steps, and after the submit.
  const sample = core.steps.slice().sort(() => random() - 0.5).slice(0, STEP_SAMPLE);
  if (core.submit) sample.push('submit');
  for (const r of sample) {
    let s1;
    try { s1 = playCore(st, seat, r); } catch (err) { diff(`${v} core step`, { ...ctx, r, err: String(err) }); continue; }
    let out;
    try { out = call({ cmd: 'vplay', variant: v, state, seat, steps: [r] }).state; } catch (err) { diff(`${v} engine step`, { ...ctx, r, err: String(err), state }); continue; }
    bump(v, r === 'submit' ? 'submits' : 'played');
    const a = stateKey(engineState(s1)), b = stateKey(out);
    if (a !== b) diff(`${v} position after step`, { ...ctx, r, core: JSON.parse(a), engine: JSON.parse(b), before: state });
    if (s1.over) bump(v, s1.over.draw ? 'draws' : 'wins');
    if (s1.events.slice(st.events.length).some((x) => x.type === 'explosion')) bump(v, 'explosions');
    if (s1.sleeping && s1.sleeping.length) bump(v, 'sleeping');
  }
  // Perft to the deepest depth the core counts within its budget.
  // (4 players: depth 2. Each submit deeper runs the legal-turn search of the next seat, up to its
  // whole budget in a check, which both sides must count node for node: minutes per position.)
  for (let d = 1; d <= (v === 'four' ? 2 : 3); d++) {
    let n;
    try { n = perft(st, seat, d, { n: PERFT_NODES }); } catch { break; }
    const en = call({ cmd: 'vperft', variant: v, state, seat, depth: d }).count;
    bump(v, `perft${d}`);
    if (n !== en) {
      const chk = call({ cmd: 'vperft', variant: v, state, seat, depth: d, check: true });
      diff(`${v} perft`, { ...ctx, depth: d, core: n, engine: en, undo: chk.ok ? 'ok' : { path: chk.path, before: chk.before, after: chk.after }, divide: divide(v, st, seat, d), state });
      break;
    }
  }
}

/** A random legal turn of the core (steps), favouring captures half the time. */
function randomTurn(st, seat, greedy) {
  if (greedy) {
    // Take a capture when there is one on the first move, then finish legally.
    const caps = R.seatMoves(st, seat).filter((m) => m.cap);
    if (caps.length) {
      const m = pick(caps);
      const s1 = R.applyMove(st, m);
      const rest = R.findLegalTurn(s1, seat, { random });
      if (Array.isArray(rest)) return [R.stepRecord(m), ...rest.map((x) => (x.place ? x.place.slice() : R.stepRecord(x)))];
    }
  }
  const t = R.findLegalTurn(st, seat, { random });
  if (!Array.isArray(t)) return null;
  return t.map((x) => (x.place ? x.place.slice() : R.stepRecord(x)));
}

async function runVariant(v, base) {
  const starts = [{ name: 'Standard', rs: base }];
  if (v !== 'hex' && v !== 'four') {
    for (const p of call({ cmd: 'variants' }).variants) {
      const rs = withPosition(base, p.name, p.position);
      if (rs && p.name !== 'Standard') starts.push({ name: p.name, rs });
    }
  }
  const t0 = Date.now();
  let game = 0;
  while (Date.now() - t0 < SECONDS * 1000) {
    game++;
    const start = game % 2 ? starts[0] : pick(starts);
    const rs = start.rs;
    // 4 players: free-for-all and Teams in turn.
    let st = R.beginTurn(R.initialState(rs, v === 'four' && game % 2 === 0 ? 'teams' : 'ffa'));
    const greedy = game % 2 === 0;
    for (let turn = 0; turn < 40 && !st.over && Date.now() - t0 < SECONDS * 1000; turn++) {
      const seat = R.toMove(st);
      const ctx = { v, game, turn, start: start.name };
      if (process.env.VE_TRACE) console.error('turn', game, turn, st.lines.size, Date.now() - t0);
      compare(v, rs, st, seat, ctx);
      // The engine's turn, played by the core.
      let steps = null;
      if (random() < SEARCH_RATE) {
        try {
          const r = call({ cmd: 'vsearch', variant: v, state: engineState(st), nodes: 3000, movetime: 400 });
          steps = r.turn;
          bump(v, 'engineTurns');
          // No turn: right when the core has none either (Kairos's legal-turn search goes past the
          // core's budget: a mate the core leaves 'unknown'). The game stops there.
          if (!steps.length && !Array.isArray(R.findLegalTurn(st, seat))) { bump(v, 'noTurn'); break; }
          let s = st;
          for (const x of steps) s = R.playStep(s, seat, x);
          if (!s.over && !R.submitStatus(s, seat).ok) throw new Error(R.submitStatus(s, seat).reason);
        } catch (err) {
          // The core's own legal turn there, for a closer look (none: 'unknown' or null).
          let t = R.findLegalTurn(st, seat);
          for (let k = 0; k < 30 && !Array.isArray(t); k++) t = R.findLegalTurn(st, seat, { random: mulberry32(k + 1) });
          diff(`${v} engine turn`, { ...ctx, err: String(err), turn: steps, coreTurn: Array.isArray(t) ? t.map((x) => (x.place ? x.place.slice() : R.stepRecord(x))) : t, state: engineState(st) });
          steps = null;
        }
      }
      if (!steps) steps = randomTurn(st, seat, greedy);
      if (!steps) break;
      // Part way through the turn: compare after a random prefix too.
      let s = st;
      const cut = Math.floor(random() * steps.length);
      for (let i = 0; i < steps.length; i++) {
        if (i === cut && i > 0) compare(v, rs, s, seat, { ...ctx, mid: i });
        s = R.playStep(s, seat, steps[i]);
        if (s.over) break;
      }
      // The finished turn, before its submit (the submit and the next turn's start).
      if (!s.over && random() < 0.6) compare(v, rs, s, seat, { ...ctx, end: true });
      st = s.over ? s : R.submitTurn(s, seat);
    }
    bump(v, 'games');
    if (st.over) bump(v, st.over.draw ? 'gameDraws' : 'gameWins');
  }
}

// Today's rules (rulesAt for a game created now and later: the newest of each date-gated rule).
const newest = (rs) => R.rulesAt(rs, Date.parse('2100-01-01T00:00:00Z'));
const VARIANTS = { atomic: newest(atomic), duck: newest(duck), hex: newest(hex), four: newest(four) };
for (const [v, rs] of Object.entries(VARIANTS)) {
  if (ONLY && v !== ONLY) continue;
  await runVariant(v, rs);
  console.log(v, JSON.stringify(stats[v]));
}
if (diffs.length) {
  const kinds = {};
  for (const d of diffs) kinds[d.kind] = (kinds[d.kind] || 0) + 1;
  console.log('FAILED', JSON.stringify(kinds));
  process.exit(1);
}
console.log('variants-engine: Kairos agrees with the variant core');
