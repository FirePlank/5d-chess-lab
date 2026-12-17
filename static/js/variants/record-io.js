// Rule variant records: the start positions a variant is played from, the ruleset of a record,
// and the analysis board's records (fresh, from a game played or saved, or read from a pasted
// 5dpgn, 5DUCI or JSON). No board code: the home page reads a game's ruleset from here.
import * as R from './core/rules.js';
import { loadVariant } from './registry.js';
import { pgnParts, readPgnMoves, uciParts, readUciMoves, textVariant, readDrawbacks } from './notation.js';
import { withPosition } from './core/positions.js';

/** The site's start positions (from the Kairos rules), loaded once: [{name, position}]. */
let positionsP = null;
function startPositions() {
  // The Kairos rules load here, on first use: this module also runs where they can't (node tests).
  positionsP ||= import('../kairos.js').then(({ Rules }) => Rules.create()).then((r) => r.call({ cmd: 'variants' }).variants).catch((e) => { console.warn('start positions:', e); return []; });
  return positionsP;
}

/** The start positions variant `v` can be played from (Standard first). */
export async function startsFor(v) {
  return (await startPositions()).filter((p) => p.name === 'Standard' || withPosition(v.ruleset, p.name, p.position));
}

/** A new board's start position: Turn Zero, as standard 5D's, for 2-player variants on the standard board (else the variant's own). */
export async function defaultStart(v) {
  if (v.ruleset.seats.length !== 2) return null;
  const p = (await startsFor(v)).find((x) => x.name === 'Standard - Turn Zero');
  return p ? { name: p.name, text: p.position } : null;
}

/** The ruleset a record is played with: the variant's, from the record's start position if any. */
export function rulesetOf(v, rec) {
  const rs = rec && rec.start && rec.start.name !== 'Standard' ? withPosition(v.ruleset, rec.start.name, rec.start.text) || v.ruleset : v.ruleset;
  return R.rulesAt(v.ruleset.forRecord ? v.ruleset.forRecord(rs, rec) : rs, rec ? rec.date : null);
}

/** A fresh analysis record of variant v (from start position `start`, in `mode`). */
export function analysisRecord(v, { start = null, mode = null } = {}) {
  return { variant: v.id, analysis: true, mode: mode || (v.meta.modes ? v.meta.modes[0].id : 'ffa'), start,
    names: v.ruleset.seats.map((s) => s.name), tc: null, turns: [], clocks: null, date: Date.now() };
}

/** A start position by its name (one of the variant's), or a position's text ('Custom'). */
async function startNamed(v, name) {
  if (!name || name === 'Standard') return null;
  if (/^size\s/.test(name)) return { name: 'Custom', text: name };
  const p = (await startsFor(v)).find((x) => x.name === name);
  if (!p) throw new Error(`${v.meta.name} has no start position "${name}"`);
  return { name: p.name, text: p.position };
}

/**
 * A record pasted, loaded or linked, as the analysis record of its variant's board: 5dpgn (every
 * line), 5DUCI (the line), or a JSON record (Your games' export). Its variant is the text's, else
 * `fallback` (a standard 5D game read on a variant's board). Resolves to {v, rec}.
 */
