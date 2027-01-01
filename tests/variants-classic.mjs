// The variant core's standard 2-player 5D (static/js/variants/classic/ruleset.js) against the
// Kairos engine's rules (its wasm build): random games played by the core, and at every
// position the boards, the present, the active timelines, which timelines must and may move,
// every piece's moves from every playable board (also mid-turn), check, mate and stalemate,
// whether random partial turns may be submitted, that the core's turns are legal for Kairos and
// that short Kairos engine actions are legal for the core. Half the games are uniform random
// turns (many timelines), half favour pawn moves and captures (en passant, promotion, mates).
//
//   node tests/variants-classic.mjs [seconds=8] [seed=random]      (DEBUG=1: slow status searches)
//
// Coordinates: the core's board index v is 2(T-1) + color (v = 0 is T1 White); Kairos's
// points are [l, T, x, y] with the board's color implied by whose turn it is.
import * as R from '../static/js/variants/core/rules.js';
import { classic } from '../static/js/variants/classic/ruleset.js';
import { loadCore } from './core.mjs';
import { withPosition } from '../static/js/variants/core/positions.js';
import assert from 'node:assert/strict';

// Reduced from game 8 of seed 848147897. The rook can pull the present back, but on
// +2 the black knight attacks the king on 0. Branch with the white knight first so
// the rook lands on +3 instead. Neither move starts on the mandatory timeline -2.
{
  const fen = [
    'size 6x6 odd fen [6/6/6/6/6/6:-2:2:w]',
    '[6/6/6/6/1n4/6:-1:1:w] [6/6/6/6/6/6:-1:1:b] [6/6/6/6/6/6:-1:2:w]',
    '[6/6/6/6/6/6:-1:2:b] [6/6/6/6/5R/6:-1:3:w] [6/6/6/6/1K4/6:0:2:b]',
    '[6/6/6/6/6/6:1:2:w] [6/6/6/6/6/6:1:2:b] [6/6/6/6/6/6:1:3:w]',
    '[6/6/6/6/6/6:1:3:b] [6/N5/6/6/6/6:1:4:w]',
  ].join(' ');
  const st = R.initialState(withPosition(classic, 'Optional branch first', fen));
  const turn = R.findLegalTurn(st, 0);
  assert.ok(Array.isArray(turn));
  assert.deepEqual(turn.map(m => m.from[0]), [1, -1]);
  assert.ok(R.submitStatus(turn.reduce((s, m) => R.applyMove(s, m), st), 0).ok);
}

// Game 20 of seed 1773925475 (Misc - Timeline Tactician): the queen goes from -1 to 0, then the
// king on -2 travels to the board she left, which makes a new timeline. It was called stalemate.
{
  const fen = [
    'size 4x4 even fen [4/4/P*P*P*P*/K*BNR*:+0:1:w] [4/4/P*P*P*1/K*BNR*:+0:1:b]',
    '[b3/4/P*P*P*1/K*BNR*:+0:2:w] [b3/3R/P*P*P*1/K*BN1:+0:2:b] [4/3R/P*P*b1/K*BN1:+0:3:w]',
    '[4/4/P*P*bR/K*BN1:+0:3:b] [4/4/P*P*1R/K*bN1:+0:4:w] [4/4/P*P*1R/1KN1:+0:4:b]',
    '[4/4/bP*1R/1KN1:+0:5:w] [4/4/KP*1R/2N1:+0:5:b] [k*bnr*/p*p*p*p*/4/4:-0:1:w]',
    '[k*bnr*/p*p*p*p*/3P/4:-0:1:b] [k*1nr*/p*p*p*p*/3P/4:-0:2:w] [k*1nr*/p*p*Pp*/4/4:-0:2:b]',
    '[k*1nr*/p*p*P1/4/3q:-0:3:w] [k*1nQ/p*p*2/4/3q:-0:3:b] [k*1nQ/1p*2/4/q2q:-0:4:w]',
    '[k*1n1/1p*2/4/Q2q:-0:4:b] [2n1/1p*2/4/Q2q:-0:5:w] [2n1/1p*2/1Q2/3q:-0:5:b]',
    '[k3/4/P*P*bR/K*BN1:-1:4:w] [k3/P3/1P*bR/K*BN1:-1:4:b] [k3/P3/1P*1R/K*BN1:-1:5:w]',
    '[k3/P3/1P*R1/K*BN1:-1:5:b]',
  ].join(' ');
  const st = R.initialState(withPosition(classic, 'Travel to a board left this turn', fen));
  const turn = R.findLegalTurn(st, 1);
  assert.ok(Array.isArray(turn));
  assert.ok(R.submitStatus(turn.reduce((s, m) => R.applyMove(s, m), st), 1).ok);
}

