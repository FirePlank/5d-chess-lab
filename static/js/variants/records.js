// The rule variants' games in the site's game lists: Your games (games.js) and a player's profile
// (player.js) show them with the standard games. Online ones are variant_games rows (the server's);
// the ones played or analysed in this browser are records of Your games (history.js), with
// `rules` the variant's id and `record` the variant record (table.js's).
import { loadAll } from './registry.js';
import { saveGame } from '../history.js';
import { sb } from '../net.js';
import { store } from '../util.js';

const COLUMNS = 'id, variant, mode, seats, names, players, users, engines, result, created_at, ended_at, ply, base_ms, inc_ms, delay_ms, tl_delay, start, boards';
const WHY = { hill: 'King of the hill', explosion: 'King blown up', last: 'Last player standing', claim: 'Claimed win', royal: 'King captured', checkmate: 'Checkmate', stalemate: 'Stalemate', exiled: 'Exiled kings', resign: 'Resignation', flag: 'Time', agreement: 'Agreement', abandoned: 'Abandonment', aborted: 'Aborted', partner: 'On the other board' };

/** {id: variant} of every rule variant (loaded once). */
let byIdP = null;
export function variantsById() {
  byIdP ||= loadAll().then((all) => Object.fromEntries(all.map((v) => [v.id, v])));
  return byIdP;
}

/** How a game ended, in words (the standard lists' Termination column). */
export function endingText(result) {
  return result ? WHY[result.reason] || result.reason || '' : '';
}

/** The side of room seat `seat` that the result's winners name (Hand and Brain: its side's seat). */
function sideOf(v, seat) {
  return v && v.meta.roles ? v.meta.roles[seat].side : seat;
}

/** Seat `seat`'s score in a finished game row: 1, 0.5, 0, or null (aborted). */
export function seatScore(v, row, seat) {
  const r = row.result;
  if (!r || r.reason === 'aborted') return null;
  if (r.draw || !(r.winners || []).length) return 0.5;
  return r.winners.includes(sideOf(v, seat)) ? 1 : 0;
}

/** The team of room seat `seat` (Hand and Brain: its side; Bughouse: its team; teams mode), or the seat. */
function teamOf(v, row, seat) {
  if (!v) return seat;
  if (v.meta.roles) return v.meta.roles[seat].side;
  if (v.meta.room) return v.meta.room[seat].team;
  return row.mode === 'teams' && v.ruleset.teams ? v.ruleset.teams[seat] : seat;
}

/** The players a seat played against (not its partners), as [{name, user, level}]. */
export function opponentsOf(v, row, seat) {
  return row.names.map((name, i) => ({ i, name, user: row.users[i], level: row.engines ? row.engines[i] : null }))
    .filter((o) => o.i !== seat && (seat < 0 || teamOf(v, row, o.i) !== teamOf(v, row, seat)))
    .map((o) => ({ name: o.level != null ? `Kairos · Level ${o.level}` : o.name || 'Anonymous', user: o.user, level: o.level }));
}

/**
 * Finished online variant games of a player (`player`: their player id) or an account (`user`),
 * newest first: the rows ended before `before` (ISO time), at most `limit`. `kairos`: only games
 * against Kairos (true), only against people (false), or both (null).
 */
export async function finishedRows({ player = null, user = null, before = null, after = null, limit = 50, kairos = null }) {
  const c = sb();
  if (!c || (!player && !user)) return [];
  let q = c.from('variant_games').select(COLUMNS).eq('status', 'over').is('match', null)
    .or([player ? `players.cs.{${player}}` : null, user ? `users.cs.{${user}}` : null].filter(Boolean).join(','))
    .order('ended_at', { ascending: false }).limit(limit);
  if (before) q = q.lt('ended_at', before);
  if (after) q = q.gte('ended_at', after);
  if (kairos === true) q = q.not('engines', 'is', null);
  if (kairos === false) q = q.is('engines', null);
  const { data, error } = await q;
  if (error || !data) return [];
  return data;
}

/** How many finished online variant games an account has played, against Kairos and against people. */
export async function countRows(user) {
  const c = sb();
  if (!c || !user) return { people: 0, kairos: 0 };
  const base = () => c.from('variant_games').select('id', { count: 'exact', head: true }).eq('status', 'over').is('match', null).contains('users', [user]);
  const [p, k] = await Promise.all([base().is('engines', null), base().not('engines', 'is', null)]);
  return { people: p.count || 0, kairos: k.count || 0 };
}

/** A row's time control, as the standard games' columns ({base_ms, inc_ms, delay_ms, tl_delay_ms}: tc.js). */
export function rowTc(row) {
  return { base_ms: row.base_ms, inc_ms: row.inc_ms, delay_ms: row.tl_delay ? 0 : row.delay_ms, tl_delay_ms: row.tl_delay ? row.delay_ms : 0 };
}

/** The seat of a row a player or account sat in (-1: none). */
export function seatOf(row, { player = null, user = null }) {
  const i = player ? row.players.indexOf(player) : -1;
  return i >= 0 ? i : user ? row.users.indexOf(user) : -1;
}

/** A local variant record as a record of Your games (`kind` 'played' or 'analysis'). */
export function gameRecord(v, rec, { kind = 'played', name = null, result = null, saved = null, human = null } = {}) {
  const n = v.ruleset.seats.length;
  const over = result && result.over;
  let score = null;
  if (over && n === 2) score = over.draw ? '1/2-1/2' : over.winners && over.winners.includes(0) ? '1-0' : '0-1';
  const actions = rec.turns.filter((t) => t.moves).length;
  return {
    kind, name: name || undefined, rules: v.id, variant: v.meta.name,
    white: rec.names[0], black: n === 2 ? rec.names[1] : rec.names.slice(1).join(', '),
    human: human != null ? (human === 0 ? 'white' : 'black') : undefined,
    result: score, reason: result ? result.text || null : null, actions,
    timeControl: rec.tc ? `${rec.tc.base / 60000}+${rec.tc.inc / 1000}` : undefined,
    engine: rec.engine ? { version: 'Kairos' } : undefined, skillLevel: rec.engine ? rec.engine.level : undefined,
    record: rec, started: rec.date || Date.now(), ended: Date.now(), saved: saved || undefined,
  };
}

/**
 * The variant games this browser kept before they joined Your games (localStorage
 * `variantGames`): the local ones move into Your games (the online ones are on the server), once.
 */
export async function migrateSaved() {
  const old = store('variantGames');
  if (!Array.isArray(old) || !old.length) return;
  store('variantGames', null);
  const byId = await variantsById();
  for (const g of old) {
    const v = byId[g.variant];
    if (!v || g.online) continue;
    const seat = g.engine ? 1 - g.engine.seat : null;
    const rec = gameRecord(v, g, { result: { text: g.result || null }, human: seat });
    await saveGame({ ...rec, started: g.date || Date.now(), ended: g.date || Date.now() }).catch(() => {});
  }
}
