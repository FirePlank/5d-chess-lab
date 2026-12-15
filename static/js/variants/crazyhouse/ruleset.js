// Crazyhouse 5D: standard 2-player 5D chess with check, plus drops (lichess's crazyhouse rules
// carried to the multiverse). A captured piece goes to the capturer's hand, turned to the
// capturer's colour; a captured promoted piece goes in as a pawn. Each player has one hand for the
// whole multiverse. Instead of moving on one of its latest boards (one it must or may move on),
// a player may drop a piece from its hand onto an empty square of that board: the drop is that
// board's move and makes the board's next board. Pawns are never dropped on the first or last
// rank; a pawn dropped on its second rank may still make its double step (as on lichess).
//
// Only actual captures on active timelines fill a hand (judged after the move: a branch's capture
// counts if the new timeline is active). The pieces a branch copies into a new timeline are not
// captured. Games created before rs.activeHandsFrom count every capture (core's rulesAt). Drops go onto latest boards only; dropping into the past ("drop into history",
// which would branch like a time travel) is a possible later rule, not this one.

import { classic } from '../classic/ruleset.js';
import { lineEnd, seatOf, replaceLatest, onBoard, sqIndex, isActive } from '../core/rules.js';

/** The kinds a hand holds, in display and search order. */
export const HAND_KINDS = ['p', 'n', 'b', 'r', 'q'];
const emptyHand = () => ({ p: 0, n: 0, b: 0, r: 0, q: 0 });

/** Whether `seat` may drop a pawn on rank y (not its first or last rank). */
function pawnRankOk(st, seat, y) {
  const fy = st.rs.seats[seat].fwd[1];
  return fy === 0 || (y !== 0 && y !== st.rs.height - 1);
}

/** Replace `seat`'s hand by `hand` (st.vars is the caller's own copy; its arrays are shared). */
function setHand(st, seat, hand) {
  const hands = st.vars.hands.slice();
  hands[seat] = hand;
  st.vars.hands = hands;
}

const hooks = {
  /** Drops of `seat`: each kind in its hand onto each empty square of each of its latest boards. */
  extraMoves(st, seat) {
    const out = [];
    const hand = st.vars.hands && st.vars.hands[seat];
    if (!hand) return out;
    const kinds = HAND_KINDS.filter((k) => hand[k] > 0);
    if (!kinds.length) return out;
    const w = st.rs.width;
    for (const line of st.lines.values()) {
      const v = lineEnd(line);
      if (seatOf(st, v) !== seat) continue;
      const b = line.boards[line.boards.length - 1];
      for (let i = 0; i < b.sq.length; i++) {
        if (b.sq[i] !== null) continue;
        const x = i % w, y = (i - x) / w;
        if (!onBoard(st, x, y)) continue;
        for (const k of kinds) {
          if (k === 'p' && !pawnRankOk(st, seat, y)) continue;
          out.push({ from: null, to: [line.l, v, x, y], drop: k, cap: null });
        }
      }
    }
    return out;
  },

  /** A capture fills the capturer's hand (a promoted piece as a pawn); a drop empties one slot. */
  afterMove(st, m, created) {
    if (m.drop) {
      const [l, v, x, y] = m.to;
      const seat = seatOf(st, v);
      const hand = { ...st.vars.hands[seat] };
      hand[m.drop]--;
      setHand(st, seat, hand);
      // A pawn dropped on its second rank keeps its double step: mark it unmoved.
      const [fx, fy] = st.rs.seats[seat].fwd;
      if (m.drop === 'p' && !onBoard(st, x - 2 * fx, y - 2 * fy)) {
        const line = st.lines.get(l);
        const b = line.boards[line.boards.length - 1];
        const nb = { ...b, sq: b.sq.slice() };
        nb.sq[sqIndex(st, x, y)] = { ...nb.sq[sqIndex(st, x, y)], m: false };
        replaceLatest(st, l, nb);
      }
      return;
    }
    const cap = m.cap;
    if (!cap || cap.s < 0 || cap.k === 'k') return;
    if (st.rs.activeHands && !isActive(st, created[created.length - 1])) return;
    const seat = seatOf(st, m.from[1]);
    const k = cap.pr ? 'p' : cap.k;
    if (!(k in st.vars.hands[seat])) return;
    const hand = { ...st.vars.hands[seat] };
    hand[k]++;
    setHand(st, seat, hand);
  },

  /** `seat`'s hand for display: [{k, n}] for the kinds it holds, in HAND_KINDS order. */
  hand(st, seat) {
    const hand = st.vars.hands && st.vars.hands[seat];
    return hand ? HAND_KINDS.filter((k) => hand[k] > 0).map((k) => ({ k, n: hand[k] })) : [];
  },
};

export const crazyhouse = {
  ...classic,
  id: 'crazyhouse',
  // The standard game's exiled-kings rule (a stalemated side whose royals are all on inactive
  // timelines loses); games created before exiledFrom draw every stalemate (core's rulesAt).
  stalemate: 'exiled',
  exiledFrom: '2026-12-15T11:10:00Z',
  activeHands: true,
  activeHandsFrom: '2026-12-14T08:10:00Z',
  initVars: (n) => ({ hands: Array.from({ length: n }, emptyHand) }),
  hooks,
};
export const ruleset = crazyhouse;

export const meta = {
  id: 'crazyhouse',
  name: 'Crazyhouse 5D',
  players: 2,
  tagline: '5D chess where captured pieces change sides and drop back in.',
  rules: [
    'Standard 5D chess for two players, with check and checkmate.',
    'A piece you capture goes to your hand and becomes yours. A captured promoted piece goes in as a pawn.',
    'You have one hand for the whole multiverse: a piece captured on one timeline can be dropped on any other.',
    'Instead of moving on one of your boards (one you must or may move on), you may drop a piece from your hand on an empty square of that board. The drop is that board\'s move.',
    'Pawns cannot be dropped on the first or last rank. A pawn dropped on its second rank may still move two squares.',
    'Drops may give check and checkmate, and a drop can block a check.',
    'Only captures on active timelines fill your hand: a capture on an inactive timeline adds nothing. A capture that makes a new timeline counts if that timeline is active.',
    'Each capture that counts adds exactly one piece. A new timeline copies its board, pieces and all, but copying is not capturing, so it adds nothing.',
    'The same piece may exist on several timelines after a branch. Each copy is a separate piece: capture it on two timelines and you get two.',
    'Drops go on your latest boards only, never into the past.',
    'Stalemate is a draw, unless the exiled-kings rule decides it (the side whose kings are all on inactive timelines loses).',
  ],
};
