// Atomic 5D chess: standard 2-player 5D chess where every capture explodes (lichess atomic,
// https://lichess.org/variant/atomic, carried to 5D). The explosion happens on the board the
// capture creates: the capture's new latest board, or for a time-travel capture the board it
// arrives on (the next board of that timeline, or the new timeline's first board). The board
// left behind is untouched. The blast is spatial only (a plus around the capture square on that
// one board): past boards are immutable and other boards are other moments, so it never crosses
// time or timelines. It removes the capturing piece, the captured piece and every non-pawn piece
// on the 4 orthogonally neighbouring squares, of either side.
//
// The plus (rs.plusBlast): lichess's 3x3 blast gave White a forced win from the start in 5D
// (1.e3 d5 2.Qh5 g6 3.Q>>f5, then Qxf7 blowing up the king on e8 diagonally on whichever timeline
// it fled to). With the plus Kairos scores the start +0.1 (+4.4 with 3x3) and White scores 0.55
// in its self-play (0.73). Games created before rs.plusBlastFrom keep the 3x3 blast.
//
// Kings cannot capture (they would blow themselves up). A capture whose blast would reach one of
// your own kings is illegal, so two kings side by side on one board cannot blow each other up.
// A blast that reaches an enemy king wins. No check (v1): you may leave your king attacked, and
// you win by exploding (or capturing, which explodes it too) the enemy king. Stalemate is a draw
// as on lichess, unless the standard game's exiled-kings rule decides it.
//
// A capture that branches (lands on a past board, so starts a timeline) still explodes, but it
// cannot destroy a king: kings survive its blast, and such a move cannot capture a king. Without
// this a queen travelling back to the pawn beside a boxed-in king won on the spot (the defender
// can never move on that past board): a forced win in 4 turns from the standard start. Only
// games created from rs.branchSparesFrom until rs.branchSparesTo have it (core's rulesAt): with
// the plus blast that win is gone, and a king a travel can take is in danger, as in standard 5D
// where it would be check (Kairos's self-play without it: start +0.08, Black 0.63, few draws).
//
// The shield: a capture on the first board of a timeline a move created spares kings too (and
// cannot capture one), so a defender gets one turn on every new timeline before a king there can
// be blown up. Without it 1.e3 d5 2.Qh5 g6 3.Q>>f5 still won by force: the king's escape to a new
// timeline was met by Qxf7 on that timeline's first board (Kairos: mate in 4 from the start, none
// through depth 11 with the shield). Only games created from rs.youngSparesFrom until
// rs.youngSparesTo (when the plus blast replaced it) have it.

import { classic } from '../classic/ruleset.js';
import { boardAt, lineEnd, onBoard, sqIndex, partners, replaceLatest, killRoyal } from '../core/rules.js';

/** The blast around (x, y): the capture square first, then its on-board neighbours (4 or 8). */
function blastSquares(st, x, y) {
  const out = [[x, y]];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    if ((dx || dy) && !(st.rs.plusBlast && dx && dy) && onBoard(st, x + dx, y + dy)) out.push([x + dx, y + dy]);
  }
  return out;
}

/** Whether a piece on a blast square dies: the capture square always, neighbours unless pawns. */
const dies = (pc, centre) => !!pc && pc.s >= 0 && (centre || pc.k !== 'p');

/** Whether a move lands on a board that isn't its timeline's latest (and so branches). */
const branches = (st, m) => lineEnd(st.lines.get(m.to[0])) !== m.to[1];

/** The shield: whether a move lands on the first board of a timeline a move created. */
const young = (st, m) => { const line = st.lines.get(m.to[0]); return !!line && line.creator >= 0 && line.start === m.to[1]; };

/** Whether a capture's blast spares kings (and it may not take one). */
const sparesKings = (st, m) => (!!st.rs.branchSparesKings && branches(st, m)) || (!!st.rs.youngSparesKings && young(st, m));

const mine = (st, seat, pc) => pc.s === seat || partners(st, seat, pc.s);

