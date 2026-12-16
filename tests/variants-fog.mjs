// Fog of war 5D (static/js/variants/fog/ruleset.js) on the variant core: the fog, and the rules
// without check.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { fog, meta, visibility } from '../static/js/variants/fog/ruleset.js';

const { beginTurn, applyMove, submitStatus, submitTurn, findMove, toMove, boardAt } = R;
const sq = (name) => [fog.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
/** The visible squares of board (l, v) for `seat`, as names. */
const seen = (st, seat, l, v) => {
  const vis = visibility(st, seat), out = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (vis(l, v, x, y)) out.push(fog.files[x] + (y + 1));
  return out;
};
/** A one-board position at White's turn: pieces as {'Ke1': 0, ...} (square -> seat). */
function custom(pieces, moved = true) {
  const st = R.initialState(fog);
  const b = { sq: new Array(64).fill(null), mv: null, pass: false };
  for (const [k, s] of Object.entries(pieces)) {
    const [x, y] = sq(k.slice(1));
    b.sq[y * 8 + x] = { s, k: k[0].toLowerCase(), m: moved, pr: false };
  }
  st.lines.set(0, { ...st.lines.get(0), boards: [b] });
  return beginTurn(st);
}

assert.equal(fog.hooks.visibility, visibility);
assert.equal(fog.check, 'none');
assert.equal(meta.players, 2);
assert.equal(meta.hidden, true);

// --- the start: own pieces and the squares they can move to (ranks 3 and 4), nothing else
const s0 = beginTurn(R.initialState(fog));
{
  const w = seen(s0, 0, 0, 0);
  assert.equal(w.length, 32);
  assert.ok(w.every((n) => +n[1] <= 4), 'White sees ranks 1-4 only');
  const b = seen(s0, 1, 0, 0);
  assert.equal(b.length, 32);
  assert.ok(b.every((n) => +n[1] >= 5), 'Black sees ranks 5-8 only');
  const vis = visibility(s0, 0);
  assert.equal(vis(0, 1, 4, 4), false, 'no board, nothing to see');
  assert.equal(vis(0, 0, 8, 0), false, 'off the board');
}

// --- enemy pieces: visible only when a piece could capture them
{
  const st = custom({ Ke1: 0, Ra1: 0, Pd4: 0, Pg4: 0, Ke8: 1, Pa5: 1, Nb5: 1, Pd5: 1, Pe5: 1, Bf2: 1, Ph5: 1 });
  const vis = visibility(st, 0);
  const v = (n) => vis(0, 0, ...sq(n));
  assert.ok(v('a5'), 'the rook sees the pawn it can take');
  assert.ok(!v('a6') && !v('a8'), 'but nothing behind it');
  assert.ok(v('a2') && v('a4') && v('d1'), 'the rook sees its empty squares');
  assert.ok(!v('b5'), 'a knight no piece of ours can reach is hidden');
  assert.ok(!v('d5'), 'a blocked pawn does not see its blocker');
  assert.ok(v('e5'), 'a pawn sees a capture square with an enemy on it');
  assert.ok(v('c5'), 'and an empty one (a fogged capture square could only be empty)');
  assert.ok(v('f2'), 'the king sees an adjacent enemy (it may take it)');
  assert.ok(v('h5') && v('g5'), 'g-pawn: its capture on h5 and its push to g5');
  assert.ok(!v('e8'), 'the enemy king is hidden');
  // Exactly: own pieces plus the targets of the legal moves and the pawns' capture squares.
  const want = new Set();
  for (const m of R.seatMoves(st, 0)) want.add(m.to.join());
  for (const n of ['c5', 'e5', 'f5', 'h5']) want.add([0, 0, ...sq(n)].join());
  const b = boardAt(st, 0, 0);
  for (let i = 0; i < 64; i++) if (b.sq[i] && b.sq[i].s === 0) want.add([0, 0, i % 8, i >> 3].join());
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) assert.equal(vis(0, 0, x, y), want.has([0, 0, x, y].join()), `square ${x},${y}`);
}

// --- castling squares are visible when castling is legal
{
  const st = custom({ Ke1: 0, Rh1: 0, Ra1: 0, Nb1: 0, Ke8: 1, Qe7: 1 }, false);
  const vis = visibility(st, 0);
  assert.ok(vis(0, 0, ...sq('g1')), 'short castle target (castling through attack is fine: no check)');
  assert.ok(!vis(0, 0, ...sq('c1')), 'long castle is blocked by the knight');
}

