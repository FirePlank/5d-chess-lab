// Private games (supabase/migrations/20261218120000_private_games.sql) in PGlite: a private game,
// finished, live or a variant room, is read only by its players (a signed-in account, or the
// browser whose player token the request carries in x-player-token) and by admins; a stranger and
// the public listing see nothing, and public games are untouched. Realtime gets private rows on
// their secret feed only.
// Needs @electric-sql/pglite (npm i in .tools): node tests/private-games-sql.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const db = await migratedDb();
if (!db) process.exit(0);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const as = (u) => db.exec(`set request.jwt.claim.sub = '${u || ''}'`);
const tok = (t) => db.exec(t ? `set request.headers = '{"x-player-token": "${t}"}'` : `set request.headers = '{}'`);
const fails = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return; } assert.fail('expected an error ' + re); };

const U1 = '11111111-1111-1111-1111-111111111111', ADM = '44444444-4444-4444-4444-444444444444';
await q(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"name": "Alice"}'), ($2, '{"name": "Admin"}')`, [U1, ADM]);
await q(`insert into auth.identities (user_id, provider, provider_id) values ($1, 'discord', '1'), ($2, 'discord', '4')`, [U1, ADM]);
const TA = 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', TB = 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', TC = 'tokenCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', TH = 'tokenHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH';
for (const [u, t] of [[U1, TH + 'x'], [ADM, TH]]) { await as(u); await q('select public.account_link(p_token => $1)', [t]); }
await q('update public.profiles set admin = true where user_id = $1', [ADM]);
await as(null);
const pid = async (t) => (await q('select private.pid($1) p', [t]))[0].p;
const [PA, PB, PC] = [await pid(TA), await pid(TB), await pid(TC)];

const game = async (id, priv, wu = null) => {
  await q(`insert into public.games (id, created_at, ended_at, variant, position, base_ms, result, termination, move_count, white_name, black_name, moves, record, white_user, private)
    values ($1, now(), now(), 'Standard - Turn Zero', 'startpos', 300000, '1-0', 'checkmate', 10, 'A', 'B', '[]', '', $2, $3)`, [id, wu, priv]);
  await q('insert into public.player_games (game_id, color, player, user_id) values ($1, 1, $2, $3), ($1, 2, $4, null)', [id, wu ? 'u'.repeat(64) : PA, wu, wu ? 'v'.repeat(64) : PB]);
  await q(`insert into public.engine_games (game_id, color, engine, engine_version, strength_level) values ($1, 2, 'Kairos', 'x', 3)`, [id]);
};
await game('pub', false);
await game('priv', true);
await game('priv-acct', true, U1);
await q(`insert into public.live_games (id, variant, position, setup, start_to_move, to_move, white, black, ply, private)
  values ('live-priv', 'Standard - Turn Zero', 'startpos', '', 1, 1, $1, $2, 4, true), ('live-pub', 'Standard - Turn Zero', 'startpos', '', 1, 1, $1, $2, 4, false)`, [PA, PB]);
await q(`insert into public.variant_games (id, variant, seats, owner, players, tabs, users, names, engines, status, ply, private)
  values ('v-priv', 'atomic', 2, $1, array[$1, $2]::text[], array[null, null]::text[], array[null, null]::uuid[], array[null, null]::text[], array[null, null]::smallint[], 'playing', 6, true),
         ('v-open', 'atomic', 2, $1, array[$1, null]::text[], array[null, null]::text[], array[null, null]::uuid[], array[null, null]::text[], array[null, null]::smallint[], 'open', 0, true),
         ('v-pub', 'atomic', 2, $1, array[$1, $2]::text[], array[null, null]::text[], array[null, null]::uuid[], array[null, null]::text[], array[null, null]::smallint[], 'playing', 6, false)`, [PA, PB]);

// Bughouse: a match room and its two boards, four players (PA, PB on board 1; PC and a fourth on board 2), private.
const PD = await pid('tokenDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD');
const bh = (id, players, match) => q(`insert into public.variant_games (id, variant, seats, owner, players, tabs, users, names, engines, status, ply, private, match)
  values ($1, 'atomic', 2, $2, $3::text[], array[null, null]::text[], array[null, null]::uuid[], array[null, null]::text[], array[null, null]::smallint[], 'playing', 2, true, $4)`, [id, PA, players, match]);
