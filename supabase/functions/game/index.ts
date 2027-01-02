// The `game` edge function: what needs the rules core. It checks a new seek's or game's start
// position and time control (and writes the start's 5dpgn headers for the record), and checks
// every action against the Kairos rules before the database applies it (game_apply_move: the
// clocks, the result). Everything else a page does goes to the database functions directly.
//
// POST {action: 'create_seek', token, tab, private, variant, base_ms, inc_ms, delay_ms, tl_delay_ms, color, rated, to_user}
// POST {action: 'create_engine_game', token, tab, variant, base_ms, inc_ms, delay_ms, tl_delay_ms, color, level, version, book}
// POST {action: 'move', token, tab, id, ply, lan, signals}   (signals: what the page saw during the turn)
// `variant` is a built-in variant's name or a 5DUCI position.
// The rule variants (4-player, Duck, Fog of war: the plain-JS rules core) are variants.ts's:
// POST {action: 'variant_create' | 'variant_turn' | 'variant_view', ...}
import { call, playAction, positionKey, rules, startOf } from '../_shared/rules.ts';
import { handleVariant } from './variants.ts';

type Json = Record<string, any>;

/** The database calls this function makes (PostgREST with the service role; a test double in tests). */
export interface Db {
  game(id: string): Promise<Json | null>;
  rpc(fn: string, args: Json): Promise<Json>;
}

export class UserError extends Error {}

/** A player's id: the SHA-256 of their token, in hex (as the database computes it). */
async function playerId(token: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const MINUTES = [...Array(20).keys()].map((i) => i + 1).concat([25, 30, 35, 40, 45, 60]);
const INCREMENTS = [...Array(21).keys()].concat([25, 30, 35, 40, 45, 60]);
const DELAYS = [...Array(11).keys()].concat([15, 20, 30]);
const TL_DELAYS = [...Array(11).keys()];

/** A time control in ms, checked against the choices the site offers (base null: untimed). */
export function timeControl(b: Json) {
  if (b.base_ms == null) return { base_ms: null, inc_ms: 0, delay_ms: 0, tl_delay_ms: 0 };
  const sec = (v: unknown) => Number(v ?? 0) / 1000;
  const base = sec(b.base_ms) / 60, inc = sec(b.inc_ms), delay = sec(b.delay_ms), tl = sec(b.tl_delay_ms);
  if (!MINUTES.includes(base) || !INCREMENTS.includes(inc) || !DELAYS.includes(delay) || !TL_DELAYS.includes(tl)) {
    throw new UserError('That time control is not offered.');
  }
  return { base_ms: base * 60000, inc_ms: inc * 1000, delay_ms: delay * 1000, tl_delay_ms: tl * 1000 };
}

/**
 * The other side's own clock, when the two sides play different ones (a challenge to a friend or a game against
 * Kairos; the database refuses it elsewhere). Null: the same clock for both.
 */
export function opponentClock(b: Json) {
  const o = b.opp;
  if (o == null) return null;
  if (typeof o !== 'object' || b.base_ms == null) throw new UserError('Both sides need a clock.');
  const tc = timeControl(o as Json);
  if (tc.base_ms == null) throw new UserError('Both sides need a clock.');
  return { p_opp_base_ms: tc.base_ms, p_opp_inc_ms: tc.inc_ms, p_opp_delay_ms: tc.delay_ms, p_opp_tl_delay_ms: tc.tl_delay_ms };
}

/** The start position (a built-in variant's name or a 5DUCI position), checked, with its record headers. */
async function start(variant: unknown) {
  if (typeof variant !== 'string' || !variant.trim()) throw new UserError('Choose a start position.');
  // A custom start (5DUCI) grows with its boards: a long game's position is tens of KB.
  if (variant.length > 200_000) throw new UserError('That position is too large to play from.');
  const k = await rules();
  let s;
  try {
    s = startOf(k, variant.trim());
  } catch (e) {
    throw new UserError('That position cannot be played: ' + (e as Error).message);
  }
  const setup = String(call(k, { cmd: 'export', headers: [] }).pgn).trimEnd();
  return { ...s, setup };
}

function color(v: unknown) {
  if (v == null) return null;
  if (v !== 1 && v !== 2) throw new UserError('Choose a side.');
  return v;
}

/**
 * The page's interaction signals for an action (fair play): known keys only, each a bounded
 * number or a boolean; anything else is dropped (null when nothing is left).
 */
export function signals(v: unknown): Json | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Json = {};
  for (const [k, max] of [['turn_ms', 86400000], ['hidden_ms', 86400000], ['blurred_ms', 86400000], ['hides', 10000], ['blurs', 10000], ['first_input_ms', 86400000]] as const) {
    const n = (v as Json)[k];
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = Math.max(0, Math.min(max, Math.round(n)));
  }
  for (const k of ['away_ms', 'return_ms', 'match_ply']) {
    const n = (v as Json)[k];
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = Math.max(0, Math.min(86400000, Math.round(n)));
  }
  for (const k of ['engine_tab', 'engine_paused', 'partial', 'unmeasured']) if ((v as Json)[k] === true) out[k] = true;
  for (const k of ['hidden_ms', 'blurred_ms', 'away_ms', 'return_ms', 'first_input_ms']) {
    if (typeof out[k] === 'number' && typeof out.turn_ms === 'number' && Number(out[k]) > out.turn_ms) out.unmeasured = true;
  }
  if (typeof (v as Json).fp === 'string' && /^[0-9a-f]{32}$/.test((v as Json).fp)) out.fp = (v as Json).fp;
  return Object.keys(out).length ? out : null;
}

