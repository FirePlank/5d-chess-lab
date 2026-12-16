// King of the Hill 5D: standard 2-player 5D chess plus the hill, the four centre squares d4, e4,
// d5 and e5 of every board. A king reaches the centre of some board easily in 5D (one step back
// in time from e3 lands on e4 of a new timeline's first board), so standing there is not enough:
// you must hold it. If, when your turn starts, one of your kings stands on a hill square of the
// latest board of an active timeline and you are not in check, you win: the opponent had a whole
// turn to capture it, drive it off or check it, and did not.
//
// Rules decisions:
// - Latest boards only: a past board is history, not a position anyone can still play on.
// - Active timelines only: an inactive timeline does not decide the present (the present skips
//   it, nobody has to move there), so a king parked on one is not "held" against anything; the
//   opponent could not be made to answer it there. It counts again once the timeline is active.
// - Not while in check: a player in check must answer it first, and a checkmated king on the hill
//   loses (checkmate is tested after this hook, so the check test keeps mate stronger than the
//   hill). Checking the hill king, or any of your kings, is a way to stop the hold for a turn.
// - Any latest board, whoever's turn it is there: a board ahead of the present that the opponent
//   could have moved on but left still counts (they had the turn to stop it).

import { classic } from '../classic/ruleset.js';
import { endGame, inCheck, isActive, lineEnd, boardAt, squareName, boardName } from '../core/rules.js';

/** The hill of the standard board: d4, e4, d5, e5 as [x, y] (x = file index, y = rank - 1). */
export const HILL = [[3, 3], [4, 3], [3, 4], [4, 4]];

/** The hill of a board: its centre squares (four on even sizes, fewer on odd ones). */
export function hillOf(rs) {
  const mid = (n) => (n % 2 ? [(n - 1) / 2] : [n / 2 - 1, n / 2]);
  const out = [];
  for (const y of mid(rs.height)) for (const x of mid(rs.width)) out.push([x, y]);
  return out;
}

const onHill = (x, y, rs = { width: 8, height: 8 }) => hillOf(rs).some(([hx, hy]) => hx === x && hy === y);

/** Kings of `seat` on the hill of an active timeline's latest board: [{l, v, x, y}]. */
export function hillKings(st, seat) {
  const out = [];
  for (const line of st.lines.values()) {
    if (!isActive(st, line.l)) continue;
    const v = lineEnd(line);
    const b = boardAt(st, line.l, v);
    for (const [x, y] of hillOf(st.rs)) {
      const pc = b.sq[y * st.rs.width + x];
      if (pc && pc.k === 'k' && pc.s === seat) out.push({ l: line.l, v, x, y });
    }
  }
  return out;
}

const hooks = {
  /** Squares the board marks on every board: the hill. */
  marks: (st) => hillOf(st.rs),
  /** A king of `seat` that held the hill through the opponent's turn wins. */
  turnStart(st, seat) {
    if (st.over || !st.alive[seat]) return;
    const held = hillKings(st, seat);
    if (!held.length || inCheck(st, seat)) return;
    const k = held[0];
    st.vars = { ...st.vars, hill: { seat, l: k.l, v: k.v, sq: squareName(st, k.x, k.y) } };
    endGame(st, [seat], 'hill');
  },
  /** A line under the status: whose king stands on the hill, and what the player to move must do. */
  note(st, seat, names) {
    if (st.over || seat == null) return '';
    for (let s = 0; s < st.rs.seats.length; s++) {
      const k = hillKings(st, s)[0];
      if (!k) continue;
      const where = `${boardName(st, k.l, k.v)}${squareName(st, k.x, k.y)}`;
      if (s !== seat) return `${names[s]}'s king is on the hill at ${where}: capture it, drive it off or give check this turn, or ${names[s]} wins.`;
      return `Your king is on the hill at ${where} but in check: answer the check first.`;
    }
    return '';
  },
};

export const koth = {
  ...classic,
  id: 'koth',
  // The standard game's exiled-kings rule (a stalemated side whose royals are all on inactive
  // timelines loses); games created before exiledFrom draw every stalemate (core's rulesAt).
  stalemate: 'exiled',
  exiledFrom: '2026-12-15T11:10:00Z',
  hooks,
};

export const meta = {
  id: 'koth',
  name: 'King of the Hill 5D',
  players: 2,
  tagline: 'Standard 5D chess, but a king that holds the centre for a round wins.',
  // The rules card: [title, text] (the variants page shows the first three).
  rules: [
    ['The basics', 'Standard 5D chess with check and checkmate, plus a second way to win.'],
    ['The hill', 'The four centre squares of every board: d4, e4, d5 and e5 on a standard board.'],
    ['Winning on the hill', 'If one of your kings is on the hill of a latest board on an active timeline when your turn starts, you win. Reaching it isn\'t enough: you must survive a turn there.'],
    ['Stopping it', 'Your opponent gets one turn to capture the king, drive it off, or check you. A player in check must answer it, and the hill doesn\'t win that turn.'],
    ['What counts', 'Kings on past boards or inactive timelines don\'t count. Time travel copies kings, so a king can reach the hill by jumping to the past.'],
    ['Checkmate', 'Checkmate still wins, even against a king on the hill. Stalemate is a draw unless all of one side\'s kings are on inactive timelines: that side loses.'],
  ],
};

export { onHill };
