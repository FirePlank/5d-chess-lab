// Two-player rule-variant games as the standard online games (20261215170000_variant_parity.sql)
// in PGlite: draw offers, Abort before both sides have moved (a game from a position counts from
// where it started), the rematch handshake (seats swapped, same settings; at once against Kairos),
// a player who leaves (claim windows from the pings, claims, the 5-minute abandonment) and
// challenges to a player (their header's list, their seat only, decline).
// Needs @electric-sql/pglite (npm i in .tools): node tests/variants-parity-sql.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const db = await migratedDb();
if (!db) process.exit(0);

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const call = async (fn, args) => {
  const names = Object.keys(args);
  const vals = Object.values(args).map((v) => (v != null && typeof v === 'object' ? JSON.stringify(v) : v));
  try {
    return (await one(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, vals)).r;
  } catch (e) {
    throw new Error(`${fn}: ${e.message}`);
  }
};
const fails = async (p, re) => {
  try { await p; } catch (e) { assert.match(e.message, re); return; }
  assert.fail('expected an error ' + re);
};
const game = (id) => one('select * from public.variant_games where id = $1', [id]);
const noFlood = () => q('delete from private.recent');
const T = ['tokenPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenPBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenPCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'];
const tabs = ['ptabA', 'ptabB', 'ptabC'];
const create = (who, extra = {}) => call('variant_create', {
  p_token: T[who], p_tab: tabs[who], p_variant: 'duck', p_mode: 'ffa', p_seats: 2, p_hidden: false, p_private: true,
  p_base_ms: 300000, p_inc_ms: 2000, p_seat: 0, p_delay_ms: 3000, ...extra,
});
const join = (who, id) => call('variant_join', { p_token: T[who], p_tab: tabs[who], p_id: id, p_seat: null });
const apply = (who, id, ply, turn, next, extra = {}) => call('variant_apply', {
  p_token: T[who], p_id: id, p_ply: ply, p_turn: turn, p_next: next, p_result: null, p_flags: [], ...extra,
});
const mv = [[0, 0, 6, 1, 0, 0, 6, 3]];
const as = (who, fn, args = {}) => call(fn, { p_token: T[who], ...args });
const ping = (who, id) => call('ping', { p_token: T[who], p_tab: tabs[who], p_page: 'vgame', p_ref: id });

// ---- a game of two: White (0) and Black (1)
let { id } = await create(0);
await join(1, id);
let g = await game(id);
assert.equal(g.status, 'playing');
assert.equal(g.start_ply, 0);

// Draw offers: not before the second turn, not by a spectator.
await as(0, 'variant_offer_draw', { p_id: id });
assert.equal((await game(id)).draw_offer, null, 'no offer before the second turn');
await fails(as(2, 'variant_offer_draw', { p_id: id }), /not playing/);
assert.ok((await apply(0, id, 0, { seat: 0, moves: mv }, 1)).ok);
assert.ok((await apply(1, id, 1, { seat: 1, moves: mv }, 0)).ok);
// The second turn played: no abort any more (one more turn of leniency, as game_abort).
assert.ok((await apply(0, id, 2, { seat: 0, moves: mv }, 1)).ok);
await as(1, 'variant_abort', { p_id: id });
assert.equal((await game(id)).status, 'playing', 'no abort after the third turn');
// Accepting without an offer: refused.
assert.equal((await apply(1, id, 3, { seat: 1, event: 'draw' }, null)).error, 'illegal');
await as(0, 'variant_offer_draw', { p_id: id });
g = await game(id);
assert.equal(g.draw_offer, 0);
assert.deepEqual(g.offer_plys, [3, null]);
// The offerer can't accept their own offer; the other player declines by playing a turn.
assert.equal((await apply(0, id, 3, { seat: 0, event: 'draw' }, null)).error, 'illegal');
assert.ok((await apply(1, id, 3, { seat: 1, moves: mv }, 0)).ok);
assert.equal((await game(id)).draw_offer, null, 'a turn of the other player declines the offer');
await as(0, 'variant_offer_draw', { p_id: id });
assert.equal((await game(id)).draw_offer, null, 'two turns after your last offer');
assert.ok((await apply(0, id, 4, { seat: 0, moves: mv }, 1)).ok);
await as(1, 'variant_offer_draw', { p_id: id });
assert.equal((await game(id)).draw_offer, 1);
await as(1, 'variant_decline_draw', { p_id: id });
assert.equal((await game(id)).draw_offer, 1, 'your own offer is not yours to decline');
await as(0, 'variant_decline_draw', { p_id: id });
assert.equal((await game(id)).draw_offer, null, 'declined');
await q('update public.variant_games set offer_plys = array[null, null]::integer[] where id = $1', [id]);
await as(1, 'variant_offer_draw', { p_id: id });
// Accepted (the edge function sends the core's 'draw' event and the end it worked out).
const agreed = { winners: [], draw: true, reason: 'agreement' };
assert.ok((await apply(0, id, 5, { seat: 0, event: 'draw' }, null, { p_result: agreed })).ok);
g = await game(id);
assert.equal(g.status, 'over');
assert.deepEqual(g.result, agreed);
assert.equal(g.draw_offer, null);
assert.deepEqual(g.turns.at(-1).event, 'draw');
// The chat's notices (20261215190000_variant_notices.sql), each player's own marked as theirs.
const notices = async (who, gid) => (await as(who, 'variant_chat', { p_id: gid, p_since: 0 })).filter((c) => c.notice).map((c) => `${c.notice}${c.mine ? '*' : ''}`);
assert.deepEqual(await notices(0, id), ['draw-offered*', 'draw-offered', 'draw-declined*', 'draw-offered', 'draw-accepted*']);
assert.deepEqual(await notices(1, id), ['draw-offered', 'draw-offered*', 'draw-declined', 'draw-offered*', 'draw-accepted']);

