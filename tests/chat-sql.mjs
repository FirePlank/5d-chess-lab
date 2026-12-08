// Chat (supabase/migrations) in PGlite: the players' chat (free in private games and between
// signed-in players, the quick messages only in a public game with a guest), the spectators'
// chat (signed-in spectators write, players read it only after the game), reports, and admins
// hiding lines and muting accounts.
// Needs @electric-sql/pglite (npm i in .tools): node tests/chat-sql.mjs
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

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(readFileSync(new URL('supabase-stub.sql', here), 'utf8'));
const dir = new URL('../supabase/migrations/', here);
for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const call = async (fn, args) => {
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
const as = async (u) => db.exec(`set request.jwt.claim.sub = '${u || ''}'`);
const flood = () => q('delete from private.recent');
const game = (id) => one('select * from public.live_games where id = $1', [id]);

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222';
const U3 = '33333333-3333-3333-3333-333333333333', ADM = '44444444-4444-4444-4444-444444444444', U5 = '55555555-5555-5555-5555-555555555555';
await q(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"name": "Alice"}'), ($2, '{"name": "Bob"}'),
  ($3, '{"name": "Carol"}'), ($4, '{"name": "Admin"}'), ($5, '{"name": "Dave"}')`, [U1, U2, U3, ADM, U5]);
await q(`insert into auth.identities (user_id, provider, provider_id) values ($1, 'discord', '1'), ($2, 'discord', '2'),
  ($3, 'discord', '3'), ($4, 'discord', '4'), ($5, 'discord', '5')`, [U1, U2, U3, ADM, U5]);

const A = 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', B = 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const C = 'tokenCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', G = 'tokenGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG';
const S = 'tokenSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS', H = 'tokenHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH';
const D = 'tokenDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD', E = 'tokenEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE', F = 'tokenFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
for (const [u, t] of [[U1, A], [U2, B], [U3, S], [ADM, H], [U5, D]]) { await as(u); await call('account_link', { p_token: t }); }
await q('update public.profiles set admin = true where user_id = $1', [ADM]);
await as(null);

const setup = '[Board "Standard - Turn Zero"]\n[Mode "5D"]';
const seek = (token, tab, extra = {}) => call('seek_create', {
  p_token: token, p_tab: tab, p_private: false, p_variant: 'Standard - Turn Zero', p_position: 'startpos', p_setup: setup,
  p_start_to_move: 1, p_start_active: 1, p_base_ms: 300000, p_inc_ms: 2000, p_delay_ms: 0, p_tl_delay_ms: 0, p_color: 1, ...extra,
});
const start = async (white, black, extra = {}) => {
  await flood();
  const s = await seek(white, 'tab' + white.slice(5, 9), extra);
  await call('seek_accept', { p_token: black, p_tab: 'tab' + black.slice(5, 9), p_id: s.id });
  return s.id;
};
const say = (t, id, text) => call('game_say', { p_token: t, p_id: id, p_text: text });
const chat = async (t, id) => (await call('game_chat', { p_token: t, p_id: id, p_since: 0 })).filter((c) => c.message).map((c) => c.message);
const specSay = (t, id, text) => call('game_spec_say', { p_token: t, p_id: id, p_text: text });
const spec = async (t, id) => (await call('game_spec_chat', { p_token: t, p_id: id, p_since: 0 })).map((c) => `${c.name}: ${c.message}`);

// ---------------------------------------------------------------- the players' chat
// Both signed in, public: free text.
const pub = await start(A, B);
await say(A, pub, 'hi Bob');
await say(B, pub, 'hey');
assert.deepEqual(await chat(A, pub), ['hi Bob', 'hey']);
assert.equal((await one('select user_id from private.chat_entries where game_id = $1 and idx = 0', [pub])).user_id, U1, 'the writer\'s account is kept');
// A guest in a public game: the quick messages only, for both players.
const withGuest = await start(C, D);
await fails(say(C, withGuest, 'hello there'), /only the quick messages/);
await fails(say(D, withGuest, 'hi'), /only the quick messages/);
await say(C, withGuest, 'Good luck');
await say(D, withGuest, 'You too!');
assert.deepEqual(await chat(C, withGuest), ['Good luck', 'You too!']);
// A private game (a friend's challenge): free text, guests too.
const priv = await start(G, E, { p_private: true });
await say(E, priv, 'gl friend');
assert.deepEqual(await chat(G, priv), ['gl friend']);

// ---------------------------------------------------------------- the spectators' chat
await fails(specSay(G, pub, 'nice'), /Sign in to chat/);
await fails(specSay(A, pub, 'psst'), /Players can't write/);
await specSay(S, pub, 'Alice is winning');
await fails(specSay(S, pub, 'Alice is winning'), /just said that/);
assert.deepEqual(await spec(G, pub), ['Carol: Alice is winning'], 'guests read it');
assert.deepEqual(await spec(A, pub), [], 'players don\'t see it during the game');
assert.deepEqual(await spec(B, pub), []);
// Another browser of a player's account is a player too (no peeking from a second machine).
const A2 = 'tokenA2A2A2A2A2A2A2A2A2A2A2A2A2A2A2A';
await as(U1); await call('account_link', { p_token: A2 });
assert.deepEqual(await call('game_spec_chat', { p_token: A2, p_id: pub, p_since: 0 }), []);
await fails(specSay(A2, pub, 'from my laptop'), /Players can't write/);
await as(null);
assert.equal((await game(pub)).spec_chat_count, 1, 'the row counts the lines, for pages to fetch');

// ---------------------------------------------------------------- reports and moderation
await fails(call('chat_report', { p_token: A, p_room: 'players', p_id: pub, p_idx: 0 }), /your own message/);
await call('chat_report', { p_token: B, p_room: 'players', p_id: pub, p_idx: 0 });
await call('chat_report', { p_token: B, p_room: 'players', p_id: pub, p_idx: 0 }); // once per line
await fails(call('chat_report', { p_token: A, p_room: 'spectators', p_id: pub, p_idx: 0 }), /after the game/);
await call('chat_report', { p_token: G, p_room: 'spectators', p_id: pub, p_idx: 0 });
await fails(call('chat_report', { p_token: G, p_room: 'players', p_id: pub, p_idx: 1 }), /Only the players/);
assert.equal((await q('select * from private.chat_reports')).length, 2);
await as(U2);
await fails(call('chat_reports', {}), /Admins only/);
await as(ADM);
assert.equal((await call('admin_status', {})).chat_reports, 2);
let reports = await call('chat_reports', {});
assert.equal(reports.length, 2);
const r0 = reports.find((r) => r.room === 'players');
assert.equal(r0.message, 'hi Bob');
assert.equal(r0.author_name, 'Alice');
assert.equal(r0.reporter_name, 'Bob');
const r1 = reports.find((r) => r.room === 'spectators');
assert.equal(r1.author_name, 'Carol');
assert.equal(r1.guest, false);
// Hide Alice's line; mute Carol for a day.
await call('chat_report_decide', { p_report: r0.id, p_action: 'hide' });
await call('chat_report_decide', { p_report: r1.id, p_action: 'mute', p_hours: 24 });
assert.equal((await call('admin_status', {})).chat_reports, 0);
assert.equal((await call('chat_reports', {})).length, 0);
assert.equal((await call('chat_reports', { p_status: null })).length, 2);
await as(null);
assert.deepEqual(await chat(B, pub), ['hey'], 'a hidden line is gone for everyone');
assert.deepEqual(await spec(G, pub), []);
await fails(specSay(S, pub, 'sorry'), /an admin muted you/);
// Muted in every chat: the players' chat of a private game of hers too.
const carolGame = await start(S, F, { p_private: true });
await fails(say(S, carolGame, 'hi'), /an admin muted you/);
// The mute shows on her profile; an admin lifts it.
await as(ADM);
let prof = await call('admin_chat_mute', { p_user: U3, p_hours: 0 });
assert.equal(prof.chat_muted_until, null);
await as(null);
await say(S, carolGame, 'hi');
await as(ADM);
prof = await call('admin_chat_mute', { p_user: U3, p_hours: 2 });
assert.ok(prof.chat_muted_until, 'muted again');
await as(null);
// A guest's browser can be muted from a report on its line.
await say(F, carolGame, 'you are bad');
await call('chat_report', { p_token: S, p_room: 'players', p_id: carolGame, p_idx: 1 });
await as(ADM);
const rg = (await call('chat_reports', {}))[0];
assert.equal(rg.guest, true);
await call('chat_report_decide', { p_report: rg.id, p_action: 'mute', p_hours: 1 });
await as(null);
await fails(say(F, carolGame, 'hm'), /an admin muted you/);

// ---------------------------------------------------------------- after the game
await call('game_resign', { p_token: B, p_id: pub }).catch(() => {});
await q(`update public.live_games set result = '1-0', termination = 'resignation' where id = $1`, [pub]);
await as(U3);
await call('admin_chat_mute', { p_user: U3, p_hours: 0 }).catch(() => {}); // not an admin: refused
await as(ADM);
await call('admin_chat_mute', { p_user: U3, p_hours: 0 });
await as(null);
await specSay(S, pub, 'gg');
assert.deepEqual(await spec(A, pub), ['Carol: gg'], 'the players read it once the game has ended');
// The spectators' chat goes with the live game.
await q('delete from public.live_games where id = $1', [pub]);
assert.equal((await q('select * from private.spectator_chat where game_id = $1', [pub])).length, 0);

console.log('chat-sql: players\' chat (free, quick messages), spectators\' chat, reports, hiding, mutes and cleanup passed');