// --- time travel: targets on past boards become visible, and past boards keep their view
{
  let st = s0;
  st = submitTurn(play(st, 0, at(0, 0, 'g1'), at(0, 0, 'f3')), 0);
  st = submitTurn(play(st, 1, at(0, 1, 'd7'), at(0, 1, 'd5')), 1);
  st = submitTurn(play(st, 0, at(0, 2, 'f3'), at(0, 2, 'g5')), 0);
  st = submitTurn(play(st, 1, at(0, 3, 'a7'), at(0, 3, 'a6')), 1);
  // White's knight on (0T3w)g5 can travel to the past boards (0T2w) and (0T1w).
  const vis = visibility(st, 0);
  const travels = R.seatMoves(st, 0).filter((m) => m.to[1] !== m.from[1] || m.to[0] !== m.from[0]);
  assert.ok(travels.length > 0, 'the knight has time travels');
  for (const m of travels) assert.ok(vis(...m.to), `travel target ${m.to} is visible`);
  // Ng5 one turn back and two ranks down lands on (0T2w)g3, empty there.
  assert.ok(vis(0, 2, ...sq('g3')), 'a travel target on the past board');
  assert.ok(R.findMove(st, 0, at(0, 4, 'g5'), at(0, 2, 'g3')), 'that travel is legal');
  // Past board views stay as they were: (0T1w) (the start) still shows ranks 1-4 for White, plus
  // travel targets from now; Black's pieces there stay hidden unless a travel can capture them.
  const past = seen(st, 0, 0, 0);
  for (const n of seen(s0, 0, 0, 0)) assert.ok(past.includes(n), `${n} still visible on the start board`);
  const b0 = boardAt(st, 0, 0);
  for (const n of past) {
    const [x, y] = sq(n);
    const pc = b0.sq[y * 8 + x];
    if (pc && pc.s === 1) assert.ok(R.seatMoves(st, 0).some((m) => m.to.join() === [0, 0, x, y].join() && m.cap), `${n}: an enemy on a past board is seen only as a capture`);
  }
  // Black does not see White's knight on the latest board unless it can capture it.
  const visB = visibility(st, 1);
  assert.equal(R.seatMoves(st, 1).length, 0, "not Black's turn: Black sees by board vision only");
  const latestW = boardAt(st, 0, 4);
  assert.ok(latestW.sq[4 * 8 + 6] && latestW.sq[4 * 8 + 6].k === 'n');
  // No black piece on (0T3w) can reach g5 (Bc8 sees d7-h3; Qd8's diagonal is shut by e7).
  assert.equal(visB(0, 4, ...sq('g5')), false, "White's knight is hidden from Black");
  // Branching: the travel makes a new timeline whose first board White sees through its pieces.
  const st2 = applyMove(st, R.findMove(st, 0, at(0, 4, 'g5'), at(0, 2, 'g3')));
  assert.equal(st2.lmax, 1, 'White branches to +1');
  assert.ok(visibility(st2, 0)(1, 3, ...sq('g3')), 'the knight that arrived is visible');
}

