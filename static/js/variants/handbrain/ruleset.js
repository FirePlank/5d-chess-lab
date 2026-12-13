// Hand and Brain 5D: standard 5D chess for two teams of two, each a brain and a hand. A turn is
// built one step at a time, and every step is final once made (as over the board):
//   1. The brain names a board it may play (any of its side's: one that must move, or an optional
//      one ahead of the present) and a kind of piece that can move there.
//   2. The hand plays one move with a piece of that kind from that board. Where it goes is the
//      hand's choice: on the board, to another timeline, back in time. A move that reaches another
//      timeline's latest board moves that timeline too, so the brain has one board fewer to name.
//   3. While boards must still move, back to 1. Once none must, the brain may name an optional
//      board or end the turn. With no board left to play, the turn ends by itself.
// A name or a move is only allowed if a legal turn can still be finished from it (the rules
// below check it with the core's legal-turn search), so a team never paints itself into a corner.
// The rules otherwise are standard 5D chess, with the standard game's exiled-kings stalemate.
// The page (variants/handbrain.js) and the `game` edge function share this file.

import { classic } from '../classic/ruleset.js';
import * as R from '../core/rules.js';

export const handbrain = { ...classic, id: 'handbrain', stalemate: 'exiled' };

/** The room's four seats, in order: side * 2 + (0 brain, 1 hand). */
export const ROLES = [
  { side: 0, role: 'brain', name: 'White brain', color: '#f0f0f0' },
  { side: 0, role: 'hand', name: 'White hand', color: '#f0f0f0' },
  { side: 1, role: 'brain', name: 'Black brain', color: '#202020' },
  { side: 1, role: 'hand', name: 'Black hand', color: '#202020' },
];
export const roleSeat = (side, role) => side * 2 + (role === 'hand' ? 1 : 0);

export const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king', u: 'unicorn', d: 'dragon', s: 'princess', c: 'common king' };

/** The legal-turn search's budget for one check (past it, a legal turn is assumed). */
const BUDGET = 20000;

/** The position after the moves of a turn so far (`moves`: move records from st). Throws if one can't be played. */
export function draftState(st, moves = []) {
  const side = R.toMove(st);
  let s = st;
  for (const r of moves) {
    const m = r.length === 8 ? R.findMove(s, side, r.slice(0, 4), r.slice(4, 8)) : null;
    if (!m) throw new Error('A move of this turn cannot be played');
    s = R.applyMove(s, m);
  }
  return s;
}

/**
 * Whether `side` can still finish a legal turn from ps (a turn under way): its must-move boards,
 * then, if its king would be in check, a move on an optional board that answers it.
 */
export function finishable(ps, side, depth = 2) {
  if (ps.over) return !!ps.alive[side];
  const r = R.findLegalTurn(ps, side, { budget: BUDGET });
  if (r) return true; // a turn, or past the budget
  if (R.toMove(ps) === side || depth <= 0) return false;
  for (const b of ownBoards(ps, side)) {
    for (const m of boardMoves(ps, side, b.l, b.v)) if (finishable(R.applyMove(ps, m), side, depth - 1)) return true;
  }
  return false;
}

/** The latest boards of `side`: [{l, v, must}] (`must`: on the present, still to move). */
export function ownBoards(ps, side) {
  const { must, may } = R.playable(ps, side);
  const mustNow = R.toMove(ps) === side;
  return [...must.map((l) => ({ l, must: mustNow })), ...may.map((l) => ({ l, must: false }))]
    .map((b) => ({ ...b, v: R.lineEnd(ps.lines.get(b.l)) }));
}

function boardMoves(ps, side, l, v, kind = null) {
  const out = [];
  const b = R.boardAt(ps, l, v);
  if (!b) return out;
  const w = ps.rs.width;
  for (let i = 0; i < b.sq.length; i++) {
    const pc = b.sq[i];
    if (!pc || pc.s !== side || (kind && pc.k !== kind)) continue;
    const x = i % w, y = (i - x) / w;
    for (const m of R.movesFrom(ps, side, l, v, x, y)) out.push(m);
  }
  return out;
}

/** Whether the brain may name kind `k` on board (l, v): a move of it there leaves a turn to finish. */
export function canName(ps, side, l, v, k) {
  if (!ownBoards(ps, side).some((b) => b.l === l && b.v === v)) return false;
  return boardMoves(ps, side, l, v, k).some((m) => finishable(R.applyMove(ps, m), side));
}

/** The kinds the brain may name on board (l, v), strongest first. */
export function kindsOn(ps, side, l, v) {
  const kinds = [];
  if (!ownBoards(ps, side).some((b) => b.l === l && b.v === v)) return kinds;
  for (const m of boardMoves(ps, side, l, v)) {
    const k = R.pieceAt(ps, ...m.from).k;
    if (!kinds.includes(k) && finishable(R.applyMove(ps, m), side)) kinds.push(k);
  }
  return kinds.sort((a, c) => ORDER.indexOf(a) - ORDER.indexOf(c));
}
const ORDER = 'kqrbnpudsc';

