// Four-player 5D chess (docs/design/four_player_5d.md): the 4-player chess cross, Red, Blue,
// Yellow and Green clockwise, free-for-all with points or Teams (opposite seats).

const ARMY = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];

export const four = {
  id: 'four',
  width: 14,
  height: 14,
  files: 'abcdefghijklmn',
  onBoard: (x, y) => !((x < 3 || x > 10) && (y < 3 || y > 10)),
  seats: [
    { name: 'Red', letter: 'r', color: '#bf3b43', fwd: [0, 1], ldir: -1, side: 1 },
    { name: 'Blue', letter: 'b', color: '#4185bf', fwd: [1, 0], ldir: 1, side: -1 },
    { name: 'Yellow', letter: 'y', color: '#c09526', fwd: [0, -1], ldir: -1, side: 1 },
    { name: 'Green', letter: 'g', color: '#4e9161', fwd: [-1, 0], ldir: 1, side: -1 },
  ],
  /** Each army R N B Q K B N R from its owner's left: Qg1 Kh1, Qa8 Ka7, Qh14 Kg14, Qn7 Kn8. */
  setup() {
    const out = [];
    for (let i = 0; i < 8; i++) {
      out.push({ x: 3 + i, y: 0, s: 0, k: ARMY[i] }, { x: 3 + i, y: 1, s: 0, k: 'p' });
      out.push({ x: 0, y: 10 - i, s: 1, k: ARMY[i] }, { x: 1, y: 10 - i, s: 1, k: 'p' });
      out.push({ x: 10 - i, y: 13, s: 2, k: ARMY[i] }, { x: 10 - i, y: 12, s: 2, k: 'p' });
      out.push({ x: 13, y: 3 + i, s: 3, k: ARMY[i] }, { x: 12, y: 3 + i, s: 3, k: 'p' });
    }
    return out;
  },
  /** As chess.com's: the 8th rank from the seat's own side in free-for-all, the 11th in teams. */
  promotes: (s, x, y, mode) => {
    const r = mode === 'teams' ? 11 : 8;
    return s === 0 ? y === r - 1 : s === 1 ? x === r - 1 : s === 2 ? y === 14 - r : x === 14 - r;
  },
  /** The rank where pawns promote, for the board's dots: rank r from each seat's side. */
  promoRank: (mode) => (mode === 'teams' ? 11 : 8),
  castling: true,
  // King capture: no check rule; a king left where an opponent can take it may be taken, and its
  // player is out. Games created before kingCaptureFrom keep chess.com's check rule ('all': a
  // turn may not leave a king any opponent could take before your next turn), and those before
  // checkAllFrom check by the next player only (rules.js rulesAt).
  check: 'none',
  kingCaptureFrom: '2026-12-16T19:30:00Z',
  // The legal-turn search's node budget (rules.js SEARCH_BUDGET is 40000): a seat in check with
  // many timelines took 3.3 s at 40000 nodes, past the server's CPU limit (game TMggU6).
  searchBudget: 6000,
  // Games created before this keep the earlier rule (check by the next player only).
  checkAllFrom: '2026-12-13T19:00:00Z',
  stalemate: 'out',
  teams: [0, 1, 0, 1],
  // Free-for-all: each seat counts its own timelines (teams: each team, as a side).
  seatLines: true,
  // Free-for-all games created before this count timelines by side (their records replay so).
  seatLinesFrom: '2026-12-13T17:45:00Z',
  scoring: true,
  // As chess.com's: a checkmate is the work of the latest player to move whose piece checks the
  // king (not the first checker after the mated seat); games created before keep the old credit.
  mateByMover: true,
  mateByMoverFrom: '2026-12-14T13:00:00Z',
};

export const meta = {
  id: 'four',
  name: '4-player 5D',
  players: 4,
  modes: [{ id: 'ffa', name: 'Free-for-all', note: 'Everyone for themselves; points decide.' }, { id: 'teams', name: 'Teams', note: 'Red and Yellow against Blue and Green.' }],
  tagline: 'Four armies on the 4-player chess cross, all travelling through the same multiverse.',
  // The rules card: [title, text] (the variants page shows the first three).
  rules: [
    ['The board', 'The 4-player chess cross: a 14×14 board without its corners. Red, Blue, Yellow and Green take turns clockwise.'],
    ['Time', 'Boards cycle through the four colours, so one step back in time is a full round, and a piece only lands on boards of its own colour.'],
    ['Moving', 'As in 5D, move on every active timeline whose latest board is the present. Red and Yellow make new timelines upwards (L+), Blue and Green downwards (L−).'],
    ['No check', 'You can leave your king attacked, and if an opponent takes it you\'re out. Orange arrows show every attack on your king.'],
    ['Out', 'A player whose king is taken, who has no legal turn, resigns or runs out of time is out. Their pieces turn grey: they block and can be captured but never move.'],
    ['Timelines', 'In free-for-all each player counts their own: your next timeline is active only while you\'ve made at most one more than whoever has made fewest. In teams each team counts together.'],
    ['Promotion', 'Pawns promote to a queen on the 8th rank in free-for-all (the middle, marked with a dot) and on the 11th in teams.'],
    ['Points (free-for-all)', 'Captures score pawn 1, knight 3, bishop 5, rook 5, queen 9, promoted queen 1, king 20. Attacking two kings at once scores 5, three 20. The most points wins.'],
    ['Last two', 'With two players left, resigning or losing on time gives your opponent 20 points. Ahead by 21 or more, you can claim the win.'],
    ['Teams', 'Red and Yellow against Blue and Green. The first player out loses for their team.'],
  ],
};
