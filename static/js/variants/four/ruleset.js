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
  rules: [
    'The 4-player chess cross (14x14 without its corners). Red, Blue, Yellow and Green move in turn, clockwise.',
    'Boards cycle through the four seats; one step back in time is one full round, so pieces only land on boards of their own colour.',
    'You must move on every active timeline whose latest board is the present, as in 5D. Red and Yellow branch to L+, Blue and Green to L−.',
    'Timeline advantage: in free-for-all each player counts their own timelines; your next one is active only while you have made at most one more than the player who has made fewest. In teams each team counts together, as a side in 5D.',
    'King capture: there is no check. You may leave your king where an opponent can take it, and if they take it you are out. An orange arrow warns you of every attack on your king.',
    'Players whose king is captured, who have no legal turn, who resign or who run out of time are out; their pieces turn grey and block.',
    'A player who is out passes every turn on every board, the present and the boards ahead of it alike: with two players left it is 5D chess between them, and a board left ahead of the present by a time travel can be played (and travelled back from) at once.',
    'Pawns promote to a queen on the 8th rank in free-for-all (the middle of the board, marked with a dot) and on the 11th in teams. A promoted queen is worth 1 point when captured.',
    'Free-for-all: captures score 1/3/5/5/9, a king 20, attacking two or three kings at once 5 or 20 (a fork by one piece counts every king it attacks). Teams: the first player out loses for their team.',
    'With two players left, whoever resigns or runs out of time gives the other 20 points (their king), as on chess.com; ahead by 21 or more, you can claim the win.',
  ],
};
