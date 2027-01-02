// Online rule variants in the database (supabase/migrations/*_variant_games.sql) in PGlite: rooms,
// seats, turns checked for seat, turn number and clock, lag compensation, events, flags that fall
// on their own (the sweep), aborts, hidden records, and the lobby. The rules are the edge
// function's (tests/online-fn.ts checks that part); here its answers are written by hand.
// Needs @electric-sql/pglite (npm i in .tools): node tests/variants-sql.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const here = new URL('.', import.meta.url);

const db = await migratedDb();
if (!db) process.exit(0);

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const call = async (fn, args) => {
  const names = Object.keys(args);
  try {
    const r = await one(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args));
    return r.r;
  } catch (e) {
    throw new Error(`${fn}: ${e.message}${e.where ? ' (' + e.where.split('\n')[0] + ')' : ''}`);
  }
};
const fails = async (p, re) => {
  try { await p; } catch (e) { assert.match(e.message, re); return; }
  assert.fail('expected an error ' + re);
};
const game = (id) => one('select * from public.variant_games where id = $1', [id]);
const record = async (id) => (await one('select turns from private.variant_turns where id = $1', [id])).turns;
/** Move the game's clocks back by `s` seconds. */
const age = (id, s) => q(`update public.variant_games set turn_started_at = turn_started_at - $2::interval,
  updated_at = updated_at - $2::interval, created_at = created_at - $2::interval where id = $1`, [id, `${s} seconds`]);
const noFlood = () => q('delete from private.recent');

const T = ['tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', 'tokenDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'];
const tabs = ['tabA', 'tabB', 'tabC', 'tabD'];
const create = (who, extra = {}) => call('variant_create', {
  p_token: T[who], p_tab: tabs[who], p_variant: 'four', p_mode: 'ffa', p_seats: 4, p_hidden: false, p_private: false,
  p_base_ms: 60000, p_inc_ms: 2000, p_seat: 0, ...extra,
});
const join = (who, id, seat = null) => call('variant_join', { p_token: T[who], p_tab: tabs[who], p_id: id, p_seat: seat });
const apply = (who, id, ply, turn, next, extra = {}) => call('variant_apply', {
  p_token: T[who], p_id: id, p_ply: ply, p_turn: turn, p_next: next, p_result: null, p_flags: [], ...extra,
});
const mv = [[0, 0, 6, 1, 0, 0, 6, 3]];

// ---- rooms and seats
const r1 = await create(0);
assert.equal(r1.seat, 0);
let g = await game(r1.id);
assert.equal(g.status, 'open');
assert.deepEqual(g.players.map((p) => p != null), [true, false, false, false]);
await fails(create(0), /wait a moment/); // flood
await noFlood();
// A new room replaces the creator's own room while nobody else sat down.
const r2 = await create(0, { p_mode: 'teams' });
assert.equal(await game(r1.id), undefined, 'the old empty room is gone');
assert.equal((await game(r2.id)).mode, 'teams');
await join(1, r2.id);
await noFlood();
await fails(create(0), /already have an open room/);
await call('variant_leave', { p_token: T[1], p_id: r2.id });
await call('variant_leave', { p_token: T[0], p_id: r2.id });
assert.equal(await game(r2.id), undefined, 'the last one out closes the room');

