// Different clocks for the two sides (supabase/migrations/20261219100000_side_clocks.sql) in PGlite: only in a
// challenge to a friend or a game against Kairos, never rated, each side's increment and delay charged to its own turn.
//   node tests/side-clocks-sql.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const db = await migratedDb();
if (!db) process.exit(0);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const call = async (fn, args) => {
  const names = Object.keys(args);
  try {
    return (await one(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args))).r;
  } catch (e) { throw new Error(`${fn}: ${e.message}`); }
};
const fails = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return; } assert.fail('expected an error ' + re); };
const game = (id) => one('select * from public.live_games where id = $1', [id]);
const flood = () => q('truncate private.recent');
const age = (id, s) => q(`update public.live_games set turn_started_at = turn_started_at - $2::interval, created_at = created_at - $2::interval where id = $1`, [id, `${s} seconds`]);
/** Clear every game, as if the players had left. */
const reset = async () => { await q('truncate public.active_players'); await q('truncate public.live_games cascade'); await flood(); };

const A = 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', B = 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', C = 'tokenCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const setup = '[Board "Standard - Turn Zero"]\n[Mode "5D"]';
const opp = { p_opp_base_ms: 1200000, p_opp_inc_ms: 0, p_opp_delay_ms: 0, p_opp_tl_delay_ms: 5000 };
const seek = (token, tab, extra = {}) => call('seek_create', {
  p_token: token, p_tab: tab, p_private: true, p_variant: 'Standard - Turn Zero', p_position: 'startpos', p_setup: setup,
  p_start_to_move: 1, p_start_active: 1, p_base_ms: 300000, p_inc_ms: 2000, p_delay_ms: 0, p_tl_delay_ms: 0, p_color: 1, ...extra,
});
const move = (token, tab, id, ply, next, active = 1) => call('game_apply_move', {
  p_token: token, p_tab: tab, p_id: id, p_ply: ply, p_lan: `m${ply}`, p_san: `s${ply}`, p_full: `f${ply}`, p_lone: true,
  p_next_to_move: next, p_active: active, p_status: null,
});

// Not in the lobby, not rated, both sides timed.
await fails(seek(A, 'tabA1', { p_private: false, ...opp }), /friend or Kairos/);
await flood();
await fails(seek(A, 'tabA1', { p_rated: true, ...opp }), /Sign in|not rated/);
await flood();
await fails(seek(A, 'tabA1', { p_base_ms: null, ...opp }), /Both sides need a clock/);
await flood();

// A (White, 5+2) challenges a friend who gets 20 minutes and 5 s per active timeline.
let s = await seek(A, 'tabA1', opp);
const sk = await one('select * from public.seeks where id = $1', [s.id]);
assert.equal(sk.opp_base_ms, 1200000);
assert.equal(sk.opp_tl_delay_ms, 5000);
await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: s.id });
let g = await game(s.id);
assert.equal(Number(g.base_ms), 300000);
assert.equal(g.inc_ms, 2000);
assert.equal(g.black_base_ms, 1200000);
assert.equal(g.black_inc_ms, 0);
assert.equal(g.black_tl_delay_ms, 5000);
assert.equal(Number(g.white_ms), 300000);
assert.equal(Number(g.black_ms), 1200000, "Black starts with the opponent's time");
const id = s.id;
await call('game_open', { p_token: A, p_tab: 'tabA1', p_id: id });
await call('game_open', { p_token: B, p_tab: 'tabB1', p_id: id });
await move(A, 'tabA1', id, 0, 2);
await move(B, 'tabB1', id, 1, 1);
await age(id, 10);
await move(A, 'tabA1', id, 2, 2, 2); // two active timelines: Black's turn waits 10 s
g = await game(id);
assert.ok(Math.abs(Number(g.white_ms) - (300000 - 10000 + 2000)) < 500, "White's own increment: " + g.white_ms);
assert.equal(g.turn_delay_ms, 10000, "Black's 5 s per timeline, for 2 timelines");
await age(id, 25);
await move(B, 'tabB1', id, 3, 1, 2);
g = await game(id);
assert.ok(Math.abs(Number(g.black_ms) - (1200000 - 15000)) < 500, 'charged 25 s less the 10 s delay, no increment: ' + g.black_ms);
assert.equal(g.turn_delay_ms, 0, 'White has no delay');

