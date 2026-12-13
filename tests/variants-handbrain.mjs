// Hand and Brain 5D (static/js/variants/handbrain/ruleset.js): the steps of a turn (name, move,
// end), what each allows, turns that end by themselves, and random games; then the edge function's
// steps (supabase/functions/game/variants.ts) on the migrations in PGlite, if installed: roles,
// Kairos's seats played by its teammate, stale steps, the turn appended, resignation.
// Run: node --experimental-strip-types tests/variants-handbrain.mjs
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import * as H from '../static/js/variants/handbrain/ruleset.js';

const rs = H.handbrain;
const st0 = R.beginTurn(R.initialState(rs));
assert.equal(rs.stalemate, 'exiled');
assert.equal(H.ROLES.length, 4);
assert.equal(H.roleSeat(1, 'hand'), 3);

// ---- the first turn: one board, so one name and one move
assert.deepEqual(H.kindsOn(st0, 0, 0, 0), ['n', 'p'], 'knights and pawns can move at the start');
assert.throws(() => H.step(st0, null, { kind: 'name', board: [0, 0], piece: 'b' }), /bishop/);
assert.throws(() => H.step(st0, null, { kind: 'move', move: [0, 0, 6, 0, 0, 0, 5, 2] }), /not named/);
assert.throws(() => H.step(st0, null, { kind: 'end' }), /must/);
let r = H.step(st0, null, { kind: 'name', board: [0, 0], piece: 'n' });
assert.deepEqual(r.draft, { moves: [], name: { l: 0, v: 0, k: 'n' } });
assert.equal(r.turn, null);
assert.throws(() => H.step(st0, r.draft, { kind: 'name', board: [0, 0], piece: 'p' }), /named already/);
assert.throws(() => H.step(st0, r.draft, { kind: 'move', move: [0, 0, 4, 1, 0, 0, 4, 3] }), /named piece/, 'a pawn when a knight is named');
r = H.step(st0, r.draft, { kind: 'move', move: [0, 0, 6, 0, 0, 0, 5, 2] });
assert.deepEqual(r.turn, { seat: 0, moves: [[0, 0, 6, 0, 0, 0, 5, 2]] }, 'the only board moved: the turn ends by itself');

// ---- random games by steps: every turn the brain and hand build, the core accepts
let rnd = 11;
const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (a) => a[Math.floor(rand() * a.length)];
let turns = 0, ends = 0, multi = 0, over = 0, slowest = 0;
for (let game = 0; game < 3; game++) {
  let st = st0;
  for (let t = 0; t < 16 && !st.over; t++) {
    let draft = null;
    for (let guard = 0; guard < 200; guard++) {
      const side = R.toMove(st);
      const ps = H.draftState(st, draft ? draft.moves : []);
      const ph = draft && draft.moves.length ? H.phase(ps, side) : 'name';
      let s;
      if (draft && draft.name) s = { kind: 'move', move: R.stepRecord(pick(H.handMoves(ps, side, draft.name))) };
      else if (ph === 'choose' && rand() < 0.7) { s = { kind: 'end' }; ends++; }
      else {
        // As a brain clicks: a board at a time (a must-move one while there are some).
        const boards = H.ownBoards(ps, side);
        const must = boards.filter((x) => x.must);
        let kinds = [], b = null;
        for (const x of [...(must.length ? must : boards)].sort(() => rand() - 0.5)) {
          kinds = H.kindsOn(ps, side, x.l, x.v);
          if (kinds.length) { b = x; break; }
        }
        s = { kind: 'name', board: [b.l, b.v], piece: pick(kinds) };
      }
      const t1 = Date.now();
      const res = H.step(st, draft, s);
      slowest = Math.max(slowest, Date.now() - t1);
      draft = res.draft;
      if (res.turn) {
        if (res.turn.moves.length > 1) multi++;
        st = R.playTurn(st, res.turn);
        turns++;
        break;
      }
    }
  }
  if (st.over) over++;
}
assert.ok(turns > 30 && multi > 3, `turns ${turns}, turns of several moves ${multi}`);
assert.equal(R.exiled(st0, 0), false);
console.log(`random games: ${turns} turns, slowest server step ${slowest} ms`);

