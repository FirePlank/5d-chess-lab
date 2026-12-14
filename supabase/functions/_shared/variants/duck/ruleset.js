// Duck 5D chess: standard 2-player 5D chess plus a duck. Every board a move creates (one for a
// move on its board, two for a time travel: the board left behind and the board arrived on or
// the new timeline's first board) gets a duck placement: the duck moves to a different empty
// square of that board. The duck is neutral ({s: -1, k: 'd'}): it blocks every piece on every
// axis and cannot be captured; past boards keep their duck. No check: you win by capturing the
// king.

import { classic } from '../classic/ruleset.js';
import { cloneState, replaceLatest, copyBoard, boardAt, lineEnd, boardName } from '../core/rules.js';

export const DUCK = { s: -1, k: 'd', m: false, pr: false };
const isDuck = (pc) => !!pc && pc.s === -1 && pc.k === 'd';

/** Where the duck stands on board `b` as a square index, or -1. */
export function duckIndex(b) {
  return b.sq.findIndex(isDuck);
}

const hooks = {
  /** Ask for a duck placement on each board the move created (its timeline's new latest board). */
  afterMove(st, m, created) {
    for (const l of created) st.pending.push({ type: 'duck', l, v: lineEnd(st.lines.get(l)) });
  },

  /** The empty squares of the first pending board (the copied duck's square is not empty). */
  placeOptions(st) {
    const p = st.pending[0];
    if (!p || p.type !== 'duck') return [];
    const b = boardAt(st, p.l, p.v);
    if (!b) return [];
    const w = st.rs.width, out = [];
    for (let i = 0; i < b.sq.length; i++) {
      if (b.sq[i] !== null) continue;
      const x = i % w, y = (i - x) / w;
      if (st.rs.onBoard && !st.rs.onBoard(x, y)) continue;
      out.push([p.l, p.v, x, y]);
    }
    return out;
  },

  /** The position with the first pending board's duck moved to (x, y). */
  place(st, [l, v, x, y]) {
    const s1 = cloneState(st);
    const b = boardAt(st, l, v);
    const nb = { ...copyBoard(b), mv: b.mv, pass: b.pass };
    for (let i = 0; i < nb.sq.length; i++) if (isDuck(nb.sq[i])) nb.sq[i] = null;
    nb.sq[y * st.rs.width + x] = DUCK;
    nb.duck = [x, y];
    replaceLatest(s1, l, nb);
    s1.pending.shift();
    return s1;
  },

  pendingText(st) {
    const p = st.pending[0];
    return p ? `Place the duck on ${boardName(st, p.l, p.v)}` : '';
  },
};

export const duck = {
  ...classic,
  id: 'duck',
  check: 'none',
  // Duck chess gives the win to a player with no legal turn; the core cannot express that yet,
  // so this is the closest of its options.
  stalemate: 'win',
  hooks,
};

export const meta = {
  id: 'duck',
  name: 'Duck 5D',
  players: 2,
  tagline: '5D chess with a duck that nobody owns and everybody must move.',
  rules: [
    'Standard 5D chess for two players, plus a duck: a neutral piece that belongs to no one.',
    'Every board you move on gets a duck placement: after the move, move the duck on the new board to a different empty square (on the first move, place it anywhere empty).',
    'A time travel creates two boards (the one left behind and the one arrived on), so it needs two duck placements.',
    'The duck blocks every piece: nothing can move onto it or through it, in space, time or across timelines. It cannot be captured.',
    'Past boards keep their duck where it stood, so travelling back in time meets the duck of that moment.',
    'There is no check or checkmate: you may leave your king attacked, and you win by capturing the enemy king, on any board of any timeline, active or inactive (a capture that makes a new inactive timeline wins too).',
    'A player who has no legal move at all wins (duck chess\'s stalemate rule).',
  ],
};