const hooks = {
  /**
   * Kings never capture, and no capture may blow up one of the mover's own kings. The blast is
   * judged on the board the capture lands on (the arrival board is a copy of it; on the same
   * board only the mover's square differs, and the mover is not a king).
   */
  filterMove(st, m) {
    if (!m.cap || !m.from) return true;
    const [l, v, x, y] = m.from;
    const pc = boardAt(st, l, v).sq[sqIndex(st, x, y)];
    if (pc.k === 'k') return false;
    const [l2, v2, x2, y2] = m.to;
    // A branching capture, or one on a new timeline's first board, spares kings: it can't take
    // one, and its blast can't hurt the mover's.
    if (sparesKings(st, m)) return m.cap.k !== 'k';
    const target = boardAt(st, l2, v2);
    for (const [bx, by] of blastSquares(st, x2, y2)) {
      if (bx === x2 && by === y2) continue; // the captured piece is the enemy's
      const q = target.sq[sqIndex(st, bx, by)];
      if (q && q.k === 'k' && dies(q, false) && mine(st, pc.s, q)) return false;
    }
    return true;
  },

  /** Explode a capture on the board it created (the arrival board: the last one created). */
  onCapture(st, m, created) {
    if (!m.cap || !m.from) return;
    const l = created[created.length - 1];
    const line = st.lines.get(l);
    const v = lineEnd(line);
    const b = line.boards[line.boards.length - 1];
    const [, , x, y] = m.to;
    const seat = b.mv.seat;
    // A new timeline (the capture branched), or the shield (it landed on a young timeline's first board).
    const spare = (!!st.rs.branchSparesKings && l !== m.to[0]) || (!!st.rs.youngSparesKings && young(st, m));
    const nb = { ...b, sq: b.sq.slice(), boom: { x, y } };
    const killed = [];
    for (const [bx, by] of blastSquares(st, x, y)) {
      const i = sqIndex(st, bx, by);
      const q = nb.sq[i];
      if (!dies(q, bx === x && by === y) || (spare && q.k === 'k')) continue;
      nb.sq[i] = null;
      if (q.k === 'k') killed.push(q.s);
    }
    replaceLatest(st, l, nb);
    st.events.push({ type: 'explosion', l, v, x, y, seat });
    // The capture of a king itself is the core's (the game is over before this hook runs), so
    // these are kings caught by the blast; the filter keeps the mover's own out of it.
    for (const s of killed) if (s !== seat) killRoyal(st, s, seat, 'explosion', l); // on any timeline, active or not
  },
};

export const atomic = {
  ...classic,
  id: 'atomic',
  check: 'none',
  // The standard game's exiled-kings rule (a stalemated side whose royals are all on inactive
  // timelines loses); games created before exiledFrom draw every stalemate (core's rulesAt).
  stalemate: 'exiled',
  exiledFrom: '2026-12-15T11:10:00Z',
  branchSparesKings: true,
  branchSparesFrom: '2026-12-13T20:45:00Z',
  branchSparesTo: '2026-12-14T21:00:00Z',
  youngSparesKings: true,
  youngSparesFrom: '2026-12-14T17:00:00Z',
  youngSparesTo: '2026-12-14T17:40:00Z',
  plusBlast: true,
  plusBlastFrom: '2026-12-14T17:40:00Z',
  hooks,
};
export const ruleset = atomic;

export const meta = {
  id: 'atomic',
  name: 'Atomic 5D',
  players: 2,
  tagline: '5D chess where every capture explodes. Blow up a king in any timeline to win.',
  rules: [
    'Standard 5D chess for two players, but every capture causes an explosion.',
    'The explosion removes the capturing piece, the captured piece and every piece other than a pawn on the 4 squares next to the capture square (up, down, left and right: not diagonally), of both sides. Pawns next to the blast survive.',
    'It happens only on the board the capture creates, in space: a time-travel capture explodes on the board it arrives on (often the first board of a new timeline); the board it left and all past boards are untouched.',
    'Kings cannot capture.',
    'You may not make a capture whose explosion would destroy your own king, so kings standing next to each other cannot be blown up by a capture next to both.',
    'A capture that travels to a past board (and so starts a new timeline) explodes there like any other, and it can capture or blow up a king: a king that a time travel could take is in danger, as it would be in check in standard 5D chess.',
    'There is no check or checkmate: you may leave your king attacked. You win by blowing up the enemy king (capturing it explodes it too), on any board of any timeline, active or inactive.',
    'A player with no legal move at all is stalemated: a draw, unless the exiled-kings rule decides it (the side whose kings are all on inactive timelines loses).',
  ],
};