// A short run by default, from a new seed each time (so runs cover new games); a failure is
// replayed with the seed and seconds printed below. Before a release, or after changing these
// rules, run it longer: node tests/variants-classic.mjs 60
const SECONDS = Number(process.argv[2] || 8);
const SEED = Number(process.argv[3]) || Math.floor(Math.random() * 2 ** 31);
console.log(`seed ${SEED}, ${SECONDS} s (to replay: node tests/variants-classic.mjs ${SECONDS} ${SEED})`);
const MAX_TURNS = 24; // turns (half moves) per game of uniform random turns (many timelines)
const MAX_TURNS_BIASED = 70; // per game of pawn- and capture-loving turns (promotions, mates)
const STATUS_BUDGET = R.SEARCH_BUDGET; // findLegalTurn nodes for the status test (past it: not compared)
const KAIROS_ACTION_RATE = 0.15; // positions where a Kairos engine action is played by the core
const DRAFTS_PER_POSITION = 2; // random partial turns checked for submittability

const k = await loadCore();
// Every second game starts from another of the site's start positions the core can play.
const POSITIONS = k.call({ cmd: 'variants' }).variants.map((v) => ({ name: v.name, rs: withPosition(classic, v.name, v.position) })).filter((p) => p.rs);
const call = (req) => {
  if (process.env.TRACE === "2") globalThis.lastReq = req;
  const r = k.call(req);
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

const tOf = (v) => Math.floor(v / 2) + 1;
const kp = ([l, v, x, y]) => [l, tOf(v), x, y];
const moveJson = (m) => ({ from: kp(m.from), to: kp(m.to) });
const key4 = (p) => p.join(',');

/** The core's board as Kairos writes it: ranks 8 to 1, '*' after unmoved kings, rooks, pawns. */
let W = 8, H = 8;
const col = (v) => ((v % 2) + 2) % 2;
function fenOf(b) {
  const rows = [];
  for (let y = H - 1; y >= 0; y--) {
    let row = '', empty = 0;
    for (let x = 0; x < W; x++) {
      const pc = b.sq[y * W + x];
      if (!pc) { empty++; continue; }
      if (empty) { row += empty; empty = 0; }
      row += pc.s === 0 ? pc.k.toUpperCase() : pc.k;
      if (!pc.m && 'kpr'.includes(pc.k)) row += '*';
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return rows.join('/');
}

const stats = { games: 0, positions: 0, drafts: 0, pieces: 0, moves: 0, turns: 0, travels: 0, branches: 0,
  maxLines: 1, multiLinePositions: 0, checks: 0, mates: 0, stalemates: 0, enPassant: 0, castles: 0, promotions: 0,
  pawnTimelineDouble: 0, unknownStatus: 0, submitAgree: 0, kairosActions: 0 };
const diffs = [];
function diff(kind, detail) {
  const n = diffs.filter((d) => d.kind === kind).length;
  diffs.push({ kind, detail });
  if (n < 3) console.log('DIFF', kind, JSON.stringify(detail));
}

/** Compare every piece's moves of `seat` from each playable board of `st` with Kairos's targets. */
function compareMoves(st, seat, node, draft, ctx) {
  const view = call({ cmd: 'view', node, draft }).view;
  for (const line of st.lines.values()) {
    const e = R.lineEnd(line);
    if (R.seatOf(st, e) !== seat) continue;
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < W * H; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== seat) continue;
      const x = i % W, y = (i - x) / W;
      const mine = R.movesFrom(st, seat, line.l, e, x, y);
      const core = new Set(mine.map((m) => key4(kp(m.to))));
      const theirs = new Set(call({ cmd: 'targets', node, draft, from: kp([line.l, e, x, y]) }).targets.map(key4));
      stats.pieces++;
      stats.moves += core.size;
      const extra = [...core].filter((q) => !theirs.has(q));
      const missing = [...theirs].filter((q) => !core.has(q));
      if (extra.length || missing.length) {
        diff('moves', { ...ctx, piece: pc.k, from: kp([line.l, e, x, y]), coreOnly: extra, kairosOnly: missing, draft });
      }
      for (const m of mine) {
        if (m.ep) stats.enPassant++;
        if (m.castle) stats.castles++;
        if (pc.k === 'p' && Math.abs(m.to[0] - m.from[0]) === 2) stats.pawnTimelineDouble++;
      }
    }
  }
  return view;
}

/** Compare one start-of-turn position. */
function comparePosition(st, judged, node, ctx) {
  stats.positions++;
  if (process.env.TRACE) console.log('pos', JSON.stringify(ctx));
  const seat = R.toMove(st);
  const view = call({ cmd: 'view', node, draft: [] }).view;
  // Boards.
  const kb = new Map(view.boards.map(([l, t, c, fen]) => [`${l},${t},${c}`, fen.replace(/^\//, '')]));
  let nb = 0;
  for (const line of st.lines.values()) {
    line.boards.forEach((b, j) => {
      const v = line.start + j;
      nb++;
      const key = `${line.l},${tOf(v)},${col(v)}`;
      if (kb.get(key) !== fenOf(b)) diff('board', { ...ctx, board: key, core: fenOf(b), kairos: kb.get(key) });
    });
  }
  if (nb !== kb.size) diff('board count', { ...ctx, core: nb, kairos: kb.size });
  // Present, side to move, timelines.
  const pv = R.presentV(st);
  if (view.present !== tOf(pv) || view.player !== col(pv) || seat !== col(pv)) diff('present', { ...ctx, core: [tOf(pv), col(pv)], kairos: [view.present, view.player] });
  const [a, b] = R.activeRange(st);
  if (view.active[0] !== a || view.active[1] !== b) diff('active', { ...ctx, core: [a, b], kairos: view.active });
  if (view.lines[0] !== st.lmin || view.lines[1] !== st.lmax) diff('lines', { ...ctx, core: [st.lmin, st.lmax], kairos: view.lines });
  const { must, may } = R.playable(st, seat);
  const km = view.timelines.filter((t) => t.status === 'mandatory').map((t) => t.l).sort((p, q) => p - q);
  const ko = view.timelines.filter((t) => t.status === 'optional').map((t) => t.l).sort((p, q) => p - q);
  if (key4(km) !== key4(must) || key4(ko) !== key4(may)) diff('playable', { ...ctx, core: { must, may }, kairos: { must: km, may: ko } });
  const nl = st.lmax - st.lmin + 1;
  stats.maxLines = Math.max(stats.maxLines, nl);
  if (nl > 1) stats.multiLinePositions++;
  // Moves.
  compareMoves(st, seat, node, [], ctx);
  // Check, mate and stalemate (on the position before the core judged it: a player without a
  // legal turn is out at once).
  const check = !!R.inCheck(st, seat);
  if (check !== view.checks.length > 0) diff('check', { ...ctx, core: check, kairos: view.checks });
  if (check) stats.checks++;
  const tq = performance.now();
  const turn = R.findLegalTurn(st, seat, { budget: STATUS_BUDGET });
  if (process.env.DEBUG && performance.now() - tq > 500) console.log('slow findLegalTurn', ctx, (performance.now() - tq) | 0, 'ms', Array.isArray(turn) ? 'found' : turn, 'must', R.playable(st, seat).must.length, 'check', check);
  if (turn === 'unknown' || view.status === 'unknown') stats.unknownStatus++;
  else {
    // A stalemate the exiled-kings rule decides: Kairos names the side that loses.
    const exile = !turn && !check && judged.over && judged.over.reason === 'exiled' ? `exiled-${judged.over.winners[0] === 1 ? 'white' : 'black'}` : null;
    const core = turn ? 'playing' : check ? 'checkmate' : exile || 'stalemate';
    if (core !== view.status) {
      diff('status', { ...ctx, core, kairos: view.status });
      if (core !== 'playing' && view.status === 'playing') console.log('  Kairos action:', JSON.stringify(kairosAction(st, seat, node, view.position, 300)));
    }
    if (core === 'checkmate') {
      stats.mates++;
      // The checks drawn at the mate (the board shows them all, as the standard one): Kairos's.
      const key = (c) => `${c.from[0]},${tOf(c.from[1])},${col(c.from[1])},${c.from[2]},${c.from[3]}>${c.to[0]},${tOf(c.to[1])},${col(c.to[1])},${c.to[2]},${c.to[3]}`;
      const mc = judged.over && judged.over.reason === 'checkmate' ? R.mateChecks(judged).map(key).sort() : [];
      if (process.env.TRACE_MATE) console.log('MATE', JSON.stringify(mc), JSON.stringify(view.checks));
      if (mc.length !== view.checks.length) diff('mate checks', { ...ctx, core: mc, kairos: view.checks });
    }
    if (core === 'stalemate') stats.stalemates++;
    if (exile) stats.exiled = (stats.exiled || 0) + 1;
    const out = judged.events.find((e) => e.type === 'out');
    const verdict = out ? out.how : exile || (judged.over ? (judged.over.reason === 'stalemate' ? 'stalemate' : 'over') : 'playing');
    if (verdict !== core) diff('core verdict', { ...ctx, findLegalTurn: core, beginTurn: verdict });
  }
  // Kairos's own choice of action (time travel and branches as an engine plays them).
  if (view.status === 'playing' && ctx.start === 'Standard' && random() < KAIROS_ACTION_RATE) {
    const r = kairosAction(st, seat, node, view.position, 20);
    if (r) diff('Kairos action refused by the core', { ...ctx, ...r });
  }
  return turn;
}

/**
 * Kairos's own action (a short engine search) played by the core: null if the core accepts it,
 * else why not.
 */
function kairosAction(st, seat, node, position, movetime) {
  const best = call({ cmd: 'search', position, movetime }).bestmove;
  if (!best) return null;
  const n = call({ cmd: 'play_line', node, line: best + ' submit' }).node;
  const last = call({ cmd: 'view', node: n, draft: [] }).view.last;
  const cv = (p, c) => [p[0], 2 * (p[1] - 1) + c, p[2], p[3]];
  let s = st;
  for (const m of last) {
    const f = R.findMove(s, seat, cv(m.from, m.c), cv(m.to, m.c));
    if (!f) return { action: best, noMove: m };
    s = R.applyMove(s, f);
  }
  stats.kairosActions++;
  const status = R.submitStatus(s, seat);
  return status.ok ? null : { action: best, submit: status };
}

/** Random partial turns from any playable board: may the core submit them iff Kairos may? */
function compareDrafts(st, seat, node, ctx) {
  for (let d = 0; d < DRAFTS_PER_POSITION; d++) {
    let s = st;
    const draft = [];
    const n = 1 + Math.floor(random() * 3);
    for (let i = 0; i < n; i++) {
      const ms = R.seatMoves(s, seat);
      if (!ms.length) break;
      const m = ms[Math.floor(random() * ms.length)];
      s = R.applyMove(s, m);
      draft.push(moveJson(m));
      const status = R.submitStatus(s, seat);
      const view = call({ cmd: 'view', node, draft }).view;
      stats.drafts++;
      if (status.ok !== view.canSubmit) diff('submit', { ...ctx, draft, core: status, kairos: view.submitError });
      else stats.submitAgree++;
    }
  }
}

/** A turn of pawn moves and captures, few travels (longer games: promotions, en passant). */
function biasedTurn(st, seat) {
  const weight = (s, m) => {
    const pc = R.boardAt(s, m.from[0], m.from[1]).sq[m.from[3] * W + m.from[2]];
    const travel = m.to[0] !== m.from[0] || m.to[1] !== m.from[1];
    return (travel ? 0.03 : 1) * (pc.k === 'p' ? 4 : 1) * (m.cap ? 8 : 1);
  };
  for (let attempt = 0; attempt < 30; attempt++) {
    let s = st;
    const moves = [];
    while (R.toMove(s) === seat) {
      const { must } = R.playable(s, seat);
      const ms = R.seatMoves(s, seat, (m) => m.from[0] === must[0]);
      if (!ms.length) break;
      const w = ms.map((m) => weight(s, m));
      let r = random() * w.reduce((x, y) => x + y, 0), i = 0;
      while (i < ms.length - 1 && (r -= w[i]) > 0) i++;
      s = R.applyMove(s, ms[i]);
      moves.push(ms[i]);
    }
    if (R.toMove(s) !== seat && R.submitStatus(s, seat).ok) return moves;
  }
  return R.findLegalTurn(st, seat, { random });
}

const t0 = performance.now();
if (process.env.TRACE === '2') process.on('exit', () => console.log('LAST', JSON.stringify(globalThis.lastReq)));
while ((performance.now() - t0) / 1000 < SECONDS) {
  const P = stats.games % 2 ? POSITIONS[Math.floor(random() * POSITIONS.length)] : { name: 'Standard', rs: classic };
  if (process.env.TRACE) console.log('game', stats.games, P.name);
  call({ cmd: 'new', position: P.name });
  W = P.rs.width; H = P.rs.height;
  stats.starts = stats.starts || new Set();
  stats.starts.add(P.name);
  let node = 0;
  let pre = R.initialState(P.rs); // the position before beginTurn judged it
  let st = R.beginTurn(pre);
  stats.games++;
  const biased = stats.games % 2 === 0;
  for (let ply = 0; ply < (biased ? MAX_TURNS_BIASED : MAX_TURNS) && (performance.now() - t0) / 1000 < SECONDS; ply++) {
    const ctx = { game: stats.games, start: P.name, ply, biased };
    const seat = R.toMove(st);
    const legal = comparePosition(pre, st, node, ctx);
    if (st.over || !legal || legal === 'unknown') break;
    compareDrafts(st, seat, node, ctx);
    const turn = biased ? biasedTurn(st, seat) : R.findLegalTurn(st, seat, { random });
    if (!Array.isArray(turn)) break;
    let s = st;
    const draft = [];
    for (const m of turn) {
      if (m.to[0] !== m.from[0] || m.to[1] !== m.from[1]) stats.travels++;
      if (m.to[0] !== m.from[0] || m.to[1] !== m.from[1]) {
        if (R.lineEnd(s.lines.get(m.to[0])) !== m.to[1]) stats.branches++;
      }
      if (m.ep) stats.enPassant++;
      const pc = R.boardAt(s, ...m.from.slice(0, 2)).sq[m.from[3] * W + m.from[2]];
      if (pc.k === 'p' && P.rs.promotes(seat, m.to[2], m.to[3])) stats.promotions++;
      s = R.applyMove(s, m);
      draft.push(moveJson(m));
      if (R.toMove(s) === seat) compareMoves(s, seat, node, draft, { ...ctx, mid: draft.length });
    }
    if (!R.submitStatus(s, seat).ok) diff('core turn not submittable', { ...ctx, draft });
    const r = k.call({ cmd: 'play', node, moves: draft });
    if (!r.ok) { diff('core turn illegal for Kairos', { ...ctx, draft, error: r.error }); break; }
    node = r.node;
    stats.turns++;
    pre = s;
    st = R.submitTurn(s, seat);
  }
}

console.log(JSON.stringify({ ...stats, starts: [...(stats.starts || [])].length }));
console.log(`${((performance.now() - t0) / 1000).toFixed(1)} s, ${diffs.length} differences`);
if (diffs.length) {
  const kinds = {};
  for (const d of diffs) kinds[d.kind] = (kinds[d.kind] || 0) + 1;
  console.log(kinds);
  process.exit(1);
}
if (stats.multiLinePositions === 0 || stats.branches === 0) {
  console.log('no time travel was covered');
  process.exit(1);
}
console.log('ok');
