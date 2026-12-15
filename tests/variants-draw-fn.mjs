// Draw offers in a rule-variant game through the `game` edge function (supabase/functions/game/
// variants.ts) on the real migrations in PGlite: the core's 'draw' event is taken only while the
// other player's offer stands (never your own, never after their turn declined it, never against
// Kairos), and ends the game by agreement.
// Needs @electric-sql/pglite (npm i in .tools): node --experimental-strip-types tests/variants-draw-fn.mjs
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
const T = ['tokenDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenDBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenDCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'];
const tabs = ['dtabA', 'dtabB', 'dtabC'];
const refuse = (m) => { throw new Error(m); };
const tc = (b) => ({ base_ms: b.base_ms ?? null, inc_ms: b.inc_ms ?? 0, delay_ms: b.delay_ms ?? 0 });
const vh = (who, body) => handleVariant(body, Db, T[who], tabs[who], tc, refuse);
const row = async (id) => (await db.query('select * from public.variant_games where id = $1', [id])).rows[0];

// Atomic 5D: 1. e4 e5 2. Nf3 Nc6 (a step: [l, v, x, y, l2, v2, x2, y2], v = 2(T-1) + colour).
const MOVES = [[[0, 0, 4, 1, 0, 0, 4, 3]], [[0, 1, 4, 6, 0, 1, 4, 4]], [[0, 2, 6, 0, 0, 2, 5, 2]], [[0, 3, 1, 7, 0, 3, 2, 5]]];
const g = await vh(0, { action: 'variant_create', variant: 'atomic', base_ms: 300000, inc_ms: 2000, private: true, seat: 0 });
await Db.rpc('variant_join', { p_token: T[1], p_tab: tabs[1], p_id: g.id });
const turn = (who, ply, t) => vh(who, { action: 'variant_turn', id: g.id, ply, turn: t });
const offer = (who) => Db.rpc('variant_offer_draw', { p_token: T[who], p_id: g.id });

assert.ok((await turn(0, 0, { seat: 0, moves: MOVES[0] })).ok);
assert.ok((await turn(1, 1, { seat: 1, moves: MOVES[1] })).ok);
assert.equal((await turn(1, 2, { seat: 1, event: 'draw' })).error, 'illegal', 'no offer to accept');
await offer(0);
assert.equal((await row(g.id)).draw_offer, 0);
assert.equal((await turn(0, 2, { seat: 0, event: 'draw' })).error, 'illegal', 'not your own offer');
assert.equal((await turn(2, 2, { seat: 1, event: 'draw' })).error, 'not a player', 'not a spectator');
assert.ok((await turn(0, 2, { seat: 0, moves: MOVES[2] })).ok, 'the offerer plays on: the offer stands');
assert.equal((await row(g.id)).draw_offer, 0);
assert.ok((await turn(1, 3, { seat: 1, moves: MOVES[3] })).ok, 'the other player plays a turn instead');
assert.equal((await row(g.id)).draw_offer, null, 'which declined it');
assert.equal((await turn(1, 4, { seat: 1, event: 'draw' })).error, 'illegal');
await Db.rpc('variant_offer_draw', { p_token: T[1], p_id: g.id });
const r = await turn(0, 4, { seat: 0, event: 'draw' });
assert.ok(r.ok, 'accepted');
const end = await row(g.id);
assert.equal(end.status, 'over');
assert.deepEqual(end.result, { winners: [], draw: true, reason: 'agreement' });
assert.deepEqual(end.turns.at(-1), { seat: 0, event: 'draw', clk: end.turns.at(-1).clk });

// Against Kairos: no draw.
const k = await vh(2, { action: 'variant_create', variant: 'atomic', base_ms: 300000, inc_ms: 0, seat: 0, kairos: { level: 2 } });
const kt = (ply, t) => vh(2, { action: 'variant_turn', id: k.id, ply, turn: t });
assert.ok((await kt(0, { seat: 0, moves: MOVES[0] })).ok);
assert.ok((await kt(1, { seat: 1, moves: MOVES[1] })).ok);
await db.query('update public.variant_games set draw_offer = 1 where id = $1', [k.id]); // even if one were there
assert.equal((await kt(2, { seat: 0, event: 'draw' })).error, 'illegal');

console.log('variants-draw-fn: draws agreed only on a standing offer of the other player, never against Kairos');
await db.close();