await bh('bh-room', [PA, PB], null);
await bh('bh-1', [PA, PB], 'bh-room');
await bh('bh-2', [PC, PD], 'bh-room');

/** The ids of `table` this requester can read (an anonymous browser, a token, an account). */
const seen = async (table, col = 'id') => (await q(`select ${col} as id from public.${table} order by 1`)).map((r) => r.id);
const readAs = async (who, token, fn) => {
  await db.exec(`set role ${who === 'anon' ? 'anon' : 'authenticated'}`);
  await tok(token);
  await as(who === 'anon' ? null : who);
  try { return await fn(); } finally { await db.exec('reset role'); await tok(null); await as(null); }
};
const all = async () => ({
  games: await seen('games'), pg: [...new Set(await seen('player_games', 'game_id'))], eg: await seen('engine_games', 'game_id'),
  live: await seen('live_games'), variants: await seen('variant_games'),
});

// A stranger (no token, a wrong token, a bad token) sees the public games only.
for (const t of [null, TC, 'short']) {
  const s = await readAs('anon', t, all);
  assert.deepEqual(s.games, ['pub'], 'finished games, token ' + t);
  assert.deepEqual(s.pg, ['pub']);
  assert.deepEqual(s.eg, ['pub']);
  assert.deepEqual(s.live, ['live-pub']);
  assert.deepEqual(s.variants.filter((v) => !v.startsWith('bh-')), ['v-open', 'v-pub'], 'a room not started yet is read by its link');
}
// A guest player (either side) reads what they played, nothing of anyone else's (no other game here).
for (const t of [TA, TB]) {
  const s = await readAs('anon', t, all);
  assert.deepEqual(s.games, ['priv', 'pub'], 'guest, finished');
  assert.deepEqual(s.pg, ['priv', 'pub']);
  assert.deepEqual(s.eg, ['priv', 'pub']);
  assert.deepEqual(s.live, ['live-priv', 'live-pub']);
  assert.deepEqual(s.variants.filter((v) => !v.startsWith('bh-')), ['v-open', 'v-priv', 'v-pub']);
}
// Bughouse: PC plays board 2 only, and reads the room and board 1 too; a stranger none of the three.
assert.deepEqual((await readAs('anon', TC, all)).variants.filter((v) => v.startsWith('bh-')), ['bh-1', 'bh-2', 'bh-room']);
assert.deepEqual((await readAs('anon', 'tokenEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE', all)).variants.filter((v) => v.startsWith('bh-')), []);
// A signed-in player: their account's games, from any browser.
let s = await readAs(U1, TC, all);
assert.deepEqual(s.games, ['priv-acct', 'pub']);
// An admin reads all.
s = await readAs(ADM, TC, all);
assert.deepEqual(s.games, ['priv', 'priv-acct', 'pub']);
assert.deepEqual(s.live, ['live-priv', 'live-pub']);
assert.deepEqual(s.variants.filter((v) => !v.startsWith('bh-')), ['v-open', 'v-priv', 'v-pub']);
// ... and a non-admin account does not.
s = await readAs(U1, null, all);
assert.deepEqual(s.live, ['live-pub']);

// Only players see the feed of a private game; public rows have none.
assert.equal((await q(`select feed from public.live_games where id = 'live-pub'`))[0].feed, null);
const feed = (await q(`select feed from public.live_games where id = 'live-priv'`))[0].feed;
assert.match(feed, /^[0-9a-f]{32}$/);
assert.equal(await readAs('anon', TC, async () => (await q(`select feed from public.live_games where id = 'live-priv'`)).length), 0);
assert.equal(await readAs('anon', TA, async () => (await q(`select feed from public.live_games where id = 'live-priv'`))[0].feed), feed);

