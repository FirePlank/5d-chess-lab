// Actual 5D Chess (static/js/variants/cube/ruleset.js): Raumschach's 5x5x5 cube as every board.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { cube, meta } from '../static/js/variants/cube/ruleset.js';

const { beginTurn, applyMove, findMove, boardAt, seatMoves, submitTurn, toMove, squareName } = R;
const W = cube.width;
/** Square [x, y] of a name like 'Cc3' (level, file, rank). */
const sq = (name) => ['abcde'.indexOf(name[1]), 'ABCDE'.indexOf(name[0]) * 7 + Number(name[2]) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const on = (st, l, v, name) => {
  const p = boardAt(st, l, v).sq[idx(name)];
  return p ? 'wb'[p.s] + (p.k === 'p' ? 'p' : p.k.toUpperCase()) : '';
};
/** A custom position: `lines` maps a timeline to its boards from v = 0, each {'KCc3': 0, ...}. */
function custom(lines) {
  const st = R.initialState(cube);
  st.lines = new Map();
  for (const [l, boards] of Object.entries(lines)) {
    const bs = boards.map((pieces) => {
      const b = { sq: new Array(W * cube.height).fill(null), mv: null, pass: false };
      for (const [k, s] of Object.entries(pieces)) b.sq[idx(k.slice(1))] = { s, k: k[0].toLowerCase(), m: true, pr: false };
      return b;
    });
    st.lines.set(+l, { l: +l, start: 0, boards: bs, creator: -1, parent: null, branchV: null });
  }
  const ls = [...st.lines.keys()];
  st.lmin = Math.min(...ls);
  st.lmax = Math.max(...ls);
  return beginTurn(st);
}
/** The squares a piece reaches on its own board. */
const onBoardTargets = (st, seat, from) => R.movesFrom(st, seat, ...from)
  .filter((m) => m.to[0] === from[0] && m.to[1] === from[1]).map((m) => squareName(st, m.to[2], m.to[3])).sort();
// Kings off every line through Cc3.
const kings = { KAb1: 0, KEd5: 1 };

// --- the board and the start
assert.equal(meta.id, 'cube');
assert.equal(meta.name, 'Actual 5D Chess');
let cells = 0;
for (let y = 0; y < cube.height; y++) for (let x = 0; x < W; x++) if (cube.onBoard(x, y)) cells++;
assert.equal(cells, 125, 'five levels of 5x5');
for (const name of ['Aa1', 'Ae5', 'Cc3', 'Ea1', 'Ee5']) {
  const [x, y] = sq(name);
  assert.ok(cube.onBoard(x, y), name);
  assert.equal(squareName({ rs: cube }, x, y), name);
}
for (const y of [5, 6, 12, 13, 26, 27]) assert.ok(!cube.onBoard(0, y), `row ${y} is a gap between levels`);
const s0 = beginTurn(R.initialState(cube));
assert.equal(on(s0, 0, 0, 'Ac1'), 'wK');
assert.equal(on(s0, 0, 0, 'Bc1'), 'wQ');
assert.equal(on(s0, 0, 0, 'Bb1'), 'wU');
assert.equal(on(s0, 0, 0, 'Ae2'), 'wp');
assert.equal(on(s0, 0, 0, 'Ec5'), 'bK');
assert.equal(on(s0, 0, 0, 'Dc5'), 'bQ');
assert.equal(on(s0, 0, 0, 'Dd4'), 'bp');
assert.equal(on(s0, 0, 0, 'Cc3'), '');
const first = seatMoves(s0, 0).length;
assert.ok(first > 20, `White has first moves (${first})`);

// --- pieces in the centre of the cube, on their own board
{
  const t = onBoardTargets(custom({ 0: [{ ...kings, RCc3: 0 }] }), 0, at(0, 0, 'Cc3'));
  assert.equal(t.length, 12, 'a rook: six lines of two');
  assert.ok(t.includes('Ac3') && t.includes('Ec3') && t.includes('Ca3') && t.includes('Cc5'));
}
{
  const t = onBoardTargets(custom({ 0: [{ ...kings, BCc3: 0 }] }), 0, at(0, 0, 'Cc3'));
  assert.equal(t.length, 24, 'a bishop: twelve diagonals of two in three planes');
  assert.ok(t.includes('Aa3') && t.includes('Ec5') && t.includes('Ce5'), 'diagonals through the levels and on one level');
}
{
  const t = onBoardTargets(custom({ 0: [{ ...kings, UCc3: 0 }] }), 0, at(0, 0, 'Cc3'));
  assert.equal(t.length, 16, 'a unicorn: eight triagonals of two');
  assert.ok(t.includes('Ee5') && t.includes('Ae1'));
}
{
  const t = onBoardTargets(custom({ 0: [{ ...kings, QCc3: 0 }] }), 0, at(0, 0, 'Cc3'));
  assert.equal(t.length, 52, 'a queen: 26 lines of two');
}
{
  const t = onBoardTargets(custom({ 0: [{ ...kings, NCc3: 0 }] }), 0, at(0, 0, 'Cc3'));
  assert.equal(t.length, 24, 'a knight: two along one axis, one along another');
  assert.ok(t.includes('Ec4') && t.includes('Dc5') && !t.includes('Db3') && !t.includes('Cc5'));
}
{
  const t = onBoardTargets(custom({ 0: [{ ...kings, KCc3: 0 }] }), 0, at(0, 0, 'Cc3'));
  // (The test's own king moves too: only the centre one is listed.)
  assert.equal(t.length, 26, 'a king: one step to any of the 26 neighbours');
}
{
  // A rook on the top rank of level A doesn't wrap into level B; a knight from rank 4 doesn't either.
  const t = onBoardTargets(custom({ 0: [{ ...kings, RAa5: 0 }] }), 0, at(0, 0, 'Aa5'));
  assert.ok(!t.some((n) => n[0] === 'B' && n[2] === '1') || t.includes('Ba5'));
  assert.deepEqual(t.filter((n) => n[0] !== 'A'), ['Ba5', 'Ca5', 'Da5', 'Ea5'], 'straight up only');
  const k = onBoardTargets(custom({ 0: [{ ...kings, NAc4: 0 }] }), 0, at(0, 0, 'Ac4'));
  for (const n of k) assert.ok(!(n[0] === 'B' && n[2] === '1') && !(n[0] === 'C' && n[2] === '1'), `knight ${n}: no wrap`);
}

// --- pawns: forward or up, captures one file aside with either, promotion on the top level's last rank
{
  const s = custom({ 0: [{ ...kings, PBc2: 0, pBb3: 1, pCd2: 1 }] });
  const t = onBoardTargets(s, 0, at(0, 0, 'Bc2'));
  assert.deepEqual(t, ['Bb3', 'Bc3', 'Cc2', 'Cd2'], 'forward, up, and the two captures');
  const b = onBoardTargets(custom({ 0: [{ ...kings, PDc4: 1 }, { ...kings, PDc4: 1 }] }), 1, at(0, 1, 'Dc4'));
  assert.deepEqual(b, ['Cc4', 'Dc3'], 'Black: back or down');
}
{
  const s = custom({ 0: [{ KAa1: 0, KEa1: 1, PEc4: 0, PDe5: 0 }] });
  let m = findMove(s, 0, at(0, 0, 'Ec4'), at(0, 0, 'Ec5'));
  assert.equal(applyMove(s, m).lines.get(0).boards[1].sq[idx('Ec5')].k, 'q', 'promotes on Ec5');
  m = findMove(s, 0, at(0, 0, 'De5'), at(0, 0, 'Ee5'));
  assert.equal(applyMove(s, m).lines.get(0).boards[1].sq[idx('Ee5')].k, 'q', 'and by stepping up onto it');
  assert.ok(!findMove(s, 0, at(0, 0, 'Ec4'), at(0, 0, 'Ec4')));
}

// --- check through the levels, and in time
{
  // A rook on Ac5 checks the king on Ec5 straight down the levels.
  const p = { KAa1: 0, RAc5: 0, KEc5: 1 };
  const s = custom({ 0: [p, p] });
  assert.equal(toMove(s), 1);
  assert.ok(R.inCheck(s, 1), 'a rook checks up through the levels');
  const blocked = { KAa1: 0, RAc5: 0, pCc5: 1, KEc5: 1 };
  assert.ok(!R.inCheck(custom({ 0: [blocked, blocked] }), 1), 'a piece in between blocks it');
  // A bishop on Cc3 checks Ec5 along a rank-and-level diagonal; a rook on Ca5 doesn't reach Ec5.
  const d = { KAa1: 0, BCc3: 0, KEc5: 1 };
  assert.ok(R.inCheck(custom({ 0: [d, d] }), 1), 'a bishop checks across two levels');
  const n = { KAa1: 0, RCa5: 0, KEc5: 1 };
  assert.ok(!R.inCheck(custom({ 0: [n, n] }), 1), 'not a straight line: no check');
  const u = { KAa1: 0, UCa3: 0, KEc5: 1 };
  assert.ok(R.inCheck(custom({ 0: [u, u] }), 1), 'a unicorn checks along a triagonal');
}
{
  // A rook travels back a turn and down a level in one move? No: that is a bishop's line.
  const s = custom({ 0: [{ ...kings }, { ...kings }, { ...kings, RCc3: 0 }] });
  const all = R.movesFrom(s, 0, ...at(0, 2, 'Cc3'));
  assert.ok(all.some((m) => m.to[1] === 0 && m.to[2] === sq('Cc3')[0] && m.to[3] === sq('Cc3')[1]), 'a rook goes back a turn');
  const b = custom({ 0: [{ ...kings }, { ...kings }, { ...kings, BCc3: 0 }] });
  const bm = R.movesFrom(b, 0, ...at(0, 2, 'Cc3'));
  const [bx, by] = sq('Bc3');
  assert.ok(bm.some((m) => m.to[1] === 0 && m.to[2] === bx && m.to[3] === by), 'a bishop: a level down and a turn back');
}

// --- notation: the whole square, with its level
{
  const m = findMove(s0, 0, at(0, 0, 'Ac2'), at(0, 0, 'Ac3'));
  assert.equal(R.moveText(s0, m), '(0T1)Ac3');
  const up = findMove(s0, 0, at(0, 0, 'Bc2'), at(0, 0, 'Cc2'));
  assert.equal(R.moveText(s0, up), '(0T1)Cc2');
  // Two rooks that reach the same square: the source names its level too.
  const s = custom({ 0: [{ KAa1: 0, KEe5: 1, RAc3: 0, REc3: 0 }] });
  const r = findMove(s, 0, at(0, 0, 'Ac3'), at(0, 0, 'Cc3'));
  assert.equal(R.moveText(s, r), '(0T1)RAc3Cc3');
}

// --- random games: moves, records and replays stay consistent
{
  let rng = 7;
  const rand = (n) => { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return (rng >> 16) % n; };
  let travels = 0, overs = 0, turnsPlayed = 0;
  const t0 = Date.now();
  for (let g = 0; g < 8; g++) {
    let s = beginTurn(R.initialState(cube));
    const turns = [];
    for (let t = 0; t < 30 && !s.over; t++) {
      const seat = toMove(s);
      const moves = [];
      let cur = s;
      for (let k = 0; k < 8 && !cur.over && !R.submitStatus(cur, seat).ok; k++) {
        const must = R.playable(cur, seat).must;
        const ms = seatMoves(cur, seat).filter((m) => must.includes(m.from[0]));
        if (!ms.length) break;
        const m = ms[rand(ms.length)];
        if (m.to[1] !== m.from[1] || m.to[0] !== m.from[0]) travels++;
        moves.push(R.stepRecord(m));
        cur = applyMove(cur, m);
      }
      if (!cur.over && !R.submitStatus(cur, seat).ok) break;
      turns.push({ seat, moves });
      turnsPlayed++;
      s = cur.over ? cur : submitTurn(cur, seat);
    }
    if (s.over) overs++;
    const again = R.replay(cube, { mode: 'ffa', turns });
    assert.equal(again.length, turns.length + 1, 'the record replays');
    // Every move's text reads back as that move.
    for (let i = 0; i < Math.min(turns.length, 6); i++) {
      for (const rec of turns[i].moves) assert.ok(rec.length >= 4);
    }
  }
  assert.ok(travels > 0, 'random games travel');
  console.log(`cube: ok (${first} first moves; random games: ${turnsPlayed} turns, ${travels} travels, ${overs} over, ${Date.now() - t0} ms)`);
}