// ---- more time for the opponent: 15 s on their clock, in their turn too
{
  await noFlood();
  const { id: t } = await create(0);
  await join(1, t);
  await as(0, 'variant_give_time', { p_id: t });
  assert.deepEqual((await game(t)).clocks.map(Number), [300000, 315000]);
  await as(1, 'variant_give_time', { p_id: t }); // White to move
  assert.deepEqual((await game(t)).clocks.map(Number), [315000, 315000]);
  await fails(as(2, 'variant_give_time', { p_id: t }), /not playing/);
  assert.deepEqual((await as(0, 'variant_chat', { p_id: t, p_since: 0 })).map((x) => `${x.notice}${x.mine ? '*' : ''}`), ['more-time*', 'more-time']);
  await q(`update public.variant_games set status = 'over' where id = $1`, [t]);
  await as(0, 'variant_give_time', { p_id: t });
  assert.deepEqual((await game(t)).clocks.map(Number), [315000, 315000], 'not once it is over');
}

// ---- rematch: the handshake, then the seats swapped and the same settings
await fails(as(2, 'variant_rematch', { p_tab: tabs[2], p_id: id }), /not playing/);
assert.deepEqual(await as(0, 'variant_rematch', { p_tab: tabs[0], p_id: id }), { waiting: true });
assert.deepEqual((await game(id)).rematch, [true, false]);
assert.deepEqual(await as(0, 'variant_rematch', { p_tab: tabs[0], p_id: id }), { waiting: true }, 'asking again changes nothing');
const rm = await as(1, 'variant_rematch', { p_tab: tabs[1], p_id: id });
assert.equal(rm.seat, 0, 'Black plays White');
const old = await game(id);
assert.equal(old.rematch_id, rm.id);
const r2 = await game(rm.id);
assert.equal(r2.status, 'playing');
assert.deepEqual(r2.players, [old.players[1], old.players[0]]);
for (const k of ['variant', 'mode', 'base_ms', 'inc_ms', 'delay_ms', 'tl_delay', 'private', 'hidden']) assert.equal(r2[k], old[k], k);
assert.deepEqual(r2.clocks.map(Number), [300000, 300000]);
assert.equal(r2.ply, 0);
assert.equal(r2.to_move, 0);
assert.deepEqual((await as(0, 'variant_rematch', { p_tab: tabs[0], p_id: id })).id, rm.id, 'the rematch, once started');
assert.deepEqual((await notices(1, id)).slice(-2), ['rematch-offered', 'rematch-accepted*']);

// ---- abort: before both sides have moved
id = rm.id;
assert.ok((await apply(1, id, 0, { seat: 0, moves: mv }, 1)).ok);
await as(0, 'variant_abort', { p_id: id });
g = await game(id);
assert.equal(g.status, 'over');
assert.deepEqual(g.result, { winners: [], draw: false, reason: 'aborted' });

// A game from a position: its first turns are not the players'.
await noFlood();
const pos = await create(0, { p_turns: [{ seat: 0, moves: mv }, { seat: 1, moves: mv }, { seat: 0, moves: mv }], p_to_move: 1 });
await join(1, pos.id);
g = await game(pos.id);
assert.equal(g.start_ply, 3);
assert.ok((await apply(1, pos.id, 3, { seat: 1, moves: mv }, 0)).ok);
await as(1, 'variant_offer_draw', { p_id: pos.id });
assert.equal((await game(pos.id)).draw_offer, null, 'no offer before its second turn');
await as(0, 'variant_abort', { p_id: pos.id });
assert.equal((await game(pos.id)).result.reason, 'aborted', 'aborted before its second turn');

