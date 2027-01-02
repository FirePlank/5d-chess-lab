// Online rule variants in the `game` edge function: the plain-JS rules core of the Variants page
// (copied into _shared/variants by scripts/sync_variants_server.sh; tests/variants-online.mjs
// checks the copies match) replays a game's record and checks each new turn before the database
// takes it (public.variant_apply). See docs/design/rule_variants.md, section 4.
//
// POST {action: 'variant_create', token, tab, variant, mode, base_ms, inc_ms, delay_ms, private, seat, kairos?, turns?}
//   (turns: [{seat, moves}]: a game from a position, "Continue from here" on the analysis board:
//   the turns so far, replayed here, then the game goes on from them)
//   (kairos: {level}: a game against Kairos, playing at once, Kairos in the other seat; its
//   creator's page runs the engine and sends Kairos's turns as {seat: Kairos's seat, moves})
// POST {action: 'variant_turn', token, tab, id, ply, turn: {seat, moves} | {seat, event}, think_ms}
//   (event: 'resign', 'claim', or 'draw': accepting the other player's draw offer, which must stand)
// POST {action: 'variant_view', token, tab, id}   (hidden information: this player's view)
// POST {action: 'variant_drawbacks', token, tab, id}   (Drawback 5D: the drawbacks this page may
//   see: its player's, the revealed ones, all once the game is over; and each side's level)
// POST {action: 'variant_reveal', token, tab, id}   (Drawback 5D: show yours to the opponent)
// POST {action: 'variant_team', token, tab, id}   (teams: the team's private channel, for marks)
// POST {action: 'variant_hb_step', token, tab, id, ply, n, step}   (Hand and Brain: one step of a turn,
//   {kind: 'name', board, piece} | {kind: 'move', move} | {kind: 'end'} | {kind: 'resign'};
//   `n` the steps of the turn so far; a seat of Kairos is played by its teammate's page)
import * as R from '../_shared/variants/core/rules.js';
import { viewOf } from '../_shared/variants/core/view.js';
import { parsePosition, withPosition } from '../_shared/variants/core/positions.js';
import { four, meta as fourMeta } from '../_shared/variants/four/ruleset.js';
import { duck, meta as duckMeta } from '../_shared/variants/duck/ruleset.js';
import { fog, meta as fogMeta } from '../_shared/variants/fog/ruleset.js';
import { atomic, meta as atomicMeta } from '../_shared/variants/atomic/ruleset.js';
import { crazyhouse, meta as crazyhouseMeta } from '../_shared/variants/crazyhouse/ruleset.js';
import { handbrain, meta as handbrainMeta, step as hbStep } from '../_shared/variants/handbrain/ruleset.js';
import { bughouse, meta as bughouseMeta, replayBoard, giveOf } from '../_shared/variants/bughouse/ruleset.js';
import { spell, meta as spellMeta } from '../_shared/variants/spell/ruleset.js';
import { hex, meta as hexMeta } from '../_shared/variants/hex/ruleset.js';
import { cube, meta as cubeMeta } from '../_shared/variants/cube/ruleset.js';
import { drawback, meta as drawbackMeta, deal, seeded } from '../_shared/variants/drawback/ruleset.js';

type Json = Record<string, any>;

/** After this long on Kairos's turn any player of the game may send it (its runner is away). */
const KAIROS_TAKEOVER_MS = 15_000;

/**
 * Who may send the turn of Kairos's seat `ts`: in a game against Kairos its creator; with four
 * players its runner at once (its teammate in Teams when a person, else the room's creator, out of
 * the game or not), and any other player of the game once the turn has waited KAIROS_TAKEOVER_MS.
 */
function kairosRunner(g: Json, me: string, ts: number): boolean {
  const players = g.players as (string | null)[];
  if (g.variant !== 'four') return g.owner === me;
  if (!players.includes(me)) return false;
  const mate = players[(ts + 2) % 4];
  const runner = g.mode === 'teams' && mate != null ? mate : g.owner;
  if (me === runner) return true;
  return Date.now() - Date.parse(g.turn_started_at) >= KAIROS_TAKEOVER_MS;
}

