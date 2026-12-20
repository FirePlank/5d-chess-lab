// Online rule variants without a server: the `game` edge function's copies of the rules core and
// rulesets (supabase/functions/_shared/variants, made by scripts/sync_variants_server.sh) are the
// page's files, and a seat's view of a hidden-information position (core/view.js) rebuilds it.
// Run: node tests/variants-online.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as R from '../static/js/variants/core/rules.js';
import { viewOf, stateFromView } from '../static/js/variants/core/view.js';
import { fog } from '../static/js/variants/fog/ruleset.js';
import { four } from '../static/js/variants/four/ruleset.js';

const text = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
for (const f of ['core/rules.js', 'core/view.js', 'classic/ruleset.js', 'four/ruleset.js', 'duck/ruleset.js', 'fog/ruleset.js', 'atomic/ruleset.js', 'crazyhouse/ruleset.js', 'handbrain/ruleset.js', 'bughouse/ruleset.js', 'hex/ruleset.js', 'cube/ruleset.js']) {
  assert.equal(text(`../supabase/functions/_shared/variants/${f}`), text(`../static/js/variants/${f}`),
    `supabase/functions/_shared/variants/${f} differs from static/js/variants/${f}: run scripts/sync_variants_server.sh`);
}

function rng(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}
/** A position after `n` random turns. */
function play(rs, n, seed) {
  const random = rng(seed);
  let st = R.beginTurn(R.initialState(rs, 'ffa'));
  for (let i = 0; i < n && !st.over; i++) {
    const seat = R.toMove(st);
    const turn = R.findLegalTurn(st, seat, { random, budget: 4000 });
    if (!Array.isArray(turn)) break;
    let d = st;
    for (const m of turn) d = R.playStep(d, seat, R.stepRecord(m));
    st = d.over ? d : R.submitTurn(d, seat);
  }
  return st;
}
const pieces = (st) => [...st.lines.values()].map((l) => [l.l, l.start, l.creator, l.parent, l.branchV, l.boards.map((b) => b.sq.map((p) => (p ? `${p.s}${p.k}${+p.m}${+p.pr}` : '.')).join(''))]);

// Nothing hidden: a view rebuilds the position exactly, and the seat to move has the same moves.
const all = () => () => true;
const s4 = play(four, 12, 5);
const { st: r4 } = stateFromView(four, JSON.parse(JSON.stringify(viewOf(s4, 0, all))));
assert.deepEqual(pieces(r4), pieces(s4));
assert.deepEqual([r4.lmin, r4.lmax, r4.alive, r4.points], [s4.lmin, s4.lmax, s4.alive, s4.points]);
assert.equal(R.toMove(r4), R.toMove(s4));
assert.equal(R.seatMoves(r4, R.toMove(r4)).length, R.seatMoves(s4, R.toMove(s4)).length);

// Fog: the view holds the seat's pieces and what they see, nothing else; the opponent's last-move
// marks are left out.
let hiddenPieces = 0;
for (let seed = 1; seed <= 4; seed++) {
  const st = play(fog, 10 + seed, seed);
  if (st.over) continue;
  const seat = R.toMove(st);
  const view = JSON.parse(JSON.stringify(viewOf(st, seat, fog.hooks.visibility)));
  assert.ok(!JSON.stringify(view).includes(`"seat":${1 - seat},"from"`), 'no opponent move marks');
  const { st: rs, visible } = stateFromView(fog, view);
  const see = fog.hooks.visibility(st, seat);
  for (const line of st.lines.values()) {
    line.boards.forEach((b, i) => {
      const v = line.start + i;
      const rb = R.boardAt(rs, line.l, v);
      b.sq.forEach((pc, q) => {
        const x = q % 8, y = (q - x) / 8;
        const ok = (pc && pc.s === seat) || see(line.l, v, x, y);
        assert.equal(visible(line.l, v, x, y), !!ok);
        if (ok) assert.deepEqual(rb.sq[q], pc ? { s: pc.s, k: pc.k, m: !!pc.m, pr: !!pc.pr } : null);
        else { assert.equal(rb.sq[q], null); if (pc) hiddenPieces++; }
      });
    });
  }
  // The seat's own moves are all there (the fog only hides; a blocked pawn's blocker aside).
  const mine = new Set(R.seatMoves(st, seat).map((m) => JSON.stringify([m.from, m.to])));
  for (const m of mine) assert.ok(R.seatMoves(rs, seat).some((x) => JSON.stringify([x.from, x.to]) === m), 'a legal move survives the view');
  // Boards the view does not have (the page's own draft) answer null.
  assert.equal(visible(99, 0, 0, 0), null);
}
assert.ok(hiddenPieces > 0, 'the fog hides enemy pieces');

console.log('variants-online: server copies match; views rebuild positions and hide what the fog hides');
