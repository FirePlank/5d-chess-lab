// The rule variants' 5dpgn and 5DUCI (static/js/variants/notation.js): random games of every
// variant with an analysis board, written and read back to the same turns, variations included;
// and a step written as the move list shows it reads too. Pasted or linked (record-io.js's
// readRecord), the same texts give the analysis board the same tree and line.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { VARIANTS, loadVariant } from '../static/js/variants/registry.js';
import { toPgn, toUci, pgnParts, readPgnMoves, uciParts, readUciMoves, candidates } from '../static/js/variants/notation.js';
import { readRecord } from '../static/js/variants/record-io.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

/** A random legal turn of the seat to move: random steps until it can be submitted. */
function randomTurn(st, random) {
  const seat = R.toMove(st);
  for (let tries = 0; tries < 40; tries++) {
    let s = st;
    const moves = [];
    for (let k = 0; k < 6 && !s.over; k++) {
      const c = candidates(s, seat);
      if (!c.length) break;
      const m = c[Math.floor(random() * c.length)];
      moves.push(R.stepRecord(m));
      s = R.playStep(s, seat, moves[moves.length - 1]);
      if (!s.pending.length && (s.over || R.submitStatus(s, seat).ok)) return { seat, moves };
    }
  }
  const turn = R.findLegalTurn(st, seat, { random, budget: 4000 });
  if (!Array.isArray(turn)) return null;
  let s = st;
  const moves = [];
  for (const m of turn) {
    moves.push(R.stepRecord(m));
    s = R.playStep(s, seat, moves[moves.length - 1]);
    while (s.pending.length) { const p = R.placeOptions(s)[0]; moves.push(p); s = R.place(s, p); }
  }
  return { seat, moves };
}

let games = 0, turns = 0, variations = 0;
for (const entry of VARIANTS) {
  const v = await loadVariant(entry.id);
  if (!v || v.meta.format) continue;
  const date = Date.UTC(2026, 11, 14, 22, 0, 0);
  for (let g = 0; g < 3; g++) {
    const random = rng(1000 * g + entry.id.length);
    const mode = v.meta.modes ? v.meta.modes[g % v.meta.modes.length].id : 'ffa';
    const rs = R.rulesAt(v.ruleset, date);
    const rec = { variant: v.id, mode, start: null, names: v.ruleset.seats.map((s) => s.name), date, turns: [] };
    const start = R.replay(rs, rec)[0];
    // A main line and a variation off it every few turns.
    const tree = [[null, null]];
    const pos = [start];
    let cur = 0;
    for (let t = 0; t < 14 && !pos[cur].over; t++) {
      const turn = randomTurn(pos[cur], random);
      if (!turn) break;
      if (t % 4 === 2) {
        const alt = randomTurn(pos[cur], random);
        if (alt && JSON.stringify(alt) !== JSON.stringify(turn)) { tree.push([cur, alt]); pos.push(R.playTurn(pos[cur], alt)); variations++; }
      }
      tree.splice(tree.length, 0, [cur, turn]);
      pos.push(R.playTurn(pos[cur], turn));
      // The main line is each node's first child: put it before the variation just added.
      if (t % 4 === 2 && tree[tree.length - 2][0] === cur && tree.length > 2 && tree[tree.length - 2][1] !== turn) {
        [tree[tree.length - 2], tree[tree.length - 1]] = [tree[tree.length - 1], tree[tree.length - 2]];
        [pos[pos.length - 2], pos[pos.length - 1]] = [pos[pos.length - 1], pos[pos.length - 2]];
        cur = tree.length - 2;
      } else cur = tree.length - 1;
      turns++;
    }
    const line = [];
    for (let c = cur; c; c = tree[c][0]) line.unshift(tree[c][1]);
    const full = { ...rec, turns: line, tree, at: cur };
    // 5dpgn: the same tree back (the same turns, in the same order of lines).
    const pgn = toPgn(v, rs, full);
    const { head, body } = pgnParts(pgn);
    assert.equal(head.Rules, v.id);
    const back = readPgnMoves(start, body);
    const shape = (tr) => {
      const kids = tr.map(() => []);
      tr.forEach(([p], i) => { if (i) kids[p].push(i); });
      const walk = (c) => kids[c].map((k) => [tr[k][1], walk(k)]);
      return JSON.stringify(walk(0));
    };
    assert.equal(shape(back.tree), shape(tree), `${v.id} 5dpgn round trip\n${pgn}`);
    // 5DUCI: the line back.
    const uci = toUci(v, full, rs);
    const u = uciParts(uci);
    assert.equal(u.variant, v.id);
    assert.equal(JSON.stringify(readUciMoves(start, u.moves)), JSON.stringify(line), `${v.id} 5DUCI round trip\n${uci}`);
    // Pasted on another variant's board: the text says which variant it is.
    const pasted = await readRecord(pgn, 'hex');
    assert.equal(pasted.v.id, v.id);
    assert.equal(shape(pasted.rec.tree), shape(tree), `${v.id} readRecord 5dpgn`);
    assert.equal(pasted.rec.mode, mode);
    const linked = await readRecord(uci);
    assert.equal(JSON.stringify(linked.rec.turns), JSON.stringify(line), `${v.id} readRecord 5DUCI`);
    games++;
  }
}
// A step as the move list writes it (short algebraic) reads as well.
const atomic = await loadVariant('atomic');
const a0 = R.replay(atomic.ruleset, { turns: [] })[0];
const t1 = readPgnMoves(a0, '1. e4 / (0T1)e7e5').tree;
assert.equal(t1.length, 3);
assert.deepEqual(t1[1][1].moves[0].slice(2), [4, 1, 0, 0, 4, 3]);
console.log(`variants-notation: ${games} games (${turns} turns, ${variations} variations) written and read back as 5dpgn and 5DUCI`);