// --- en passant: the target square and the pawn it takes; two-timeline pawn steps
{
  let st = s0;
  st = submitTurn(play(st, 0, at(0, 0, 'e2'), at(0, 0, 'e4')), 0);
  st = submitTurn(play(st, 1, at(0, 1, 'a7'), at(0, 1, 'a6')), 1);
  st = submitTurn(play(st, 0, at(0, 2, 'e4'), at(0, 2, 'e5')), 0);
  st = submitTurn(play(st, 1, at(0, 3, 'd7'), at(0, 3, 'd5')), 1);
  const ep = R.seatMoves(st, 0).find((m) => m.ep);
  assert.ok(ep, 'exd6 en passant is legal');
  assert.deepEqual(ep.to, at(0, 4, 'd6'));
  const vis = visibility(st, 0);
  assert.ok(vis(0, 4, ...sq('d6')), 'the en passant square is visible');
  assert.ok(vis(0, 4, ...sq('d5')), 'and so is the pawn it takes');
  assert.ok(!vis(0, 4, ...sq('c5')), 'an empty capture square is not');
  // A move later the chance is gone, and with it the view of d5 (from e5: no capture there).
  let s2 = submitTurn(play(st, 0, at(0, 4, 'h2'), at(0, 4, 'h3')), 0);
  s2 = submitTurn(play(s2, 1, at(0, 5, 'a6'), at(0, 5, 'a5')), 1);
  assert.ok(!R.seatMoves(s2, 0).some((m) => m.ep));
  assert.ok(!visibility(s2, 0)(0, 6, ...sq('d5')), 'd5 is hidden once en passant has lapsed');
  // The past board keeps its view: (0T3w) still shows d5 and d6 to White.
  assert.ok(visibility(s2, 0)(0, 4, ...sq('d5')) && visibility(s2, 0)(0, 4, ...sq('d6')));
  // Two-timeline pawn steps are visible: build three timelines and check every pawn step target.
  for (const m of R.seatMoves(st, 0)) assert.ok(vis(...m.to));
}
{
  // Timelines -1, 0, +1 with an unmoved White pawn on +1 that may step to -1 through 0.
  const st = R.initialState(fog);
  const empty = { sq: new Array(64).fill(null), mv: null, pass: false };
  const b1 = { ...empty, sq: empty.sq.slice() };
  b1.sq[sq('e1')[1] * 8 + sq('e1')[0]] = { s: 0, k: 'k', m: true, pr: false };
  b1.sq[sq('c2')[1] * 8 + sq('c2')[0]] = { s: 0, k: 'p', m: false, pr: false };
  b1.sq[sq('e8')[1] * 8 + sq('e8')[0]] = { s: 1, k: 'k', m: true, pr: false };
  const bm = { ...empty, sq: empty.sq.slice() };
  bm.sq[sq('a8')[1] * 8 + sq('a8')[0]] = { s: 1, k: 'k', m: true, pr: false };
  st.lines.set(0, { ...st.lines.get(0), boards: [{ ...empty, sq: empty.sq.slice() }] });
  st.lines.set(1, { l: 1, start: 0, boards: [b1], creator: 0, parent: 0, branchV: 0 });
  st.lines.set(-1, { l: -1, start: 0, boards: [bm], creator: 1, parent: 0, branchV: 0 });
  st.lmin = -1; st.lmax = 1;
  // (Not through beginTurn: White could not move on all three boards, a stalemate.)
  const s = st;
  const two = R.seatMoves(s, 0).find((m) => m.from[0] === 1 && m.to[0] === -1);
  assert.ok(two, 'the pawn steps two timelines');
  const vis = visibility(s, 0);
  assert.ok(vis(-1, 0, ...sq('c2')), 'its target two timelines away is visible');
  assert.ok(vis(0, 0, ...sq('c2')), 'and the square it passes');
  assert.ok(!vis(-1, 0, ...sq('a8')), "Black's king there stays hidden");
}

// --- no check: the king may be left in attack, and capturing it ends the game
{
  let st = custom({ Ke1: 0, Ph2: 0, Ke8: 1, Re7: 1 });
  st = play(st, 0, at(0, 0, 'h2'), at(0, 0, 'h3'));
  assert.deepEqual(submitStatus(st, 0), { ok: true }, 'leaving the king attacked is allowed');
  st = submitTurn(st, 0);
  assert.equal(toMove(st), 1);
  assert.ok(visibility(st, 1)(0, 1, ...sq('e1')), 'Black sees the king its rook can take');
  st = play(st, 1, at(0, 1, 'e7'), at(0, 1, 'e1'));
  assert.ok(st.over, 'capturing the king ends the game');
  assert.deepEqual(st.over.winners, [1]);
  assert.equal(st.alive[0], false);
  assert.equal(visibility(st, 0)(0, 1, ...sq('e8')), true, 'the fog lifts at the end');
  // Moving the king into attack is legal too.
  const s = custom({ Ke1: 0, Ke8: 1, Rd8: 1 });
  const m = findMove(s, 0, at(0, 0, 'e1'), at(0, 0, 'd1'));
  assert.ok(m, 'Kd1 into the rook is a legal move');
  assert.ok(submitStatus(applyMove(s, m), 0).ok);
}