/** The variants that can be played online: id -> {ruleset, meta}. */
export const VARIANTS: Record<string, { rs: any; meta: any }> = {
  four: { rs: four, meta: fourMeta },
  duck: { rs: duck, meta: duckMeta },
  fog: { rs: fog, meta: fogMeta },
  atomic: { rs: atomic, meta: atomicMeta },
  crazyhouse: { rs: crazyhouse, meta: crazyhouseMeta },
  handbrain: { rs: handbrain, meta: handbrainMeta },
  bughouse: { rs: bughouse, meta: bughouseMeta },
  spell: { rs: spell, meta: spellMeta },
  hex: { rs: hex, meta: hexMeta },
  cube: { rs: cube, meta: cubeMeta },
  drawback: { rs: drawback, meta: drawbackMeta },
};

/** A variant's room seats: its players' (Hand and Brain: two per side, a brain and a hand; Bughouse: two per board). */
const roomSeats = (v: { rs: any; meta: any }) => (v.meta.roles || v.meta.room || v.rs.seats).length;

export interface VariantDb {
  rpc(fn: string, args: Json): Promise<Json>;
}

/** The last position of a few games, by id (a worker often takes a game's next turn too). */
const CACHE = new Map<string, { ply: number; back: number; st: any }>();
const CACHE_MAX = 64;
/** The timelines active in a position: the next turn's delay is the room's delay for each (5D's). */
function activeCount(st: any): number {
  return [...st.lines.keys()].filter((l: number) => R.isActive(st, l)).length;
}

/** `back`: the game's takebacks by then (a ply alone may be another line's). */
function remember(id: string, ply: number, back: number, st: any) {
  CACHE.delete(id);
  CACHE.set(id, { ply, back, st });
  if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value!);
}

/**
 * Game g's ruleset: its variant's, from the game's start position if it has one (Drawback 5D:
 * with g.drawbacks, the drawbacks dealt to it, from drawbacksOf).
 */
export function rulesetOf(g: Json) {
  const v = VARIANTS[g.variant];
  let rs = g.start ? withPosition(v.rs, g.start.name, g.start.text) : v.rs;
  if (v.rs.forRecord && g.drawbacks) rs = v.rs.forRecord(rs, { drawbacks: g.drawbacks });
  return R.rulesAt(rs, g.created_at ? Date.parse(g.created_at) : null);
}

/** Drawback 5D: each side's level (0: none) from the game's settings; the default is Medium. */
export function drawbackLevels(g: Json): number[] {
  const l = g.settings && Array.isArray(g.settings.levels) ? g.settings.levels : null;
  return [0, 1].map((i) => (l && Number.isInteger(l[i]) && l[i] >= 0 && l[i] <= 5 ? l[i] : 3));
}

/**
 * Drawback 5D: catalog changes since games were dealt, so a game dealt before deals again as it
 * was (its first deal is kept from 2026-12-16 20:00 UTC on: variant_dealt). Each: games created
 * before `before` saw these drawbacks at these levels.
 */
const DEALT_BEFORE: { before: string; moved: Record<string, number> }[] = [
  { before: '2026-12-16T19:17:00Z', moved: { truant: 1 } },
];

/**
 * Drawback 5D: the drawbacks of game g, [{id, p} | null] per seat. Dealt once, when first asked
 * for after the game starts, from its id, each side's level and a key only this function knows,
 * and kept (variant_dealt, private: a secret until the end) so catalog changes never change them.
 * `db`: where they are kept (none: dealt but not kept, as in tests).
 */
export async function drawbacksOf(g: Json, db: VariantDb | null = null, secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''): Promise<(Json | null)[]> {
  if (db) {
    const kept = await db.rpc('variant_dealt_get', { p_id: g.id });
    if (Array.isArray(kept)) return kept;
  }
  const dealt = await dealDrawbacks(g, secret);
  if (db && g.status !== 'open') {
    const kept = await db.rpc('variant_dealt_put', { p_id: g.id, p_dealt: dealt });
    if (Array.isArray(kept)) return kept;
  }
  return dealt;
}

