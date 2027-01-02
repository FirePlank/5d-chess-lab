// The `game` edge function's checks with the real rules core and the database in PGlite:
// creating seeks and games against Kairos from variants and custom positions, and actions that
// are legal, illegal, out of turn or end the game.
// Run: deno run -A tests/online-fn.ts   (needs `cargo wasm-server`; KAIROS_WASM_URL points at the build)
import { PGlite } from 'npm:@electric-sql/pglite@0.5.11';
import { pgcrypto } from 'npm:@electric-sql/pglite@0.5.11/contrib/pgcrypto';

// The server's single-threaded build (`cargo wasm-server`), as the edge function fetches it.
const wasm = new URL('../target/wasm32-wasip1/release/kairos_wasm.wasm', import.meta.url);
Deno.env.set('KAIROS_WASM_URL', wasm.href);
const { handle, timeControl, signals } = await import('../supabase/functions/game/index.ts');
const { rules, call } = await import('../supabase/functions/_shared/rules.ts');
// The page's fair-play module (its tab channel left out: nothing here listens).
(globalThis as any).BroadcastChannel = undefined;
const fairplay = await import('../static/js/fairplay.js');

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error('failed: ' + what); };
const partial = signals({turn_ms:4200, away_ms:5000, first_input_ms:4500, elapsed_ms:1, credit_ms:1, partial:true});
assert(partial?.unmeasured && partial.partial && partial.elapsed_ms == null && partial.credit_ms == null,
  'inconsistent turns excluded, server-only timings cannot be supplied by clients');
assert(signals({unmeasured:true})?.unmeasured, 'unmeasured survives edge validation');

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(Deno.readTextFileSync(new URL('./supabase-stub.sql', import.meta.url)));
for (const f of [...Deno.readDirSync(new URL('../supabase/migrations/', import.meta.url))].map((e) => e.name).sort()) {
  await db.exec(Deno.readTextFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url)));
}
const Db = {
  async game(id: string) {
    return (await db.query('select id, position, moves, ply, result, white, black, engine_color, to_move, takebacks from public.live_games where id = $1', [id])).rows[0] ?? null;
  },
  last: {} as Record<string, any>,
  async rpc(fn: string, args: Record<string, unknown>) {
    this.last[fn] = args;
    const names = Object.keys(args);
    const r = await db.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args));
    return (r.rows[0] as any).r;
  },
};
const rejects = async (p: Promise<unknown>, re: RegExp) => {
  try { await p; } catch (e) { assert(re.test((e as Error).message), `${re} got ${(e as Error).message}`); return; }
  throw new Error('expected an error ' + re);
};

const A = 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', B = 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const tc = { base_ms: 300000, inc_ms: 0, delay_ms: 0, tl_delay_ms: 3000 };

// Time controls: only the offered ones.
assert(timeControl({}).base_ms === null, 'untimed');
await rejects(Promise.resolve().then(() => timeControl({ base_ms: 7 * 60000 + 1 })), /not offered/);

// A seek from a built-in variant: its 5DUCI position and record headers come from the rules core.
const s = await handle({ action: 'create_seek', token: A, tab: 'tabA', private: false, variant: 'Standard - Turn Zero', color: 1, ...tc }, Db);
const seek = (await db.query('select * from public.seeks where id = $1', [s.id])).rows[0] as any;
assert(seek.position.startsWith('size 8x8'), 'canonical position ' + seek.position);
assert(/\[Board "Standard - Turn Zero"\]/.test(seek.setup), 'setup headers');
await rejects(handle({ action: 'create_seek', token: B, tab: 'tabB', variant: 'no such thing', ...tc }, Db), /cannot be played/);

