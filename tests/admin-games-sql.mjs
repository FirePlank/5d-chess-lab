// The admins' game log (supabase/migrations/20261218100000_admin_game_log.sql) in PGlite: every
// game as one row, anonymous players tagged by their player id, the filters (anonymous only,
// against Kairos or people, one player), paging, the counts for the header, and admins only.
// Needs @electric-sql/pglite (npm i in .tools): node tests/admin-games-sql.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const db = await migratedDb();
if (!db) process.exit(0);

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const call = async (fn, args = {}) => {
  const names = Object.keys(args);
  try {
    return (await one(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args))).r;
  } catch (e) {
    throw new Error(`${fn}: ${e.message}`);
  }
};
const fails = async (p, re) => {
  try { await p; } catch (e) { assert.match(e.message, re); return; }
  assert.fail('expected an error ' + re);
};
const as = (u) => db.exec(`set request.jwt.claim.sub = '${u || ''}'`);

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', ADM = '44444444-4444-4444-4444-444444444444';
await q(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"name": "Alice"}'), ($2, '{"name": "Bob"}'), ($3, '{"name": "Admin"}')`, [U1, U2, ADM]);
await q(`insert into auth.identities (user_id, provider, provider_id) values ($1, 'discord', '1'), ($2, 'discord', '2'), ($3, 'discord', '4')`, [U1, U2, ADM]);
for (const [u, t] of [[U1, 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], [U2, 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'], [ADM, 'tokenHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH']]) {
  await as(u);
  await call('account_link', { p_token: t });
}
await q('update public.profiles set admin = true where user_id = $1', [ADM]);
await as(null);

// The player ids of five anonymous browsers (sha-256 hex, as the real ones).
const P = (c) => c.repeat(6) + 'f'.repeat(58);
const [PA, PB, PC, PD, PE] = ['a', 'b', 'c', 'd', 'e'].map(P);
const minutes = (n) => new Date(Date.now() - n * 60000).toISOString();

const game = async (id, ago, white, black, { wu = null, bu = null, wp = null, bp = null, ew = null, eb = null, result = '1-0', priv = false } = {}) => {
  await q(`insert into public.games (id, created_at, ended_at, variant, position, base_ms, result, termination, move_count, white_name, black_name,
    moves, record, white_user, black_user, private) values ($1, $2, $2, 'Standard - Turn Zero', 'startpos', 300000, $3, 'checkmate', 10, $4, $5, '[]', '', $6, $7, $8)`,
  [id, minutes(ago), result, white, black, wu, bu, priv]);
  if (wp) await q('insert into public.player_games (game_id, color, player, user_id) values ($1, 1, $2, $3)', [id, wp, wu]);
  if (bp) await q('insert into public.player_games (game_id, color, player, user_id) values ($1, 2, $2, $3)', [id, bp, bu]);
  if (ew) await q(`insert into public.engine_games (game_id, color, engine, engine_version, strength_level) values ($1, 1, 'Kairos', 'abc1234', $2)`, [id, ew]);
  if (eb) await q(`insert into public.engine_games (game_id, color, engine, engine_version, strength_level) values ($1, 2, 'Kairos', 'abc1234', $2)`, [id, eb]);
};
await game('g-kairos', 50, 'Anonymous', 'Kairos (Level 4)', { wp: PA, eb: 4 });
await game('g-guests', 40, 'Anonymous', 'Anonymous', { wp: PB, bp: PA, priv: true });
await game('g-people', 30, 'Alice', 'Bob', { wu: U1, bu: U2, wp: P('1'), bp: P('2') });
await game('g-account-kairos', 20, 'Kairos', 'Alice', { ew: 8, bu: U1, bp: P('1') });
await game('g-mixed', 10, 'Alice', 'Anonymous', { wu: U1, wp: P('1'), bp: PE });

// A game on now, against Kairos (level 8 is just "Kairos"), and one already over but not yet logged.
const live = (id, extra) => q(`insert into public.live_games (id, variant, position, setup, start_to_move, to_move, white, black, engine_color, engine, engine_version, engine_level, ply)
  values ($1, 'Standard - Turn Zero', 'startpos', '', 1, 1, $2, $3, $4, $5, 'abc1234', $6, 4)`, [id, ...extra]);
await live('live-kairos', [PC, null, 2, 'Kairos', 8]);

// Variant games: a person against Kairos, and a room waiting for a second player.
const variant = (id, players, names, users, engines, status) => q(`insert into public.variant_games (id, variant, seats, owner, players, tabs, users, names, engines, status, ply)
  values ($1, 'atomic', 2, $2, $3::text[], array[null, null]::text[], $4::uuid[], $5::text[], $6::smallint[], $7, 6)`,
[id, players.find(Boolean), players, users, names, engines, status]);
await variant('v-kairos', [PD, null], [null, null], [null, null], [null, 3], 'playing');
await variant('v-open', [PD, null], [null, null], [null, null], [null, null], 'open');

// ---------------------------------------------------------------- admins only
await fails(call('admin_games', {}), /Admins only/);
await fails(call('admin_game_stats', {}), /Admins only/);
await as(U1);
await fails(call('admin_games', {}), /Admins only/);
await fails(call('admin_game_stats', {}), /Admins only/);
await as(ADM);

const ids = (rows) => rows.map((r) => r.id);

// ---------------------------------------------------------------- the log
// Anonymous players only (the default): any game with a side that has no account and isn't Kairos.
assert.deepEqual(ids(await call('admin_games', {})), ['v-open', 'v-kairos', 'live-kairos', 'g-mixed', 'g-guests', 'g-kairos'], 'newest first');
const all = await call('admin_games', { p_who: 'all' });
assert.deepEqual(ids(all), ['v-open', 'v-kairos', 'live-kairos', 'g-mixed', 'g-account-kairos', 'g-people', 'g-guests', 'g-kairos']);

const by = (id) => all.find((r) => r.id === id);
// Sides: the tag of an anonymous player is the first six hex digits of their id; Kairos has a level.
assert.deepEqual(by('g-kairos').sides.map((s) => [s.guest, s.kairos]), [['aaaaaa', null], [null, 4]]);
assert.deepEqual(by('g-guests').sides.map((s) => s.guest), ['bbbbbb', 'aaaaaa'], 'the same browser has the same tag in every game');
assert.deepEqual(by('g-people').sides.map((s) => [s.guest, s.user]), [[null, U1], [null, U2]], 'a signed-in player is not a guest');
assert.deepEqual(by('g-account-kairos').sides.map((s) => [s.kairos, s.guest]), [[8, null], [null, null]]);
assert.deepEqual(by('g-mixed').sides.map((s) => s.guest), [null, 'eeeeee']);
assert.equal(by('g-guests').is_private, true);
assert.equal(by('g-kairos').status, 'over');
assert.equal(by('g-kairos').kind, 'standard');
assert.equal(by('g-kairos').result, '1-0');
assert.equal(by('g-kairos').moves, 10);
assert.equal(by('g-kairos').base_ms, 300000);
// Live and variant games.
assert.equal(by('live-kairos').status, 'live');
assert.deepEqual(by('live-kairos').sides.map((s) => [s.guest, s.kairos, s.name]), [['cccccc', null, 'Anonymous'], [null, 8, 'Kairos']]);
assert.equal(by('v-kairos').kind, 'variant');
assert.deepEqual(by('v-kairos').sides.map((s) => [s.guest, s.kairos, s.empty]), [['dddddd', null, false], [null, 3, false]]);
assert.deepEqual(by('v-open').sides.map((s) => [s.guest, s.kairos, s.empty]), [['dddddd', null, false], [null, null, true]], 'an open seat is not a guest');

// Against Kairos, or against people.
assert.deepEqual(ids(await call('admin_games', { p_vs: 'kairos' })), ['v-kairos', 'live-kairos', 'g-kairos']);
assert.deepEqual(ids(await call('admin_games', { p_vs: 'people' })), ['v-open', 'g-mixed', 'g-guests']);
assert.deepEqual(ids(await call('admin_games', { p_who: 'all', p_vs: 'kairos' })), ['v-kairos', 'live-kairos', 'g-account-kairos', 'g-kairos']);
// One anonymous player's games, however the tag is cased.
assert.deepEqual(ids(await call('admin_games', { p_player: 'aaaaaa' })), ['g-guests', 'g-kairos']);
assert.deepEqual(ids(await call('admin_games', { p_player: 'AAAAAA', p_who: 'all' })), ['g-guests', 'g-kairos']);
assert.deepEqual(ids(await call('admin_games', { p_player: 'dddddd' })), ['v-open', 'v-kairos']);
assert.deepEqual(ids(await call('admin_games', { p_player: '999999' })), []);
// Pages: the newest `p_limit`, then the ones started before the last of them.
const page1 = await call('admin_games', { p_who: 'all', p_limit: 3 });
assert.deepEqual(ids(page1), ['v-open', 'v-kairos', 'live-kairos']);
const page2 = await call('admin_games', { p_who: 'all', p_limit: 3, p_before: page1[2].created_at });
assert.deepEqual(ids(page2), ['g-mixed', 'g-account-kairos', 'g-people']);

// ---------------------------------------------------------------- the header's counts
const stats = await call('admin_game_stats');
assert.equal(stats.live, 2, 'the live game and the variant game being played');
assert.deepEqual(stats.windows.all, { games: 8, anon_games: 6, anon_vs_kairos: 3, anon_vs_people: 3, anon_players: 5 });
assert.equal(stats.windows.day.games, 8);
await q(`update public.games set created_at = now() - interval '3 days', ended_at = now() - interval '3 days' where id = 'g-kairos'`);
const stats2 = await call('admin_game_stats');
assert.equal(stats2.windows.day.games, 7);
assert.equal(stats2.windows.week.games, 8);
assert.equal(stats2.windows.day.anon_players, 5, 'aaaaaa still has g-guests today');

console.log('admin games ok');
await db.close();
