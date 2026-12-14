// Rule-variant games against Kairos through the `game` edge function's variant code
// (supabase/functions/game/variants.ts) on the real migrations in PGlite: a game created with
// `kairos` plays at once, its creator's page sends Kairos's turns (checked by the rules core like
// any), nobody else can, and it is listed with the games being played.
// Needs @electric-sql/pglite (npm i in .tools): node --experimental-strip-types tests/variants-kairos-fn.mjs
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
const T = ['tokenKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenKBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'];
const tabs = ['ktabA', 'ktabB'];
const refuse = (m) => { throw new Error(m); };
const tc = (b) => ({ base_ms: b.base_ms ?? null, inc_ms: b.inc_ms ?? 0, delay_ms: b.delay_ms ?? 0 });
const vh = (who, body) => handleVariant(body, Db, T[who], tabs[who], tc, refuse);
const row = async (id) => (await db.query('select * from public.variant_games where id = $1', [id])).rows[0];
const fails = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return; } assert.fail('expected ' + re); };

await fails(vh(0, { action: 'variant_create', variant: 'four', kairos: { level: 4 } }), /two-player/);
await fails(vh(0, { action: 'variant_create', variant: 'atomic', kairos: { level: 0 } }), /levels 1 to 8/);
// The player is Black; Kairos (level 5) White.
const g = await vh(0, { action: 'variant_create', variant: 'atomic', seat: 1, kairos: { level: 5 } });
assert.equal(g.kairos, 5, 'the answer says it is a game against Kairos');
let r = await row(g.id);
assert.equal(r.status, 'playing');
assert.deepEqual(r.engines, [5, null]);
const turn = (who, ply, seat, moves) => vh(who, { action: 'variant_turn', id: g.id, ply, turn: { seat, moves } });
assert.equal((await turn(1, 0, 0, [[0, 0, 4, 1, 0, 0, 4, 3]])).error, 'not a player', 'a stranger cannot play Kairos');
assert.equal((await turn(0, 0, 0, [[0, 0, 4, 1, 0, 0, 4, 4]])).error, 'illegal', "Kairos's turns are checked as any");
assert.ok((await turn(0, 0, 0, [[0, 0, 4, 1, 0, 0, 4, 3]])).ok, "Kairos's 1. e4 from its creator's page");
assert.equal((await turn(0, 1, 0, [[0, 2, 3, 1, 0, 2, 3, 3]])).error, 'resync', 'not Kairos to move');
assert.ok((await turn(0, 1, 1, [[0, 1, 4, 6, 0, 1, 4, 4]])).ok, "the player's 1... e5");
r = await row(g.id);
assert.equal(r.ply, 2);
assert.equal(r.turns.length, 2);
const rooms = await Db.rpc('variant_rooms', {});
assert.ok(rooms.some((x) => x.id === g.id && x.status === 'playing' && x.engines[0] === 5), 'listed with the games being played');
// Kairos resigns from its creator's page.
assert.ok((await vh(0, { action: 'variant_turn', id: g.id, ply: 2, turn: { seat: 0, event: 'resign' } })).ok);
r = await row(g.id);
assert.equal(r.status, 'over');
assert.deepEqual(r.result.winners, [1]);
console.log('variants-kairos-fn: games against Kairos created, played from the creator\'s page and listed');
