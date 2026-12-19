// Drawn by repetition (supabase/migrations/20261219110000_repetition.sql) in PGlite: a move whose status is
// "repetition" ends the game as a draw, and the game function can end one it has found repeated.
//   node tests/repetition-sql.mjs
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
const seek = (token, tab, extra = {}) => call('seek_create', {
  p_token: token, p_tab: tab, p_private: true, p_variant: 'Standard - Turn Zero', p_position: 'startpos', p_setup: setup,
  p_start_to_move: 1, p_start_active: 1, p_base_ms: 300000, p_inc_ms: 2000, p_delay_ms: 0, p_tl_delay_ms: 0, p_color: 1, ...extra,
});
const move = (token, tab, id, ply, next, active = 1, extra = {}) => call('game_apply_move', {
  p_token: token, p_tab: tab, p_id: id, p_ply: ply, p_lan: `m${ply}`, p_san: `s${ply}`, p_full: `f${ply}`, p_lone: true,
  p_next_to_move: next, p_active: active, p_status: null, ...extra,
});


// A game ended by the status of a move.
let s = await seek(A, 'tabA1');
await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: s.id });
await call('game_open', { p_token: A, p_tab: 'tabA1', p_id: s.id });
await call('game_open', { p_token: B, p_tab: 'tabB1', p_id: s.id });
await move(A, 'tabA1', s.id, 0, 2);
await move(B, 'tabB1', s.id, 1, 1, 1, { p_status: 'repetition' });
let r = await one('select result, termination from public.games where id = $1', [s.id]);
assert.deepEqual([r.result, r.termination], ['1/2-1/2', 'repetition']);

// A game the function found repeated while replaying it; only the service role may say so.
await reset();
s = await seek(A, 'tabA1');
await call('seek_accept', { p_token: B, p_tab: 'tabB1', p_id: s.id });
await call('game_open', { p_token: A, p_tab: 'tabA1', p_id: s.id });
await move(A, 'tabA1', s.id, 0, 2);
await q('select public.game_repetition($1)', [s.id]);
r = await one('select result, termination from public.games where id = $1', [s.id]);
assert.deepEqual([r.result, r.termination], ['1/2-1/2', 'repetition']);
assert.equal((await q('select 1 from public.live_games where id = $1 and result is null', [s.id])).length, 0);
console.log('repetition-sql: a move ending in repetition and the function ending a repeated game are draws');
await db.close();
