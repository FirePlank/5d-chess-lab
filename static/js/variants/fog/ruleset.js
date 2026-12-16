// Fog of war 5D chess: standard 2-player 5D chess (classic) where each player sees only part of
// the multiverse, after chess.com's Fog of War. No check or checkmate: kings may be left or moved
// into attack, and capturing the enemy king wins (the core eliminates the seat and ends the game).
//
// What a player sees (the `visibility` hook), on any board of the multiverse:
//  1. Their own pieces.
//  2. Board vision, on every board (past or latest, whoever is to move on it): the squares their
//     pieces on that board could move to within that board, as if it were their turn there. This
//     is the chess.com rule applied to the board as a position, and since a board never changes
//     once made, it is exactly what the player saw on it when it was the latest board: a past
//     board keeps the view it had, with no peeking into what the opponent did later.
//  3. Multiverse vision, from the current position only: every square on another board that their
//     pieces on the boards where they may move now (the latest boards of their seat) could move
//     to: time-travel and timeline-jump targets, past boards included.
// "Could move to" is the legal move rule (no check, so every pseudo-legal move is legal):
//  - sliders see along each line up to and including the first piece in the way (an enemy there
//    is visible: it can be captured; nothing behind it is);
//  - knights and kings see their targets (an adjacent enemy is visible: the king may capture it);
//  - a pawn sees the squares it can advance to, so a blocked pawn does not see its blocker (the
//    player only learns that something is there, as on chess.com), and its capture squares
//    (spatial diagonal, or one step in time across a timeline) always: an enemy there could be
//    taken, so it would be seen, and a fogged capture square could only be empty, so showing it
//    empty tells nothing new;
//  - en passant: the square the pawn moves to and the enemy pawn it takes are both visible;
//  - an unmoved pawn sees the square two timelines ahead when it may step there;
//  - a king sees its castling square when castling is legal.
// So the visible squares are the squares of the player's legal moves, the pawns en passant
// takes, the pawns' capture squares and their own pieces: the move list never reveals more than
// the fog shows.
// Once the game is over everything is visible, and so is everything for a seat that is not 0/1
// (a spectator in hot-seat play; online play should send each player only their view).

import { classic } from '../classic/ruleset.js';
import { pieceMoves, boardAt, lineEnd, seatOf } from '../core/rules.js';

/** The capture squares of seat `seat`'s pawn at (x, y): spatial [[x, y]] and through timelines [[dl, dv, x, y]]. */
function pawnCaps(rs, seat, x, y) {
  const [fx, fy] = rs.seats[seat].fwd, dl = rs.seats[seat].ldir, T = rs.seats.length;
  const flat = [-1, 1].map((side) => [x + fx + (fx === 0 ? side : 0), y + fy + (fy === 0 ? side : 0)])
    .filter(([cx, cy]) => cx >= 0 && cy >= 0 && cx < rs.width && cy < rs.height);
  return { flat, cross: [-T, T].map((dv) => [dl, dv, x, y]) };
}

// Board vision per board object (boards are immutable and shared between positions):
// board -> [Uint8Array | undefined per seat], 1 = visible.
const BOARD_VISION = new WeakMap();

/** Board vision of `seat` on board `b`; `prev` is the board before it on its timeline (or null). */
function boardVision(rs, b, prev, seat) {
  let e = BOARD_VISION.get(b);
  if (!e) BOARD_VISION.set(b, (e = []));
  if (e[seat]) return e[seat];
  // A multiverse holding just `b` (and the board before it, which en passant looks at): the
  // core's move generator then yields only the moves within `b` (time steps are whole rounds,
  // so `prev` is never a target, and every other board is off the multiverse). `prev` is fixed
  // for a given board, so the cache by board stays right.
  const boards = prev ? [prev, b] : [b];
  const mini = { rs, teams: null, lines: new Map([[0, { l: 0, start: 0, boards }]]) };
  const v = boards.length - 1;
  const w = rs.width;
  const vis = new Uint8Array(b.sq.length);
  const moves = [];
  for (let i = 0; i < b.sq.length; i++) {
    const pc = b.sq[i];
    if (!pc || pc.s !== seat) continue;
    vis[i] = 1;
    const x = i % w;
    pieceMoves(mini, 0, v, x, (i - x) / w, false, moves);
    if (pc.k === 'p') for (const [cx, cy] of pawnCaps(rs, seat, x, (i - x) / w).flat) vis[cy * w + cx] = 1;
  }
  for (const m of moves) {
    if (m.to[0] !== 0 || m.to[1] !== v) continue;
    vis[m.to[3] * w + m.to[2]] = 1;
    if (m.ep) vis[m.ep[1] * w + m.ep[0]] = 1; // the pawn en passant takes
  }
  e[seat] = vis;
  return vis;
}

