// A rule-variant game from a position ("Continue from here" against a friend or online) through
// the `game` edge function (supabase/functions/game/variants.ts) on the real migrations in
// PGlite: the turns so far are replayed and refused when illegal, over or not for this variant;
// the game starts from them when its seats fill, with the right seat to move, and plays on.
// Needs @electric-sql/pglite (npm i in .tools): node --experimental-strip-types tests/variants-opening-fn.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const { handleVariant } = await import('../supabase/functions/game/variants.ts');

const db = await migratedDb();
if (!db) process.exit(0);
const Db = {
  async rpc(fn, args) {
    const names = Object.keys(args);
    const vals = Object.values(args).map((v) => (v != null && typeof v === 'object' ? JSON.stringify(v) : v));
    const r = await db.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, vals);
    return r.rows[0].r;
  },
};
const T = ['tokenOAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenOBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenOCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'];
const tabs = ['otabA', 'otabB', 'otabC'];
const refuse = (m) => { throw new Error(m); };
const tc = (b) => ({ base_ms: b.base_ms ?? null, inc_ms: b.inc_ms ?? 0, delay_ms: b.delay_ms ?? 0 });
const vh = (who, body) => handleVariant(body, Db, T[who], tabs[who], tc, refuse);
const row = async (id) => (await db.query('select * from public.variant_games where id = $1', [id])).rows[0];
const fails = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return; } assert.fail('expected ' + re); };

// Atomic 5D after 1. e4 e5 2. Nf3: Black to move. (A step: [l, v, x, y, l2, v2, x2, y2], v = 2(T-1) + colour.)
const opening = [
  { seat: 0, moves: [[0, 0, 4, 1, 0, 0, 4, 3]] },
  { seat: 1, moves: [[0, 1, 4, 6, 0, 1, 4, 4]] },
  { seat: 0, moves: [[0, 2, 6, 0, 0, 2, 5, 2]] },
];
const create = (who, extra) => vh(who, { action: 'variant_create', variant: 'atomic', base_ms: 300000, inc_ms: 2000, private: true, ...extra });

await fails(create(0, { turns: [opening[0], { seat: 1, moves: [[0, 1, 4, 6, 0, 1, 4, 3]] }] }), /cannot be played/); // a pawn cannot jump three
await fails(create(0, { turns: [{ seat: 0, event: 'resign' }] }), /cannot be played/);
await fails(create(0, { turns: 'e4' }), /cannot be played/);
await fails(vh(0, { action: 'variant_create', variant: 'atomic', turns: opening, kairos: { level: 3 } }), /on your page/);
await fails(vh(0, { action: 'variant_create', variant: 'four', turns: opening }), /cannot be played|start position/);

// The creator plays White; the friend who joins is Black, to move.
const g = await create(0, { seat: 0, turns: opening });
let r = await row(g.id);
assert.equal(r.status, 'open');
assert.equal(r.ply, 3);
assert.equal(r.turns.length, 3, 'the turns so far are the record');
assert.equal((await Db.rpc('variant_join', { p_token: T[1], p_tab: tabs[1], p_id: g.id })).seat, 1);
r = await row(g.id);
assert.equal(r.status, 'playing');
assert.equal(r.to_move, 1, 'Black to move, as on the board it came from');
const turn = (who, ply, seat, moves) => vh(who, { action: 'variant_turn', id: g.id, ply, turn: { seat, moves } });
assert.equal((await turn(0, 3, 0, [[0, 4, 3, 1, 0, 4, 3, 3]])).error, 'resync', 'not White to move');
assert.ok((await turn(1, 3, 1, [[0, 3, 1, 7, 0, 3, 2, 5]])).ok, '2... Nc6');
assert.ok((await turn(0, 4, 0, [[0, 4, 3, 1, 0, 4, 3, 3]])).ok, '3. d4');
r = await row(g.id);
assert.equal(r.ply, 5);
assert.equal(r.turns.length, 5);
assert.equal(r.to_move, 1);

// A game without an opening still starts with seat 0 to move. (Another player: one game at a time.)
const plain = await create(2, { seat: 1 });
await Db.rpc('variant_join', { p_token: T[1], p_tab: tabs[1], p_id: plain.id });
r = await row(plain.id);
assert.equal(r.to_move, 0);
assert.equal(r.ply, 0);
console.log('variants-opening-fn: games from a position checked, started with the right seat to move and played on');
await db.close();