// ---- leaving: claim windows from the pings
await noFlood();
({ id } = await create(0));
await join(1, id);
assert.ok((await apply(0, id, 0, { seat: 0, moves: mv }, 1)).ok);
assert.ok((await apply(1, id, 1, { seat: 1, moves: mv }, 0)).ok);
await ping(0, id);
await ping(1, id);
assert.deepEqual((await game(id)).arrived, [true, true]);
await fails(call('ping', { p_token: T[0], p_tab: tabs[0], p_page: 'nowhere', p_ref: id }), /bad page/);
// Black closes the page: White may claim after 10 s.
await call('leave', { p_token: T[1], p_tab: tabs[1] });
await q('select private.vg_evaluate($1)', [id]);
g = await game(id);
assert.equal(g.claim_voluntary[1], true);
assert.ok(Math.abs(Date.parse(g.claim_at[1]) - Date.now() - 10000) < 3000, 'a claim in 10 s');
assert.equal(g.claim_at[0], null);
await as(0, 'variant_claim', { p_id: id, p_draw: false });
assert.equal((await game(id)).status, 'playing', 'not before the window opens');
// Back in time: the claim goes away.
await ping(1, id);
assert.equal((await game(id)).claim_at[1], null, 'back: no claim');
// Black's pings stop (a lost connection): 12 s stale, 5 s cushion, then 30 s for bullet to 5 min
// for classical (5+2 and 3 s per timeline counts as rapid: 2 min).
await q(`update private.presence set seen_at = now() - interval '20 seconds' where player = (select players[2] from public.variant_games where id = $1)`, [id]);
await q('select private.vg_evaluate($1)', [id]);
g = await game(id);
assert.equal(g.claim_voluntary[1], false);
const wait = Date.parse(g.claim_at[1]) - Date.now();
assert.ok(wait > 100000 && wait < 115000, '2 minutes after the pings stopped: ' + wait);
await q(`update public.variant_games set claim_at[2] = now() - interval '1 second' where id = $1`, [id]);
await as(1, 'variant_claim', { p_id: id, p_draw: false }); // the gone player can't claim against themselves
assert.equal((await game(id)).status, 'playing');
await as(0, 'variant_claim', { p_id: id, p_draw: false });
g = await game(id);
assert.deepEqual(g.result, { winners: [0], draw: false, reason: 'disconnect' });
assert.equal(g.claim_at, null, 'the claims go with the end');

// A draw called instead; everyone gone 5 minutes ends the game.
await noFlood();
({ id } = await create(0));
await join(1, id);
assert.ok((await apply(0, id, 0, { seat: 0, moves: mv }, 1)).ok);
assert.ok((await apply(1, id, 1, { seat: 1, moves: mv }, 0)).ok);
await ping(0, id); await ping(1, id);
await call('leave', { p_token: T[0], p_tab: tabs[0] });
await q('select private.vg_evaluate($1)', [id]);
await q(`update public.variant_games set claim_at[1] = now() - interval '1 second' where id = $1`, [id]);
await as(1, 'variant_claim', { p_id: id, p_draw: true });
assert.deepEqual((await game(id)).result, { winners: [], draw: true, reason: 'abandoned' });
await noFlood();
({ id } = await create(0));
await join(1, id);
assert.ok((await apply(0, id, 0, { seat: 0, moves: mv }, 1)).ok);
assert.ok((await apply(1, id, 1, { seat: 1, moves: mv }, 0)).ok);
assert.ok((await apply(0, id, 2, { seat: 0, moves: mv }, 1)).ok);
await ping(0, id); await ping(1, id);
await call('leave', { p_token: T[0], p_tab: tabs[0] });
await call('leave', { p_token: T[1], p_tab: tabs[1] });
await q('select private.vg_evaluate($1)', [id]);
assert.ok((await game(id)).empty_since, 'everyone gone');
await q(`update public.variant_games set empty_since = now() - interval '6 minutes' where id = $1`, [id]);
await q('select private.variant_sweep()');
assert.deepEqual((await game(id)).result, { winners: [], draw: true, reason: 'abandoned' });
// A page that never pinged (an older page) is not counted gone.
await noFlood();
({ id } = await create(0));
await join(1, id);
await q('select private.vg_evaluate($1)', [id]);
g = await game(id);
assert.equal(g.claim_at, null);
assert.equal(g.empty_since, null);