// Multiverse vision per position: position -> [Map(board -> Uint8Array) per seat].
const CROSS = new WeakMap();

function crossVision(st, seat) {
  let e = CROSS.get(st);
  if (!e) CROSS.set(st, (e = []));
  if (e[seat]) return e[seat];
  const w = st.rs.width;
  const out = new Map();
  for (const line of st.lines.values()) {
    const v = lineEnd(line);
    if (seatOf(st, v) !== seat) continue;
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < b.sq.length; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== seat) continue;
      const x = i % w, y = (i - x) / w;
      if (pc.k === 'p') {
        for (const [dl, dv] of pawnCaps(st.rs, seat, x, y).cross) {
          const tb = boardAt(st, line.l + dl, v + dv);
          if (!tb) continue;
          let a = out.get(tb);
          if (!a) out.set(tb, (a = new Uint8Array(b.sq.length)));
          a[i] = 1;
        }
      }
      for (const m of pieceMoves(st, line.l, v, x, y)) {
        const [l2, v2, x2, y2] = m.to;
        if (l2 === line.l && v2 === v) continue; // board vision covers it
        const tb = boardAt(st, l2, v2);
        let a = out.get(tb);
        if (!a) out.set(tb, (a = new Uint8Array(b.sq.length)));
        a[y2 * w + x2] = 1;
        if (m.ep) a[m.ep[1] * w + m.ep[0]] = 1;
      }
    }
  }
  e[seat] = out;
  return out;
}

const ALL_VISIBLE = () => true;

/**
 * What `seat` sees in position `st`: a predicate (l, v, x, y) -> boolean, true for the squares
 * drawn without fog (see the header). Cheap to call per square; built once per position.
 */
export function visibility(st, seat) {
  if (st.over || !(seat === 0 || seat === 1)) return ALL_VISIBLE;
  const rs = st.rs, w = rs.width, h = rs.height;
  const cross = crossVision(st, seat);
  return (l, v, x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const b = boardAt(st, l, v);
    if (!b) return false;
    const i = y * w + x;
    if (boardVision(rs, b, boardAt(st, l, v - 1), seat)[i]) return true;
    const c = cross.get(b);
    return !!c && c[i] === 1;
  };
}

export const fog = {
  ...classic,
  id: 'fog',
  check: 'none',
  // Without check a player always has some move in practice; a player with none is stalemated.
  // The standard game's exiled-kings rule (a stalemated side whose royals are all on inactive
  // timelines loses); games created before exiledFrom draw every stalemate (core's rulesAt).
  stalemate: 'exiled',
  exiledFrom: '2026-12-15T11:10:00Z',
  hooks: { visibility },
};

export const meta = {
  id: 'fog',
  name: 'Fog of war 5D',
  players: 2,
  hidden: true,
  tagline: '5D chess where you only see what your pieces can reach.',
  rules: [
    'Standard 5D chess for two players, but most of the multiverse is hidden in fog.',
    'You always see your own pieces, and every square your pieces can move to right now, on their own board and on other boards and timelines they can travel to.',
    'An enemy piece is visible only when one of your pieces could capture it. Nothing behind it on that line is visible.',
    'Pawns see the squares they can advance to, and the squares they attack (an enemy piece there could be captured). A blocked pawn does not see what blocks it. A pawn sees an enemy pawn it can take en passant.',
    'On every board, past or present, you also see what your pieces on that board could reach from it, as when it was the latest board. Past boards keep the view you had of them.',
    'There is no check or checkmate: you may leave your king attacked, or move it into attack. You win by capturing the enemy king, on any timeline, active or inactive.',
    'A player with no legal move at all is stalemated: a draw, unless the exiled-kings rule decides it (the side whose kings are all on inactive timelines loses).',
    'When the game ends, the fog lifts.',
  ],
};