// ---- the edge function's steps on the database (PGlite), if installed
let PGlite = null, pgcrypto;
try {
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(new URL('../.tools/package.json', import.meta.url));
  const esm = (m) => pathToFileURL(require.resolve(m).replace(/\.cjs$/, '.js')).href;
  ({ PGlite } = await import(esm('@electric-sql/pglite')));
  ({ pgcrypto } = await import(esm('@electric-sql/pglite/contrib/pgcrypto')));
} catch (e) { PGlite = null; }
if (PGlite && process.features.typescript) {
  const { readFileSync, readdirSync } = await import('node:fs');
  globalThis.Deno = { env: { get: () => 'secret' } };
  const { handleVariant } = await import('../supabase/functions/game/variants.ts');
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(readFileSync(new URL('supabase-stub.sql', import.meta.url), 'utf8'));
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const rpc = async (fn, args) => {
    const names = Object.keys(args);
    const vals = Object.values(args).map((v) => (v != null && typeof v === 'object' ? JSON.stringify(v) : v));
    const res = await db.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, vals);
    return res.rows[0].r;
  };
  const refuse = (m) => { throw new Error(m); };
  const tc = (b) => ({ base_ms: b.base_ms ?? null, inc_ms: b.inc_ms ?? 0, delay_ms: b.delay_ms ?? 0 });
  const T = ['tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'];
  const call = (who, body) => handleVariant(body, { rpc }, T[who], 'tab' + who, tc, refuse);
  const row = async (id) => (await db.query('select * from public.variant_games where id = $1', [id])).rows[0];
  const { id } = await call(0, { action: 'variant_create', variant: 'handbrain', base_ms: 300000, inc_ms: 2000, seat: 0 });
  assert.equal((await row(id)).seats, 4, 'a Hand and Brain room has four seats');
  // A: White brain, Kairos: White hand, B: Black brain, C: Black hand.
  await rpc('variant_hb_engine', { p_token: T[0], p_id: id, p_seat: 1, p_level: 3 });
  await rpc('variant_join', { p_token: T[1], p_tab: 'tab1', p_id: id, p_seat: 2 });
  await rpc('variant_join', { p_token: T[2], p_tab: 'tab2', p_id: id, p_seat: 3 });
  await rpc('variant_hb_start', { p_token: T[0], p_id: id });
  const step = (who, ply, n, s) => call(who, { action: 'variant_hb_step', id, ply, n, step: s });
  assert.equal((await step(1, 0, 0, { kind: 'name', board: [0, 0], piece: 'n' })).error, 'resync', 'not Black\'s turn');
  assert.match((await call(0, { action: 'variant_turn', id, ply: 0, turn: { seat: 0, moves: [[0, 0, 6, 0, 0, 0, 5, 2]] } })).message, /one step at a time/);
  assert.match((await step(0, 0, 0, { kind: 'name', board: [0, 0], piece: 'b' })).message, /bishop/);
  assert.ok((await step(0, 0, 0, { kind: 'name', board: [0, 0], piece: 'n' })).ok);
  assert.deepEqual((await row(id)).draft.name, { l: 0, v: 0, k: 'n' });
  assert.equal((await step(0, 0, 0, { kind: 'move', move: [0, 0, 6, 0, 0, 0, 5, 2] })).error, 'resync', 'a stale step');
  // White's hand is Kairos: its teammate's page (A) plays its move.
  assert.ok((await step(0, 0, 1, { kind: 'move', move: [0, 0, 6, 0, 0, 0, 5, 2] })).ok);
  let g = await row(id);
  assert.equal(g.ply, 1);
  assert.equal(g.draft, null);
  assert.deepEqual(g.turns[0].moves, [[0, 0, 6, 0, 0, 0, 5, 2]]);
  // Black: the hand can't name, the brain can't move.
  assert.match((await step(2, 1, 0, { kind: 'name', board: [0, 1], piece: 'p' })).message, /brain names/);
  assert.ok((await step(1, 1, 0, { kind: 'name', board: [0, 1], piece: 'p' })).ok);
  assert.match((await step(1, 1, 1, { kind: 'move', move: [0, 1, 4, 6, 0, 1, 4, 4] })).message, /hand moves/);
  assert.ok((await step(2, 1, 1, { kind: 'move', move: [0, 1, 4, 6, 0, 1, 4, 4] })).ok);
  assert.equal((await row(id)).ply, 2);
  // Resignation: either player of a side, on any turn.
  assert.ok((await step(2, 2, 0, { kind: 'resign' })).ok);
  g = await row(id);
  assert.equal(g.status, 'over');
  assert.deepEqual(g.result.winners, [0]);
  console.log(`handbrain: steps, ${turns} random turns (${multi} of several moves, ${ends} ended by the brain, ${over} games over) and the edge function on the database passed`);
} else {
  console.log(`handbrain: steps and ${turns} random turns passed (the edge function's part needs PGlite in .tools and --experimental-strip-types)`);
}