// ---- against Kairos: no draw offers, no claims; the rematch starts at once, the sides swapped
await noFlood();
const k = (await call('variant_create_kairos', { p_token: T[2], p_tab: tabs[2], p_variant: 'atomic', p_mode: 'ffa', p_hidden: false, p_private: false,
  p_base_ms: 300000, p_inc_ms: 0, p_seat: 0, p_level: 3 })).id;
assert.ok((await apply(2, k, 0, { seat: 0, moves: mv }, 1)).ok);
assert.ok((await apply(2, k, 1, { seat: 1, moves: mv }, 0)).ok, "Kairos's turn from its creator's page");
await as(2, 'variant_offer_draw', { p_id: k });
assert.equal((await game(k)).draw_offer, null, 'no draw offers to Kairos');
await ping(2, k);
await call('leave', { p_token: T[2], p_tab: tabs[2] });
await q('select private.vg_evaluate($1)', [k]);
assert.equal((await game(k)).claim_at, null, 'nobody claims against Kairos');
await q(`update public.variant_games set empty_since = now() - interval '6 minutes' where id = $1`, [k]);
await q('select private.vg_evaluate($1)', [k]);
assert.deepEqual((await game(k)).result, { winners: [1], draw: false, reason: 'disconnect' }, 'Kairos wins a game left');
const kr = await as(2, 'variant_rematch', { p_tab: tabs[2], p_id: k });
assert.ok(kr.id, 'at once');
g = await game(kr.id);
assert.deepEqual(g.engines, [3, null]);
assert.equal(g.players[1], (await game(k)).players[0]);
assert.equal(g.owner, g.players[1]);

// ---- challenges to a player
const users = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b'];
for (const [i, u] of users.entries()) {
  await q(`insert into auth.users (id, raw_user_meta_data) values ($1, $2)`, [u, JSON.stringify({ full_name: `Player${i}` })]);
  await db.exec(`set request.jwt.claim.sub = '${u}'`);
  await call('account_link', { p_token: T[i] });
}
await db.exec(`set request.jwt.claim.sub = ''`);
await noFlood();
const ch = (await create(0, { p_seat: 1 })).id;
await fails(as(2, 'variant_challenge', { p_id: ch, p_to: users[1] }), /Sign in/);
await fails(as(0, 'variant_challenge', { p_id: ch, p_to: users[0] }), /yourself/);
await as(0, 'variant_challenge', { p_id: ch, p_to: users[1] });
g = await game(ch);
assert.equal(g.to_name, 'Player1');
const asUser = async (u, sql, params) => {
  await db.exec(`set request.jwt.claim.sub = '${u}'`);
  try { return await one(sql, params); } finally { await db.exec(`set request.jwt.claim.sub = ''`); }
};
const inc = (await asUser(users[1], 'select public.challenges_incoming() as r')).r;
const c = inc.find((x) => x.id === ch);
assert.ok(c, 'in their header');
assert.equal(c.rules, 'duck');
assert.equal(c.color, 2, 'the challenger plays Black');
assert.equal(c.owner_name, 'Player0');
assert.equal(c.tl_delay_ms, 3000);
await fails(join(2, ch), /for Player1/);
assert.equal((await asUser(users[1], 'select public.challenge_decline($1) as r', [ch])).r, true);
assert.equal(await game(ch), undefined, 'declined: the room goes');
await noFlood();
const ch2 = (await create(0)).id;
await as(0, 'variant_challenge', { p_id: ch2, p_to: users[1] });
assert.equal((await join(1, ch2)).status, 'playing', 'they take the seat');

// ---- a rematch offer is withdrawn when its player leaves the game's page (as standard's postgame-left)
{
  await noFlood();
  const { id: w } = await create(0);
  await join(1, w);
  await ping(0, w);
  await ping(1, w);
  await as(0, 'variant_abort', { p_id: w });
  assert.equal((await game(w)).status, 'over');
  assert.deepEqual(await as(0, 'variant_rematch', { p_tab: tabs[0], p_id: w }), { waiting: true });
  await call('leave', { p_token: T[0], p_tab: tabs[0] });
  assert.deepEqual((await game(w)).rematch, [false, false], 'the offer goes with its player');
  assert.deepEqual(await as(1, 'variant_rematch', { p_tab: tabs[1], p_id: w }), { waiting: true }, 'asking then is a new offer, not a game');
  assert.equal((await game(w)).rematch_id, null);
}

console.log('variants-parity-sql: draw offers, abort, rematch, leaving and claims, Kairos games and challenges to a player passed');
await db.close();
