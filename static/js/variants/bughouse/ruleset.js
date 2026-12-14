// Bughouse 5D: two games of Crazyhouse 5D played at once, by two teams of two. Each partner plays
// one board with the other colour: team A is White on board 1 and Black on board 2, team B the
// other two. A piece you capture goes to your partner's hand (turned to their colour), not yours;
// you drop the pieces your partner sends you. The boards run on their own clocks, side by side.
// The match ends when either game ends: a checkmate, a resignation or a flag on one board decides
// it for both teams.
//
// As Crazyhouse 5D: only captures on active timelines count (a branch's capture if the new
// timeline is active), a captured promoted piece goes as a pawn, drops go on latest boards only.
//
// Online, each board is a game row of its own (two seats, its own clocks and record); the room of
// four (the match) creates both when it is full. A turn's record says what it sent (`give`: the
// captured kinds, 'np') and how many of the other board's turns its player had received (`sync`),
// so each board's record replays on its own with the other's: the hand before a turn is what the
// other board's first `sync` turns sent, less this board's drops. The `game` edge function and
// the page (variants/bughouse.js) share this file.

import { crazyhouse, HAND_KINDS } from '../crazyhouse/ruleset.js';
import * as R from '../core/rules.js';

const empty = () => ({ p: 0, n: 0, b: 0, r: 0, q: 0 });
const ch = crazyhouse.hooks;

/** One board of a match: Crazyhouse 5D whose captures go to the partner (st.vars.gave), not the hand. */
export const bughouse = {
  ...crazyhouse,
  id: 'bughouse',
  activeHandsFrom: null,
  initVars: () => ({ hands: [empty(), empty()], gave: [empty(), empty()] }),
  hooks: {
    ...ch,
    afterMove(st, m, created) {
      if (m.drop) { ch.afterMove(st, m, created); return; }
      const cap = m.cap;
      if (!cap || cap.s < 0 || cap.k === 'k') return;
      if (!R.isActive(st, created[created.length - 1])) return;
      const seat = R.seatOf(st, m.from[1]);
      const k = cap.pr ? 'p' : cap.k;
      if (!HAND_KINDS.includes(k)) return;
      const gave = st.vars.gave.slice();
      gave[seat] = { ...gave[seat], [k]: gave[seat][k] + 1 };
      st.vars.gave = gave;
    },
  },
};

/** The match's four seats (the room's): board * 2 + colour. Teams: A = seats 0 and 3, B = 1 and 2. */
export const ROOM = [
  { board: 0, colour: 0, team: 0, name: 'Board 1 White', label: 'Board 1', color: '#f0f0f0' },
  { board: 0, colour: 1, team: 1, name: 'Board 1 Black', label: 'Board 1', color: '#202020' },
  { board: 1, colour: 0, team: 1, name: 'Board 2 White', label: 'Board 2', color: '#f0f0f0' },
  { board: 1, colour: 1, team: 0, name: 'Board 2 Black', label: 'Board 2', color: '#202020' },
];
/** The team of colour `colour` on board `board` (0 or 1). */
export const teamOf = (board, colour) => (board === 0 ? colour : 1 - colour);
/** The room seat of the partner of room seat s. */
export const partnerSeat = (s) => 3 - s;

/** The kinds `seat` captured (for its partner) between two positions of a board, as 'nnp' ('' for none). */
export function giveOf(before, after, seat) {
  const a = before.vars.gave[seat], b = after.vars.gave[seat];
  return HAND_KINDS.map((k) => k.repeat(Math.max(0, b[k] - a[k]))).join('');
}

/** The position with `give` (a turn of the other board by its `colour`) added to the receiver's hand. */
export function receive(st, colour, give) {
  if (!give) return st;
  const to = 1 - colour; // the partner plays the other colour
  const s1 = R.cloneState(st);
  const hands = s1.vars.hands.slice();
  const h = { ...hands[to] };
  for (const k of give) if (k in h) h[k]++;
  hands[to] = h;
  s1.vars.hands = hands;
  return s1;
}

/**
 * The positions of a board's record `turns` (the start and one after each turn) with the other
 * board's record `other`: each turn after the gifts of the other board's first `sync` turns; the
 * last position with every gift so far (the hand the next turn plays with).
 */
export function replayBoard(rs, turns, other = [], opts = {}) {
  let st = R.beginTurn(R.initialState(rs), opts);
  let got = 0;
  const take = (n) => {
    for (; got < Math.min(n, other.length); got++) st = receive(st, other[got].seat, other[got].give);
  };
  const out = [st];
  for (const t of turns) {
    // A turn without `sync` (a page's own, on its way to the server): everything received so far.
    take(t.sync != null ? t.sync : other.length);
    st = R.playTurn(st, t, opts);
    out.push(st);
  }
  if (!st.over) {
    take(other.length);
    out[out.length - 1] = st;
  }
  return out;
}

/** Whether a position's hand differs from another's (a gift arrived). */
export const handsKey = (st) => JSON.stringify(st.vars.hands);

/** Bughouse's own quick messages (the chat's, for guests too; the database knows them). */
export const PRESETS = ['Need a pawn', 'Need a knight', 'Need a bishop', 'Need a rook', 'Need a queen', 'No trades', 'Trade', 'Sit (wait)', 'Go!', "I'm mated soon", 'Watch out'];

export const meta = {
  id: 'bughouse',
  name: 'Bughouse 5D',
  players: 4,
  format: 'bughouse',
  room: ROOM,
  tagline: 'Two Crazyhouse 5D games side by side: your captures go to your partner.',
  rules: [
    'Four players in two teams. Each team plays two boards at once, one partner as White and the other as Black: team A is White on board 1 and Black on board 2.',
    'Each board is a game of Crazyhouse 5D (standard 5D chess with check, plus drops), with its own clocks. The boards don\'t wait for each other.',
    'A piece you capture goes to your partner\'s hand and turns to their colour. Your own hand holds what your partner sends you.',
    'Instead of moving on one of your boards (one you must or may move on), you may drop a piece from your hand on an empty square of that board. The drop is that board\'s move.',
    'Pawns cannot be dropped on the first or last rank. A captured promoted piece is sent as a pawn. Drops go on your latest boards only, never into the past.',
    'Only captures on active timelines send a piece: a capture on an inactive timeline sends nothing. A capture that makes a new timeline counts if that timeline is active.',
    'Each capture that counts sends exactly one piece. A new timeline copies its board, but copying is not capturing. The same piece copied onto two timelines is two pieces.',
    'The match ends when either board ends. A checkmate, a resignation or a lost flag on one board decides it for both: that board\'s winner and their partner win.',
  ],
};