await noFlood();
const { id } = await create(0);
await fails(join(1, id, 0), /taken/);
assert.equal((await join(1, id, 2)).seat, 2);
assert.equal((await join(1, id, 1)).seat, 1, 'moves to another free seat');
g = await game(id);
assert.deepEqual(g.players.map((p) => p != null), [true, true, false, false]);
assert.equal((await join(1, id)).seat, 1, 'joining again keeps the seat');
// The lobby lists it (and which seats are free).
let rooms = await call('variant_rooms', {});
assert.ok(rooms.some((r) => r.id === id && r.status === 'open' && r.taken.join() === 'true,true,false,false'));
await join(2, id);
assert.equal((await game(id)).status, 'open');
assert.equal((await apply(0, id, 0, { seat: 0, moves: mv }, 1)).error, 'not started');
assert.equal((await join(3, id)).status, 'open', 'a full room of four waits for its creator');
await fails(call('variant_room_start', { p_token: T[1], p_id: id }), /creator/);
// The creator may swap seats before the start (here back and forth).
const seatsBefore = (await game(id)).players;
await call('variant_room_swap', { p_token: T[0], p_id: id, p_a: 1, p_b: 2 });
const seatsAfter = (await game(id)).players;
assert.deepEqual([seatsAfter[1], seatsAfter[2]], [seatsBefore[2], seatsBefore[1]], 'seats 1 and 2 swapped');
await fails(call('variant_room_swap', { p_token: T[1], p_id: id, p_a: 1, p_b: 2 }), /creator/);
await call('variant_room_swap', { p_token: T[0], p_id: id, p_a: 1, p_b: 2 });
assert.equal((await call('variant_room_start', { p_token: T[0], p_id: id })).ok, true, 'its creator starts it');
assert.equal((await game(id)).status, 'playing');
await fails(join(3, 'nope'), /gone/);
assert.equal((await join(0, id, 1)).seat, 0, 'a player of a started game keeps their seat');
await fails(call('variant_join', { p_token: 'tokenEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE', p_tab: 'tabE', p_id: id, p_seat: null }), /started/);
g = await game(id);
assert.equal(g.to_move, 0);
assert.deepEqual(g.clocks.map(Number), [60000, 60000, 60000, 60000]);
assert.equal(g.ticking, false);

// ---- turns: seat, turn number, order
let r = await apply(1, id, 0, { seat: 0, moves: mv }, 1);
assert.equal(r.error, 'not a player', 'a seat that is not yours');
r = await apply(1, id, 0, { seat: 1, moves: mv }, 2);
assert.equal(r.error, 'resync', 'out of turn');
r = await apply(0, id, 1, { seat: 0, moves: mv }, 1);
assert.equal(r.error, 'resync', 'stale turn number');
r = await apply(0, id, 0, { seat: 0, moves: mv }, 1);
assert.ok(r.ok);
for (let s = 1; s < 3; s++) assert.ok((await apply(s, id, s, { seat: s, moves: mv }, s + 1)).ok);
g = await game(id);
assert.equal(g.ticking, false, 'no clock in the first round');
assert.deepEqual(g.clocks.map(Number), [60000, 60000, 60000, 60000], 'no increment either');
r = await apply(3, id, 3, { seat: 3, moves: mv }, 0, { p_flags: [{ seat: 0, next: 1, result: null }] });
assert.ok(r.ok);
g = await game(id);
assert.equal(g.ticking, true, 'the clocks run once every seat has played');
assert.equal(g.ply, 4);
assert.equal(g.turns.length, 4, 'the public record');
assert.deepEqual(g.turns[0], { seat: 0, moves: mv, clk: 60000 });

// ---- the clock, with lag compensation
await age(id, 10);
const received = new Date(Date.now() - 1000).toISOString();
r = await apply(0, id, 4, { seat: 0, moves: mv }, 1, { p_think_ms: 8500, p_received_at: received });
assert.ok(r.ok);
g = await game(id);
// 10 s on the server, 9 s of it before the turn reached the edge function; 8.5 s of thinking: 0.5 s lag back.
assert.ok(Math.abs(Number(g.clocks[0]) - (60000 - 8500 + 2000)) < 300, 'clock ' + g.clocks[0]);
assert.ok(r.comp >= 400 && r.comp <= 600, 'compensation ' + r.comp);

// ---- an event by a seat not to move: resign (FFA: the game goes on, the same seat to move)
const before = (await game(id)).turn_started_at;
r = await apply(3, id, 5, { seat: 3, event: 'resign' }, 1, { p_flags: [{ seat: 1, next: 2, result: null }] });
assert.ok(r.ok);
g = await game(id);
assert.equal(g.to_move, 1);
assert.equal(+g.turn_started_at, +before, "the clock of the seat to move isn't restarted");
assert.deepEqual(g.turns.at(-1), { seat: 3, event: 'resign', clk: 60000 });
await fails(apply(2, id, 6, { seat: 2, event: 'dance' }, 1), /bad event/);
// A draw is agreed only between two players, the other one's offer standing (variant_parity.sql).
assert.equal((await apply(2, id, 6, { seat: 2, event: 'draw' }, 1)).error, 'illegal');