export async function readRecord(text, fallback = null) {
  const t = String(text).trim();
  const id = textVariant(t) || fallback;
  const v = id && await loadVariant(id);
  if (!v) throw new Error(id ? `Unknown variant "${id}"` : 'Paste a 5dpgn or 5DUCI of a rule variant game, as Export gives it');
  if (v.meta.format) throw new Error(`${v.meta.name} has no analysis board`);
  // A text without a date plays by today's rules; if its moves break them (a game from before a
  // rule changed: a checkmate under the check rule is no end under king capture), by the rules
  // of each earlier date the variant's rules changed on, latest first. Sets rec.date to the one.
  const undated = (rec, noDate, read) => {
    try { return read(); } catch (e) {
      if (!noDate) throw e;
      const dates = Object.entries(v.ruleset).filter(([k, x]) => /From$/.test(k) && typeof x === 'string' && Number.isFinite(Date.parse(x)))
        .map(([, x]) => Date.parse(x) - 1).sort((a, b) => b - a);
      for (const d of dates) {
        rec.date = d;
        try { return read(); } catch { /* earlier still */ }
      }
      rec.date = Date.now();
      throw e;
    }
  };
  const fresh = (start, mode, date) => ({ ...analysisRecord(v, { start, mode }), date: date || Date.now(), fromGame: true });
  const startOf = (rec) => R.replay(rulesetOf(v, rec), { ...rec, turns: [] })[0];
  if (t.startsWith('{')) {
    const o = JSON.parse(t.split('\n')[0]);
    const r = o.record || o;
    if (!Array.isArray(r.turns)) throw new Error('That is not a rule variant record');
    const base = analysisRecord(v, { start: null, mode: r.mode || null });
    const start = typeof r.start === 'string' ? await startNamed(v, r.start) : r.start || null;
    return { v, rec: analysisFrom(v, { ...base, ...r, start, variant: v.id, names: Array.isArray(r.names) && r.names.length === base.names.length ? r.names : base.names, analysis: Array.isArray(r.tree) }) };
  }
  const { head, body } = pgnParts(t);
  const u = !Object.keys(head).length ? uciParts(t) : null;
  if (u) {
    const rec = fresh(await startNamed(v, u.position), u.mode, u.date);
    if (u.drawbacks) rec.drawbacks = u.drawbacks;
    rec.turns = undated(rec, !u.date, () => readUciMoves(startOf(rec), u.moves));
    return { v, rec };
  }
  const when = head.UTCDate ? Date.parse(`${head.UTCDate.replace(/\./g, '-')}T${head.UTCTime || '00:00:00'}Z`) : null;
  const rec = fresh(await startNamed(v, head.Position || head.Board), head.VariantMode, Number.isFinite(when) ? when : null);
  const seats = v.ruleset.seats;
  rec.names = seats.map((s, i) => head[seats.length === 2 ? (i ? 'Black' : 'White') : s.name.replace(/\s+/g, '')] || s.name);
  if (head.Drawbacks) rec.drawbacks = readDrawbacks(head.Drawbacks);
  const { tree, at } = undated(rec, !Number.isFinite(when), () => readPgnMoves(startOf(rec), body));
  if (tree.length < 2 && /\S/.test(body.replace(/(1-0|0-1|1\/2-1\/2|\*)/g, ''))) throw new Error('No turns could be read');
  const path = [];
  for (let c = at; c; c = tree[c][0]) path.unshift(tree[c][1]);
  return { v, rec: { ...rec, turns: path, tree, at } };
}

/**
 * The analysis record of game record `rec` (a game played, or an analysis saved: its tree too),
 * by its own rules; `saved`: its id in Your games, to save it there again.
 */
export function analysisFrom(v, rec, saved = null) {
  if (rec.analysis) return { ...rec, fromGame: true, saved };
  const turns = rec.turns.map((t) => (t.event ? { seat: t.seat, event: t.event } : { seat: t.seat, moves: t.moves }));
  // A resignation or a flag at the end is not a position: play on from the last move.
  while (turns.length && turns[turns.length - 1].event) turns.pop();
  // The game's result and why, kept for the game card (as the standard board keeps a game's
  // result): a resignation or a flag is not on the board.
  let gameOver = null;
  try { gameOver = R.replay(rulesetOf(v, rec), rec).at(-1).over || null; } catch { /* a record the rules refuse */ }
  return { ...analysisRecord(v, { start: rec.start, mode: rec.mode }), names: rec.names.slice(), turns,
    date: rec.date || Date.now(), fromGame: true, saved, result: rec.result || null, gameOver,
    ...(rec.drawbacks ? { drawbacks: rec.drawbacks.slice() } : {}) };
}
