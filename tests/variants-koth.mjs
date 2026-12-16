// King of the Hill 5D (static/js/variants/koth/ruleset.js) on the variant core.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { koth, meta, HILL, hillKings } from '../static/js/variants/koth/ruleset.js';

const { beginTurn, applyMove, submitStatus, submitTurn, findMove, toMove } = R;
const W = 8;
const sq = (name) => [koth.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
/** One full turn of `seat`: the moves [[from, to], ...], then the submit (and the next turn start). */
const turn = (st, seat, ...moves) => {
  assert.equal(toMove(st), seat);
  let s = st;
  for (const [f, t] of moves) s = play(s, seat, f, t);
  const status = submitStatus(s, seat);
  assert.ok(status.ok, status.reason);
  return submitTurn(s, seat);
};

/** A custom position: `lines` maps a timeline to its boards from v = 0, each {'Ke4': 0, ...}. */
function custom(lines) {
  const st = R.initialState(koth);
  st.lines = new Map();
  for (const [l, boards] of Object.entries(lines)) {
    const bs = boards.map((pieces) => {
      const b = { sq: new Array(W * W).fill(null), mv: null, pass: false };
      for (const [k, s] of Object.entries(pieces)) b.sq[idx(k.slice(1))] = { s, k: k[0].toLowerCase(), m: true, pr: false };
      return b;
    });
    st.lines.set(+l, { l: +l, start: 0, boards: bs, creator: -1, parent: null, branchV: null });
  }
  const ls = [...st.lines.keys()];
  st.lmin = Math.min(...ls);
  st.lmax = Math.max(...ls);
  return st;
}

// --- meta and the hill
assert.equal(meta.id, 'koth');
assert.equal(koth.id, 'koth');
assert.equal(meta.players, 2);
assert.ok(meta.rules.some(([t, x]) => /hill/i.test(t) && /survive a turn there/i.test(x)));
assert.deepEqual(HILL.map(([x, y]) => koth.files[x] + (y + 1)).sort(), ['d4', 'd5', 'e4', 'e5']);
assert.equal(koth.check, 'next');
assert.equal(koth.stalemate, 'exiled');

// --- reaching the hill does not win at once; holding it through the opponent's turn wins
{
  let s = beginTurn(custom({ 0: [{ Ke3: 0, Kh8: 1 }] }));
  s = turn(s, 0, [at(0, 0, 'e3'), at(0, 0, 'e4')]);
  assert.ok(!s.over, 'reaching the hill does not win');
  assert.equal(toMove(s), 1);
  assert.equal(hillKings(s, 0).length, 1);
  s = turn(s, 1, [at(0, 1, 'h8'), at(0, 1, 'g8')]);
  assert.ok(s.over, 'held through the opponent\'s turn: the game is over');
  assert.deepEqual(s.over.winners, [0]);
  assert.equal(s.over.reason, 'hill');
  assert.equal(s.vars.hill.sq, 'e4');
}

// --- a black king that holds wins too
{
  let s = beginTurn(custom({ 0: [{ Ka1: 0, Kd6: 1 }] }));
  s = turn(s, 0, [at(0, 0, 'a1'), at(0, 0, 'a2')]);
  s = turn(s, 1, [at(0, 1, 'd6'), at(0, 1, 'd5')]);
  assert.ok(!s.over);
  s = turn(s, 0, [at(0, 2, 'a2'), at(0, 2, 'a1')]);
  assert.deepEqual(s.over && s.over.winners, [1]);
}

// --- a check stops the hold; a king driven off the hill does not win
{
  let s = beginTurn(custom({ 0: [{ Ke3: 0, Kh8: 1, Ra1: 1 }] }));
  s = turn(s, 0, [at(0, 0, 'e3'), at(0, 0, 'e4')]);
  s = turn(s, 1, [at(0, 1, 'a1'), at(0, 1, 'a4')]);
  assert.ok(R.inCheck(s, 0), 'white is in check');
  assert.ok(!s.over, 'a king in check on the hill does not win');
  assert.equal(hillKings(s, 0).length, 1, 'the king still stands on e4');
  s = turn(s, 0, [at(0, 2, 'e4'), at(0, 2, 'f3')]);
  assert.equal(hillKings(s, 0).length, 0);
  s = turn(s, 1, [at(0, 3, 'h8'), at(0, 3, 'g8')]);
  assert.ok(!s.over, 'the king driven off the hill does not win');
}

// --- reaching the hill by time travel: not at once, but held it wins
{
  // White king e3 on (0T2w) travels one turn back to e4 on (0T1w): a new timeline whose first
  // board has the king on the hill.
  let s = beginTurn(custom({ 0: [{ Ke2: 0, Kh8: 1 }, { Ke2: 0, Kh8: 1 }, { Ke3: 0, Kh8: 1 }] }));
  const travel = findMove(s, 0, at(0, 2, 'e3'), at(0, 0, 'e4'));
  assert.ok(travel, 'the king travels back onto the hill');
  s = applyMove(s, travel);
  assert.equal(s.lmax, 1, 'a new timeline');
  assert.ok(submitStatus(s, 0).ok);
  s = submitTurn(s, 0);
  assert.ok(!s.over, 'arriving on the hill by travel does not win at once');
  assert.equal(hillKings(s, 0).length, 1);
  // Black must move on the new timeline (the present); the white king on L0 stands on e3.
  s = turn(s, 1, [at(1, 1, 'h8'), at(1, 1, 'g8')]);
  assert.ok(s.over, 'the travelled king held the hill');
  assert.deepEqual(s.over.winners, [0]);
  assert.equal(s.vars.hill.l, 1);
}

// --- inactive timelines do not count; active ones do
{
  // L0..L2 with no negative timeline: L2 is inactive (active range [0, 1]).
  const quiet = { Kh1: 0, Kh8: 1 };
  const hill = { Ke4: 0, Kh8: 1 };
  const inactive = custom({ 0: [quiet], 1: [quiet], 2: [hill] });
  assert.ok(!R.isActive(inactive, 2));
  const s1 = beginTurn(inactive);
  assert.ok(!s1.over, 'a king on the hill of an inactive timeline does not win');
  assert.equal(hillKings(s1, 0).length, 0);
  // With a timeline -1 the range is [-1, 2]: L2 is active and the same king wins.
  const active = custom({ '-1': [quiet], 0: [quiet], 1: [quiet], 2: [hill] });
  assert.ok(R.isActive(active, 2));
  const s2 = beginTurn(active);
  assert.ok(s2.over, 'the same king on an active timeline wins');
  assert.deepEqual(s2.over.winners, [0]);
  // Past boards do not count: the king on the hill at (0T1w) but off it on the latest board.
  const past = beginTurn(custom({ 0: [hill, { Ke3: 0, Kh8: 1 }, { Ke3: 0, Kh8: 1 }] }));
  assert.ok(!past.over, 'a king on the hill of a past board does not win');
  // The opponent's kings do not count for you.
  const theirs = beginTurn(custom({ 0: [{ Kh1: 0, Kd5: 1 }] }));
  assert.ok(!theirs.over, 'Black\'s king on the hill does not win at White\'s turn start');
}

// --- checkmate still wins against a king on the hill
{
  // White's king on d4 is mated (Qd3 guarded by Ke2, Ra5 covers the 5th rank) at its turn start.
  const s = beginTurn(custom({ 0: [{ Kd4: 0, Qd3: 1, Ke2: 1, Ra5: 1 }] }));
  assert.ok(s.over, 'the game ends');
  assert.deepEqual(s.over.winners, [1], 'checkmate, not the hill');
}

// --- random games: every found turn submits, and replaying the record gives the same game
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const key = (s) => JSON.stringify({ l: [...s.lines.values()].map((ln) => [ln.l, ln.start, ln.boards.map((b) => b.sq.map((p) => (p ? p.s + p.k : '')).join())]), a: s.alive, o: s.over });
let travels = 0, branches = 0, hills = 0, overs = 0;
const t0 = Date.now();
for (let g = 0; g < 5; g++) {
  const random = rng(700 + g);
  let s = beginTurn(R.initialState(koth));
  const rec = { turns: [] };
  for (let t = 0; t < 30 && !s.over; t++) {
    const seat = toMove(s);
    const found = R.findLegalTurn(s, seat, { random, budget: 4000 });
    if (found === 'unknown') break;
    assert.ok(Array.isArray(found), 'a legal turn exists');
    let d = s;
    for (const m of found) {
      assert.ok(findMove(d, seat, m.from, m.to), 'the found move is legal');
      if (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]) travels++;
      d = applyMove(d, m);
    }
    if (d.lines.size !== s.lines.size) branches++;
    assert.ok(submitStatus(d, seat).ok, 'the found turn submits');
    rec.turns.push({ seat, moves: found.map(R.stepRecord) });
    s = d.over ? d : submitTurn(d, seat);
  }
  if (s.over) {
    overs++;
    if (s.over.reason === 'hill') hills++;
  }
  const again = R.replay(koth, JSON.parse(JSON.stringify(rec))).at(-1);
  assert.equal(key(again), key(s), 'replay is deterministic');
}
assert.ok(travels > 0 && branches > 0, `random games travel (${travels}) and branch (${branches})`);
console.log(`koth: ok (random games: ${travels} travels, ${branches} branches, ${overs} over, ${hills} by the hill, ${Date.now() - t0} ms)`);