// ---- flags fall on their own (the sweep), as the edge function worked out
await age(id, 63); // past the clock and the grace of the lag quota (2 s)
await q('select private.variant_sweep()');
g = await game(id);
assert.equal(g.ply, 7, 'one flag');
assert.deepEqual(g.turns.at(-1), { seat: 1, event: 'flag', clk: 0 });
assert.equal(g.to_move, 2);
assert.equal(g.status, 'playing', 'no flag known for the next seat: it waits for the edge function');
// A turn that comes too late: the flag falls first (none known: resync).
await q(`update public.variant_games set flags = '[{"seat": 2, "next": 0, "result": {"winners": [0], "draw": false, "reason": "last"}}]' where id = $1`, [id]);
// 61.5 s: within the flag's grace (2 s), but past zero with no lag to give back.
await age(id, 61.5);
r = await apply(2, id, 7, { seat: 2, moves: mv }, 0);
assert.equal(r.error, 'resync');
g = await game(id);
assert.equal(g.status, 'over', 'the known flag ended the game');
assert.deepEqual(g.result, { winners: [0], draw: false, reason: 'last' });
assert.equal(g.to_move, null);
assert.equal(g.turns.length, 8);
r = await apply(0, id, 8, { seat: 0, moves: mv }, 1);
assert.equal(r.error, 'over');

// ---- a 2-seat hidden game: the record stays private until the end
await noFlood();
const h = (await create(0, { p_variant: 'fog', p_seats: 2, p_hidden: true, p_base_ms: null, p_inc_ms: 0 })).id;
await join(1, h);
g = await game(h);
assert.equal(g.status, 'playing');
assert.equal(g.clocks, null, 'untimed');
assert.ok((await apply(0, h, 0, { seat: 0, moves: mv }, 1)).ok);
assert.ok((await apply(1, h, 1, { seat: 1, moves: mv }, 0)).ok);
g = await game(h);
assert.equal(g.ply, 2);
assert.deepEqual(g.turns, [], 'no turns on the public row');
assert.equal((await record(h)).length, 2, 'the private record');
assert.equal(g.ticking, false, 'untimed games never tick');
// The edge function reads the whole record (service role only).
const full = await call('variant_get', { p_id: h });
assert.equal(full.turns.length, 2);
assert.ok((await apply(0, h, 2, { seat: 0, moves: mv }, null, { p_result: { winners: [0], draw: false, reason: 'royal' } })).ok);
g = await game(h);
assert.equal(g.status, 'over');
assert.equal(g.turns.length, 3, 'revealed at the end');

// ---- a timed game whose first round isn't played is aborted; open rooms expire
await noFlood();
const a = (await create(2, { p_variant: 'duck', p_seats: 2 })).id;
await join(3, a);
await age(a, 61);
await call('variant_check', { p_id: a });
g = await game(a);
assert.equal(g.status, 'over');
assert.equal(g.result.reason, 'aborted');
await noFlood();
const o = (await create(2, { p_variant: 'duck', p_seats: 2 })).id;
await age(o, 21 * 60);
await q('select private.variant_sweep()');
assert.equal(await game(o), undefined, 'a stale open room is dropped');

