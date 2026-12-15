// Crazyhouse 5D (static/js/variants/crazyhouse/ruleset.js) on the variant core.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { crazyhouse, meta } from '../static/js/variants/crazyhouse/ruleset.js';

const { beginTurn, applyMove, submitStatus, submitTurn, findMove, toMove, boardAt, extraMovesOn } = R;
const W = 8;
const hand = (st, seat) => crazyhouse.hooks.hand(st, seat);
const handStr = (st, seat) => hand(st, seat).map(({ k, n }) => k + n).join(' ');
const sq = (name) => [crazyhouse.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
const dropOf = (st, seat, k, p) => extraMovesOn(st, seat, p[0], p[1]).find((m) => m.drop === k && m.to[2] === p[2] && m.to[3] === p[3]) || null;
const drop = (st, seat, k, p) => {
  const m = dropOf(st, seat, k, p);
  assert.ok(m, `drop ${k}@${p}`);
  return applyMove(st, m);
};

/**
 * A custom position: `lines` maps a timeline to its boards from v = 0, each {'Kh1': 0, ...}
 * (square -> seat; a lowercase-prefixed '=Q' suffix marks a promoted piece: 'Qd4=': 1);
 * `hands` the two hands as {p, n, ...}.
 */
function custom(lines, hands = [{}, {}]) {
  const st = R.initialState(crazyhouse);
  st.lines = new Map();
  for (const [l, boards] of Object.entries(lines)) {
    const bs = boards.map((pieces) => {
      const b = { sq: new Array(W * W).fill(null), mv: null, pass: false };
      for (const [k, s] of Object.entries(pieces)) b.sq[idx(k.slice(1, 3))] = { s, k: k[0].toLowerCase(), m: true, pr: k.endsWith('=') };
      return b;
    });
    st.lines.set(+l, { l: +l, start: 0, boards: bs, creator: -1, parent: null, branchV: null });
  }
  const ls = [...st.lines.keys()];
  st.lmin = Math.min(...ls);
  st.lmax = Math.max(...ls);
  st.vars = { hands: hands.map((h) => ({ p: 0, n: 0, b: 0, r: 0, q: 0, ...h })) };
  return st;
}
const kings = { Kh1: 0, Kh8: 1 };

// --- meta and the start
assert.equal(meta.id, 'crazyhouse');
assert.equal(meta.players, 2);
assert.ok(meta.rules.length >= 4);
assert.equal(crazyhouse.check, 'next');
{
  const s0 = beginTurn(R.initialState(crazyhouse));
  assert.deepEqual(hand(s0, 0), []);
  assert.deepEqual(s0.vars.hands, [{ p: 0, n: 0, b: 0, r: 0, q: 0 }, { p: 0, n: 0, b: 0, r: 0, q: 0 }]);
  assert.deepEqual(extraMovesOn(s0, 0, 0, 0), [], 'nothing to drop with an empty hand');
}

// --- only captures on active timelines fill a hand (games from before the rule count them all)
{
  const pos = (rs) => {
    const b = { Ra1: 0, Na8: 1, ...kings };
    const st = custom({ 0: [b], 1: [b], 2: [b] });
    st.rs = rs;
    return beginTurn(st);
  };
  const c = pos(crazyhouse);
  assert.ok(R.isActive(c, 1) && !R.isActive(c, 2), 'timeline 2 is inactive (three timelines, all on one side)');
  assert.equal(handStr(play(c, 0, at(1, 0, 'a1'), at(1, 0, 'a8')), 0), 'n1', 'a capture on an active timeline counts');
  assert.equal(handStr(play(c, 0, at(2, 0, 'a1'), at(2, 0, 'a8')), 0), '', 'a capture on an inactive timeline adds nothing');
  const old = R.rulesAt(crazyhouse, Date.parse(crazyhouse.activeHandsFrom) - 1);
  assert.equal(old.activeHands, false);
  assert.equal(handStr(play(pos(old), 0, at(2, 0, 'a1'), at(2, 0, 'a8')), 0), 'n1', 'an older game counts every capture');
  assert.equal(R.rulesAt(crazyhouse, Date.parse(crazyhouse.activeHandsFrom)).activeHands, true);
}
// The exiled-kings rule (the core's verdict is checked against Kairos by variants-classic): from
// exiledFrom on, in every two-player variant whose stalemate was a draw; older games keep the draw.
{
  const { atomic } = await import('../static/js/variants/atomic/ruleset.js');
  const { fog } = await import('../static/js/variants/fog/ruleset.js');
  const { koth } = await import('../static/js/variants/koth/ruleset.js');
  const { spell } = await import('../static/js/variants/spell/ruleset.js');
  const { bughouse } = await import('../static/js/variants/bughouse/ruleset.js');
  for (const rs of [crazyhouse, atomic, fog, koth, spell, bughouse]) {
    const t = Date.parse(rs.exiledFrom);
    assert.equal(R.rulesAt(rs, t).stalemate, 'exiled', rs.id);
    assert.equal(R.rulesAt(rs, t - 1).stalemate, 'draw', `${rs.id}: an older game`);
  }
}

// --- captures fill the capturer's hand; a promoted piece goes in as a pawn
{
  let c = beginTurn(custom({ 0: [{ Ra1: 0, Na8: 1, Qd1: 0, 'Qd8=': 1, ...kings }] }));
  const before = c;
  c = play(c, 0, at(0, 0, 'a1'), at(0, 0, 'a8'));
  assert.equal(handStr(c, 0), 'n1', 'the knight joins White\'s hand');
  assert.equal(handStr(c, 1), '');
  assert.equal(handStr(before, 0), '', 'the position before is unchanged');
  assert.notEqual(c.vars.hands, before.vars.hands, 'hands are replaced, not mutated');
  const c2 = play(beginTurn(custom({ 0: [{ Ra1: 0, Na8: 1, Qd1: 0, 'Qd8=': 1, ...kings }] })), 0, at(0, 0, 'd1'), at(0, 0, 'd8'));
  assert.equal(handStr(c2, 0), 'p1', 'a captured promoted queen goes in as a pawn');
  // Black's captures go to Black's hand.
  let b = beginTurn(custom({ 0: [{ Kh1: 0, Pa2: 0 }, { Kh1: 0, Pa3: 0, Kh8: 1, Rb3: 1 }] }));
  assert.equal(toMove(b), 1);
  b = play(b, 1, at(0, 1, 'b3'), at(0, 1, 'a3'));
  assert.equal(handStr(b, 1), 'p1');
  assert.equal(handStr(b, 0), '');
}

// --- a drop uses the hand and is the board's move
{
  let c = beginTurn(custom({ 0: [{ ...kings }] }, [{ n: 2, p: 1 }, { q: 1 }]));
  const ds = extraMovesOn(c, 0, 0, 0);
  assert.equal(ds.filter((m) => m.drop === 'n').length, 62, 'a knight onto any empty square');
  assert.equal(ds.filter((m) => m.drop === 'p').length, 62 - 16 + 2, 'pawns: not on ranks 1 and 8 (h1, h8 hold the kings)');
  assert.ok(!ds.some((m) => m.drop === 'q'), 'only White\'s own hand');
  assert.equal(R.moveText(c, dropOf(c, 0, 'n', at(0, 0, 'e5'))), '(0T1)N@e5');
  c = drop(c, 0, 'n', at(0, 0, 'e5'));
  assert.equal(handStr(c, 0), 'p1 n1');
  const b1 = boardAt(c, 0, 1);
  assert.deepEqual(b1.sq[idx('e5')], { s: 0, k: 'n', m: true, pr: false });
  assert.deepEqual(b1.mv.to, sq('e5'));
  assert.equal(b1.mv.from, null);
  assert.equal(boardAt(c, 0, 0).sq[idx('e5')], null, 'the old board is unchanged');
  assert.deepEqual(submitStatus(c, 0), { ok: true }, 'the drop was the board\'s move');
  assert.deepEqual(extraMovesOn(c, 0, 0, 0), [], 'no second drop on the board already played');
  c = submitTurn(c, 0);
  assert.equal(toMove(c), 1);
  assert.ok(extraMovesOn(c, 1, 0, 1).some((m) => m.drop === 'q'), 'Black drops its queen next');
  c = drop(c, 1, 'q', at(0, 1, 'a2'));
  assert.equal(handStr(c, 1), '');
  // A pawn dropped on its second rank may step two; one dropped higher may not.
  c = submitTurn(c, 1);
  const two = drop(c, 0, 'p', at(0, 2, 'c2'));
  assert.equal(boardAt(two, 0, 3).sq[idx('c2')].m, false);
  const three = drop(c, 0, 'p', at(0, 2, 'c3'));
  assert.equal(boardAt(three, 0, 3).sq[idx('c3')].m, true);
  assert.equal(handStr(two, 0), 'n1');
}

// --- no pawn drops on the first or last rank (for either side)
{
  const c = beginTurn(custom({ 0: [{ ...kings }, { ...kings }] }, [{ p: 1 }, { p: 1 }]));
  assert.equal(toMove(c), 1);
  const ds = extraMovesOn(c, 1, 0, 1);
  assert.ok(ds.length > 0);
  assert.ok(ds.every((m) => m.to[3] !== 0 && m.to[3] !== 7), 'Black: not on rank 1 or 8');
  assert.equal(dropOf(c, 1, 'p', at(0, 1, 'a1')), null);
  assert.equal(dropOf(c, 1, 'p', at(0, 1, 'a8')), null);
  assert.ok(dropOf(c, 1, 'p', at(0, 1, 'a7')));
  assert.throws(() => R.playStep(c, 1, [...at(0, 1, 'a1'), 'p']), /Illegal drop/);
}

// --- a drop can block check: with something to drop on the back rank it is not mate
{
  // Back-rank check: Ra1+ against Kh1 behind its pawns; nothing can capture or block on the board.
  const pos = { Kh1: 0, Pg2: 0, Ph2: 0, Ra1: 1, Kh8: 1 };
  const mated = beginTurn(custom({ 0: [pos] }));
  assert.ok(mated.over, 'no hand: checkmate');
  assert.deepEqual(mated.over.winners, [1]);
  const pawnOnly = beginTurn(custom({ 0: [pos] }, [{ p: 3 }, {}]));
  assert.ok(pawnOnly.over, 'a pawn cannot be dropped on rank 1: still mate');
  let c = beginTurn(custom({ 0: [pos] }, [{ n: 1 }, {}]));
  assert.ok(!c.over, 'a knight in hand saves the king');
  assert.ok(R.inCheck(c, 0), 'in check');
  const turn = R.findLegalTurn(c, 0);
  assert.ok(Array.isArray(turn) && turn.length === 1 && turn[0].drop === 'n' && turn[0].to[3] === 0, 'the only turns drop on rank 1');
  // A drop that does not block is refused at submit; a blocking one submits.
  const bad = drop(c, 0, 'n', at(0, 0, 'e4'));
  assert.equal(submitStatus(bad, 0).ok, false);
  const good = drop(c, 0, 'n', at(0, 0, 'e1'));
  assert.deepEqual(submitStatus(good, 0), { ok: true });
  c = submitTurn(good, 0);
  assert.ok(!c.over);
  assert.equal(toMove(c), 1);
}

// --- one hand for two boards: a knight blocks one back-rank check, not two
{
  // L0 and L+1 both active, both White's to move, both with Ra1+ against Kh1 behind its pawns.
  const pos = { Kh1: 0, Pg2: 0, Ph2: 0, Ra1: 1, Kh8: 1 };
  const one = beginTurn(custom({ 0: [pos], 1: [pos] }, [{ n: 1 }, {}]));
  assert.ok(one.over, 'one knight for two checks: mate (the search must not drop it twice)');
  const two = beginTurn(custom({ 0: [pos], 1: [pos] }, [{ n: 2 }, {}]));
  assert.ok(!two.over, 'two knights block both');
  const turn = R.findLegalTurn(two, 0);
  assert.ok(Array.isArray(turn) && turn.length === 2 && turn.every((m) => m.drop === 'n'));
}

// --- drops onto boards that are not the seat's latest boards are refused
{
  // L0 has boards v = 0..2 (White's latest is v = 2); L+1 ends on v = 1 (Black's board).
  const st0 = custom({ 0: [{ ...kings }, { ...kings }, { ...kings }] }, [{ n: 1 }, { n: 1 }]);
  st0.lines.set(1, { l: 1, start: 1, boards: [{ sq: boardAt(st0, 0, 1).sq.slice(), mv: null, pass: false }], creator: 1, parent: 0, branchV: 0 });
  st0.lmax = 1;
  const c = beginTurn(st0);
  assert.equal(toMove(c), 1, 'Black: L+1 ends on its board');
  assert.ok(extraMovesOn(c, 1, 1, 1).length > 0, 'Black drops on its latest board');
  assert.deepEqual(extraMovesOn(c, 1, 0, 1), [], 'not on a past board (no drops into history)');
  assert.deepEqual(extraMovesOn(c, 1, 0, 0), [], 'not on a past board of the other seat');
  assert.deepEqual(extraMovesOn(c, 1, 0, 2), [], 'not on the other seat\'s latest board');
  assert.deepEqual(extraMovesOn(c, 1, 5, 1), [], 'not on a missing timeline');
  assert.throws(() => R.playStep(c, 1, [...at(0, 1, 'e4'), 'n']), /Illegal drop/);
  assert.equal(R.seatMoves(c, 1).filter((m) => m.drop).every((m) => m.to[0] === 1 && m.to[1] === 1), true);
}

// --- branching copies pieces but fills no hand; a capture on a past board fills it once
{
  // White's knight on (0T2w) g1 jumps back to (0T1w) g3: a new timeline with every piece copied.
  const base = { Kh1: 0, Kh8: 1, Pa7: 1, Pb7: 1 };
  const c = beginTurn(custom({ 0: [{ ...base }, { ...base }, { ...base, Ng1: 0 }] }));
  const t = applyMove(c, findMove(c, 0, at(0, 2, 'g1'), at(0, 0, 'g3')));
  assert.equal(t.lmax, 1, 'a new timeline');
  assert.equal(handStr(t, 0), '', 'copies are not captures');
  assert.equal(handStr(t, 1), '');
  const c2 = beginTurn(custom({ 0: [{ ...base, Ng3: 1 }, { ...base, Ng3: 1 }, { ...base, Ng1: 0, Ng3: 1 }] }));
  const t2 = applyMove(c2, findMove(c2, 0, at(0, 2, 'g1'), at(0, 0, 'g3')));
  assert.equal(handStr(t2, 0), 'n1', 'the knight taken on the past board counts once');
}

// --- random games: every found turn submits, and replaying the record gives the same game
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const key = (s) => JSON.stringify({ l: [...s.lines.values()].map((ln) => [ln.l, ln.start, ln.boards.map((b) => b.sq.map((p) => (p ? p.s + p.k + (p.m ? 1 : 0) : '')).join())]), a: s.alive, o: s.over, h: s.vars.hands });
// Half the games start with pieces in hand (a test ruleset), so that drops are frequent.
const stocked = { ...crazyhouse, initVars: (n) => ({ hands: Array.from({ length: n }, () => ({ p: 2, n: 1, b: 1, r: 1, q: 0 })) }) };
const opts = { budget: 4000 };
let drops = 0, captures = 0, travels = 0, branches = 0, overs = 0, searches = 0, worst = 0, total = 0;
const t0 = Date.now();
for (let g = 0; g < 8; g++) {
  const rs = g % 2 ? stocked : crazyhouse;
  const random = rng(900 + g);
  let s = beginTurn(R.initialState(rs), opts);
  const rec = { turns: [] };
  for (let t = 0; t < 30 && !s.over; t++) {
    const seat = toMove(s);
    const ts = performance.now();
    const turn = R.findLegalTurn(s, seat, { random, budget: 4000 });
    const dt = performance.now() - ts;
    searches++; total += dt; worst = Math.max(worst, dt);
    if (turn === 'unknown') break;
    assert.ok(Array.isArray(turn), 'a legal turn exists');
    let d = s;
    for (const m of turn) {
      if (m.drop) {
        drops++;
        assert.ok(dropOf(d, seat, m.drop, m.to), 'the found drop is legal');
      } else {
        assert.ok(findMove(d, seat, m.from, m.to), 'the found move is legal');
        if (m.cap) captures++;
        if (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]) travels++;
      }
      const before = d.vars.hands[seat];
      d = applyMove(d, m);
      if (m.drop) assert.equal(d.vars.hands[seat][m.drop], before[m.drop] - 1);
    }
    if (d.lines.size !== s.lines.size) branches++;
    assert.ok(submitStatus(d, seat).ok, 'the found turn submits');
    rec.turns.push({ seat, moves: turn.map(R.stepRecord) });
    s = d.over ? d : submitTurn(d, seat, opts);
  }
  if (s.over) overs++;
  for (const h of s.vars.hands) for (const n of Object.values(h)) assert.ok(n >= 0);
  const again = R.replay(rs, JSON.parse(JSON.stringify(rec)), opts).at(-1);
  assert.equal(key(again), key(s), 'replay is deterministic');
}
assert.ok(drops > 0 && captures > 0, `random games capture (${captures}) and drop (${drops})`);
assert.ok(rec5(), 'drops record as [l, v, x, y, kind]');
function rec5() {
  const c = beginTurn(custom({ 0: [{ ...kings }] }, [{ r: 1 }, {}]));
  return JSON.stringify(R.stepRecord(dropOf(c, 0, 'r', at(0, 0, 'd4')))) === JSON.stringify([0, 0, 3, 3, 'r']);
}
console.log(`crazyhouse: ok (random games: ${captures} captures, ${drops} drops, ${travels} travels, ${branches} branches, ${overs} ended; `
  + `search ${(total / searches).toFixed(1)} ms mean, ${worst.toFixed(0)} ms worst over ${searches}; ${Date.now() - t0} ms)`);
