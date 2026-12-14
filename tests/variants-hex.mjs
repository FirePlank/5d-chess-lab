// Hex 5D (static/js/variants/hex/ruleset.js): Gliński's hexagonal chess on the variant core.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { hex, meta, geo, rankOf } from '../static/js/variants/hex/ruleset.js';

const { beginTurn, applyMove, findMove, boardAt, seatMoves, submitTurn, toMove, squareName } = R;
const W = hex.width;
/** Square [x, y] of a name like 'f6'. */
const sq = (name) => {
  const x = hex.files.indexOf(name[0]);
  const r = Number(name.slice(1));
  return [x, r - 1 + Math.max(0, x - 5) + 1];
};
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
const on = (st, l, v, name) => {
  const p = boardAt(st, l, v).sq[idx(name)];
  return p ? 'wb'[p.s] + (p.k === 'p' ? 'p' : p.k.toUpperCase()) : '';
};
/** A custom position: `lines` maps a timeline to its boards from v = 0, each {'Kg1': 0, ...}. */
function custom(lines) {
  const st = R.initialState(hex);
  st.lines = new Map();
  for (const [l, boards] of Object.entries(lines)) {
    const bs = boards.map((pieces) => {
      const b = { sq: new Array(W * hex.height).fill(null), mv: null, pass: false };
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
const targets = (st, seat, from) => R.movesFrom(st, seat, ...from).map((m) => (m.to[0] === from[0] && m.to[1] === from[1] ? squareName(st, m.to[2], m.to[3]) : `${m.to[0]}:${m.to[1]}:${squareName(st, m.to[2], m.to[3])}`)).sort();
const kings = { Kg1: 0, Kg10: 1 };

// --- the board, the start, and Gliński's 51 first moves
assert.equal(meta.id, 'hex');
let cells = 0;
for (let y = 0; y < hex.height; y++) for (let x = 0; x < W; x++) if (hex.onBoard(x, y)) cells++;
assert.equal(cells, 91);
for (const [name, rank] of [['a1', 1], ['a6', 6], ['f11', 11], ['l6', 6], ['l1', 1], ['g10', 10]]) {
  const [x, y] = sq(name);
  assert.ok(hex.onBoard(x, y), name);
  assert.equal(rankOf(x, y), rank);
  assert.equal(squareName({ rs: hex }, x, y), name);
}
for (const name of ['a7', 'l7', 'f12', 'g11']) assert.ok(!hex.onBoard(...sq(name)), `${name} is off the board`);
const s0 = beginTurn(R.initialState(hex));
assert.equal(on(s0, 0, 0, 'g1'), 'wK');
assert.equal(on(s0, 0, 0, 'e1'), 'wQ');
assert.equal(on(s0, 0, 0, 'f3'), 'wB');
assert.equal(on(s0, 0, 0, 'g10'), 'bK');
assert.equal(on(s0, 0, 0, 'e10'), 'bQ');
assert.equal(on(s0, 0, 0, 'f11'), 'bB');
assert.equal(on(s0, 0, 0, 'k7'), 'bp');
assert.equal(seatMoves(s0, 0).length, 51, 'Gliński\'s hexagonal chess has 51 first moves');

// --- pieces on the board
{
  const s = custom({ 0: [{ ...kings, Nf6: 0 }] });
  assert.equal(targets(s, 0, at(0, 0, 'f6')).filter((t) => !t.includes(':')).length, 12, 'a knight in the centre has 12 cells');
  assert.deepEqual(targets(s, 0, at(0, 0, 'f6')).filter((t) => !t.includes(':')),
    ['c4', 'c5', 'd3', 'd7', 'e3', 'e8', 'g3', 'g8', 'h3', 'h7', 'i4', 'i5']);
}
{
  const s = custom({ 0: [{ ...kings, Rf6: 0 }] });
  // Six lines: up to f11 (5), down to f1 (5), and four slanted to the edges.
  assert.equal(targets(s, 0, at(0, 0, 'f6')).length, 30, 'a rook in the centre: 6 lines of 5');
}
{
  const s = custom({ 0: [{ ...kings, Bf6: 0 }] });
  const t = targets(s, 0, at(0, 0, 'f6'));
  assert.deepEqual(t, ['b4', 'd2', 'd5', 'd8', 'e4', 'e7', 'g4', 'g7', 'h2', 'h5', 'h8', 'k4'], 'the six corner directions');
  // A bishop keeps its colour on the board: (x + y) % 3 of the storage lattice.
  const colour = ([x, y]) => (x + y) % 3;
  for (const name of t) assert.equal(colour(sq(name)), colour(sq('f6')));
}

// --- pawns: forward on the file, double from any home cell, captures at 60 degrees, en passant
{
  // White's pawn on e4 captures at 60 degrees forward: d4 and f5 (the ranks bend at the f file).
  const s = custom({ 0: [{ ...kings, Pe4: 0, Pd4: 1, Pe6: 1 }] });
  const t = targets(s, 0, at(0, 0, 'e4'));
  assert.ok(t.includes('e5'), 'one forward');
  assert.ok(!t.includes('e6'), 'blocked two forward');
  assert.ok(t.includes('d4'), 'captures up-left');
  assert.ok(!t.includes('f5'), 'f5 is empty: no capture');
}
{
  // Gliński: a pawn on another of its side's pawn cells (here e4, reached by a capture) may
  // still step two.
  const s = custom({ 0: [{ ...kings, Pe4: 0 }] });
  assert.ok(targets(s, 0, at(0, 0, 'e4')).includes('e6'));
  const s2 = custom({ 0: [{ ...kings, Pe5: 0 }] });
  assert.ok(!targets(s2, 0, at(0, 0, 'e5')).includes('e7'), 'not from other cells');
}
{
  // En passant: Black's d7 pawn steps two to d5, crossing d6, the capture cell of White's e6 pawn.
  let s = custom({ 0: [{ ...kings, Pe6: 0, Pd7: 1 }, { ...kings, Pe6: 0, Pd7: 1 }] });
  s = play(s, 1, at(0, 1, 'd7'), at(0, 1, 'd5'));
  s = submitTurn(s, 1);
  const m = findMove(s, 0, at(0, 2, 'e6'), at(0, 2, 'd6'));
  assert.ok(m && m.ep, 'en passant onto the crossed cell');
  s = applyMove(s, m);
  assert.equal(on(s, 0, 3, 'd5'), '', 'the pawn that stepped two is taken');
  assert.equal(on(s, 0, 3, 'd6'), 'wp');
}
{
  const s = custom({ 0: [{ ...kings, Pa5: 0, Pl2: 1 }] });
  const m = findMove(s, 0, at(0, 0, 'a5'), at(0, 0, 'a6'));
  assert.equal(applyMove(s, m).lines.get(0).boards[1].sq[idx('a6')].k, 'q', 'promotes at the top of its file (a6)');
}

// --- through time: a bishop changes colour by travelling; rooks, knights and pawns too
{
  const s = custom({ 0: [{ ...kings }, { ...kings }, { ...kings, Bf6: 0 }] });
  // v = 2 is White's: one edge step and one step back in time lands on another colour.
  const t = targets(s, 0, at(0, 2, 'f6'));
  assert.ok(t.includes('0:0:f7'), 'edge step + a turn back');
  const colour = ([x, y]) => (x + y) % 3;
  assert.notEqual(colour(sq('f7')), colour(sq('f6')));
  assert.ok(!t.includes('0:0:f6'), 'a turn back alone is a rook move');
  const r = custom({ 0: [{ ...kings }, { ...kings }, { ...kings, Rf6: 0 }] });
  assert.ok(targets(r, 0, at(0, 2, 'f6')).includes('0:0:f6'), 'a rook goes back a turn');
}

// --- check and checkmate, stalemate
{
  // The black king on g10 is attacked by the rook on g1's file: White to move captures it? No:
  // Black, to move, is in check and must answer.
  const s = custom({ 0: [{ Kg1: 0, Rg5: 0, Kg10: 1 }, { Kg1: 0, Rg5: 0, Kg10: 1 }] });
  assert.equal(toMove(s), 1);
  assert.ok(R.inCheck(s, 1), 'the rook checks along the file');
}
{
  // Black's king on l1, White's king on i3 and queen on b1: Black has no move and is not in
  // check. The stalemate wins for White.
  const pos = { Ki3: 0, Qb1: 0, Kl1: 1 };
  const s = custom({ 0: [pos, pos] });
  assert.deepEqual(s.over && s.over.winners, [0]);
  assert.equal(s.over.reason, 'stalemate');
  // Checkmate: the queen on a1 takes away l1's last cell and checks it.
  const m = custom({ 0: [{ Ki3: 0, Qa1: 0, Kl1: 1 }, { Ki3: 0, Qa1: 0, Kl1: 1 }] });
  assert.equal(m.over.reason, 'checkmate');
  assert.deepEqual(m.over.winners, [0]);
}

// --- random games: moves, records and replays stay consistent
{
  let rng = 11;
  const rand = (n) => { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return (rng >> 16) % n; };
  let travels = 0;
  for (let g = 0; g < 10; g++) {
    let s = beginTurn(R.initialState(hex));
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
      s = cur.over ? cur : submitTurn(cur, seat);
    }
    const again = R.replay(hex, { mode: 'ffa', turns });
    assert.equal(again.length, turns.length + 1, 'the record replays');
  }
  assert.ok(travels > 0, 'random games travel');
  console.log(`hex: ok (${travels} travels in random games)`);
}