async function dealDrawbacks(g: Json, secret: string): Promise<(Json | null)[]> {
  const created = g.created_at ? Date.parse(g.created_at) : Infinity;
  const moved = Object.assign({}, ...DEALT_BEFORE.filter((d) => created < Date.parse(d.before)).map((d) => d.moved));
  const levels = drawbackLevels(g);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret || 'drawback'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const out: (Json | null)[] = [];
  for (let i = 0; i < 2; i++) {
    if (!levels[i]) { out.push(null); continue; }
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`drawback|${g.id}|${i}`)));
    const seed = ((mac[0] << 24) | (mac[1] << 16) | (mac[2] << 8) | mac[3]) >>> 0;
    out.push(deal(levels[i], seeded(seed), moved));
  }
  return out;
}

/** Drawback 5D's levels a page asks for: [0-5 | 'r' (random)] per seat, randoms drawn here. */
export function levelsOf(x: unknown, refuse: (m: string) => never): number[] {
  const l = x && typeof x === 'object' ? (x as Json).levels : null;
  if (!Array.isArray(l) || l.length !== 2) refuse('Choose each side\'s drawback.');
  return l.map((v: unknown) => {
    if (v === 'r') return 1 + Math.floor(Math.random() * 5);
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 5) refuse('Choose each side\'s drawback.');
    return v as number;
  });
}

/** A start position a player asks for: {name, text} if the variant can be played from it, else null. */
export function startOf(rs: any, s: unknown): Json | null {
  if (!s || typeof s !== 'object') return null;
  const { name, text } = s as Json;
  if (typeof name !== 'string' || typeof text !== 'string' || name.length > 80 || text.length > 4000) return null;
  const p = parsePosition(text);
  if (!p || p.width > 16 || p.height > 16 || p.boards.length > 24) return null;
  return withPosition(rs, name, text) ? { name, text } : null;
}

/**
 * The turns a game from a position starts with ("Continue from here"): played by today's rules
 * from `start`, none of them an event, the game not over after them. {turns, toMove}, or a refusal.
 */
export function openingOf(id: string, seats: number, mode: string, start: Json | null, turns: unknown, refuse: (m: string) => never) {
  const v = VARIANTS[id];
  if (v.meta.roles || v.meta.room || seats !== v.rs.seats.length) refuse('This variant starts at its start position.');
  if (!Array.isArray(turns) || turns.length === 0 || turns.length > 600) refuse('That position cannot be played.');
  const clean = (turns as Json[]).map((t) => ({ seat: t && t.seat, moves: t && t.moves }));
  if (clean.some((t) => !Number.isInteger(t.seat) || !Array.isArray(t.moves))) refuse('That position cannot be played.');
  let st: any;
  try {
    st = R.replay(rulesetOf({ variant: id, start }), { mode, turns: clean }).at(-1);
  } catch {
    refuse('Those turns cannot be played in this variant.');
  }
  if (st.over) refuse('The game is already over there.');
  return { turns: clean, toMove: R.toMove(st) };
}

/** The position of game g (its whole record), from the cache or by replaying the record. */
export function positionOf(g: Json, next?: number) {
  const c = CACHE.get(g.id);
  if (c && c.ply === g.ply && c.back === (g.takebacks ?? 0)) return c.st;
  // `next`: the seat of the turn being checked (it had a legal turn if that one is legal), so the
  // last position is not searched; such a position is not cached (its own search was skipped).
  const st = R.replay(rulesetOf(g), { mode: g.mode, turns: g.turns }, next == null ? {} : { next }).at(-1);
  if (next == null) remember(g.id, g.ply, g.takebacks ?? 0, st);
  return st;
}

/** The end of a position for the database: winners, a draw, why, and the points or ranking. */
function resultOf(st: any): Json | null {
  const o = st.over;
  if (!o) return null;
  return {
    winners: o.winners, draw: !!o.draw, reason: o.reason,
    ...(o.ranking ? { ranking: o.ranking } : {}), ...(st.scoring ? { points: st.points } : {}),
  };
}