function str(v: unknown, what: string, max = 128) {
  if (typeof v !== 'string' || !v || v.length > max) throw new UserError(`Missing ${what}.`);
  return v;
}

/**
 * The live games this isolate last played an action in, as the database had them after it: the
 * next action of the game (usually the opponent's, through this same isolate) is checked against
 * this instead of reading the row first, which saves a round trip to the database on the way
 * (docs/live_latency_audit.md). Actions are only ever appended between two takebacks, so a held game
 * with the database's count of those and its ply is the database's game; game_apply_move checks the ply, the turn and the player
 * again under the row's lock and answers 'resync' when this copy is behind: then the row is read
 * and the action checked again.
 */
const held = new Map<string, Json>();
const HELD_MAX = 200;
export function forgetHeld() { held.clear(); }

function hold(id: string, g: Json) {
  held.delete(id);
  held.set(id, g);
  if (held.size > HELD_MAX) held.delete(held.keys().next().value!);
}

export async function handle(body: Json, db: Db): Promise<Json> {
  const token = str(body.token, 'player token');
  const tab = str(body.tab, 'tab', 16);
  if (typeof body.action === 'string' && body.action.startsWith('variant_')) {
    return handleVariant(body, db, token, tab, timeControl, (m) => { throw new UserError(m); });
  }
  switch (body.action) {
    case 'create_seek': {
      const s = await start(body.variant);
      const tc = timeControl(body);
      return db.rpc('seek_create', {
        p_token: token, p_tab: tab, p_private: !!body.private, p_variant: s.variant, p_position: s.position,
        p_setup: s.setup, p_start_to_move: s.toMove === 'w' ? 1 : 2, p_start_active: s.active,
        p_base_ms: tc.base_ms, p_inc_ms: tc.inc_ms, p_delay_ms: tc.delay_ms, p_tl_delay_ms: tc.tl_delay_ms,
        p_color: color(body.color), p_rated: body.rated === true, ...opponentClock(body),
        // A challenge to a player (sent only then, so that other seeks never depend on it).
        ...(typeof body.to_user === 'string' && /^[0-9a-f-]{36}$/i.test(body.to_user) ? { p_to_user: body.to_user } : {}),
      });
    }
    case 'create_engine_game': {
      const s = await start(body.variant);
      const tc = timeControl(body);
      const level = Number(body.level);
      if (!Number.isInteger(level) || level < 1 || level > 8) throw new UserError('Choose a strength from 1 to 8.');
      return db.rpc('engine_game_create', {
        p_token: token, p_tab: tab, p_variant: s.variant, p_position: s.position, p_setup: s.setup,
        p_start_to_move: s.toMove === 'w' ? 1 : 2, p_start_active: s.active,
        p_base_ms: tc.base_ms, p_inc_ms: tc.inc_ms, p_delay_ms: tc.delay_ms, p_tl_delay_ms: tc.tl_delay_ms,
        p_color: color(body.color), p_level: level, p_version: String(body.version ?? 'unknown').slice(0, 40),
        p_book: body.book !== false, ...opponentClock(body),
      });
    }
    case 'move': {
      // The action's time is when it reached the server: its replay below isn't the player's.
      const receivedAt = new Date().toISOString();
      const id = str(body.id, 'game id', 16);
      const lan = str(body.lan, 'action', 4000);
      const t0 = performance.now();
      const p = await playerId(token);
      const cached = held.get(id);
      let r = await move(db, cached && cached.ply === body.ply && cached.takebacks === (body.takebacks ?? 0) ? cached : null, id, p, token, tab, lan, body, receivedAt);
      // The held copy was behind the database: read the row and check the action again.
      if (r.stale) r = await move(db, null, id, p, token, tab, lan, body, receivedAt);
      // Where the time went in this worker (ms), for latency checks: reading the row, the rules
      // core, the database function's round trip.
      if (r.res && r.t) r.res.timing = { ...r.t, held: !!cached && !r.stale, total: Math.round(performance.now() - t0) };
      return r.res;
    }
  }
  throw new UserError('Unknown action.');
}

/**
 * One action `lan` by player `p` in game `id`, checked against `g` (the held copy) or the row read
 * now, then applied. {stale: true} when the held copy turned out to be behind the database.
 */
