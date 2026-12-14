// Spell 5D (static/js/variants/spell/ruleset.js) on the variant core: mana, cooldowns, one spell
// a turn, each spell's effect, records and notation.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { spell, meta, SPELLS, MANA_MAX, frozen, sealed } from '../static/js/variants/spell/ruleset.js';

const { beginTurn, applyMove, submitTurn, findMove, boardAt, castOptions, stepRecord, playTurn, replay } = R;
const W = 8;
const sq = (name) => [spell.files.indexOf(name[0]), Number(name.slice(1)) - 1];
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
const cast = (st, seat, id, a, dest = null) => {
  const c = castOptions(st, seat).find((o) => o.spell === id && o.at.every((x, i) => x === a[i]) && (!dest || o.dest.every((x, i) => x === dest[i])));
  assert.ok(c, `cast ${id} at ${a}${dest ? ' -> ' + dest : ''}`);
  return applyMove(st, c);
};
const can = (st, seat, id, a) => castOptions(st, seat).some((o) => o.spell === id && o.at.every((x, i) => x === a[i]));

/** A custom position: `lines` maps a timeline to its boards from v = 0, each {'Ka1': 0, ...}. */
function custom(lines, vars = {}) {
  const st = R.initialState(spell);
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
  st.vars = { ...st.vars, ...vars };
  return beginTurn(st);
}
const kings = { Ka1: 0, Kh8: 1 };
const rich = { mana: [8, 8] };

// --- meta and setup
assert.equal(meta.id, 'spell');
assert.equal(meta.players, 2);
assert.equal(spell.check, 'none');
assert.equal(Object.keys(SPELLS).length, 5);

// --- mana: 1 to start, +1 at each turn start (so 2 on the first turn), one spell a turn
{
  let s = beginTurn(R.initialState(spell));
  assert.deepEqual(s.vars.mana, [2, 1], 'White starts its first turn with 2');
  // beginTurn twice on one position gives no second mana.
  assert.deepEqual(beginTurn(s).vars.mana, [2, 1]);
  assert.ok(can(s, 0, 'frost', at(0, 0, 'e4')), 'Frost costs 2');
  assert.ok(!castOptions(s, 0).some((c) => c.spell === 'blink'), 'Blink costs 3');
  s = cast(s, 0, 'frost', at(0, 0, 'e7'));
  assert.equal(s.vars.mana[0], 0);
  assert.equal(castOptions(s, 0).length, 0, 'one spell a turn');
  s = play(s, 0, at(0, 0, 'e2'), at(0, 0, 'e4'));
  s = submitTurn(s, 0);
  assert.deepEqual(s.vars.mana, [0, 2], 'Black gains its mana');
  // Black's pawns on d7-f7 / d8-f8 are frozen: no move from there.
  assert.ok(frozen(s, 0, ...sq('e7')));
  assert.equal(R.movesFrom(s, 1, ...at(0, 1, 'e7')).length, 0, 'a frozen pawn cannot move');
  assert.ok(R.movesFrom(s, 1, ...at(0, 1, 'c7')).length > 0, 'outside the area it can');
  s = play(s, 1, at(0, 1, 'c7'), at(0, 1, 'c5'));
  s = submitTurn(s, 1);
  assert.equal(s.vars.effects.length, 0, 'the frost ends when its caster\'s next turn starts');
  assert.equal(s.vars.cd[0].frost, 2, 'and its cooldown ticks');
  assert.ok(!can(s, 0, 'frost', at(0, 2, 'e4')), 'still cooling down');
}

// --- frozen pieces can't be captured (a frozen king survives)
{
  let s = custom({ 0: [{ Ka1: 0, Qh1: 0, Kh8: 1 }] }, rich);
  // White to move; pretend Black froze its king last turn.
  s.vars = { ...s.vars, effects: [{ spell: 'frost', seat: 1, l: 0, x: 7, y: 7 }] };
  assert.equal(findMove(s, 0, at(0, 0, 'h1'), at(0, 0, 'h8')), null, 'the frozen king cannot be taken');
}

// --- rift: nothing travels to a sealed timeline
{
  let s = custom({ 0: [{ ...kings }, { ...kings }, { ...kings, Rd4: 0 }] }, rich);
  // v = 2 is White's: the rook could travel back to (0, v=0) and branch.
  assert.ok(findMove(s, 0, at(0, 2, 'd4'), at(0, 0, 'd4')), 'a branch off the past');
  s = cast(s, 0, 'rift', at(0, 2, 'e5'));
  assert.ok(sealed(s, 0));
  assert.equal(findMove(s, 0, at(0, 2, 'd4'), at(0, 0, 'd4')), null, 'sealed: no branching off its past');
  assert.ok(findMove(s, 0, at(0, 2, 'd4'), at(0, 2, 'd8')), 'moves on the board are fine');
}

