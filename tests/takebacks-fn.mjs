// Takebacks (20270102190000_takebacks.sql) through the `game` edge function on the real migrations
// in PGlite, in a standard game and a rule variant's: asking, accepting, declining, withdrawing and
// the wait after; what the game and its clocks go back to; and that no copy of the game held by the
// function, nor an action sent before a takeback, brings the old line back.
// Needs @electric-sql/pglite (npm i in .tools): node --experimental-strip-types tests/takebacks-fn.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { migratedDb } from './pg.mjs';
import { START_POSITIONS } from '../static/js/start-positions.js';

// The function runs in Deno and fetches the rules core: here from the server build (`cargo
// wasm-server`), else the site's own (KAIROS_WASM: a path).
const build = [process.env.KAIROS_WASM, new URL('../target/wasm32-wasip1/release/kairos_wasm.wasm', import.meta.url),
  new URL('../target/wasm32-wasip1-threads/release/kairos_wasm.wasm', import.meta.url)].find((f) => f && existsSync(f));
if (!build) { console.log('skipped: no rules core (cargo wasm-server)'); process.exit(0); }
globalThis.Deno ??= { env: { get: () => undefined } };
globalThis.fetch = async () => new Response(readFileSync(build));

const { handleVariant } = await import('../supabase/functions/game/variants.ts');
const { handle } = await import('../supabase/functions/game/index.ts');

const db = await migratedDb();
if (!db) process.exit(0);
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
let reads = 0;
const Db = {
  async rpc(fn, args) {
    const names = Object.keys(args);
    const vals = Object.values(args).map((v) => (v != null && typeof v === 'object' ? JSON.stringify(v) : v));
    return (await one(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, vals)).r;
  },
  async game(id) { reads++; return one('select * from public.live_games where id = $1', [id]); },
};
const T = ['tokenTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenTBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'];
const tabs = ['ttabA', 'ttabB'];
const flood = () => db.query('delete from private.recent');
const near = (a, b, msg) => assert.ok(Math.abs(Number(a) - b) < 2000, `${msg}: ${a}, not ${b}`);

// ---------------------------------------------------------------- a standard game
const SP = START_POSITIONS[1];
const newGame = async (extra = {}) => {
  await flood();
  const s = await Db.rpc('seek_create', { p_token: T[0], p_tab: tabs[0], p_private: false, p_variant: SP.name, p_position: SP.position,
    p_setup: '[Board "Standard - Turn Zero"]\n[Mode "5D"]', p_start_to_move: 1, p_start_active: 1, p_base_ms: 300000, p_inc_ms: 0, p_delay_ms: 0,
    p_tl_delay_ms: 2000, p_color: 1, ...extra });
  return (await Db.rpc('seek_accept', { p_token: T[1], p_tab: tabs[1], p_id: s.id })).id;
};
const play = (who, id, ply, lan, takebacks) => handle({ action: 'move', token: T[who], tab: tabs[who], id, ply, lan, ...(takebacks == null ? {} : { takebacks }) }, Db);
const row = (id) => one('select * from public.live_games where id = $1', [id]);
const ask = (who, id, yes = true) => Db.rpc('game_takeback', { p_token: T[who], p_id: id, p_yes: yes });
const age = (id, s) => db.query(`update public.live_games set turn_started_at = turn_started_at - make_interval(secs => $2) where id = $1`, [id, s]);
const notes = async (id) => (await Db.rpc('game_chat', { p_token: T[0], p_id: id, p_since: 0 })).map((c) => `${c.notice}:${c.player}`);