async function move(db: Db, g: Json | null, id: string, p: string, token: string, tab: string, lan: string, body: Json, receivedAt: string): Promise<{ res: Json; stale?: boolean; t?: Json }> {
  const fromHeld = !!g;
  const t: Json = {};
  let at = performance.now();
  const lap = (k: string) => { const now = performance.now(); t[k] = Math.round(now - at); at = now; };
  if (!g) {
    g = await db.game(id);
    lap('read');
    if (!g) return { res: { error: 'gone' } };
  }
  if (g.result) return fromHeld ? { res: null as unknown as Json, stale: true } : { res: { error: 'over' } };
  // Out of turn or out of date: the page resyncs from the game as it is. (Against Kairos the
  // player's page sends both sides' actions.)
  const side = g.white === p ? 1 : g.black === p ? 2 : 0;
  if (!side) return fromHeld ? { res: null as unknown as Json, stale: true } : { res: { error: 'not a player' } };
  if (body.ply !== g.ply || (g.engine_color == null && side !== g.to_move)) {
    return fromHeld ? { res: null as unknown as Json, stale: true } : { res: { error: 'resync' } };
  }
  // Made before a takeback, on a line that is gone.
  if (body.takebacks != null && body.takebacks !== g.takebacks) return fromHeld ? { res: null as unknown as Json, stale: true } : { res: { error: 'resync' } };
  const k = await rules();
  lap('core');
  let played;
  try {
    played = playAction(k, g.position, (g.moves as Json[]).map((m) => m.lan), lan);
  } catch (e) {
    return { res: { error: 'illegal', message: (e as Error).message } };
  }
  lap('replay');
  const args: Json = {
    p_token: token, p_tab: tab, p_id: id, p_ply: g.ply, p_lan: played.lan, p_san: played.san, p_full: played.sanFull,
    p_lone: played.lone, p_next_to_move: played.toMove === 'w' ? 1 : 2, p_active: played.active, p_status: played.status,
    p_signals: signals(body.signals), p_key: await positionKey(played.boards), p_takebacks: g.takebacks,
  };
  // Lag compensation: the player's think time as their page measured it (a whole number of ms
  // under a day; the database gives back at most the player's lag quota for it).
  const think = Number(body.think_ms);
  const timing = { p_received_at: receivedAt, ...(Number.isFinite(think) && think >= 0 && think < 86_400_000 ? { p_think_ms: Math.round(think) } : {}) };
  let res: Json;
  try {
    res = await db.rpc('game_apply_move', { ...args, ...timing });
    lap('apply');
  } catch (e) {
    held.delete(id);
    throw e;
  }
  if (res && res.ok) {
    const next = res.row as Json | undefined;
    if (next && !next.result) {
      hold(id, { id, position: next.position, moves: next.moves, ply: next.ply, result: next.result, white: next.white,
        black: next.black, engine_color: next.engine_color, to_move: next.to_move, takebacks: next.takebacks });
    } else held.delete(id);
  } else {
    held.delete(id);
    if (fromHeld && res && ['resync', 'over', 'not a player', 'gone'].includes(res.error)) return { res, stale: true };
  }
  return { res, t };
}

/** The production database: PostgREST with the service role key the platform provides. */
function postgrest(): Db {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  return {
    async game(id) {
      const r = await fetch(`${url}/rest/v1/live_games?id=eq.${encodeURIComponent(id)}&select=id,position,moves,ply,result,white,black,engine_color,to_move,takebacks`, { headers });
      if (!r.ok) throw new Error(`live_games: HTTP ${r.status}`);
      return (await r.json())[0] ?? null;
    },
    async rpc(fn, args) {
      const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
      const text = await r.text();
      const j = text ? JSON.parse(text) : null;
      if (!r.ok) {
        // A function's own refusal (raise ... errcode P0001) is the player's to read.
        if (j && j.code === 'P0001') throw new UserError(j.message);
        throw new Error(`${fn}: HTTP ${r.status} ${text.slice(0, 300)}`);
      }
      return j;
    },
  };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  // Browsers keep the preflight's answer this long (Chrome caps it at 2 h) instead of 5 s: without
  // it nearly every action paid one more round trip before it was sent.
  'Access-Control-Max-Age': '7200',
  // The site is cross-origin isolated (its engine threads share memory): its fetches need CORP.
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

if (import.meta.main) {
  const db = postgrest();
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: CORS });
    let body: Json;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'bad request' }, { status: 400, headers: CORS });
    }
    try {
      return Response.json(await handle(body, db), { headers: CORS });
    } catch (e) {
      if (e instanceof UserError) return Response.json({ error: 'refused', message: e.message }, { status: 400, headers: CORS });
      console.error(e);
      return Response.json({ error: 'server', message: 'A server error occurred. Please try again.', detail: String((e as Error).message ?? e).slice(0, 300) }, { status: 500, headers: CORS });
    }
  });
}