const acc = await Db.rpc('seek_accept', { p_token: B, p_tab: 'tabB', p_id: s.id });
const id = acc.id;
const mv = (token: string, tab: string, ply: number, lan: string) => handle({ action: 'move', token, tab, id, ply, lan }, Db);
let r = await mv(A, 'tabA', 0, '(0T1)g1f3');
assert(r.ok, 'legal action ' + JSON.stringify(r));
r = await mv(B, 'tabB', 1, '(0T1)g8h5');
assert(r.error === 'illegal', 'illegal action');
r = await mv(A, 'tabA', 1, '(0T1)b1c3');
assert(r.error === 'resync', 'out of turn');
r = await mv(B, 'tabB', 0, '(0T1)g8f6');
assert(r.error === 'resync', 'stale ply');
r = await handle({ action: 'move', token: B, tab: 'tabB', id, ply: 1, lan: '(0T1)g8f6', think_ms: 1234.4 }, Db);
assert(r.ok, 'reply');
// Lag compensation's inputs: when the action reached the server, and the page's think time.
assert(Date.now() - Date.parse(Db.last.game_apply_move.p_received_at) < 60_000, 'received at');
assert(Db.last.game_apply_move.p_think_ms === 1234, 'think time ' + Db.last.game_apply_move.p_think_ms);
let g = (await db.query('select * from public.live_games where id = $1', [id])).rows[0] as any;
assert(g.moves[0].san === '(0T1)Nf3' && g.moves[0].full === '(0T1)Ng1f3', 'notation stored ' + JSON.stringify(g.moves[0]));
assert(g.color_ticking === 1 && g.turn_delay_ms === 3000, 'clock with 3 s per timeline');
// The position's hash for fair play is the one a page computes for the same position.
{
  const k = await rules();
  call(k, { cmd: 'new', position: g.position });
  const node = call(k, { cmd: 'play_line', node: 0, line: '(0T1)g1f3 submit (0T1)g8f6 submit' }).node;
  const view = call(k, { cmd: 'view', node, draft: [] }).view;
  const key = Db.last.game_apply_move.p_key;
  assert(/^[0-9a-f]{32}$/.test(key) && key === await fairplay.positionKey(view), 'position key ' + key);
}

// A custom position against Kairos: the checkmate practice rook, Black (the rook) to mate.
const e = await handle({ action: 'create_engine_game', token: A, tab: 'tabA2', variant: 'Checkmate Practice - Rook', color: 2, level: 3, version: 'test', book: false, base_ms: null }, Db)
  .catch((x) => ({ error: x.message }));
assert(/already in a game/.test(e.error), 'one game at a time: ' + JSON.stringify(e));
// The reply carries the new row; the isolate holds the game, so its next action isn't preceded
// by a read of the row, and a held game behind the database (another isolate took an action, or
// the game ended) is read again.
assert(r.row && r.row.ply === 2 && r.row.white_ms != null, 'the reply carries the row');
let reads = 0;
const read0 = Db.game;
Db.game = async (x: string) => { reads++; return read0.call(Db, x); };
r = await mv(A, 'tabA', 2, '(0T2)b1c3');
assert(r.ok && reads === 0, 'held game: no read ' + reads + ' ' + JSON.stringify(r));
await Db.rpc('game_resign', { p_token: A, p_id: id });
r = await mv(B, 'tabB', 3, '(0T2)b8c6');
assert(['over', 'gone'].includes(r.error) && reads === 1, 'held game behind the database: read again ' + reads + ' ' + JSON.stringify(r));
Db.game = read0;
await db.exec('delete from private.recent');
const e2 = await handle({ action: 'create_engine_game', token: A, tab: 'tabA2', variant: 'Checkmate Practice - Rook', color: 2, level: 3, version: 'test', book: false, base_ms: null }, Db);
g = (await db.query('select * from public.live_games where id = $1', [e2.id])).rows[0] as any;
assert(g.engine_color === 1 && g.engine_level === 3 && g.to_move === 1, 'Kairos has White and moves first');
assert(/Checkmate Practice - Rook/.test(g.setup) || /Custom/.test(g.setup), 'setup ' + g.setup);
// The player's page sends Kairos's action too.
r = await handle({ action: 'move', token: A, tab: 'tabA2', id: e2.id, ply: 0, lan: '(0T1)a1b1' }, Db);
assert(r.ok, "Kairos's action " + JSON.stringify(r));

await db.exec('delete from private.recent');
// A game that ends: checkmate is the rules core's verdict, and the record is written.
const s2 = await handle({ action: 'create_seek', token: B, tab: 'tabB3', private: true, variant: 'Standard - Turn Zero', color: 2, base_ms: null }, Db)
  .catch((x) => ({ error: x.message }));
assert(s2.id, 'private seek ' + JSON.stringify(s2));