// A rematch swaps the colours and each person keeps their own clock.
await one(`select private.conclude($1, 1::smallint, 'resignation')`, [id]);
await call('game_rematch', { p_token: A, p_tab: 'tabA1', p_id: id });
const r = await call('game_rematch', { p_token: B, p_tab: 'tabB1', p_id: id });
g = await game(r.id);
assert.equal(Number(g.base_ms), 1200000, "B plays White now, with B's clock");
assert.equal(g.tl_delay_ms, 5000);
assert.equal(g.black_base_ms, 300000);
assert.equal(g.black_inc_ms, 2000);
assert.equal(Number(g.white_ms), 1200000);
assert.equal(Number(g.black_ms), 300000);
assert.equal(g.turn_delay_ms, 5000, "White's 5 s on one active timeline");

// The owner as Black: the opponent is White with the opponent's clock.
await reset();
s = await seek(A, 'tabA1', { p_color: 2, ...opp });
await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: s.id });
g = await game(s.id);
assert.equal(Number(g.base_ms), 1200000, "White is the acceptor: the opponent's clock");
assert.equal(g.tl_delay_ms, 5000);
assert.equal(g.black_base_ms, 300000);
assert.equal(g.black_inc_ms, 2000);
assert.equal(Number(g.black_ms), 300000);

// Equal clocks leave the game as it was.
await reset();
s = await seek(A, 'tabA1');
await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: s.id });
g = await game(s.id);
assert.equal(g.black_base_ms, null);
assert.equal(Number(g.black_ms), 300000);

// Against Kairos: you play White with 5+2, Kairos has 20 minutes and 5 s per timeline.
await reset();
const e = await call('engine_game_create', {
  p_token: C, p_tab: 'tabC1', p_variant: 'Standard - Turn Zero', p_position: 'startpos', p_setup: setup,
  p_start_to_move: 1, p_start_active: 1, p_base_ms: 300000, p_inc_ms: 2000, p_delay_ms: 0, p_tl_delay_ms: 0,
  p_color: 1, p_level: 4, p_version: 'abc1234', p_book: true, ...opp,
});
g = await game(e.id);
assert.equal(Number(g.base_ms), 300000);
assert.equal(g.black_base_ms, 1200000);
assert.equal(g.black_tl_delay_ms, 5000);
assert.equal(Number(g.black_ms), 1200000);
// Kairos as White: its clock is White's.
await reset();
const e2 = await call('engine_game_create', {
  p_token: C, p_tab: 'tabC1', p_variant: 'Standard - Turn Zero', p_position: 'startpos', p_setup: setup,
  p_start_to_move: 1, p_start_active: 1, p_base_ms: 300000, p_inc_ms: 2000, p_delay_ms: 0, p_tl_delay_ms: 0,
  p_color: 2, p_level: 4, p_version: 'abc1234', p_book: true, ...opp,
});
g = await game(e2.id);
assert.equal(Number(g.base_ms), 1200000, 'Kairos plays White with its own clock');
assert.equal(g.tl_delay_ms, 5000);
assert.equal(g.black_base_ms, 300000);
assert.equal(g.black_inc_ms, 2000);

// Lag allowance from each side's own clock, the disconnect timeout from the longer one: 1 minute against 20,
// whichever seat the short clock has.
for (const color of [1, 2]) {
  await reset();
  const sk2 = await seek(A, 'tabA1', { p_color: color, p_base_ms: 60000, p_inc_ms: 0, p_opp_base_ms: 1200000, p_opp_inc_ms: 0, p_opp_delay_ms: 0, p_opp_tl_delay_ms: 0 });
  await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: sk2.id });
  const gain = async (side) => Number((await one('select private.lag_gain(g, $2::smallint) as v from public.live_games g where id = $1', [sk2.id, side])).v);
  const short = color, long = 3 - color; // A (the owner, 1 minute) has `color`
  assert.equal(await gain(short), 400, 'the 1-minute side: a gain for a 1-minute game');
  assert.equal(await gain(long), 1000, 'the 20-minute side: a gain for a 20-minute game');
  const to = await one(`select extract(epoch from private.disconnect_timeout(g))::int as s from public.live_games g where id = $1`, [sk2.id]);
  assert.equal(to.s, 120, 'the disconnect timeout comes from the longer clock (4 x 30 s), for both');
}
// Equal clocks: as before.
await reset();
const eq = await seek(A, 'tabA1');
await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: eq.id });
assert.equal(Number((await one('select private.lag_gain(g, 1::smallint) as v from public.live_games g where id = $1', [eq.id])).v), Number((await one('select private.lag_gain(g, 2::smallint) as v from public.live_games g where id = $1', [eq.id])).v));

console.log('side-clocks-sql: lobby and rated refused, each side its own time, increment and delay, rematch and Kairos games passed');
