// Drawback 5D (static/js/variants/drawback/): the catalog, each kind of enforcement (a move
// forbidden, a turn refused, a loss), records with hidden drawbacks, and random games with every
// drawback (each turn found by the legal-turn search must replay under playTurn, as the server
// checks it).
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { drawback, meta, forRecord, DRAWBACKS, LEVELS, BY_ID, deal, seeded, drawbackText } from '../static/js/variants/drawback/ruleset.js';

const { beginTurn, applyMove, findMove, boardAt, playTurn, replay } = R;
const W = 8;
const sq = (name) => [drawback.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const idx = (name) => { const [x, y] = sq(name); return y * W + x; };
const rsWith = (d0, d1 = null) => forRecord(drawback, { drawbacks: [d0 && { id: d0, p: d0.p || BY_ID[d0].params?.(seeded(1)) || {} }, d1 && { id: d1, p: {} }] });

/** A custom position: `lines` maps a timeline to its boards from v = 0, each {'Ka1': 0, ...}. */
function custom(rs, lines) {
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
const can = (st, seat, from, to) => !!findMove(st, seat, from, to);

// --- the catalog
assert.equal(meta.id, 'drawback');
assert.equal(drawback.check, 'none');
assert.ok(DRAWBACKS.length >= 120, `${DRAWBACKS.length} drawbacks`);
assert.equal(new Set(DRAWBACKS.map((d) => d.id)).size, DRAWBACKS.length, 'ids are unique');
for (const d of DRAWBACKS) {
  assert.ok(LEVELS.some((l) => l.id === d.level), `${d.id} has a level`);
  assert.ok(d.move || d.turn || d.lose, `${d.id} is enforced`);
  assert.ok(!/\{\w+\}/.test(drawbackText({ id: d.id, p: d.params ? d.params(seeded(3)) : {} })), `${d.id}'s text fills its params`);
}
for (let lv = 1; lv <= 5; lv++) assert.ok(DRAWBACKS.filter((d) => d.level === lv).length >= 5, `level ${lv} has a choice`);
{
  const a = deal(3, seeded(42)), b = deal(3, seeded(42));
  assert.deepEqual(a, b, 'dealing is deterministic from the seed');
  // Games dealt before a drawback moved level deal from the pools as they were then.
  const pool = (level, moved) => new Set(Array.from({ length: 4000 }, (_, i) => deal(level, seeded(i + 1), moved).id));
  assert.ok(!pool(1).has('truant') && pool(3).has('truant'), 'Truant is Medium');
  assert.ok(pool(1, { truant: 1 }).has('truant') && !pool(3, { truant: 1 }).has('truant'), 'and was Light');
  assert.equal(BY_ID[a.id].level, 3);
}

// --- a move forbidden: Vegan can't capture knights; the other side can
{
  const rs = rsWith('vegan', 'vegan');
  let s = custom(rs, { 0: [{ Ka1: 0, Nd4: 1, Re4: 0, Kh8: 1 }] });
  assert.ok(!can(s, 0, at(0, 0, 'e4'), at(0, 0, 'd4')), 'Vegan: no knight capture');
  assert.ok(can(s, 0, at(0, 0, 'e4'), at(0, 0, 'e5')), 'other rook moves stay');
  const free = custom(forRecord(drawback, { drawbacks: [null, null] }), { 0: [{ Ka1: 0, Nd4: 1, Re4: 0, Kh8: 1 }] });
  assert.ok(can(free, 0, at(0, 0, 'e4'), at(0, 0, 'd4')), 'without the drawback it can');
}

// --- a "must": Checkers must capture on a board where it can
{
  const s = custom(rsWith('checkers'), { 0: [{ Ka1: 0, Pd5: 1, Re5: 0, Kh8: 1 }] });
  assert.ok(can(s, 0, at(0, 0, 'e5'), at(0, 0, 'd5')), 'the capture');
  assert.ok(!can(s, 0, at(0, 0, 'e5'), at(0, 0, 'e6')), 'no other move');
  assert.ok(!can(s, 0, at(0, 0, 'a1'), at(0, 0, 'a2')), 'not even the king\'s');
}

// --- no check: a king may stay attacked, and capturing it wins
{
  let s = custom(rsWith(null), { 0: [{ Ka1: 0, Ra8: 1, Rh2: 0, Kh8: 1 }] });
  s = applyMove(s, findMove(s, 0, at(0, 0, 'h2'), at(0, 0, 'h3')));
  assert.ok(R.submitStatus(s, 0).ok, 'leaving the king attacked is legal');
  s = R.submitTurn(s, 0);
  s = applyMove(s, findMove(s, 1, at(0, 1, 'a8'), at(0, 1, 'a1')));
  assert.ok(s.over && s.over.winners[0] === 1, 'capturing the king wins');
}

// --- a turn refused: Respectful can't end its turn attacking a king
{
  let s = custom(rsWith('respectful'), { 0: [{ Ka1: 0, Rb2: 0, Kh8: 1 }] });
  const check = applyMove(s, findMove(s, 0, at(0, 0, 'b2'), at(0, 0, 'h2')));
  assert.ok(!R.submitStatus(check, 0).ok, 'Respectful: no check');
  assert.match(R.submitStatus(check, 0).reason, /Respectful/);
  assert.ok(R.findLegalTurn(s, 0), 'another turn exists');
  assert.throws(() => playTurn(s, { seat: 0, moves: [[...at(0, 0, 'b2'), ...at(0, 0, 'h2')]] }), /Respectful/, 'the server refuses it');
}

// --- a loss: Simp loses without a queen, at the start of a turn
{
  const rs = rsWith('simp');
  let s = custom(rs, { 0: [{ Ka1: 0, Qd4: 0, Rd8: 1, Kh8: 1 }] });
  assert.ok(!s.over);
  s = applyMove(s, findMove(s, 0, at(0, 0, 'a1'), at(0, 0, 'a2')));
  s = R.submitTurn(s, 0);
  s = applyMove(s, findMove(s, 1, at(0, 1, 'd8'), at(0, 1, 'd4')));
  s = R.submitTurn(s, 1);
  assert.ok(s.over, 'the game ends');
  assert.equal(s.over.reason, 'drawback');
  assert.deepEqual(s.over.winners, [1]);
  assert.equal(s.vars.broke.id, 'simp');
}

// --- no legal turn loses: Lame Duck with only a king
{
  const s = custom(rsWith('lame-duck'), { 0: [{ Ka1: 0, Kh8: 1 }] });
  assert.ok(s.over, 'no legal turn');
  assert.deepEqual(s.over.winners, [1]);
}

// --- Bishop Fan Club promotes to a bishop
{
  let s = custom(rsWith('fan-club'), { 0: [{ Ka1: 0, Pb7: 0, Kh8: 1 }] });
  s = applyMove(s, findMove(s, 0, at(0, 0, 'b7'), at(0, 0, 'b8')));
  assert.equal(boardAt(s, 0, 1).sq[idx('b8')].k, 'b');
}

// --- 5D ones: Time-Shy never branches; Earthbound never travels
{
  const rs = rsWith('earthbound');
  let s = beginTurn(R.initialState(rs));
  const rec = { turns: [] };
  for (const [seat, a, b] of [[0, 'g1', 'f3'], [1, 'g8', 'f6']]) {
    const t = { seat, moves: [[...at(0, rec.turns.length, a), ...at(0, rec.turns.length, b)]] };
    s = playTurn(s, t);
    rec.turns.push(t);
  }
  // The knight on f3 could jump to the past board (0, 0): not with Earthbound.
  assert.ok(!can(s, 0, at(0, 2, 'f3'), at(0, 0, 'f5')), 'Earthbound: no travel');
  const shy = custom(rsWith('time-shy'), { 0: [{ Ka1: 0, Nb1: 0, Kh8: 1 }, { Ka1: 0, Nb1: 0, Kh8: 1 }, { Ka1: 0, Nb1: 0, Kh8: 1 }] });
  assert.ok(!R.movesFrom(shy, 0, 0, 2, ...sq('b1')).some((m) => m.to[1] !== 2), 'Time-Shy: no branch');
}

// --- records: the drawbacks ride in rec.drawbacks; one the page doesn't know restricts nothing
{
  const rec = { turns: [{ seat: 0, moves: [[...at(0, 0, 'e2'), ...at(0, 0, 'e4')]] }], drawbacks: [{ id: 'cess', p: {} }, null] };
  const pos = replay(forRecord(drawback, rec), rec);
  assert.equal(pos.at(-1).vars.db[0].id, 'cess');
  assert.equal(pos.at(-1).vars.db[1], null);
}

// --- random games with every drawback: each turn the search finds replays as the server checks it
{
  let rng = 11;
  const rand = () => { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return (rng >> 8) / 0x800000; };
  let turns = 0, ends = 0;
  for (const def of DRAWBACKS) {
    const other = DRAWBACKS[(DRAWBACKS.indexOf(def) * 7 + 3) % DRAWBACKS.length];
    const drawbacks = [{ id: def.id, p: def.params ? def.params(seeded(5)) : {} }, { id: other.id, p: other.params ? other.params(seeded(6)) : {} }];
    const rs = forRecord(drawback, { drawbacks });
    let st = beginTurn(R.initialState(rs));
    const rec = { turns: [], drawbacks };
    for (let i = 0; i < 16 && !st.over; i++) {
      const seat = R.toMove(st);
      const steps = R.findLegalTurn(st, seat, { random: rand });
      if (!steps || steps === 'unknown') break;
      const t = { seat, moves: steps.map((m) => R.stepRecord(m)) };
      st = playTurn(st, t); // throws if the drawback forbids what the search found
      rec.turns.push(t);
      turns++;
    }
    if (st.over) ends++;
    // The record replays to the same end.
    const again = replay(forRecord(drawback, rec), rec).at(-1);
    assert.deepEqual(again.over, st.over, `${def.id}: the replay ends alike`);
  }
  console.log(`drawback: ok (${DRAWBACKS.length} drawbacks, ${turns} turns in random games, ${ends} ended)`);
}
