// Duck 5D chess (static/js/variants/duck/ruleset.js) on the variant core.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { duck, meta, duckIndex } from '../static/js/variants/duck/ruleset.js';

const { beginTurn, applyMove, submitStatus, submitTurn, findMove, movesFrom, toMove, boardAt, placeOptions, place } = R;
const W = 8;
const sq = (name) => [duck.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const DUCK = { s: -1, k: 'd', m: false, pr: false };
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
const put = (st, p) => {
  const s1 = place(st, p);
  assert.ok(s1, `placement ${p}`);
  return s1;
};
const duckOn = (st, l, v) => {
  const i = duckIndex(boardAt(st, l, v));
  return i < 0 ? null : duck.files[i % W] + (Math.floor(i / W) + 1);
};

/**
 * A custom position: `lines` maps a timeline to its boards from v = 0, each {pieces, duck}
 * with pieces as {'Kh1': 0, ...} (square -> seat) and duck a square name or undefined.
 */
function custom(lines) {
  const st = R.initialState(duck);
  st.lines = new Map();
  for (const [l, boards] of Object.entries(lines)) {
    const bs = boards.map(({ pieces, duck: d }) => {
      const b = { sq: new Array(W * W).fill(null), mv: null, pass: false };
      for (const [k, s] of Object.entries(pieces)) b.sq[idx(k.slice(1))] = { s, k: k[0].toLowerCase(), m: true, pr: false };
      if (d) b.sq[idx(d)] = DUCK;
      return b;
    });
    st.lines.set(+l, { l: +l, start: 0, boards: bs, creator: -1, parent: null, branchV: null });
  }
  const ls = [...st.lines.keys()];
  st.lmin = Math.min(...ls);
  st.lmax = Math.max(...ls);
  return st;
}
const kings = { Kh1: 0, Kh8: 1 };

// --- meta
assert.equal(meta.id, 'duck');
assert.equal(meta.players, 2);
assert.ok(meta.rules.length >= 4);
assert.equal(duck.check, 'none');

// --- the first move needs a duck placement before the submit
const s0 = beginTurn(R.initialState(duck));
assert.equal(toMove(s0), 0);
let st = play(s0, 0, at(0, 0, 'e2'), at(0, 0, 'e4'));
assert.equal(st.pending.length, 1, 'one placement for one board');
assert.equal(submitStatus(st, 0).ok, false, 'no submit while the duck waits');
assert.equal(submitStatus(st, 0).reason, 'Place the duck on (0T1b)');
assert.equal(R.seatMoves(st, 0).length, 0, 'no moves while the duck waits');
assert.equal(placeOptions(st).length, 32, 'the first duck goes on any empty square');
assert.equal(place(st, at(0, 1, 'e4')), null, 'not on a piece');
assert.equal(R.moveText(st, { place: at(0, 1, 'e5') }), '@(0T1b)e5');
st = put(st, at(0, 1, 'e5'));
assert.equal(st.pending.length, 0);
assert.equal(duckOn(st, 0, 1), 'e5');
assert.equal(boardAt(st, 0, 1).mv.to.join(), sq('e4').join(), 'the board keeps its move');
assert.deepEqual(submitStatus(st, 0), { ok: true });
st = submitTurn(st, 0);
assert.equal(toMove(st), 1);
// The duck blocks Black's e-pawn; it must move to a different square.
assert.ok(!movesFrom(st, 1, ...at(0, 1, 'e7')).some((m) => m.to[3] === sq('e5')[1]), 'e7-e5 is blocked by the duck');
assert.equal(movesFrom(st, 1, ...at(0, 1, 'e7')).length, 1, 'only e7-e6');
st = play(st, 1, at(0, 1, 'd7'), at(0, 1, 'd5'));
assert.equal(duckOn(st, 0, 2), 'e5', 'the new board starts with the duck copied');
assert.equal(place(st, at(0, 2, 'e5')), null, 'the duck must move to a different square');
assert.ok(!placeOptions(st).some((p) => p[2] === sq('e5')[0] && p[3] === sq('e5')[1]));
assert.equal(placeOptions(st).length, 31, 'every empty square but its own');
st = put(st, at(0, 2, 'c3'));
assert.equal(duckOn(st, 0, 2), 'c3', 'moved, not copied');
assert.equal(boardAt(st, 0, 2).sq.filter((p) => p && p.s === -1).length, 1, 'one duck per board');
assert.equal(duckOn(st, 0, 1), 'e5', 'the past board keeps its duck');
assert.equal(duckOn(st, 0, 0), null, 'the start board has no duck');

// --- the duck blocks sliders in space, time and across timelines, and cannot be captured
{
  const c = beginTurn(custom({ 0: [{ pieces: { Ra1: 0, Nb1: 0, ...kings }, duck: 'a4' }] }));
  const ms = movesFrom(c, 0, ...at(0, 0, 'a1'));
  assert.deepEqual(ms.filter((m) => m.to[2] === 0).map((m) => m.to[3]).sort(), [1, 2], 'the rook stops before the duck');
  const c2 = beginTurn(custom({ 0: [{ pieces: { Ra1: 0, Nb1: 0, ...kings }, duck: 'c3' }] }));
  assert.ok(!movesFrom(c2, 0, ...at(0, 0, 'b1')).some((m) => m.to[2] === 2 && m.to[3] === 2), 'no knight onto the duck');
  assert.equal(findMove(c, 0, at(0, 0, 'a1'), at(0, 0, 'a4')), null, 'no capturing the duck');
  // Pawns: a duck in front stops the push.
  const p = beginTurn(custom({ 0: [{ pieces: { Pe2: 0, ...kings }, duck: 'e3' }] }));
  assert.equal(movesFrom(p, 0, ...at(0, 0, 'e2')).length, 0);
}
{
  // Through time: the rook on (0T3w) a1 goes back along t; the duck on (0T2w) a1 stops it.
  const empty = { pieces: kings };
  const mk = (d) => beginTurn(custom({ 0: [{ ...empty, duck: d }, empty, { ...empty, duck: d }, empty, { pieces: { Ra1: 0, ...kings } }] }));
  const back = (s) => movesFrom(s, 0, ...at(0, 4, 'a1')).filter((m) => m.to[0] === 0 && m.to[1] < 4).map((m) => m.to[1]);
  assert.deepEqual(back(mk(null)).sort(), [0, 2], 'without a duck the rook travels back one and two turns');
  assert.deepEqual(back(mk('a1')), [], 'the duck on (0T2w) a1 blocks the travel and the path beyond');
  // Across timelines: the duck on (+1T1w) a1 stops the rook from L0 going to L+1 and L+2.
  const mk2 = (d) => beginTurn(custom({ 0: [{ pieces: { Ra1: 0, ...kings } }], 1: [{ ...empty, duck: d }], 2: [empty] }));
  const across = (s) => movesFrom(s, 0, ...at(0, 0, 'a1')).filter((m) => m.to[0] > 0).map((m) => m.to[0]);
  assert.deepEqual(across(mk2(null)).sort(), [1, 2]);
  assert.deepEqual(across(mk2('a1')), []);
  // Diagonal in time and space: the bishop on (0T3w) a1 reaches (0T2w) b1 and (0T1w) c1, unless
  // the duck stands on (0T2w) b1.
  const diag = (d) => movesFrom(beginTurn(custom({ 0: [empty, empty, { ...empty, duck: d }, empty, { pieces: { Ba1: 0, ...kings } }] })), 0, ...at(0, 4, 'a1'))
    .filter((m) => m.to[1] < 4 && m.to[3] === 0).map((m) => m.to[1] + ':' + m.to[2]);
  assert.deepEqual(diag(null).sort(), ['0:2', '2:1']);
  assert.deepEqual(diag('b1'), []);
}

// --- a time travel needs two placements; the past keeps its duck
{
  const empty = { pieces: kings };
  let c = beginTurn(custom({ 0: [{ ...empty, duck: 'd4' }, { ...empty, duck: 'd4' }, { pieces: { Ng1: 0, ...kings }, duck: 'd5' }] }));
  const travel = findMove(c, 0, at(0, 2, 'g1'), at(0, 0, 'g3'));
  assert.ok(travel, 'the knight jumps back a turn');
  assert.match(R.moveText(c, travel), />>/);
  c = applyMove(c, travel);
  assert.equal(c.lmax, 1, 'a new timeline');
  assert.equal(c.pending.length, 2, 'two placements: the board left and the board arrived on');
  assert.deepEqual(c.pending.map((p) => [p.l, p.v]), [[0, 3], [1, 1]]);
  assert.equal(duckOn(c, 0, 3), 'd5', 'the board left keeps the duck copied');
  assert.equal(duckOn(c, 1, 1), 'd4', 'the arrival board has the past duck copied');
  assert.equal(submitStatus(c, 0).ok, false);
  c = put(c, at(0, 3, 'a5'));
  assert.equal(submitStatus(c, 0).ok, false, 'one placement is not enough');
  assert.equal(submitStatus(c, 0).reason, 'Place the duck on (+1T1b)');
  assert.equal(place(c, at(1, 1, 'd4')), null, 'the arrival duck must move too');
  c = put(c, at(1, 1, 'f6'));
  assert.equal(c.pending.length, 0);
  assert.equal(duckOn(c, 0, 3), 'a5');
  assert.equal(duckOn(c, 1, 1), 'f6');
  assert.equal(duckOn(c, 0, 0), 'd4', 'the past board keeps its duck');
  assert.equal(duckOn(c, 0, 2), 'd5');
  assert.deepEqual(submitStatus(c, 0), { ok: true });
}

// --- no check: an attacked king may stay; capturing the king wins
{
  let c = beginTurn(custom({ 0: [{ pieces: { Ke1: 0, Ra1: 0, Re8: 1, Kh8: 1 } }] }));
  c = put(play(c, 0, at(0, 0, 'a1'), at(0, 0, 'a2')), at(0, 1, 'c4'));
  assert.deepEqual(submitStatus(c, 0), { ok: true }, 'leaving the king attacked is allowed');
  assert.equal(R.inCheck(c, 0), null);
  c = submitTurn(c, 0);
  assert.ok(!c.over);
  const take = findMove(c, 1, at(0, 1, 'e8'), at(0, 1, 'e1'));
  assert.ok(take && take.cap.k === 'k');
  c = applyMove(c, take);
  assert.ok(c.over, 'capturing the king ends the game');
  assert.deepEqual(c.over.winners, [1]);
  assert.equal(c.pending.length, 0, 'no duck after the winning capture');
  assert.deepEqual(submitStatus(c, 1), { ok: true });
}

// --- random games: every found turn submits, and replaying the record gives the same game
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const key = (s) => JSON.stringify({ l: [...s.lines.values()].map((ln) => [ln.l, ln.start, ln.boards.map((b) => b.sq.map((p) => (p ? p.s + p.k : '')).join())]), a: s.alive, o: s.over });
let travels = 0, branches = 0, places = 0, overs = 0;
const t0 = Date.now();
for (let g = 0; g < 12; g++) {
  const random = rng(500 + g);
  let s = beginTurn(R.initialState(duck));
  const rec = { turns: [] };
  for (let t = 0; t < 40 && !s.over; t++) {
    const seat = toMove(s);
    const turn = R.findLegalTurn(s, seat, { random, budget: 4000 });
    if (turn === 'unknown') break;
    assert.ok(Array.isArray(turn), 'a legal turn exists');
    let d = s;
    for (const m of turn) {
      if (m.place) {
        places++;
        d = place(d, m.place);
        assert.ok(d, 'the found placement is legal');
      } else {
        assert.equal(d.pending.length, 0, 'placements come before the next move');
        assert.ok(findMove(d, seat, m.from, m.to), 'the found move is legal');
        if (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]) travels++;
        d = applyMove(d, m);
      }
    }
    if (d.lines.size !== s.lines.size) branches++;
    assert.ok(submitStatus(d, seat).ok, 'the found turn submits');
    rec.turns.push({ seat, moves: turn.map(R.stepRecord) });
    s = d.over ? d : submitTurn(d, seat);
  }
  if (s.over) overs++;
  const again = R.replay(duck, JSON.parse(JSON.stringify(rec))).at(-1);
  assert.equal(key(again), key(s), 'replay is deterministic');
  // Every board but the very first has exactly one duck.
  for (const ln of s.lines.values()) {
    ln.boards.forEach((b, j) => {
      const n = b.sq.filter((p) => p && p.s === -1).length;
      assert.equal(n, ln.l === 0 && j === 0 ? 0 : 1, `one duck on (${ln.l}, ${ln.start + j})`);
    });
  }
}
assert.ok(travels > 0 && branches > 0, `random games travel (${travels}) and branch (${branches})`);
console.log(`duck: ok (random games: ${places} ducks, ${travels} travels, ${branches} branches, ${overs} king captures, ${Date.now() - t0} ms)`);