// ---- access: pages read rows and call the public functions only
const grants = await q(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'variant%'`);
const anon = Object.fromEntries(grants.map((x) => [x.proname, x.anon]));
assert.deepEqual(anon, { variant_create: false, variant_create_kairos: false, variant_get: false, variant_apply: false, variant_join: true, variant_leave: true, variant_rooms: true,
 variant_rows: true, variant_check: true,
  variant_hb_engine: true, variant_hb_swap: true, variant_hb_start: true, variant_hb_step: false,
  variant_chat: true, variant_say: true, variant_chat_report: true,
  variant_offer_draw: true, variant_give_time: true, variant_takeback: true, variant_takeback_apply: false, variant_decline_draw: true, variant_abort: true, variant_claim: true, variant_rematch: true, variant_challenge: true, variant_room_engine: true, variant_room_start: true, variant_room_swap: true, variant_drawback_reveal: false, variant_drawback_set: false, variant_dealt_get: false, variant_dealt_put: false });
assert.equal((await one(`select has_table_privilege('anon', 'private.variant_turns', 'select') as x`)).x, false);
// Drawback 5D: a game's first deal is kept, privately (later deals never replace it).
assert.equal((await one(`select public.variant_dealt_get($1) as x`, [h])).x, null);
assert.deepEqual((await one(`select public.variant_dealt_put($1, $2) as x`, [h, JSON.stringify([{ id: 'vegan', p: {} }, null])])).x, [{ id: 'vegan', p: {} }, null]);
assert.deepEqual((await one(`select public.variant_dealt_put($1, $2) as x`, [h, JSON.stringify([{ id: 'cess', p: {} }, null])])).x, [{ id: 'vegan', p: {} }, null], 'the first deal stays');
assert.deepEqual((await one(`select public.variant_dealt_get($1) as x`, [h])).x, [{ id: 'vegan', p: {} }, null]);
assert.equal((await one(`select has_table_privilege('anon', 'private.variant_dealt', 'select') as x`)).x, false);
rooms = await call('variant_rooms', {});
assert.ok(!rooms.some((x) => x.id === h || x.id === a), 'finished games are not in the lobby');

// ---- Hand and Brain: four seats (side * 2 + brain/hand), Kairos in empty seats, the owner starts
await noFlood();
const hb = (await create(0, { p_variant: 'handbrain', p_seats: 4, p_seat: 0 })).id;
const hbEngine = (who, seat, level) => call('variant_hb_engine', { p_token: T[who], p_id: hb, p_seat: seat, p_level: level });
await join(1, hb, 2);
await fails(hbEngine(1, 1, 5), /creator/);
await fails(hbEngine(0, 2, 5), /taken/);
await fails(hbEngine(0, 1, 9), /levels 1 to 8/);
assert.ok((await hbEngine(0, 1, 5)).ok);
await fails(join(2, hb, 1), /taken/, 'Kairos holds the seat');
await fails(hbEngine(0, 0, 3), /taken/);
await fails(call('variant_hb_start', { p_token: T[0], p_id: hb }), /Fill every seat/);
assert.equal((await join(2, hb)).seat, 3, 'the first free seat skips Kairos');
assert.equal((await game(hb)).status, 'open', 'a full Hand and Brain room waits for its creator');
rooms = await call('variant_rooms', {});
assert.ok(rooms.some((x) => x.id === hb && x.taken.join() === 'true,true,true,true' && x.engines[1] === 5));
// Swaps: only the owner; Kairos never alone on a team.
await fails(call('variant_hb_swap', { p_token: T[1], p_id: hb, p_a: 0, p_b: 2 }), /creator/);
assert.ok((await call('variant_hb_swap', { p_token: T[0], p_id: hb, p_a: 0, p_b: 2 })).ok);
g = await game(hb);
assert.equal(g.players[0], (await one('select private.pid($1) as p', [T[1]])).p, 'B is now White brain');
// Kairos can move to another team's seat, but never to its own teammate's.
assert.ok((await call('variant_hb_swap', { p_token: T[0], p_id: hb, p_a: 1, p_b: 2 })).ok);
assert.equal((await game(hb)).engines[2], 5);
assert.equal((await game(hb)).vs_kairos, false, 'Kairos in one seat with people: a game with people (the profile)');
await fails(call('variant_hb_swap', { p_token: T[0], p_id: hb, p_a: 3, p_b: 0 }).then(() => hbEngine(0, 0, 3)), /taken|team/);
await call('variant_hb_swap', { p_token: T[0], p_id: hb, p_a: 3, p_b: 0 });
await call('variant_hb_swap', { p_token: T[0], p_id: hb, p_a: 1, p_b: 2 });
g = await game(hb);
assert.equal(g.engines[1], 5);
await fails(call('variant_hb_start', { p_token: T[1], p_id: hb }), /creator/);
assert.ok((await call('variant_hb_start', { p_token: T[0], p_id: hb })).ok);
g = await game(hb);
assert.equal(g.status, 'playing');
assert.deepEqual(g.clocks.map(Number), [60000, 60000], 'the sides\' clocks');
// Steps: the draft grows; a stale step resyncs; the step that ends the turn appends it.
const step = (tok, ply, n, draft, extra = {}) => call('variant_hb_step', { p_token: tok, p_id: hb, p_ply: ply, p_n: n, p_draft: draft, ...extra });
let st1 = await step(T[0], 0, 0, { moves: [], name: { l: 0, v: 0, k: 'p' } });
assert.equal(st1.error, 'resync', 'Black (A) can\'t step on White\'s turn');
st1 = await step(T[1], 0, 0, { moves: [], name: { l: 0, v: 0, k: 'p' } });
assert.ok(st1.ok && st1.n === 1);
assert.equal((await game(hb)).draft.name.k, 'p');
assert.equal((await step(T[1], 0, 0, { moves: [] })).error, 'resync', 'a stale step');
assert.ok((await step(T[1], 0, 1, { moves: [[0, 0, 4, 1, 0, 0, 4, 3]], name: null }, { p_turn: { seat: 0, moves: [[0, 0, 4, 1, 0, 0, 4, 3]] }, p_next: 1 })).ok);
g = await game(hb);
assert.equal(g.ply, 1);
assert.equal(g.to_move, 1);
assert.equal(g.draft, null);
assert.equal(g.turns.length, 1);
// Resignation by either side at any time.
assert.ok((await step(T[1], 1, 0, null, { p_turn: { seat: 0, event: 'resign' }, p_next: null, p_result: { winners: [1], draw: false, reason: 'resign' } })).ok);
g = await game(hb);
assert.equal(g.status, 'over');
assert.equal(g.turns.at(-1).event, 'resign');

// ---- chat: everyone's, a team's own (4-player Teams), the spectators'
await noFlood();
const ct = (await create(0, { p_mode: 'teams', p_private: true })).id;
for (const w of [1, 2, 3]) await join(w, ct);
await call('variant_room_start', { p_token: T[0], p_id: ct });
const say = (who, room, text, tok = T[who]) => call('variant_say', { p_token: tok, p_id: ct, p_room: room, p_text: text });
const read = (who, tok = T[who]) => call('variant_chat', { p_token: tok, p_id: ct, p_since: 0 });
await say(0, 'all', 'hello all');
await say(0, 'team', 'psst partner');
await say(1, 'team', 'other team');
await fails(say(0, 'all', 'hello all'), /just said/);
await fails(say(0, 'spec', 'hi'), /Players can't/);
const spect = 'tokenEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';
await fails(say(0, 'all', 'x', spect), /Only the players/);
await fails(say(0, 'spec', 'x', spect), /Sign in/);
assert.deepEqual((await read(0)).map((c) => c.message), ['hello all', 'psst partner'], 'seat 0 reads everyone\'s and team 0\'s');
assert.deepEqual((await read(2)).map((c) => c.message), ['hello all', 'psst partner'], 'its teammate (seat 2) too');
assert.deepEqual((await read(1)).map((c) => c.message), ['hello all', 'other team'], 'the other team reads its own');
assert.deepEqual(await read(0, spect), [], 'spectators read the spectators\' chat only');
assert.equal((await game(ct)).chat_count, 3);
await fails(call('variant_chat_report', { p_token: T[1], p_id: ct, p_idx: 1 }), /No such message/, 'a line it can\'t read');
await call('variant_chat_report', { p_token: T[2], p_id: ct, p_idx: 0 });
assert.equal((await one(`select count(*)::int as n from private.chat_reports where room = 'variant' and game_id = $1`, [ct])).n, 1);
// Hand and Brain has no team chat.
await fails(call('variant_say', { p_token: T[1], p_id: hb, p_room: 'team', p_text: 'take the knight' }), /no team chat/);

// ---- the delay per active timeline (5D's): the next turn's delay is the room's for each one
await noFlood();
const dl = (await create(0, { p_variant: 'atomic', p_mode: 'ffa', p_seats: 2, p_private: true, p_inc_ms: 0, p_delay_ms: 3000 })).id;
await join(1, dl);
g = await game(dl);
assert.equal(g.tl_delay, true, 'new rooms count the delay per timeline');
await apply(0, dl, 0, { seat: 0, moves: mv }, 1, { p_active: 1 });
assert.equal((await game(dl)).turn_delay_ms, 3000);
await apply(1, dl, 1, { seat: 1, moves: mv }, 0, { p_active: 3 });
g = await game(dl);
assert.equal(g.turn_delay_ms, 9000, 'three timelines active: 9 s');
await age(dl, 10);
await apply(0, dl, 2, { seat: 0, moves: mv }, 1, { p_active: 2 });
g = await game(dl);
assert.ok(Math.abs(Number(g.clocks[0]) - 59000) < 300, '10 s with 9 s of delay costs 1 s: ' + g.clocks[0]);
assert.equal(g.turn_delay_ms, 6000);
// Rooms from before keep a flat delay.
await q('update public.variant_games set tl_delay = false where id = $1', [dl]);
await apply(1, dl, 3, { seat: 1, moves: mv }, 0, { p_active: 4 });
assert.equal((await game(dl)).turn_delay_ms, 3000);

// ---- Bughouse: the full room starts two boards; a board's end ends the other and the room
await noFlood();
const bh = (await create(0, { p_variant: 'bughouse', p_mode: 'ffa', p_seats: 4, p_inc_ms: 0 })).id;
await join(1, bh); await join(2, bh);
let jr = await join(3, bh);
assert.equal(jr.status, 'open', 'a full room waits for its creator');
jr = await call('variant_room_start', { p_token: T[0], p_id: bh });
assert.equal(jr.status, 'playing');
const room = await game(bh);
assert.equal(room.boards.length, 2);
const [b1, b2] = room.boards;
let g1 = await game(b1), g2 = await game(b2);
assert.equal(g1.match, bh); assert.equal(g1.partner, b2); assert.equal(g1.board, 0);
assert.equal(g2.partner, b1); assert.equal(g2.board, 1);
assert.deepEqual(g1.players, room.players.slice(0, 2));
assert.deepEqual(g2.players, room.players.slice(2, 4));
assert.equal(g1.status, 'playing'); assert.equal(g1.to_move, 0); assert.equal(g1.seats, 2);
rooms = await call('variant_rooms', {});
assert.ok(!rooms.some((x) => x.id === b1 || x.id === b2), 'the boards are not in the lobby');
assert.equal((await apply(0, bh, 0, { seat: 0, moves: mv }, 1)).error, 'not started', 'the room takes no turns');
// Turns keep what they sent and received.
assert.equal(g1.ticking, false); assert.equal(g2.ticking, false);
assert.ok((await apply(0, b1, 0, { seat: 0, moves: mv, sync: 0, give: 'n' }, 1)).ok);
// The first turn on either board starts both boards' clocks (the waiting board's White is on the clock).
g1 = await game(b1); g2 = await game(b2);
assert.ok(g1.base_ms != null, "the room is timed");
{
  assert.equal(g1.ticking, true, 'the board played on runs its clock');
  assert.equal(g2.ticking, true, 'and so does the other');
  assert.equal(g2.to_move, 0);
}
assert.ok((await apply(2, b2, 0, { seat: 0, moves: mv, sync: 1, give: 'x' }, 1)).ok);
let rec1 = await record(b1), rec2 = await record(b2);
assert.equal(rec1[0].give, 'n'); assert.equal(rec1[0].sync, 0);
assert.equal(rec2[0].sync, 1); assert.equal(rec2[0].give, undefined, 'only piece letters');
// The room's chat: everyone's and each team's (seats 0 and 3, 1 and 2).
await call('variant_say', { p_token: T[0], p_id: bh, p_room: 'team', p_text: 'Hello' });
await call('variant_say', { p_token: T[1], p_id: bh, p_room: 'all', p_text: 'Good luck' });
const lines = await call('variant_chat', { p_token: T[3], p_id: bh });
assert.deepEqual(lines.map((c) => c.room), ['team0', 'all'], 'the partner reads the team chat');
assert.deepEqual((await call('variant_chat', { p_token: T[2], p_id: bh })).map((c) => c.room), ['all']);
// Bughouse's quick messages, for guests too; other text is still refused.
await call('variant_say', { p_token: T[3], p_id: bh, p_room: 'team', p_text: 'Need a knight' });
await fails(call('variant_say', { p_token: T[3], p_id: bh, p_room: 'team', p_text: 'need knight pls' }), /quick messages/);
// Board 2's Black (seat 1 there, room seat 3: team 0) resigns: team 1 wins; board 1 ends with it.
assert.ok((await apply(3, b2, 1, { seat: 1, event: 'resign' }, null, { p_result: { winners: [0], draw: false, reason: 'resign' } })).ok);
g1 = await game(b1); g2 = await game(b2);
assert.equal(g2.status, 'over');
assert.equal(g1.status, 'over', 'the other board ends too');
assert.deepEqual(g1.result.winners, [1], 'board 1: Black (team 1) wins');
assert.equal(g1.result.reason, 'partner'); assert.equal(g1.result.why, 'resign');
rec1 = await record(b1);
assert.deepEqual(rec1.at(-1), { seat: 0, event: 'partner', why: 'resign' });
assert.equal(g1.ply, rec1.length);
const done = await game(bh);
assert.equal(done.status, 'over');
assert.deepEqual(done.result.winners, [1, 2], 'team 1 (seats 1 and 2) wins the match');
// A board that is never started aborts the match.
await noFlood();
const bh2 = (await create(0, { p_variant: 'bughouse', p_mode: 'ffa', p_seats: 4, p_inc_ms: 0 })).id;
await join(1, bh2); await join(2, bh2); await join(3, bh2);
await call('variant_room_start', { p_token: T[0], p_id: bh2 });
const [c1, c2] = (await game(bh2)).boards;
await age(c1, 70);
await q('select private.variant_sweep()');
assert.equal((await game(c1)).result.reason, 'aborted');
assert.equal((await game(c2)).result.reason, 'aborted');
assert.equal((await game(bh2)).result.reason, 'aborted');

// A game against Kairos: playing at once, Kairos's turns sent by its creator only, in the lobby.
await noFlood();
const kc = (who, extra = {}) => call('variant_create_kairos', {
  p_token: T[who], p_tab: tabs[who], p_variant: 'atomic', p_mode: 'ffa', p_hidden: false, p_private: false,
  p_base_ms: null, p_inc_ms: 0, p_seat: 1, p_level: 6, ...extra,
});
await fails(kc(0, { p_level: 9 }), /levels 1 to 8/);
const kg = (await kc(0)).id;
let k = await game(kg);
assert.equal(k.status, 'playing'); assert.equal(k.to_move, 0); assert.equal(k.seats, 2);
assert.deepEqual(k.engines, [6, null]); assert.equal(k.players[0], null);
assert.equal(k.vs_kairos, true, 'every other seat Kairos: a game against Kairos');
let lobby = await call('variant_rooms', {});
assert.ok(lobby.some((x) => x.id === kg && x.status === 'playing' && x.engines[0] === 6 && x.taken.join() === 'true,true'), 'listed with the games being played');
const kmv = [[0, 0, 1, 1, 0, 0, 3, 1]];
assert.equal((await apply(1, kg, 0, { seat: 0, moves: kmv }, 1)).error, 'not a player', 'only its creator plays Kairos');
assert.equal((await apply(0, kg, 0, { seat: 1, moves: kmv }, 0)).error, 'resync', "not the player's turn");
assert.ok((await apply(0, kg, 0, { seat: 0, moves: kmv }, 1)).ok, "Kairos's turn from its creator's page");
assert.ok((await apply(0, kg, 1, { seat: 1, moves: kmv }, 0)).ok, "the player's turn");
assert.equal((await game(kg)).ply, 2);
// A new game against Kairos ends the one left; a private one isn't listed.
await noFlood();
const kg2 = (await kc(0, { p_private: true, p_seat: 0 })).id;
assert.equal((await game(kg)).status, 'over'); assert.equal((await game(kg)).result.reason, 'abandoned');
assert.deepEqual((await game(kg2)).engines, [null, 6]);
lobby = await call('variant_rooms', {});
assert.ok(!lobby.some((x) => x.id === kg2 || x.id === kg), 'private and finished games are not listed');

console.log('variants-sql: rooms, seats, turns, clocks, lag, events, flags, hidden records, aborts, Kairos games and the lobby passed');
await db.close();
