// Four-player 5D chess (static/js/variants/four/ruleset.js) on the variant core.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { four } from '../static/js/variants/four/ruleset.js';

const { beginTurn, applyMove, submitStatus, submitTurn, findMove, movesFrom, toMove, presentV, playable, boardAt } = R;
const initialState = (mode) => R.initialState(four, mode);
const onBoard = (x, y) => x >= 0 && y >= 0 && x < 14 && y < 14 && four.onBoard(x, y);
const sqIndex = (x, y) => y * 14 + x;
const sq = (name) => [four.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const seatMoves = (st, seat) => R.seatMoves(st, seat);

/** A one-board position at Red's turn: pieces as {'Kh1': 0, ...} (square -> seat). */
function custom(pieces, mode = 'ffa', moved = true) {
  const st = initialState(mode);
  const b = { sq: new Array(14 * 14).fill(null), mv: null, pass: false };
  for (const [k, s] of Object.entries(pieces)) {
    const [x, y] = sq(k.slice(1));
    b.sq[sqIndex(x, y)] = { s, k: k[0].toLowerCase(), m: moved, pr: false };
  }
  st.lines.set(0, { ...st.lines.get(0), boards: [b] });
  return st;
}
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
const at = (l, v, name) => [l, v, ...sq(name)];

// --- the board and the start
let n = 0;
for (let y = 0; y < 14; y++) for (let x = 0; x < 14; x++) if (onBoard(x, y)) n++;
assert.equal(n, 160, 'the cross has 160 squares');
const s0 = beginTurn(initialState());
const b0 = boardAt(s0, 0, 0);
assert.equal(b0.sq.filter(Boolean).length, 64);
const piece = (b, name) => b.sq[sqIndex(...sq(name))];
assert.deepEqual([piece(b0, 'h1').k, piece(b0, 'h1').s, piece(b0, 'g1').k], ['k', 0, 'q']);
assert.deepEqual([piece(b0, 'a7').k, piece(b0, 'a8').k, piece(b0, 'a7').s], ['k', 'q', 1]);
assert.deepEqual([piece(b0, 'g14').k, piece(b0, 'h14').k, piece(b0, 'g14').s], ['k', 'q', 2]);
assert.deepEqual([piece(b0, 'n8').k, piece(b0, 'n7').k, piece(b0, 'n8').s], ['k', 'q', 3]);
assert.equal(toMove(s0), 0, 'Red moves first');
assert.equal(seatMoves(s0, 0).length, 20, 'Red has 20 first moves');
for (let s = 1; s < 4; s++) assert.equal(seatMoves(s0, s).length, 0, 'only the seat to move has moves');

// --- turn order and the present
let st = s0;
const opening = [
  [0, at(0, 0, 'h2'), at(0, 0, 'h4')],
  [1, at(0, 1, 'b7'), at(0, 1, 'd7')],
  [2, at(0, 2, 'g13'), at(0, 2, 'g11')],
  [3, at(0, 3, 'm8'), at(0, 3, 'k8')],
];
for (const [seat, f, t] of opening) {
  assert.equal(toMove(st), seat);
  assert.equal(submitStatus(st, seat).ok, false, 'a turn needs its must-move board');
  st = play(st, seat, f, t);
  assert.deepEqual(submitStatus(st, seat), { ok: true });
  st = submitTurn(st, seat);
}
assert.equal(presentV(st), 4);
assert.equal(toMove(st), 0, 'back to Red');
assert.equal(R.boardName(st, 0, 4), '(0T2r)');

// --- time travel: a knight back one round branches; Red's timelines go to L+1
st = play(st, 0, at(0, 4, 'e1'), at(0, 4, 'f3'));
st = submitTurn(st, 0);
st = play(st, 1, at(0, 5, 'a5'), at(0, 5, 'c4'));
st = submitTurn(st, 1);
st = play(st, 2, at(0, 6, 'j14'), at(0, 6, 'i12'));
st = submitTurn(st, 2);
st = play(st, 3, at(0, 7, 'n10'), at(0, 7, 'l9'));
st = submitTurn(st, 3);
// Red's knight on f3 (T3r) jumps one round back (to T2r, empty f3 there... e.g. to f1 two
// squares back is a knight move in (y, t): y-2, t-1? Knight moves are 2+1 on two axes: t-1 and
// y-2 lands on (0T2r) f1.
const travel = movesFrom(st, 0, ...at(0, 8, 'f3')).find((m) => m.to[1] === 4 && m.to[0] === 0);
assert.ok(travel, 'the knight can go back in time');
const st2 = applyMove(st, travel);
assert.equal(st2.lmax, 1, 'Red branches to L+1');
assert.equal(st2.lines.get(1).creator, 0);
assert.equal(st2.lines.get(1).start, travel.to[1] + 1);
assert.equal(toMove(st2), 1, 'the present moved back to the new timeline, where Blue is to move');
assert.equal(submitStatus(st2, 0).ok, true, 'leaving L0 for the past is a complete turn');
assert.match(R.moveText(st, travel), />>/);
const st3 = submitTurn(st2, 0);
assert.equal(toMove(st3), 1);
assert.deepEqual(playable(st3, 1).must, [1], 'Blue must move on the new timeline');
assert.deepEqual(playable(st3, 1).may, [0], 'and may move on L0');

// --- check: the next player's capture forbids the submit; others' attacks are threats
{
  // Red's rook on h2 shields its king from Blue's rook on h7... Blue is next (seat 1).
  const kings = { Ka7: 1, Kg14: 2, Kn8: 3 };
  let c = beginTurn(custom({ Kh1: 0, Rh2: 0, Rh9: 1, ...kings }));
  const moved = play(c, 0, at(0, 0, 'h2'), at(0, 0, 'e2'));
  const status = submitStatus(moved, 0);
  assert.equal(status.ok, false);
  assert.ok(status.check, 'the check names the capture');
  assert.equal(submitStatus(play(c, 0, at(0, 0, 'h2'), at(0, 0, 'h5')), 0).ok, true);
  // The same with a Yellow rook (not next): as chess.com's, a check too (Yellow moves before Red
  // again, from the present's board once Blue has passed it on).
  c = beginTurn(custom({ Kh1: 0, Rh2: 0, Rh9: 2, Ka7: 1, Kg14: 2, Kn8: 3 }));
  const m2 = play(c, 0, at(0, 0, 'h2'), at(0, 0, 'e2'));
  const st2 = submitStatus(m2, 0);
  assert.equal(st2.ok, false, "Yellow's rook checks");
  assert.equal(st2.check.by, 2);
  assert.equal(R.threats(m2, 0).length, 0, 'no threats: every attack is a check');
  // Games created before the rule keep the next-player check: Yellow's rook is a threat there.
  const old = R.rulesAt(four, Date.parse('2026-12-01'));
  assert.equal(old.check, 'next');
  const s0 = beginTurn({ ...custom({ Kh1: 0, Rh2: 0, Rh9: 2, Ka7: 1, Kg14: 2, Kn8: 3 }), rs: old });
  const m3 = play(s0, 0, at(0, 0, 'h2'), at(0, 0, 'e2'));
  assert.equal(submitStatus(m3, 0).ok, true);
  assert.equal(R.threats(m3, 0)[0].by, 2);
  // Teams: Yellow is Red's partner, so its rook never checks Red.
  const t0 = beginTurn(custom({ Kh1: 0, Rh2: 0, Rh9: 2, Ka7: 1, Kg14: 2, Kn8: 3 }, 'teams'));
  assert.equal(submitStatus(play(t0, 0, at(0, 0, 'h2'), at(0, 0, 'e2')), 0).ok, true, "a partner's rook is no check");
}

// --- checkmate (FFA): Blue gives it and scores 20; Red's boards pass
{
  const s = beginTurn(custom({ Kh1: 0, Pg2: 0, Ph2: 0, Pi2: 0, Rd1: 1, Ka7: 1, Kg14: 2, Kn8: 3 }));
  assert.equal(s.alive[0], false, 'Red is checkmated');
  assert.equal(s.points[1], 20);
  assert.equal(s.events.find((e) => e.type === 'out').how, 'checkmate');
  assert.equal(toMove(s), 1, 'Blue moves next');
  assert.equal(boardAt(s, 0, 1).pass, true, "Red's board is passed");
  assert.ok(!s.over);
}

// --- checkmate by two (FFA, as chess.com's): the latest mover of those checking scores it
{
  // Blue (Rd1) and Green (Rk1) both check Red's king; Green moved last before Red.
  const pos = { Kh1: 0, Pg2: 0, Ph2: 0, Pi2: 0, Rd1: 1, Rk1: 3, Ka7: 1, Kg14: 2, Kn8: 3 };
  const s = beginTurn(custom(pos));
  assert.equal(s.alive[0], false, 'Red is checkmated');
  assert.equal(s.events.find((e) => e.type === 'out').by, 3, 'Green, the latest mover, gave the mate');
  assert.equal(s.points[3], 20);
  assert.equal(s.points[1], 0);
  // Games created before the rule keep the first checker after the mated seat.
  const old = R.initialState(R.rulesAt(four, Date.parse('2026-12-14T10:00:00Z')));
  const c = custom(pos);
  c.rs = old.rs;
  const s2 = beginTurn(c);
  assert.equal(s2.events.find((e) => e.type === 'out').by, 1, 'old games: Blue, the first checker after Red');
}

// --- stalemate (FFA): Red is out with 20 points
{
  const s = beginTurn(custom({ Kh1: 0, Rd2: 1, Rg6: 1, Ri6: 1, Ka7: 1, Kg14: 2, Kn8: 3 }));
  assert.equal(s.alive[0], false);
  assert.equal(s.events[0].how, 'stalemate');
  assert.equal(s.points[0], 20);
}

// --- Teams: checkmate ends the game; partners cannot capture each other
{
  const s = beginTurn(custom({ Kh1: 0, Pg2: 0, Ph2: 0, Pi2: 0, Rd1: 1, Ka7: 1, Kg14: 2, Kn8: 3 }, 'teams'));
  assert.ok(s.over);
  assert.deepEqual(s.over.winners, [1, 3]);
  const t = beginTurn(custom({ Kh1: 0, Rh5: 0, Ph9: 2, Ka7: 1, Kg14: 2, Kn8: 3 }, 'teams'));
  assert.ok(!movesFrom(t, 0, ...at(0, 0, 'h5')).some((m) => m.to[3] === 8), "Red's rook cannot take Yellow's pawn");
  const f = beginTurn(custom({ Kh1: 0, Rh5: 0, Ph9: 2, Ka7: 1, Kg14: 2, Kn8: 3 }));
  assert.ok(movesFrom(f, 0, ...at(0, 0, 'h5')).some((m) => m.to[3] === 8 && m.cap), 'in FFA it can');
}

// --- capturing a royal eliminates (FFA: +20); the dead seat is skipped
{
  // Yellow's king is exposed to Red's rook (Yellow left it to Red, who is not next for Yellow).
  let s = beginTurn(custom({ Kh1: 0, Rg5: 0, Ka7: 1, Kg14: 2, Kn8: 3, Qn4: 3 }));
  s = play(s, 0, at(0, 0, 'g5'), at(0, 0, 'g14'));
  assert.equal(s.alive[2], false);
  assert.equal(s.points[0], 20);
  s = submitTurn(s, 0);
  assert.equal(toMove(s), 1);
  s = play(s, 1, at(0, 1, 'a7'), at(0, 1, 'a6'));
  s = submitTurn(s, 1);
  assert.equal(toMove(s), 3, "Yellow's boards are passed: Green moves");
  assert.equal(boardAt(s, 0, 3).pass, true);
  // Grey pieces score nothing.
  const g = beginTurn(custom({ Kh1: 0, Rh5: 0, Ph9: 2, Ka7: 1, Kn8: 3 }));
  g.alive[2] = false;
  assert.equal(applyMove(g, findMove(g, 0, at(0, 0, 'h5'), at(0, 0, 'h9'))).points[0], 0);
}

// --- last player standing, and the claim
{
  let s = beginTurn(custom({ Kh1: 0, Ka7: 1, Kg14: 2, Kn8: 3 }));
  s = R.leave(s, 1, 'resign');
  s = R.leave(s, 2, 'flag');
  s.points[0] = 30;
  assert.ok(R.canClaim(s, 0));
  assert.ok(!R.canClaim(s, 3));
  const c = R.claim(s, 0);
  assert.equal(c.over.reason, 'claim');
  assert.equal(c.over.winners[0], 0);
  s = R.leave(s, 3, 'resign');
  assert.ok(s.over);
  assert.equal(s.over.winners[0], 0);
}

// --- castling and promotion
{
  const s = beginTurn(custom({ Kh1: 0, Rd1: 0, Rk1: 0, Pf7: 0, Ka7: 1, Kg14: 2, Kn8: 3 }, 'ffa', false));
  const ks = movesFrom(s, 0, ...at(0, 0, 'h1')).filter((m) => m.castle);
  assert.equal(ks.length, 2, 'both castles');
  const short = ks.find((m) => m.to[2] === sq('j1')[0]);
  assert.equal(R.moveText(s, short), '(0T1r)O-O');
  const after = applyMove(s, short);
  assert.equal(piece(boardAt(after, 0, 1), 'i1').k, 'r');
  const q = applyMove(s, findMove(s, 0, at(0, 0, 'f7'), at(0, 0, 'f8')));
  const p = piece(boardAt(q, 0, 1), 'f8');
  assert.deepEqual([p.k, p.pr], ['q', true], 'promotion on the 8th rank');
  // Castling through an attacked square is not allowed.
  const a = beginTurn(custom({ Kh1: 0, Rd1: 0, Rk1: 0, Ri9: 1, Ka7: 1, Kg14: 2, Kn8: 3 }, 'ffa', false));
  assert.equal(movesFrom(a, 0, ...at(0, 0, 'h1')).filter((m) => m.castle).length, 1);
}

// --- random games: every found turn submits, and replaying the record gives the same game
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const key = (s) => JSON.stringify({ l: [...s.lines.values()].map((ln) => [ln.l, ln.start, ln.boards.map((b) => b.sq.map((p) => (p ? p.s + p.k : '')).join())]), a: s.alive, p: s.points, o: !!s.over });
let travels = 0, branches = 0, outs = 0, overs = 0;
for (let g = 0; g < 10; g++) {
  const random = rng(1000 + g);
  const mode = g % 3 === 2 ? 'teams' : 'ffa';
  let s = beginTurn(initialState(mode));
  const rec = { mode, turns: [] };
  for (let t = 0; t < 28 && !s.over; t++) {
    const seat = toMove(s);
    assert.ok(s.alive[seat], 'a living seat is to move');
    const turn = R.findLegalTurn(s, seat, { random, budget: 4000 });
    if (turn === 'unknown') break;
    assert.ok(Array.isArray(turn), 'beginTurn left a seat with a legal turn');
    let d = s;
    for (const m of turn) {
      assert.ok(findMove(d, seat, m.from, m.to), 'the found move is legal');
      if (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]) travels++;
      d = applyMove(d, m);
    }
    if (d.lines.size !== s.lines.size) branches++;
    assert.ok(submitStatus(d, seat).ok, 'the found turn submits');
    rec.turns.push({ seat, moves: turn.map(R.stepRecord) });
    s = d.over ? d : submitTurn(d, seat);
  }
  outs += s.alive.filter((a) => !a).length;
  if (s.over) overs++;
  const again = R.replay(four, JSON.parse(JSON.stringify(rec))).at(-1);
  assert.equal(key(again), key(s), 'replay is deterministic');
  // Invariants: timelines are contiguous, boards belong to their seats, one king per living seat... per board at most.
  for (const ln of s.lines.values()) {
    assert.ok(ln.l >= s.lmin && ln.l <= s.lmax);
    for (const b of ln.boards) for (let i = 0; i < b.sq.length; i++) if (b.sq[i]) assert.ok(onBoard(i % 14, Math.floor(i / 14)));
  }
}
assert.ok(travels > 0 && branches > 0, `random games travel (${travels}) and branch (${branches})`);
console.log(`four: ok (random games: ${travels} travels, ${branches} branches, ${outs} eliminations, ${overs} finished)`);

// --- a turn being built shows the boards eliminated seats after it will pass on (withPasses)
{
  let s = R.beginTurn(R.initialState(four));
  s = R.leave(s, 1, 'resign');
  const seat = R.toMove(s);
  assert.equal(R.withPasses(s), s, 'nothing to pass before the move');
  const d = R.applyMove(s, R.seatMoves(s, seat)[0]);
  const p = R.withPasses(d);
  const end = (st) => R.lineEnd(st.lines.get(0));
  assert.equal(end(p), end(R.submitTurn(d, seat)), 'the preview ends where the submitted turn does');
  assert.ok(p.lines.get(0).boards.at(-1).pass, 'the resigned seat\'s board is passed');
  assert.equal(end(d), end(p) - 1, 'the draft itself is untouched');
}