// --- blink: up to 2 squares, to an empty square, the board's move; not the king
{
  let s = custom({ 0: [{ ...kings, Nd4: 0, Pe5: 1 }] }, rich);
  assert.ok(!can(s, 0, 'blink', at(0, 0, 'a1')), 'the king cannot blink');
  assert.ok(!castOptions(s, 0).some((c) => c.spell === 'blink' && c.dest[2] === 4 && c.dest[3] === 4), 'not onto a piece');
  s = cast(s, 0, 'blink', at(0, 0, 'd4'), at(0, 0, 'f6'));
  assert.equal(on(s, 0, 1, 'f6'), 'wN');
  assert.equal(on(s, 0, 1, 'd4'), '');
  assert.equal(boardAt(s, 0, 1).fx.kind, 'blink');
  assert.equal(s.vars.mana[0], 5);
  assert.equal(R.submitStatus(s, 0).ok, true, 'the blink was the board\'s move');
}

// --- fireball: an enemy piece near one of yours, not a king, not frozen
{
  let s = custom({ 0: [{ ...kings, Bc3: 0, Re5: 1, Qh5: 1 }] }, rich);
  assert.ok(can(s, 0, 'fireball', at(0, 0, 'e5')), 'within 2 of the bishop');
  assert.ok(!can(s, 0, 'fireball', at(0, 0, 'h5')), 'too far');
  assert.ok(!can(s, 0, 'fireball', at(0, 0, 'h8')), 'never a king');
  s = cast(s, 0, 'fireball', at(0, 0, 'e5'));
  assert.equal(on(s, 0, 1, 'e5'), '');
  assert.equal(boardAt(s, 0, 1).fx.kind, 'fire');
}

// --- echo: a piece of yours from this timeline's recent past comes back
{
  // v0 (White): the knight on b1; v1 (Black): it moved away and was taken... here simply gone.
  let s = custom({ 0: [{ ...kings, Nb1: 0 }, { ...kings }, { ...kings }] }, rich);
  assert.ok(can(s, 0, 'echo', at(0, 2, 'b1')), 'the knight stood on b1 two boards ago');
  assert.ok(!can(s, 0, 'echo', at(0, 2, 'c1')), 'nothing of yours stood on c1');
  s = cast(s, 0, 'echo', at(0, 2, 'b1'));
  assert.equal(on(s, 0, 3, 'b1'), 'wN');
}

// --- records: a turn with a spell replays, and its notation
{
  let s = beginTurn(R.initialState(spell));
  const c = castOptions(s, 0).find((o) => o.spell === 'frost' && o.at[2] === 4 && o.at[3] === 6);
  const r = stepRecord(c);
  assert.deepEqual(r, [0, 0, 4, 6, '@frost']);
  const m = findMove(s, 0, at(0, 0, 'e2'), at(0, 0, 'e4'));
  const turn = { seat: 0, moves: [r, stepRecord(m)] };
  const s2 = playTurn(s, turn);
  assert.equal(s2.vars.mana[0], 0);
  assert.equal(R.turnText(s, turn, s2), '(0T1)Frost:e7 (0T1)e4');
  const all = replay(spell, { mode: 'ffa', turns: [turn] });
  assert.equal(all.length, 2);
  assert.throws(() => playTurn(s, { seat: 0, moves: [[0, 0, 4, 6, '@blink'], stepRecord(m)] }), /Illegal spell/);
}

// --- random games: spells, moves and records stay consistent
{
  let rng = 7;
  const rand = (n) => { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return (rng >> 16) % n; };
  let casts = 0;
  for (let g = 0; g < 12; g++) {
    let s = beginTurn(R.initialState(spell));
    const turns = [];
    for (let t = 0; t < 30 && !s.over; t++) {
      const seat = R.toMove(s);
      const moves = [];
      let cur = s;
      if (rand(2)) {
        const cs = castOptions(cur, seat);
        if (cs.length) { const c = cs[rand(cs.length)]; moves.push(stepRecord(c)); cur = applyMove(cur, c); casts++; }
      }
      for (let k = 0; k < 8 && !cur.over && !R.submitStatus(cur, seat).ok; k++) {
        const ms = R.seatMoves(cur, seat).filter((m) => R.playable(cur, seat).must.includes(m.from ? m.from[0] : m.to[0]));
        if (!ms.length) break;
        const m = ms[rand(ms.length)];
        moves.push(stepRecord(m));
        cur = applyMove(cur, m);
      }
      if (!cur.over && !R.submitStatus(cur, seat).ok) break;
      turns.push({ seat, moves });
      s = cur.over ? cur : submitTurn(cur, seat);
      for (const m of s.vars.mana) assert.ok(m >= 0 && m <= MANA_MAX, 'mana in range');
    }
    const again = replay(spell, { mode: "ffa", turns });
    assert.equal(again.length, turns.length + 1, 'the record replays');
  }
  assert.ok(casts > 10, 'spells were cast');
  console.log(`spell: ok (${casts} casts in random games)`);
}