// --- random games: legal, deterministic on replay, and the fog matches the move list
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const key = (s) => JSON.stringify({ l: [...s.lines.values()].map((ln) => [ln.l, ln.start, ln.boards.map((b) => b.sq.map((p) => (p ? p.s + p.k : '')).join())]), a: s.alive, o: s.over });
let epSeen = 0;
/** On the latest boards where `seat` may move, the fog is exactly its pieces plus its move targets. */
function checkFog(s, seat) {
  const vis = visibility(s, seat);
  const moves = R.seatMoves(s, seat);
  const targets = new Set(moves.map((m) => m.to.join()));
  for (const m of moves) {
    assert.ok(vis(...m.to), 'every move target is visible');
    if (m.ep) {
      epSeen++;
      assert.ok(vis(m.to[0], m.to[1], ...m.ep), 'the pawn en passant takes is visible');
      targets.add([m.to[0], m.to[1], ...m.ep].join());
    }
  }
  // The pawns' capture squares, empty or not.
  const { fwd: [fx, fy], ldir: dl } = s.rs.seats[seat];
  for (const line of s.lines.values()) {
    const v = R.lineEnd(line);
    if (R.seatOf(s, v) !== seat) continue;
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < 64; i++) {
      if (!b.sq[i] || b.sq[i].s !== seat || b.sq[i].k !== 'p') continue;
      const x = i % 8, y = i >> 3;
      for (const side of [-1, 1]) {
        const cx = x + fx + (fx === 0 ? side : 0), cy = y + fy + (fy === 0 ? side : 0);
        if (cx >= 0 && cy >= 0 && cx < 8 && cy < 8) targets.add([line.l, v, cx, cy].join());
      }
      for (const dv of [-2, 2]) if (boardAt(s, line.l + dl, v + dv)) targets.add([line.l + dl, v + dv, x, y].join());
    }
  }
  for (const line of s.lines.values()) {
    const v = R.lineEnd(line);
    if (R.seatOf(s, v) !== seat) continue;
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < 64; i++) {
      const x = i % 8, y = i >> 3;
      const want = (b.sq[i] && b.sq[i].s === seat) || targets.has([line.l, v, x, y].join());
      assert.equal(vis(line.l, v, x, y), !!want, `fog of (${line.l}, ${v}) ${x},${y}`);
    }
  }
}
let travels = 0, branches = 0, overs = 0;
const t0 = Date.now();
for (let g = 0; g < 12; g++) {
  const random = rng(4000 + g);
  let s = s0;
  const rec = { mode: 'ffa', turns: [] };
  for (let t = 0; t < 40 && !s.over; t++) {
    const seat = toMove(s);
    checkFog(s, seat);
    assert.equal(R.inCheck(s, seat), null, 'no check status ever');
    const turn = R.findLegalTurn(s, seat, { random, budget: 4000 });
    if (turn === 'unknown' || !turn) break;
    let d = s;
    for (const m of turn) {
      assert.ok(findMove(d, seat, m.from, m.to), 'the found move is legal');
      if (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]) travels++;
      d = applyMove(d, m);
      if (!d.over) checkFog(d, seat);
    }
    if (d.lines.size !== s.lines.size) branches++;
    assert.deepEqual(submitStatus(d, seat), { ok: true }, 'every turn submits (no check)');
    rec.turns.push({ seat, moves: turn.map(R.stepRecord) });
    s = d.over ? d : submitTurn(d, seat);
  }
  if (s.over) {
    overs++;
    assert.equal(s.over.reason, 'last');
    assert.equal(s.alive.filter(Boolean).length, 1, 'one king captured');
  }
  const all = R.replay(fog, JSON.parse(JSON.stringify(rec)));
  assert.equal(key(all.at(-1)), key(s), 'replay is deterministic');
  // The fog of a replayed position equals the original's.
  if (!s.over) {
    const a = visibility(all.at(-1), 0), b = visibility(s, 0);
    for (const line of s.lines.values()) for (let v = line.start; v <= R.lineEnd(line); v++) for (let i = 0; i < 64; i++) {
      assert.equal(a(line.l, v, i % 8, i >> 3), b(line.l, v, i % 8, i >> 3));
    }
  }
}
assert.ok(travels > 0 && branches > 0, `random games travel (${travels}) and branch (${branches})`);
console.log(`fog: ok (random games: ${travels} travels, ${branches} branches, ${overs} king captures, ${epSeen} en passant chances, ${Date.now() - t0} ms)`);