{
  const id = await newGame();
  assert.ok((await play(0, id, 0, '(0T1)e2e4', 0)).ok);
  await ask(0, id);
  assert.equal((await row(id)).takeback_by, null, 'not before both have moved');
  assert.ok((await play(1, id, 1, '(0T1)e7e5', 0)).ok);
  assert.ok((await play(0, id, 2, '(0T2)g1f3', 0)).ok);
  // White asks while Black thinks: White's last action goes.
  await age(id, 30);
  await ask(0, id);
  let g = await row(id);
  assert.deepEqual([g.takeback_by, g.takeback_ply], [1, 2]);
  await ask(0, id);
  assert.equal((await row(id)).ply, 3, 'the player who asked cannot accept');
  const held = reads;
  await ask(1, id);
  g = await row(id);
  assert.deepEqual([g.ply, g.to_move, g.takebacks, g.takeback_by, g.moves.length, g.color_ticking], [2, 1, 1, null, 2, 1]);
  near(g.black_ms, 300000, 'Black gets the 30 s of thinking back');
  assert.equal(g.turn_delay_ms, 2000, 'the delay of the turn it is again');
  // The function still holds the game at ply 3: the action sent before the takeback, and one for the old line.
  assert.equal((await play(1, id, 3, '(0T2)b8c6', 0)).error, 'resync', 'Black\'s reply to the action taken back');
  assert.equal((await play(0, id, 2, '(0T2)g1f3', 0)).error, 'resync', 'an action made before the takeback');
  assert.ok((await play(0, id, 2, '(0T2)f1c4', 1)).ok);
  // At ply 3 again, on another line: a reply legal only on the old one is refused, the new one's taken.
  assert.ok(reads > held, 'read afresh');
  assert.equal((await play(1, id, 3, '(0T2)d8h4', 0)).error, 'resync');
  assert.ok((await play(1, id, 3, '(0T2)d8h4', 1)).ok);
  assert.deepEqual((await row(id)).moves.map((m) => m.lan), ['(0T1)e2e4', '(0T1)e7e5', '(0T2)f1c4', '(0T2)d8h4']);
  // A page from before takebacks sends no count: checked against the database's game.
  assert.ok((await play(0, id, 4, '(0T3)g1f3')).ok);
  // Black asks on White's... on its own turn: both last actions go. It stands through an action, and then takes that too.
  await ask(1, id);
  assert.equal((await row(id)).takeback_ply, 3);
  assert.ok((await play(1, id, 5, '(0T3)h4h5', 1)).ok);
  assert.equal((await row(id)).takeback_by, 2, 'the request stands');
  await ask(0, id);
  g = await row(id);
  assert.deepEqual([g.ply, g.to_move, g.takebacks], [3, 2, 2]);
  // Declined: a wait of 10 s, then 40 s.
  await ask(0, id); await ask(1, id, false);
  g = await row(id);
  assert.equal(g.takeback_by, null);
  await ask(0, id);
  assert.equal((await row(id)).takeback_by, null, 'not at once after a declined one');
  await ask(1, id);
  assert.equal((await row(id)).takeback_by, 2, 'the other player may');
  await ask(1, id, false);
  await db.query(`update public.live_games set takeback_no = jsonb_set(takeback_no, '{1,at}', to_jsonb(clock_timestamp() - interval '11 seconds')) where id = $1`, [id]);
  await ask(0, id);
  assert.equal((await row(id)).takeback_by, 1, 'after the wait');
  await ask(1, id, false);
  assert.equal((await row(id)).takeback_no['1'].n, 2);
  assert.deepEqual(await notes(id), ['takeback-offered:1', 'takeback-accepted:2', 'takeback-offered:2', 'takeback-accepted:1', 'takeback-offered:1', 'takeback-declined:2',
    'takeback-offered:2', 'takeback-cancelled:2', 'takeback-offered:1', 'takeback-declined:2']);
  // To the very start, before the clocks run; then no more.
  await db.query(`delete from public.active_players`);
}
{
  const id = await newGame();
  await play(0, id, 0, '(0T1)e2e4', 0); await play(1, id, 1, '(0T1)e7e5', 0);
  await ask(0, id); await ask(1, id);
  let g = await row(id);
  assert.deepEqual([g.ply, g.to_move, g.color_ticking, g.active_timelines, g.moves], [0, 1, null, 1, []]);
  assert.ok((await play(0, id, 0, '(0T1)d2d4', 1)).ok);
  assert.ok((await play(1, id, 1, '(0T1)d7d5', 1)).ok);
  // Not in a rated game.
  await db.query('update public.live_games set rated = true where id = $1', [id]);
  await ask(0, id);
  assert.equal((await row(id)).takeback_by, null, 'not in a rated game');
  await db.query(`delete from public.active_players`);
}
{
  // Across a branch: the timelines and the delay are those of then. Against Kairos: at once.
  await flood();
  const e = await handle({ action: 'create_engine_game', token: T[0], tab: tabs[0], variant: SP.name, base_ms: 300000, inc_ms: 0, delay_ms: 0, tl_delay_ms: 2000, color: 1, level: 3 }, Db);
  const id = e.id;
  for (const [ply, lan] of ['(0T1)g1f3', '(0T1)g8f6', '(0T2)f3(0T1)f5'].entries()) {
    const r = await play(0, id, ply, lan, 0);
    assert.ok(r.ok, `${lan}: ${JSON.stringify(r)}`);
  }
  const before = await row(id);
  await ask(0, id); // Kairos to move: our travel only
  let g = await row(id);
  assert.deepEqual([g.ply, g.to_move, g.takebacks, g.active_timelines], [2, 1, 1, 1], `from ${before.active_timelines} active`);
  await ask(0, id); // our turn: its action and ours
  g = await row(id);
  assert.deepEqual([g.ply, g.to_move, g.takebacks], [0, 1, 2]);
  await ask(0, id);
  assert.equal((await row(id)).takebacks, 2, 'nothing left to take back');
}

