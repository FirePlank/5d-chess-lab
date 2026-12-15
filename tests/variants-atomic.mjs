// Atomic 5D chess (static/js/variants/atomic/ruleset.js) on the variant core.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { atomic, meta } from '../static/js/variants/atomic/ruleset.js';

const { beginTurn, applyMove, submitStatus, submitTurn, findMove, movesFrom, toMove, boardAt } = R;
const W = 8;
const sq = (name) => [atomic.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const play = (st, seat, from, to) => {
  const m = findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return applyMove(st, m);
};
/** The piece on a square as 'wQ' / 'bp', or '' when empty. */
const on = (st, l, v, name) => {
  const p = boardAt(st, l, v).sq[idx(name)];
  return p ? 'wb'[p.s] + (p.k === 'p' ? 'p' : p.k.toUpperCase()) : '';
};

/** The 3x3 blast's rules (games created before the plus): most tests below are written for them. */
const blast3 = R.rulesAt(atomic, Date.parse('2026-12-14T16:00:00Z'));
assert.equal(blast3.plusBlast, false);

/** A custom position: `lines` maps a timeline to its boards from v = 0, each {'Kh1': 0, ...}. */
function custom(lines, rs = blast3) {
  const st = R.initialState(rs);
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
  return beginTurn(st);
}
const kings = { Ka1: 0, Kh8: 1 };
/** The rules of games created before branching captures spared kings. */
const old = R.rulesAt(atomic, Date.parse('2026-12-13T12:00:00Z'));
assert.equal(old.branchSparesKings, false);
assert.equal(R.rulesAt(atomic, Date.parse('2026-12-14T12:00:00Z')).branchSparesKings, true);
assert.equal(R.rulesAt(atomic, Date.parse('2026-12-15T00:00:00Z')).branchSparesKings, false, 'from 21:30 UTC 12-14 branching captures can take kings');

// --- the shield: a capture on a new timeline's first board spares kings. Kairos's forced mate in
// 4 from the start under the old rule: 1.e3 d5 2.Qh5 g6 3.Q>>f5 K>>d7 f6 4.Qxd7 and Qxf7 on the
// first board of the timeline the king's travel made.
{
  const line = [[[0,0,4,1,0,0,4,2]],[[0,1,3,6,0,1,3,4]],[[0,2,3,0,0,2,7,4]],[[0,3,6,6,0,3,6,5]],[[0,4,7,4,0,0,5,4]],
    [[1,1,4,7,0,3,3,6],[0,5,5,6,0,5,5,5]],[[1,2,5,4,1,2,3,6],[-1,4,7,4,-1,4,5,6]]];
  const play = (rs) => {
    let s = R.beginTurn(R.initialState(rs));
    for (const turn of line) {
      const seat = R.toMove(s);
      for (const x of turn) {
        const m = R.findMove(s, seat, x.slice(0, 4), x.slice(4, 8));
        assert.ok(m, `legal: ${x}`);
        s = R.applyMove(s, m);
        if (s.over) return s;
      }
      s = R.submitTurn(s, seat);
    }
    return s;
  };
  const before = R.rulesAt(atomic, Date.parse('2026-12-14T16:00:00Z'));
  assert.equal(before.youngSparesKings, false);
  assert.deepEqual(play(before).over.winners, [0], 'the old rule: Qxf7 blows up the king');
  const shield = R.rulesAt(atomic, Date.parse('2026-12-14T17:30:00Z'));
  assert.equal(shield.youngSparesKings, true);
  assert.equal(shield.plusBlast, false);
  const s = play(shield);
  assert.ok(!s.over, 'the shield: the king on the young timeline survives');
  assert.ok(R.pieceAt(s, -1, 5, 4, 7), 'the black king is still on e8 of L-1');
  // Today's rules: no shield, the plus-shaped blast: Qxf7 doesn't reach e8 (diagonal).
  const now = R.rulesAt(atomic, Date.parse('2026-12-15T00:00:00Z'));
  assert.equal(now.youngSparesKings, false);
  assert.equal(now.plusBlast, true);
  const s2 = play(now);
  assert.ok(!s2.over, 'the plus blast: the king on e8 survives Qxf7');
  assert.ok(R.pieceAt(s2, -1, 5, 4, 7), 'the black king is still on e8 of L-1');
  assert.equal(R.pieceAt(s2, -1, 5, 5, 7), null, 'f8 (orthogonal) is blown up');
  assert.equal((R.pieceAt(s2, -1, 5, 6, 7) || {}).k, 'n', 'g8 (diagonal) survives');
}

// --- a king lost on an inactive timeline: at once (as checkmate in standard 5D), or, in games
// created before ROYALS_COUNT_FROM, once that timeline is active.
{
  const lines = (rs) => custom({ 0: [{ ...kings }], 1: [{ ...kings }], 2: [{ Ka1: 0, Kh8: 1 }] }, rs);
  const now = R.rulesAt(atomic, Date.parse('2026-12-15T00:00:00Z'));
  const a = lines(now);
  assert.ok(!R.isActive(a, 2), 'timeline 2 is inactive');
  R.killRoyal(a, 1, 0, 'royal', 2);
  assert.deepEqual(a.over && a.over.winners, [0], 'a king lost on an inactive timeline loses at once');
  const old = R.rulesAt(atomic, Date.parse('2026-12-14T12:00:00Z'));
  assert.equal(old.royalsSleep, true);
  const b = lines(old);
  R.killRoyal(b, 1, 0, 'royal', 2);
  assert.ok(!b.over && b.sleeping.length === 1, 'older games: it waits until the timeline is active');
}

// --- meta
assert.equal(meta.id, 'atomic');
assert.equal(meta.players, 2);
assert.ok(meta.rules.length >= 4);
assert.equal(atomic.id, 'atomic');
assert.equal(atomic.check, 'none');
assert.equal(atomic.stalemate, 'exiled');

// --- a capture explodes: capturer and captured gone, neighbours die, pawns survive
{
  let c = custom({ 0: [{ ...kings, Qd8: 0, Rd5: 1, Pc6: 1, Ne6: 1, Pd4: 0, Bc4: 0, Pe4: 1, Nf5: 1 }] });
  c = play(c, 0, at(0, 0, 'd8'), at(0, 0, 'd5'));
  assert.equal(on(c, 0, 1, 'd5'), '', 'the captured rook and the capturing queen are both gone');
  assert.equal(on(c, 0, 1, 'd8'), '', 'the queen left d8');
  assert.equal(on(c, 0, 1, 'e6'), '', 'an enemy knight next to the blast dies');
  assert.equal(on(c, 0, 1, 'c4'), '', 'an own bishop next to the blast dies too');
  assert.equal(on(c, 0, 1, 'c6'), 'bp', 'an enemy pawn next to the blast survives');
  assert.equal(on(c, 0, 1, 'd4'), 'wp', 'an own pawn next to the blast survives');
  assert.equal(on(c, 0, 1, 'e4'), 'bp');
  assert.equal(on(c, 0, 1, 'f5'), 'bN', 'two squares away is outside the blast');
  assert.deepEqual(boardAt(c, 0, 1).boom, { x: 3, y: 4 }, 'the board records the explosion');
  assert.deepEqual(boardAt(c, 0, 1).mv.to, [3, 4], 'the board keeps its move');
  assert.equal(boardAt(c, 0, 0).boom, undefined);
  assert.equal(on(c, 0, 0, 'd5'), 'bR', 'the past board is untouched');
  assert.deepEqual(c.events.at(-1), { type: 'explosion', l: 0, v: 1, x: 3, y: 4, seat: 0 });
  assert.ok(!c.over);
  assert.deepEqual(submitStatus(c, 0), { ok: true });
  // A quiet move explodes nothing.
  let q = custom({ 0: [{ ...kings, Qd1: 0, Rd5: 1 }] });
  q = play(q, 0, at(0, 0, 'd1'), at(0, 0, 'd3'));
  assert.equal(boardAt(q, 0, 1).boom, undefined);
  assert.ok(!q.events.some((e) => e.type === 'explosion'));
  // A pawn that captures dies with the piece it took.
  let p = custom({ 0: [{ ...kings, Pd4: 0, Ne5: 1, Pf6: 1, Bf4: 1 }] });
  p = play(p, 0, at(0, 0, 'd4'), at(0, 0, 'e5'));
  assert.equal(on(p, 0, 1, 'e5'), '', 'the capturing pawn and the knight are gone');
  assert.equal(on(p, 0, 1, 'f6'), 'bp');
  assert.equal(on(p, 0, 1, 'f4'), '');
}

// --- today's blast is a plus: the 4 orthogonal neighbours, not the diagonals
{
  let c = custom({ 0: [{ ...kings, Qd1: 0, Rd5: 1, Pc6: 1, Ne6: 1, Nd6: 1, Bc4: 0, Bc5: 0, Pe4: 1, Nf5: 1 }] }, atomic);
  c = play(c, 0, at(0, 0, 'd1'), at(0, 0, 'd5'));
  assert.equal(on(c, 0, 1, 'd5'), '', 'the captured rook and the capturing queen are both gone');
  assert.equal(on(c, 0, 1, 'd6'), '', 'an orthogonal neighbour dies');
  assert.equal(on(c, 0, 1, 'c5'), '', 'an own orthogonal neighbour dies too');
  assert.equal(on(c, 0, 1, 'e6'), 'bN', 'a diagonal neighbour survives');
  assert.equal(on(c, 0, 1, 'c4'), 'wB', 'an own diagonal neighbour survives');
  assert.equal(on(c, 0, 1, 'c6'), 'bp');
  // A king diagonally next to the capture survives, and a capture diagonally next to your own king is legal.
  let k = custom({ 0: [{ Kd6: 1, Ka1: 0, Pe5: 1, Qe1: 0 }] }, atomic);
  k = play(k, 0, at(0, 0, 'e1'), at(0, 0, 'e5'));
  assert.ok(!k.over, 'the king diagonally next to the blast survives');
  assert.equal(on(k, 0, 1, 'd6'), 'bK');
  let o = custom({ 0: [{ Kd4: 0, Kh8: 1, Pe5: 1, Qe1: 0 }] }, atomic);
  assert.ok(findMove(o, 0, at(0, 0, 'e1'), at(0, 0, 'e5')), 'a capture diagonally next to your own king is allowed');
  assert.ok(!findMove(custom({ 0: [{ Kd5: 0, Kh8: 1, Pe5: 1, Qe1: 0 }] }, atomic), 0, at(0, 0, 'e1'), at(0, 0, 'e5')), 'orthogonally next to it is not');
}

// --- a time-travel capture explodes only on the board it arrives on (the new timeline's first)
{
  const past = { ...kings, Bg3: 1, Nf4: 1, Ph4: 1, Rf2: 0 };
  let c = custom({ 0: [past, { ...kings }, { ...kings, Ng1: 0, Nh2: 1, Rf1: 0 }] });
  const travel = findMove(c, 0, at(0, 2, 'g1'), at(0, 0, 'g3'));
  assert.ok(travel && travel.cap, 'the knight travels back a turn and captures');
  c = applyMove(c, travel);
  assert.equal(c.lmax, 1, 'a new timeline');
  assert.equal(on(c, 1, 1, 'g3'), '', 'both pieces gone on the new board');
  assert.equal(on(c, 1, 1, 'f4'), '');
  assert.equal(on(c, 1, 1, 'f2'), '', 'an own rook next to the blast dies');
  assert.equal(on(c, 1, 1, 'h4'), 'bp');
  assert.deepEqual(boardAt(c, 1, 1).boom, { x: 6, y: 2 });
  assert.equal(boardAt(c, 0, 3).boom, undefined, 'the board left behind does not explode');
  assert.equal(on(c, 0, 3, 'g1'), '', 'the knight left it');
  assert.equal(on(c, 0, 3, 'h2'), 'bN', 'its neighbours stay');
  assert.equal(on(c, 0, 3, 'f1'), 'wR');
  assert.equal(on(c, 0, 0, 'g3'), 'bB', 'the past board is untouched');
  assert.equal(on(c, 0, 0, 'f4'), 'bN');
  assert.deepEqual(c.events.at(-1), { type: 'explosion', l: 1, v: 1, x: 6, y: 2, seat: 0 });
}

// --- kings cannot capture
{
  const c = custom({ 0: [{ Ke1: 0, Rd2: 1, Kh8: 1 }] });
  assert.equal(findMove(c, 0, at(0, 0, 'e1'), at(0, 0, 'd2')), null, 'the king may not take the rook');
  assert.ok(movesFrom(c, 0, ...at(0, 0, 'e1')).length > 0, 'it still moves');
  assert.ok(movesFrom(c, 0, ...at(0, 0, 'e1')).every((m) => !m.cap));
  assert.ok(R.seatMoves(c, 0).every((m) => !m.cap), 'no king capture in the seat moves either');
}

// --- a capture whose blast would destroy your own king is illegal
{
  const c = custom({ 0: [{ Kd1: 0, Ra2: 0, Nd2: 1, Kh8: 1 }] });
  assert.equal(findMove(c, 0, at(0, 0, 'a2'), at(0, 0, 'd2')), null, 'Rxd2 would blow up the own king');
  const ok = custom({ 0: [{ Kg1: 0, Ra2: 0, Nd2: 1, Kh8: 1 }] });
  assert.ok(findMove(ok, 0, at(0, 0, 'a2'), at(0, 0, 'd2')), 'with the king away it is legal');
  // Kings side by side (lichess): a capture next to both would blow up both, so it is illegal.
  const adj = custom({ 0: [{ Kd4: 0, Kd5: 1, Rc1: 0, Bc5: 1 }] });
  assert.equal(findMove(adj, 0, at(0, 0, 'c1'), at(0, 0, 'c5')), null);
  // Through time: the past board's own king next to the capture square forbids the travel.
  const pastOwn = { 0: [{ Kf2: 0, Bg3: 1, Kh8: 1 }, { Kf2: 0, Kh8: 1 }, { Ka1: 0, Ng1: 0, Kh8: 1 }] };
  assert.equal(findMove(custom(pastOwn, old), 0, at(0, 2, 'g1'), at(0, 0, 'g3')), null, 'the past king would explode on the new timeline');
  // Now a branching capture spares kings, the mover's too: legal, and its king lives.
  const t = play(custom(pastOwn), 0, at(0, 2, 'g1'), at(0, 0, 'g3'));
  assert.equal(on(t, 1, 1, 'f2'), 'wK', 'the own king survives the branching blast');
  assert.equal(on(t, 1, 1, 'g3'), '', 'the capture still explodes');
}

// --- blowing up the enemy king wins
{
  let c = custom({ 0: [{ Ka1: 0, Qd1: 0, Pd7: 1, Ke8: 1 }] });
  c = play(c, 0, at(0, 0, 'd1'), at(0, 0, 'd7'));
  assert.ok(c.over, 'the blast ends the game');
  assert.deepEqual(c.over.winners, [0]);
  assert.ok(!c.alive[1]);
  assert.equal(on(c, 0, 1, 'e8'), '', 'the king is gone');
  assert.ok(c.events.some((e) => e.type === 'out' && e.seat === 1 && e.how === 'explosion' && e.by === 0));
  assert.deepEqual(submitStatus(c, 0), { ok: true });
  // Through time: exploding the past king on a new timeline wins too.
  const pastKing = { 0: [{ Ka1: 0, Bg3: 1, Kh3: 1 }, { Ka1: 0, Kh8: 1 }, { Ka1: 0, Ng1: 0, Kh8: 1 }] };
  let t = play(custom(pastKing, old), 0, at(0, 2, 'g1'), at(0, 0, 'g3'));
  assert.ok(t.over, 'old games: exploding the past king on a new timeline wins');
  assert.deepEqual(t.over.winners, [0]);
  assert.equal(on(t, 1, 1, 'h3'), '');
  // Now the king survives a branching capture's blast; the other pieces still go.
  t = play(custom(pastKing), 0, at(0, 2, 'g1'), at(0, 0, 'g3'));
  assert.ok(!t.over, 'a branching capture cannot destroy a king');
  assert.equal(on(t, 1, 1, 'h3'), 'bK');
  assert.equal(on(t, 1, 1, 'g3'), '');
  // Nor take one: travelling to a past board onto the king itself is not a move.
  const onKing = custom({ 0: [{ Ka1: 0, Kg3: 1 }, { Ka1: 0, Kh8: 1 }, { Ka1: 0, Ng1: 0, Kh8: 1 }] });
  assert.equal(findMove(onKing, 0, at(0, 2, 'g1'), at(0, 0, 'g3')), null, 'a branching move cannot capture a king');
  assert.ok(findMove(custom({ 0: [{ Ka1: 0, Kg3: 1 }, { Ka1: 0, Kh8: 1 }, { Ka1: 0, Ng1: 0, Kh8: 1 }] }, old), 0, at(0, 2, 'g1'), at(0, 0, 'g3')), 'old games: it was');
  // A travel onto another timeline's latest board still kills: no branch.
  let x = custom({ 0: [{ Ka1: 0, Ng1: 0, Kh8: 1 }], 1: [{ Ka1: 0, Bg3: 1, Kh3: 1 }] });
  x = play(x, 0, at(0, 0, 'g1'), at(1, 0, 'g3'));
  assert.ok(x.over, 'a jump onto a latest board still blows up the king');
  assert.deepEqual(x.over.winners, [0]);
  // Capturing the king itself also wins.
  let d = custom({ 0: [{ Ka1: 0, Qd1: 0, Kd8: 1 }] });
  d = play(d, 0, at(0, 0, 'd1'), at(0, 0, 'd8'));
  assert.ok(d.over);
  assert.deepEqual(d.over.winners, [0]);
}

// --- no check: leaving the king attacked is allowed
{
  let c = custom({ 0: [{ Ke1: 0, Ra1: 0, Re8: 1, Kh8: 1 }] });
  c = play(c, 0, at(0, 0, 'a1'), at(0, 0, 'a2'));
  assert.deepEqual(submitStatus(c, 0), { ok: true });
  assert.equal(R.inCheck(c, 0), null);
  c = submitTurn(c, 0);
  assert.equal(toMove(c), 1);
  assert.ok(!c.over);
}

// --- random games: every found turn submits, and replaying the record gives the same game
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const key = (s) => JSON.stringify({ l: [...s.lines.values()].map((ln) => [ln.l, ln.start, ln.boards.map((b) => b.sq.map((p) => (p ? p.s + p.k : '')).join() + (b.boom ? `@${b.boom.x},${b.boom.y}` : ''))]), a: s.alive, o: s.over, e: s.events });
let travels = 0, branches = 0, booms = 0, overs = 0;
const t0 = Date.now();
for (let g = 0; g < 16; g++) {
  const random = rng(700 + g);
  let s = beginTurn(R.initialState(atomic));
  const rec = { turns: [] };
  for (let t = 0; t < 50 && !s.over; t++) {
    const seat = toMove(s);
    const turn = R.findLegalTurn(s, seat, { random, budget: 4000 });
    if (turn === 'unknown') break;
    assert.ok(Array.isArray(turn), 'a legal turn exists');
    let d = s;
    for (const m of turn) {
      const found = findMove(d, seat, m.from, m.to);
      assert.ok(found, 'the found move is legal');
      const pc = boardAt(d, m.from[0], m.from[1]).sq[m.from[3] * W + m.from[2]];
      assert.ok(!(pc.k === 'k' && m.cap), 'kings never capture');
      if (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]) travels++;
      d = applyMove(d, m);
      if (m.cap && m.cap.k !== 'k') {
        booms++;
        const e = d.events.findLast((x) => x.type === 'explosion');
        assert.ok(e && boardAt(d, e.l, e.v).boom, 'each capture explodes on a board');
        assert.equal(boardAt(d, e.l, e.v).sq[e.y * W + e.x], null, 'the capture square is empty after the blast');
        assert.ok(d.alive[seat], 'a legal capture never kills the mover');
      }
    }
    if (d.lines.size !== s.lines.size) branches++;
    assert.ok(submitStatus(d, seat).ok, 'the found turn submits');
    rec.turns.push({ seat, moves: turn.map(R.stepRecord) });
    s = d.over ? d : submitTurn(d, seat);
  }
  if (s.over) overs++;
  const again = R.replay(atomic, JSON.parse(JSON.stringify(rec))).at(-1);
  assert.equal(key(again), key(s), 'replay is deterministic');
}
assert.ok(booms > 0 && travels > 0 && branches > 0, `random games explode (${booms}), travel (${travels}) and branch (${branches})`);
console.log(`atomic: ok (random games: ${booms} explosions, ${travels} travels, ${branches} branches, ${overs} games won, ${Date.now() - t0} ms)`);