/** Every name the brain may give now: [{l, v, must, kinds}] (the engine's fallback, tests). */
export function nameable(ps, side) {
  return ownBoards(ps, side).map((b) => ({ ...b, kinds: kindsOn(ps, side, b.l, b.v) })).filter((b) => b.kinds.length);
}

/**
 * The hand's moves for name {l, v, k} (only from square `at` [x, y] if given): the moves of that
 * kind of piece from that board that keep a turn finishable.
 */
export function handMoves(ps, side, name, at = null) {
  if (!name) return [];
  return boardMoves(ps, side, name.l, name.v, name.k)
    .filter((m) => (!at || (m.from[2] === at[0] && m.from[3] === at[1])) && finishable(R.applyMove(ps, m), side));
}

/**
 * Where a turn under way stands: 'name' (the brain must name a piece), 'choose' (no board must
 * move: the brain may name an optional board or end the turn) or 'done' (nothing left to play:
 * the turn ends).
 */
export function phase(ps, side) {
  if (ps.over) return 'done';
  if (R.toMove(ps) === side) return 'name';
  const more = ownBoards(ps, side).some((b) => boardMoves(ps, side, b.l, b.v).some((m) => finishable(R.applyMove(ps, m), side)));
  if (!more) return 'done';
  return R.submitStatus(ps, side).ok ? 'choose' : 'name';
}

/**
 * One step of the turn of the side to move in st, whose turn so far is `draft` ({moves, name} or
 * null): {kind: 'name', board: [l, v], piece} (the brain), {kind: 'move', move: [8 numbers]} (the
 * hand) or {kind: 'end'} (the brain, when no board must move). Returns {draft, turn}: the new
 * draft, and the whole turn ({seat, moves}) when this step ends it. Throws if the step is not allowed.
 */
export function step(st, draft, s) {
  const side = R.toMove(st);
  const d = { moves: draft && draft.moves ? draft.moves.map((m) => m.slice()) : [], name: draft && draft.name ? { ...draft.name } : null };
  const ps = draftState(st, d.moves);
  if (!s || typeof s !== 'object') throw new Error('That step cannot be read');
  if (s.kind === 'name') {
    if (d.name) throw new Error('A piece is named already');
    const [l, v] = Array.isArray(s.board) ? s.board : [];
    if (!ownBoards(ps, side).some((x) => x.l === l && x.v === v)) throw new Error('That board cannot be played now');
    if (typeof s.piece !== 'string' || !canName(ps, side, l, v, s.piece)) throw new Error('No ' + (PIECE_NAMES[s.piece] || 'such piece') + ' can move there now');
    d.name = { l, v, k: s.piece };
    return { draft: d, turn: null };
  }
  if (s.kind === 'move') {
    if (!d.name) throw new Error('The brain has not named a piece yet');
    const r = s.move;
    const m = Array.isArray(r) && r.length === 8 && r[0] === d.name.l && r[1] === d.name.v
      ? handMoves(ps, side, d.name, [r[2], r[3]]).find((x) => R.stepRecord(x).every((c, i) => c === r[i])) : null;
    if (!m) throw new Error('That move is not the named piece\'s, or leaves no legal turn');
    d.moves.push(R.stepRecord(m));
    d.name = null;
    const done = phase(R.applyMove(ps, m), side) === 'done';
    return { draft: d, turn: done ? { seat: side, moves: d.moves } : null };
  }
  if (s.kind === 'end') {
    if (d.name) throw new Error('A piece is named: the hand moves it');
    if (phase(ps, side) !== 'choose') throw new Error(R.toMove(ps) === side ? 'Boards must still move' : 'The turn cannot end yet');
    return { draft: d, turn: { seat: side, moves: d.moves } };
  }
  throw new Error('Unknown step');
}

export const meta = {
  id: 'handbrain',
  name: 'Hand and Brain 5D',
  players: 4,
  format: true, // a way to play standard 5D, not new rules: no analysis board of its own
  roles: ROLES,
  tagline: 'Teams of two: the brain names a piece and a board, the hand moves it. Kairos can fill any seat.',
  rules: [
    'Standard 5D chess, played by two teams of two: on each side a brain and a hand.',
    'A turn goes one step at a time. The brain names a board its side can play and a kind of piece, say "knight on (0T5)". The hand then moves a piece of that kind from that board, wherever it likes: on the board, to another timeline, or back in time.',
    'Then the brain names the next board, and so on, until no board must move. A move that lands on another timeline\'s latest board moves that timeline too, so it needs no name of its own.',
    'Once no board must move, the brain may still name an optional board (one ahead of the present) or end the turn. With no board left to play, the turn ends on its own.',
    'Every step is final: the hand can\'t take a move back, and the brain can\'t change a name.',
    'You can only name a piece, and the hand can only play a move, that still leaves a legal turn to finish. If your king is in check, the names on offer are the ones that can answer it.',
    'The clock is the team\'s: it runs while the brain thinks and while the hand thinks.',
    'Kairos can take any empty seat, at levels 1 to 8, as long as each team has at least one person. Its moves are worked out on its teammate\'s computer.',
    'Checkmate, stalemate (with the exiled-kings rule) and time are as in standard 5D chess.',
  ],
};