// ---------------------------------------------------------------- a rule variant's game of two
{
  const refuse = (m) => { throw new Error(m); };
  const tc = (b) => ({ base_ms: b.base_ms ?? null, inc_ms: b.inc_ms ?? 0, delay_ms: b.delay_ms ?? 0 });
  const vh = (who, body) => handleVariant(body, Db, T[who], tabs[who], tc, refuse);
  const vrow = (id) => one('select * from public.variant_games where id = $1', [id]);
  const M = [[[0, 0, 4, 1, 0, 0, 4, 3]], [[0, 1, 4, 6, 0, 1, 4, 4]], [[0, 2, 6, 0, 0, 2, 5, 2]], [[0, 3, 1, 7, 0, 3, 2, 5]]];
  await flood();
  const { id } = await vh(0, { action: 'variant_create', variant: 'atomic', base_ms: 300000, inc_ms: 2000, private: true, seat: 0 });
  await Db.rpc('variant_join', { p_token: T[1], p_tab: tabs[1], p_id: id });
  const turn = (who, ply, moves, takebacks = 0) => vh(who, { action: 'variant_turn', id, ply, takebacks, turn: { seat: who, moves } });
  const vask = (who, yes = true) => Db.rpc('variant_takeback', { p_token: T[who], p_id: id, p_yes: yes });
  const accept = (who) => vh(who, { action: 'variant_takeback', id });
  for (let i = 0; i < 3; i++) assert.ok((await turn(i % 2, i, M[i])).ok);
  const flagsAt2 = [{ seat: 0 }, { seat: 1 }].map((f) => f.seat);
  await vask(0);
  assert.equal((await accept(0)).error, 'resync', 'not your own request');
  assert.ok((await accept(1)).ok);
  let g = await vrow(id);
  assert.deepEqual([g.ply, g.to_move, g.turns.length, g.takebacks, g.takeback_by], [2, 0, 2, 1, null]);
  assert.equal(g.flags[0].seat, flagsAt2[0], 'whose flag would fall');
  assert.equal((await one('select jsonb_array_length(turns) as n from private.variant_turns where id = $1', [id])).n, 2);
  assert.equal((await turn(0, 2, M[2], 0)).error, 'resync', 'a turn made before the takeback');
  const other = [[0, 2, 5, 0, 0, 2, 2, 3]]; // Bc4 in place of Nf3
  assert.ok((await turn(0, 2, other, 1)).ok);
  assert.ok((await turn(1, 3, M[3], 1)).ok);
  assert.deepEqual((await vrow(id)).turns[2].moves, other);
  await vask(1); await vask(0, false); await vask(1);
  g = await vrow(id);
  assert.deepEqual([g.takeback_by, g.takeback_no['1'].n], [null, 1], 'declined: a wait');
  assert.equal((await accept(0)).error, 'resync', 'nothing to accept');
}
console.log('takebacks-fn: standard, Kairos and variant games, clocks, waits and late actions passed');
await db.close();
process.exit(0);