/**
 * What flags of the seats to move would do, in turn from position st: [{seat, next, result}],
 * until one ends the game (the database lets a flag fall with it, without the rules).
 */
export function flagsFrom(st: any) {
  const out: Json[] = [];
  let s = st;
  for (let i = 0; i < R.seatCount(st) && !s.over; i++) {
    const seat = R.toMove(s);
    s = R.playTurn(s, { seat, event: 'flag' });
    out.push({ seat, next: s.over ? null : R.toMove(s), result: resultOf(s) });
  }
  return out;
}

/** A turn from a page, checked for shape: {seat, moves: [[8 ints] | [4 ints]]} or {seat, event}. */
export function turnShape(t: unknown, seat: number): Json | null {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const x = t as Json;
  if (x.seat !== seat) return null;
  if (x.event != null) return x.event === 'resign' || x.event === 'claim' || x.event === 'draw' ? { seat, event: x.event } : null;
  if (!Array.isArray(x.moves) || x.moves.length < 1 || x.moves.length > 64) return null;
  for (const m of x.moves) {
    // A move (8 numbers), a placement (4), a drop (4 numbers and the piece: 'p', 'n'...), or a
    // spell (Spell 5D: 4 or 8 numbers and '@name').
    if (!Array.isArray(m) || (m.length !== 8 && m.length !== 4 && m.length !== 5 && m.length !== 9)) return null;
    const tag = m.length === 5 || m.length === 9 ? m[m.length - 1] : null;
    const nums = tag != null ? m.slice(0, -1) : m;
    if (!nums.every((c) => Number.isInteger(c) && Math.abs(c) < 10000)) return null;
    if (tag != null && !(typeof tag === 'string' && (/^[pnbrq]$/.test(tag) || /^@[a-z]{1,16}$/.test(tag)))) return null;
    if (m.length === 9 && tag[0] !== '@') return null;
  }
  return { seat, moves: x.moves.map((m: number[]) => m.slice()) };
}