// Realtime: a change of a private row goes out on its feed only; a public row's on its own
// topic and the lobby's (private channels: read by anyone, sent on by no page).
await q('delete from realtime.sent');
await q(`update public.live_games set ply = 5 where id = 'live-pub'`);
let sent = await q('select * from realtime.sent order by topic');
assert.deepEqual(sent.map((s) => [s.topic, s.is_private, s.payload.new.ply]), [['live:live-pub', true, 5], ['live:lobby', true, 5]]);
await q('delete from realtime.sent');
await q(`update public.live_games set ply = 5 where id = 'live-priv'`);
sent = await q('select * from realtime.sent');
assert.equal(sent.length, 1);
assert.equal(sent[0].topic, 'feed:' + feed);
assert.equal(sent[0].event, 'row');
assert.equal(sent[0].is_private, false);
assert.equal(sent[0].payload.eventType, 'UPDATE');
assert.equal(sent[0].payload.new.ply, 5);
await q(`delete from public.live_games where id = 'live-priv'`);
sent = await q(`select * from realtime.sent where payload ->> 'eventType' = 'DELETE'`);
assert.equal(sent.length, 1);
assert.equal(sent[0].payload.old.id, 'live-priv');

// Who may read and send on the public rows' topics (Realtime Authorization).
await q(`insert into realtime.messages (topic, extension, event, private) values ('live:live-pub', 'broadcast', 'row', true), ('feed:x', 'broadcast', 'row', true)`);
const topicRows = (topic) => readAs('anon', null, async () => { await db.exec(`set realtime.topic = '${topic}'`); return (await q('select topic from realtime.messages')).length; });
// (Realtime lets a channel join when its topic's policy shows any row.)
assert.ok(await topicRows('live:live-pub') > 0);
assert.equal(await topicRows('feed:x'), 0);
await assert.rejects(readAs('anon', null, async () => { await db.exec(`set realtime.topic = 'live:live-pub'`); await q(`insert into realtime.messages (topic, extension, event, private) values ('live:live-pub', 'broadcast', 'row', true)`); }));
await db.exec(`reset realtime.topic`);

// Opening a game by id (the game page): anyone with the id (the link), players with their side.
const open = (t, id) => readAs('anon', t, async () => (await q('select public.game_open($1, $2, $3) r', [t || TC, 'tab12345', id]))[0].r);
let r = await open(TC, 'priv');
assert.equal(r.game.id, 'priv', 'a stranger with the link opens a private game');
assert.equal(r.role ?? null, null, 'but is not a player of it');
assert.equal((await open(TC, 'pub')).game.id, 'pub');
r = await open(TA, 'priv');
assert.equal(r.game.id, 'priv'); assert.equal(r.role, 1);
assert.equal((await open(TB, 'priv')).role, 2);
await as(ADM);
r = (await q('select public.game_open($1, $2, $3) r', [TC, 'tab12345', 'priv']))[0].r;
assert.equal(r.game.id, 'priv');
await as(null);
r = (await q('select public.game_open($1, $2, $3) r', [TC, 'tab12345', 'nothing']))[0].r;
assert.equal(r.game, null); assert.equal(r.private, undefined);

// A profile lists the person's private games only to the person and the admins.
await q('update public.player_games set user_id = $1 where game_id in (\'priv-acct\', \'pub\') and color = 1', [U1]);
const listed = (who) => readAs(who === 'anon' ? 'anon' : who, null, async () => (await q('select public.profile_games($1, \'kairos\') r', [U1]))[0].r.map((g) => g.id).sort());
assert.deepEqual(await listed('anon'), ['pub']);
assert.deepEqual(await listed(U1), ['priv-acct', 'pub']);
assert.deepEqual(await listed(ADM), ['priv-acct', 'pub']);
// By the link: a row by its id for anyone (live, finished, variant), though no listing shows it.
const byId = (t, id) => readAs('anon', TC, async () => (await q('select public.row_by_id($1, $2) r', [t, id]))[0].r);
assert.equal((await byId('games', 'priv')).id, 'priv');
assert.equal((await byId('variant_games', 'v-priv')).id, 'v-priv');
assert.equal(await byId('games', 'nothing'), null);
assert.equal(await byId('players', 'priv'), null);
assert.equal(await readAs('anon', TC, async () => (await q('select public.variant_rows($1::text[]) r', [['bh-1', 'bh-2']]))[0].r.length), 2);
assert.deepEqual((await readAs('anon', TC, all)).games, ['pub'], 'still no listing');
console.log('private-games-sql: private games listed to their players and admins only, opened by link by anyone, realtime on the feed, profiles gated');
await db.close();