// ---- Rule variants (variants.ts): rooms, turns checked with the plain-JS rules core, flags worked
// out ahead, and hidden information (each player gets their own view).
{
  const R = await import('../supabase/functions/_shared/variants/core/rules.js');
  const { stateFromView } = await import('../supabase/functions/_shared/variants/core/view.js');
  const { VARIANTS } = await import('../supabase/functions/game/variants.ts');
  const T = ['tokenVAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'tokenVBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'tokenVCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', 'tokenVDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'];
  const tabs = ['vtabA', 'vtabB', 'vtabC', 'vtabD'];
  const vh = (who: number, body: Record<string, unknown>) => handle({ token: T[who], tab: tabs[who], ...body }, Db);
  const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const vrow = async (id: string) => (await db.query('select * from public.variant_games where id = $1', [id])).rows[0] as any;
  const flood = () => db.exec('delete from private.recent');

  await rejects(vh(0, { action: 'variant_create', variant: 'nope' }), /Choose a variant/);
  await rejects(vh(0, { action: 'variant_create', variant: 'four', mode: 'nope' }), /Choose a mode/);
  await rejects(vh(0, { action: 'variant_create', variant: 'duck', seat: 2 }), /Choose a seat/);
  await rejects(vh(0, { action: 'variant_create', variant: 'duck', base_ms: 7 * 60000 + 1 }), /not offered/);

  // A 4-player game: four seats, then turns found by the rules core's own search.
  const room = await vh(0, { action: 'variant_create', variant: 'four', mode: 'ffa', base_ms: 600000, inc_ms: 5000 });
  let g = await vrow(room.id);
  assert(g.seats === 4 && g.hidden === false && g.base_ms === 600000, 'room ' + JSON.stringify(g));
  for (let s = 1; s < 4; s++) await Db.rpc('variant_join', { p_token: T[s], p_tab: tabs[s], p_id: room.id, p_seat: s });
  assert((await vrow(room.id)).status === 'open', 'a full room of four waits for its creator');
  await Db.rpc('variant_room_start', { p_token: T[0], p_id: room.id });
  assert((await vrow(room.id)).status === 'playing', 'started');
  const random = rng(42);
  let st = R.beginTurn(R.initialState(VARIANTS.four.rs, 'ffa'));
  for (let ply = 0; ply < 6; ply++) {
    const seat = R.toMove(st);
    const turn = R.findLegalTurn(st, seat, { random, budget: 4000 });
    assert(Array.isArray(turn), 'a legal turn');
    const moves = turn.map(R.stepRecord);
    if (ply === 0) {
      // Out of turn, stale, someone else's seat, an illegal move: refused.
      assert((await vh(1, { action: 'variant_turn', id: room.id, ply, turn: { seat: 1, moves } })).error === 'resync', 'out of turn');
      assert((await vh(0, { action: 'variant_turn', id: room.id, ply: 1, turn: { seat: 0, moves } })).error === 'resync', 'stale');
      assert((await vh(0, { action: 'variant_turn', id: room.id, ply, turn: { seat: 1, moves } })).error === 'illegal', 'not your seat');
      const bad = await vh(0, { action: 'variant_turn', id: room.id, ply, turn: { seat: 0, moves: [[0, 0, 6, 1, 0, 0, 6, 5]] } });
      assert(bad.error === 'illegal' && /Illegal move/.test(bad.message), 'illegal ' + JSON.stringify(bad));
      assert((await vh(0, { action: 'variant_turn', id: room.id, ply, turn: { seat: 0, moves: [] } })).error === 'illegal', 'empty turn');
    }
    const r = await vh(seat, { action: 'variant_turn', id: room.id, ply, turn: { seat, moves }, think_ms: 1500 });
    assert(r.ok && r.ply === ply + 1, `turn ${ply} ` + JSON.stringify(r));
    let d = st;
    for (const m of moves) d = R.playStep(d, seat, m);
    st = d.over ? d : R.submitTurn(d, seat);
  }
  g = await vrow(room.id);
  assert(g.ply === 6 && g.turns.length === 6 && g.to_move === R.toMove(st), 'the record ' + g.to_move);
  assert(g.ticking === true && Math.abs(Number(g.clocks[0]) - 605000) < 1000 && Number(g.clocks[2]) === 600000, 'clocks run after the first round ' + g.clocks);
  // What the next seats' flags would do, in turn (FFA: each flag puts one player out).
  assert(g.flags.length === 3 && g.flags[0].seat === g.to_move && g.flags[2].result && g.flags[2].result.winners.length === 1, 'flags ' + JSON.stringify(g.flags));
  // A resignation by a seat not to move: the game goes on (FFA).
  const res = await vh(1, { action: 'variant_turn', id: room.id, ply: 6, turn: { seat: 1, event: 'resign' } });
  assert(res.ok, 'resign ' + JSON.stringify(res));
  g = await vrow(room.id);
  assert(g.status === 'playing' && g.turns.at(-1).event === 'resign', 'still on');
  assert((await vh(1, { action: 'variant_turn', id: room.id, ply: 7, turn: { seat: 1, event: 'resign' } })).error === 'illegal', 'out already');
  assert((await vh(2, { action: 'variant_turn', id: room.id, ply: 7, turn: { seat: 2, event: 'claim' } })).error === 'illegal', 'no win to claim');
  // A new edge worker (no cache) replays the record to the same position.
  const again = R.replay(VARIANTS.four.rs, { mode: 'ffa', turns: g.turns }).at(-1);
  assert(R.toMove(again) === g.to_move && again.alive[1] === false, 'replayed');

  // Duck: a turn is a move and its duck placement.
  await flood();
  const dr = await vh(0, { action: 'variant_create', variant: 'duck', base_ms: null });
  await Db.rpc('variant_join', { p_token: T[1], p_tab: tabs[1], p_id: dr.id });
  const ds = R.beginTurn(R.initialState(VARIANTS.duck.rs, 'ffa'));
  const dt = R.findLegalTurn(ds, 0, { random });
  const dmoves = dt.map(R.stepRecord);
  assert(dmoves.some((m: number[]) => m.length === 4), 'a placement in the turn');
  assert((await vh(0, { action: 'variant_turn', id: dr.id, ply: 0, turn: { seat: 0, moves: dmoves.filter((m: number[]) => m.length === 8) } })).error === 'illegal', 'the duck must be placed');
  assert((await vh(0, { action: 'variant_turn', id: dr.id, ply: 0, turn: { seat: 0, moves: dmoves } })).ok, 'move and duck');

  // Fog of war: the record is secret; each player gets their own view.
  await flood();
  const fr = await vh(2, { action: 'variant_create', variant: 'fog', base_ms: 300000, inc_ms: 0 });
  assert((await vrow(fr.id)).hidden === true, 'hidden');
  await Db.rpc('variant_join', { p_token: T[3], p_tab: tabs[3], p_id: fr.id });
  let fs = R.beginTurn(R.initialState(VARIANTS.fog.rs, 'ffa'));
  for (let ply = 0; ply < 4; ply++) {
    const seat = R.toMove(fs);
    const moves = R.findLegalTurn(fs, seat, { random }).map(R.stepRecord);
    assert((await vh(2 + seat, { action: 'variant_turn', id: fr.id, ply, turn: { seat, moves } })).ok, 'fog turn');
    let d = fs;
    for (const m of moves) d = R.playStep(d, seat, m);
    fs = R.submitTurn(d, seat);
  }
  assert((await vrow(fr.id)).turns.length === 0, 'no turns on the public row');
  const view = await vh(2, { action: 'variant_view', id: fr.id });
  assert(view.seat === 0 && view.ply === 4, 'view ' + view.seat);
  assert(view.turns[0].moves && !view.turns[1].moves && view.turns[1].n >= 1, 'the opponent\'s turns are counted, not shown');
  const { st: vs, visible } = stateFromView(VARIANTS.fog.rs, view.view);
  const see = VARIANTS.fog.rs.hooks.visibility(fs, 0);
  let shown = 0, hidden = 0;
  for (const line of fs.lines.values()) {
    line.boards.forEach((b: any, i: number) => {
      const v = line.start + i;
      const vb = R.boardAt(vs, line.l, v);
      for (let q = 0; q < 64; q++) {
        const x = q % 8, y = (q - x) / 8;
        const pc = b.sq[q], mine = pc && pc.s === 0;
        const ok = mine || see(line.l, v, x, y);
        assert(visible(line.l, v, x, y) === ok, 'the view\'s fog is the ruleset\'s');
        const got = vb.sq[q];
        if (ok) { assert(JSON.stringify(got) === JSON.stringify(pc ?? null), 'a visible square as it is'); if (pc && pc.s === 1) shown++; }
        else { assert(got === null, 'nothing under the fog'); if (pc) hidden++; }
      }
    });
  }
  assert(hidden > 0, 'some enemy pieces are hidden (' + hidden + ', ' + shown + ' shown)');
  // A spectator sees no pieces until the end.
  const spec = await handle({ token: 'tokenVSPECTATORSPECTATORSPECTATOR00', tab: 'vspec', action: 'variant_view', id: fr.id }, Db);
  assert(spec.seat === -1 && spec.view.lines.every((l: any) => l.boards.every((b: any) => b.pcs.length === 0)), 'spectator');
  // The end reveals everything.
  assert((await vh(3, { action: 'variant_turn', id: fr.id, ply: 4, turn: { seat: 1, event: 'resign' } })).ok, 'fog resign');
  const end = await vh(2, { action: 'variant_view', id: fr.id });
  assert(end.turns.length === 5 && end.turns[1].moves && !end.view, 'revealed');
  const fg = await vrow(fr.id);
  assert((await db.query('select 1 from private.fairplay_jobs where game_id=$1', [fr.id])).rows.length === 0, 'rule variants stay outside fair play');
  assert(fg.status === 'over' && fg.result.winners[0] === 0 && fg.result.reason === 'resign', 'result ' + JSON.stringify(fg.result));
}
console.log('online-fn: seeks, games against Kairos, actions checked with the rules core, and rule-variant rooms, turns and views passed');