/** A player's id: the SHA-256 of their token, in hex. */
async function playerId(token: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function handleVariant(body: Json, db: VariantDb, token: string, tab: string, timeControl: (b: Json) => Json, refuse: (m: string) => never): Promise<Json> {
  switch (body.action) {
    case 'variant_create': {
      const v = VARIANTS[body.variant];
      if (!v) refuse('Choose a variant.');
      const modes = (v.meta.modes || [{ id: 'ffa' }]).map((m: Json) => m.id);
      const mode = body.mode ?? modes[0];
      if (!modes.includes(mode)) refuse('Choose a mode.');
      const seats = roomSeats(v);
      const seat = body.seat ?? 0;
      if (!Number.isInteger(seat) || seat < 0 || seat >= seats) refuse('Choose a seat.');
      const tc = timeControl({ base_ms: body.base_ms, inc_ms: body.inc_ms, delay_ms: body.delay_ms });
      const start = body.start == null ? null : startOf(v.rs, body.start);
      if (body.start != null && !start) refuse('That start position cannot be played in this variant.');
      const opening = body.turns == null ? null : openingOf(body.variant, seats, mode, start, body.turns, refuse);
      const settings = v.meta.drawbacks ? { levels: levelsOf(body.drawbacks ?? { levels: [3, 3] }, refuse), revealed: [false, false] } : null;
      // Drawbacks are dealt at the start: turns played before them could break one.
      if (settings && opening) refuse('A Drawback game starts at the start position.');
      if (body.kairos != null) {
        if (opening) refuse('A game against Kairos from a position is played on your page.');
        const level = body.kairos && body.kairos.level;
        if (seats !== 2 || v.rs.seats.length !== 2 || v.meta.roles || v.meta.room) refuse('Kairos plays two-player variants only.');
        if (!Number.isInteger(level) || level < 1 || level > 8) refuse('Kairos plays at levels 1 to 8.');
        return db.rpc('variant_create_kairos', {
          p_token: token, p_tab: tab, p_variant: body.variant, p_mode: mode,
          p_hidden: !!(v.rs.hooks && v.rs.hooks.visibility), p_private: body.private === true,
          p_base_ms: tc.base_ms, p_inc_ms: tc.inc_ms, p_seat: seat, p_level: level,
          ...(tc.delay_ms ? { p_delay_ms: tc.delay_ms } : {}),
          ...(start ? { p_start: start } : {}),
        });
      }
      const created = await db.rpc('variant_create', {
        p_token: token, p_tab: tab, p_variant: body.variant, p_mode: mode, p_seats: seats,
        p_hidden: !!(v.rs.hooks && v.rs.hooks.visibility), p_private: body.private === true,
        p_base_ms: tc.base_ms, p_inc_ms: tc.inc_ms, p_seat: seat,
        ...(tc.delay_ms ? { p_delay_ms: tc.delay_ms } : {}),
        ...(start ? { p_start: start } : {}),
        ...(opening ? { p_turns: opening.turns, p_to_move: opening.toMove } : {}),
      });
      if (settings && created && created.id) await db.rpc('variant_drawback_set', { p_id: created.id, p_settings: settings });
      return created;
    }
    case 'variant_turn': {
      // The turn's time is when it reached the server: its replay below isn't the player's.
      const receivedAt = new Date().toISOString();
      if (typeof body.id !== 'string' || body.id.length > 16) refuse('Missing game id.');
      const g = await db.rpc('variant_get', { p_id: body.id });
      if (!g) return { error: 'gone' };
      if (g.status === 'over') return { error: 'over' };
      if (g.status !== 'playing') return { error: 'not started' };
      if (VARIANTS[g.variant].meta.roles) return { error: 'illegal', message: 'This game is played one step at a time.' };
      if (g.boards) return { error: 'illegal', message: 'Play on your board.' };
      const players = g.players as (string | null)[];
      const me = await playerId(token);
      let seat = players.indexOf(me);
      if (seat < 0) return { error: 'not a player' };
      // Kairos's seat: its turns come from the page that runs it (kairosRunner).
      const ts = body.turn && typeof body.turn === 'object' ? body.turn.seat : null;
      if (Number.isInteger(ts) && ts !== seat && players[ts] == null && g.engines && g.engines[ts] != null && kairosRunner(g, me, ts)) seat = ts;
      if (body.ply !== g.ply) return { error: 'resync' };
      if (body.takebacks != null && body.takebacks !== (g.takebacks ?? 0)) return { error: 'resync' };
      const t = turnShape(body.turn, seat);
      if (!t) return { error: 'illegal', message: 'That turn cannot be read.' };
      if (!t.event && seat !== g.to_move) return { error: 'resync' };
      // A draw is agreed only in a game of two people, the other player's offer standing.
      if (t.event === 'draw' && !(g.seats === 2 && !g.match && !g.boards && !g.engines && g.draw_offer === 1 - seat)) {
        return { error: 'illegal', message: 'There is no draw offer to accept.' };
      }
      if (VARIANTS[g.variant].rs.forRecord) g.drawbacks = await drawbacksOf(g, db);
      // Bughouse: this board's record with the other board's (what it sent), no cache.
      const other = g.match ? await db.rpc('variant_get', { p_id: g.partner }) : null;
      const st = other ? replayBoard(rulesetOf(g), g.turns, other.turns).at(-1) : positionOf(g, t.moves ? t.seat : undefined);
      let next;
      try {
        if (t.event && !st.alive[seat]) throw new Error('You are out of the game');
        next = R.playTurn(st, t);
      } catch (e) {
        return { error: 'illegal', message: (e as Error).message };
      }
      if (other && !t.event) {
        t.sync = other.turns.length;
        const give = giveOf(st, next, seat);
        if (give) t.give = give;
      }
      const think = Number(body.think_ms);
      const r = await db.rpc('variant_apply', {
        p_token: token, p_id: g.id, p_ply: g.ply, p_turn: t, p_next: next.over ? null : R.toMove(next),
        p_result: resultOf(next), p_flags: next.over ? [] : flagsFrom(next),
        ...(Number.isFinite(think) && think >= 0 && think < 86_400_000 ? { p_think_ms: Math.round(think) } : {}),
        p_received_at: receivedAt, p_active: activeCount(next),
      });
      if (r && r.ok && !other) remember(g.id, r.ply, g.takebacks ?? 0, next);
      return r;
    }
    case 'variant_takeback': {
      // Accepting the opponent's request: the position it goes back to is replayed here.
      if (typeof body.id !== 'string' || body.id.length > 16) refuse('Missing game id.');
      const g = await db.rpc('variant_get', { p_id: body.id });
      if (!g) return { error: 'gone' };
      if (g.status !== 'playing') return { error: 'over' };
      const seat = (g.players as (string | null)[]).indexOf(await playerId(token));
      if (seat < 0) return { error: 'not a player' };
      if (g.seats !== 2 || g.takeback_by !== 1 - seat || !Number.isInteger(g.takeback_ply)) return { error: 'resync' };
      if (VARIANTS[g.variant].rs.forRecord) g.drawbacks = await drawbacksOf(g, db);
      const st = R.replay(rulesetOf(g), { mode: g.mode, turns: g.turns.slice(0, g.takeback_ply) }, {}).at(-1);
      return db.rpc('variant_takeback_apply', {
        p_token: token, p_id: g.id, p_ply: g.ply, p_target: g.takeback_ply, p_takebacks: g.takebacks,
        p_next: R.toMove(st), p_flags: flagsFrom(st), p_active: activeCount(st),
      });
    }
    case 'variant_hb_step': {
      const receivedAt = new Date().toISOString();
      if (typeof body.id !== 'string' || body.id.length > 16) refuse('Missing game id.');
      const g = await db.rpc('variant_get', { p_id: body.id });
      if (!g) return { error: 'gone' };
      if (g.variant !== 'handbrain') return { error: 'illegal', message: 'Not a Hand and Brain game.' };
      if (g.status === 'over') return { error: 'over' };
      if (g.status !== 'playing') return { error: 'not started' };
      const players = g.players as (string | null)[];
      const me = players.indexOf(await playerId(token));
      if (me < 0) return { error: 'not a player' };
      if (body.ply !== g.ply) return { error: 'resync' };
      const st = positionOf(g);
      const s = body.step;
      if (!s || typeof s !== 'object') return { error: 'illegal', message: 'That step cannot be read.' };
      if (s.kind === 'resign') {
        const turn = { seat: me >> 1, event: 'resign' };
        const next = R.playTurn(st, turn);
        return db.rpc('variant_hb_step', {
          p_token: token, p_id: g.id, p_ply: g.ply, p_n: 0, p_draft: null, p_turn: turn,
          p_next: next.over ? null : R.toMove(next), p_result: resultOf(next), p_flags: next.over ? [] : flagsFrom(next),
        });
      }
      const side = g.to_move;
      if (me >> 1 !== side) return { error: 'resync' };
      // The step's role: the brain names and ends, the hand moves. A seat of Kairos is played by
      // its teammate's page (the engine runs there).
      const role = side * 2 + (s.kind === 'move' ? 1 : 0);
      const engines = (g.engines || []) as (number | null)[];
      if (players[role] !== players[me] && !(players[role] == null && engines[role] != null)) {
        return { error: 'illegal', message: s.kind === 'move' ? 'The hand moves the pieces.' : 'The brain names the pieces.' };
      }
      const draft = g.draft && g.draft.ply === g.ply ? g.draft : null;
      const n = draft ? draft.n || 0 : 0;
      if (body.n !== n) return { error: 'resync' };
      let r;
      try {
        r = hbStep(st, draft, s);
      } catch (e) {
        return { error: 'illegal', message: (e as Error).message };
      }
      const last = s.kind === 'name' ? { kind: 'name', board: s.board, piece: s.piece, by: role } : { kind: s.kind, by: role };
      if (!r.turn) {
        return db.rpc('variant_hb_step', { p_token: token, p_id: g.id, p_ply: g.ply, p_n: n, p_draft: { moves: r.draft.moves, name: r.draft.name, last } });
      }
      const next = R.playTurn(st, r.turn);
      const out = await db.rpc('variant_hb_step', {
        p_token: token, p_id: g.id, p_ply: g.ply, p_n: n, p_draft: null, p_turn: r.turn,
        p_next: next.over ? null : R.toMove(next), p_result: resultOf(next), p_flags: next.over ? [] : flagsFrom(next),
        p_received_at: receivedAt, p_active: activeCount(next),
      });
      if (out && out.ok) remember(g.id, out.ply, g.takebacks ?? 0, next);
      return out;
    }
    case 'variant_team': {
      // A teams game's player gets their team's channel name: a hash of the game, the team and a
      // key only the server knows, so the other team can't listen to the arrows (as chess.com's).
      if (typeof body.id !== 'string' || body.id.length > 16) refuse('Missing game id.');
      const g = await db.rpc('variant_get', { p_id: body.id });
      if (!g || g.mode !== 'teams') return { error: 'not teams' };
      const v = VARIANTS[g.variant];
      const seat = (g.players as (string | null)[]).indexOf(await playerId(token));
      if (seat < 0 || !v || !v.rs.teams) return { error: 'not a player' };
      const team = v.rs.teams[seat];
      const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${secret}|vteam|${g.id}|${team}`));
      const hex = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
      return { channel: `vteam-${hex.slice(0, 40)}`, team, seat };
    }
    case 'variant_drawbacks':
    case 'variant_reveal': {
      if (typeof body.id !== 'string' || body.id.length > 16) refuse('Missing game id.');
      let g = await db.rpc('variant_get', { p_id: body.id });
      if (!g) return { error: 'gone' };
      if (!VARIANTS[g.variant] || !VARIANTS[g.variant].meta.drawbacks) return { error: 'not drawback' };
      const seat = (g.players as (string | null)[]).indexOf(await playerId(token));
      if (body.action === 'variant_reveal') {
        if (seat < 0 || g.status !== 'playing') return { error: 'illegal', message: 'Only a player can reveal their drawback, during the game.' };
        const settings = await db.rpc('variant_drawback_reveal', { p_id: g.id, p_seat: seat });
        g = { ...g, settings: settings || g.settings };
      }
      const levels = drawbackLevels(g);
      const revealed = [0, 1].map((i) => !!(g.settings && Array.isArray(g.settings.revealed) && g.settings.revealed[i]));
      // Dealt when the game starts: an open room shows the levels only.
      if (g.status === 'open') return { levels, revealed, seat, drawbacks: [null, null] };
      const all = await drawbacksOf(g, db);
      const drawbacks = all.map((d, i) => (g.status === 'over' || i === seat || revealed[i] ? d : null));
      return { levels, revealed, seat, drawbacks, over: g.status === 'over' };
    }
    case 'variant_view': {
      if (typeof body.id !== 'string' || body.id.length > 16) refuse('Missing game id.');
      const g = await db.rpc('variant_get', { p_id: body.id });
      if (!g) return { error: 'gone' };
      // Nothing hidden (any more): the whole record.
      if (!g.hidden || g.status === 'over') return { ply: g.ply, turns: g.turns };
      const seat = (g.players as (string | null)[]).indexOf(await playerId(token));
      const st = positionOf(g);
      const vis = VARIANTS[g.variant].rs.hooks.visibility;
      // A spectator of a hidden game sees the boards but nothing on them until the end.
      const view = viewOf(st, seat, seat >= 0 ? vis : () => () => false);
      const turns = (g.turns as Json[]).map((t) => (t.seat === seat || t.event ? t
        : { seat: t.seat, n: (t.moves || []).filter((m: number[]) => m.length === 8).length, ...(t.clk != null ? { clk: t.clk } : {}) }));
      return { ply: g.ply, seat, view, turns };
    }
  }
  return refuse('Unknown action.');
}
