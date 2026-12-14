// Bughouse 5D through the `game` edge function's variant code (supabase/functions/game/variants.ts)
// on the real migrations in PGlite: the room starts two boards, a capture is sent to the partner,
// a drop needs the piece to have arrived, and a resignation on one board ends both.
// Needs @electric-sql/pglite (npm i in .tools): node --experimental-strip-types tests/variants-bughouse-fn.mjs
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const here = new URL('.', import.meta.url);
const require = createRequire(new URL('../.tools/package.json', import.meta.url));
let PGlite, pgcrypto;
try {
  const esm = (m) => pathToFileURL(require.resolve(m).replace(/\.cjs$/, '.js')).href;
  ({ PGlite } = await import(esm('@electric-sql/pglite')));
  ({ pgcrypto } = await import(esm('@electric-sql/pglite/contrib/pgcrypto')));
} catch (e) {
  console.log('skipped: @electric-sql/pglite is not installed (npm i in .tools)');
  process.exit(0);
}
const { handleVariant } = await import('../supabase/functions/game/variants.ts');

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(readFileSync(new URL('supabase-stub.sql', here), 'utf8'));
const dir = new URL('../supabase/migrations/', here);
for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
const Db = {
  async rpc(fn, args) {
    const names = Object.keys(args);
    const r = await db.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args));
    return r.rows[0].r;
  },
};
const T = ['tokenBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenBCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', 'tokenBDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'];
const tabs = ['btabA', 'btabB', 'btabC', 'btabD'];
const refuse = (m) => { throw new Error(m); };
const tc = (b) => ({ base_ms: b.base_ms ?? null, inc_ms: b.inc_ms ?? 0, delay_ms: b.delay_ms ?? 0 });
const vh = (who, body) => handleVariant(body, Db, T[who], tabs[who], tc, refuse);
const row = async (id) => (await db.query('select * from public.variant_games where id = $1', [id])).rows[0];
const record = async (id) => (await db.query('select turns from private.variant_turns where id = $1', [id])).rows[0].turns;

const room = await vh(0, { action: 'variant_create', variant: 'bughouse', base_ms: 300000, inc_ms: 0 });
assert.equal((await row(room.id)).seats, 4, 'a room of four');
for (let s = 1; s < 4; s++) await Db.rpc('variant_join', { p_token: T[s], p_tab: tabs[s], p_id: room.id, p_seat: s });
const [b1, b2] = (await row(room.id)).boards;
assert.equal((await vh(0, { action: 'variant_turn', id: room.id, ply: 0, turn: { seat: 0, moves: [[0, 0, 4, 1, 0, 0, 4, 3]] } })).error, 'illegal', 'no turns in the room');

// Board 1: 1. e4 d5 2. exd5: the pawn goes to board 2's Black (room seat 3, White's partner).
const turn = async (who, id, ply, seat, moves) => vh(who, { action: 'variant_turn', id, ply, turn: { seat, moves } });
assert.ok((await turn(0, b1, 0, 0, [[0, 0, 4, 1, 0, 0, 4, 3]])).ok);
assert.ok((await turn(1, b1, 1, 1, [[0, 1, 3, 6, 0, 1, 3, 4]])).ok);
// Board 2: White plays Nf3 before the capture; Black can't drop a pawn it hasn't got.
assert.ok((await turn(2, b2, 0, 0, [[0, 0, 6, 0, 0, 0, 5, 2]])).ok);
let r = await turn(3, b2, 1, 1, [[0, 1, 4, 4, 'p']]);
assert.equal(r.error, 'illegal', 'no pawn to drop yet: ' + JSON.stringify(r));
assert.ok((await turn(0, b1, 2, 0, [[0, 2, 4, 3, 0, 2, 3, 4]])).ok);
let rec1 = await record(b1);
assert.equal(rec1[2].give, 'p', 'the capture is sent');
assert.equal(rec1[2].sync, 1, 'board 2 had one turn then');
assert.equal(rec1[0].give, undefined);
r = await turn(3, b2, 1, 1, [[0, 1, 4, 4, 'p']]);
assert.ok(r.ok, 'the pawn has arrived: ' + JSON.stringify(r));
const rec2 = await record(b2);
assert.equal(rec2[1].sync, 3);
// Board 1's Black resigns: team B (seats 1 and 2) loses; board 2 ends with it.
assert.ok((await vh(1, { action: 'variant_turn', id: b1, ply: 3, turn: { seat: 1, event: 'resign' } })).ok);
const g1 = await row(b1), g2 = await row(b2), m = await row(room.id);
assert.equal(g1.status, 'over');
assert.deepEqual(g1.result.winners, [0]);
assert.equal(g2.status, 'over');
assert.deepEqual(g2.result.winners, [1], 'board 2: Black, the winner\'s partner, wins');
assert.deepEqual((await record(b2)).at(-1), { seat: 0, event: 'partner', why: 'resign' });
assert.deepEqual(m.result.winners, [0, 3], 'team A wins the match');
assert.equal((await vh(2, { action: 'variant_turn', id: b2, ply: 3, turn: { seat: 0, moves: [[0, 2, 1, 0, 0, 2, 2, 2]] } })).error, 'over');
console.log('variants-bughouse-fn: boards, gifts, drops and the shared end passed');
