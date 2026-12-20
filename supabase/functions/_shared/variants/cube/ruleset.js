// Actual 5D Chess: Raumschach's 5x5x5 cube (Ferdinand Maack, 1907) as every board of the 5D
// multiverse. The original game plays on four axes (file, rank, turn, timeline); this one adds
// height, so a move has five: file, rank, level, turn and timeline.
//
// The board: five levels A (White's, at the bottom) to E, each 5x5 (files a-e, ranks 1-5). The
// core sees one tall board: level z, rank r is row y = z * S + r with S = 7, so two empty rows
// (off the board) separate the levels. Every step is then one fixed lattice vector (dx, dr + S dz),
// and a step off a level lands in the gap: a knight's two ranks and a slider's one never wrap into
// the next level. `ray` reads a straight line from the two squares (a vector alone can't tell
// "two ranks" from "one level back and five ranks on").
//
// Pieces, by how many of the five axes they step along at once (as 5D's pieces already are, and
// as Raumschach's): rook one, bishop two, unicorn three, dragon four, queen any; the king one step
// in any of them; the knight two along one axis and one along another. Pawns: White steps one rank
// forward or one level up (Black: back or down), captures one file to the side together with one
// of those, moves across timelines as in 5D, and promotes on the last rank of the top level
// (Black: the first rank of level A). No double step, no en passant, no castling.

const S = 7; // rows per level, with the gap
const N = 5; // cells per side
const LEVELS = 'ABCDE';
const FILES = 'abcde';
const layer = (y) => Math.floor(y / S);
const row = (y) => y % S;
const onBoard = (x, y) => x >= 0 && x < N && y >= 0 && y < N * S - (S - N) && row(y) < N;
/** The lattice square of file x, rank r (0-based), level z. */
const at = (x, r, z) => [x, z * S + r];
const lat = ([dx, dr, dz, dt, dl]) => [dx, dr + S * dz, dt, dl];

// Every step of one unit along any of the five axes (file, rank, level, turn, timeline).
const UNITS = [];
for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) for (let e = -1; e <= 1; e++) {
  if (a || b || c || d || e) UNITS.push([a, b, c, d, e]);
}
const axes = (u) => u.filter((c) => c !== 0).length;
const by = (f) => UNITS.filter((u) => f(axes(u))).map(lat);
const KNIGHT = [];
for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
  if (i === j) continue;
  for (const a of [-2, 2]) for (const b of [-1, 1]) {
    const u = [0, 0, 0, 0, 0];
    u[i] = a; u[j] = b;
    KNIGHT.push(lat(u));
  }
}

/** The unit step and its count along the straight line from (x, y) to (x2, y2) with dt, dl. */
function ray(x, y, x2, y2, dt, dl) {
  const d = [x2 - x, row(y2) - row(y), layer(y2) - layer(y), dt, dl];
  const n = Math.max(...d.map(Math.abs));
  if (!n) return null;
  for (const c of d) if (c !== 0 && Math.abs(c) !== n) return null;
  const [ux, ur, uz, ut, ul] = d.map(Math.sign);
  return [ux, ur + S * uz, ut, ul, n];
}

export const geo = {
  slides: {
    r: by((n) => n === 1),
    b: by((n) => n === 2),
    u: by((n) => n === 3),
    d: by((n) => n === 4),
    q: by(() => true),
    s: by((n) => n <= 2),
  },
  leaps: { n: KNIGHT, k: by(() => true), c: by(() => true) },
  pawn: {
    fwd: [[0, 1], [0, -1]],
    steps: [[[0, 1], [0, S]], [[0, -1], [0, -S]]],
    caps: [[[-1, 1], [1, 1], [-1, S], [1, S]], [[-1, -1], [1, -1], [-1, -S], [1, -S]]],
    home: () => false,
  },
  ray,
};

// Raumschach's start. White: level A rank 1 R N K N R, rank 2 pawns; level B rank 1 B U Q B U,
// rank 2 pawns. Black the same on levels E and D, ranks 5 and 4.
const BACK_A = ['r', 'n', 'k', 'n', 'r'];
const BACK_B = ['b', 'u', 'q', 'b', 'u'];
function setup() {
  const out = [];
  for (let x = 0; x < N; x++) {
    const put = (s, k, r, z) => { const [px, py] = at(x, r, z); out.push({ x: px, y: py, s, k }); };
    put(0, BACK_A[x], 0, 0); put(0, 'p', 1, 0);
    put(0, BACK_B[x], 0, 1); put(0, 'p', 1, 1);
    put(1, BACK_A[x], 4, 4); put(1, 'p', 3, 4);
    put(1, BACK_B[x], 4, 3); put(1, 'p', 3, 3);
  }
  return out;
}

export const cube = {
  id: 'cube',
  width: N,
  height: N * S - (S - N),
  files: FILES,
  onBoard,
  rankOf: (x, y) => row(y) + 1,
  squareName: (x, y) => LEVELS[layer(y)] + FILES[x] + (row(y) + 1),
  /** The board's rank labels: each level's first rank carries the level's letter. */
  rankLabel: (y) => (row(y) === 0 ? LEVELS[layer(y)] + '1' : String(row(y) + 1)),
  geo,
  seats: [
    { name: 'White', letter: 'w', color: '#f0f0f0', fwd: [0, 1], ldir: -1, side: 1 },
    { name: 'Black', letter: 'b', color: '#202020', fwd: [0, -1], ldir: 1, side: -1 },
  ],
  setup,
  // No square start position fits a cube.
  fitsPosition: () => false,
  promotes: (s, x, y) => (s === 0 ? layer(y) === N - 1 && row(y) === N - 1 : layer(y) === 0 && row(y) === 0),
  castling: false,
  enPassant: false,
  pawnTimelineDouble: true,
  check: 'next',
  stalemate: 'exiled',
  teams: null,
  scoring: false,
};

export const ruleset = cube;

export const meta = {
  id: 'cube',
  name: 'Actual 5D Chess',
  players: 2,
  startDesc: '5×5×5 cube, Raumschach\'s start',
  tagline: 'Five real dimensions: every board is a 5x5x5 cube, and pieces travel through its levels, time and timelines.',
  // The rules card: [title, text] (the variants page shows the first three).
  rules: [
    ['The board', 'Every board is a cube of five levels, A at the bottom to E at the top, each 5x5. The original 5D game plays on four axes: file, rank, turn and timeline. This one adds height, for five.'],
    ['Pieces', 'Each piece steps along some of the five axes at once: rooks one, bishops two, unicorns three, queens any number. Kings step one cell in any of those ways. Knights move two along one axis and one along another.'],
    ['Pawns', 'Pawns move one rank forward or one level up (Black: back or down) and capture one file to the side with either step. They cross timelines as in 5D. They promote on the last rank of the top level.'],
    ['Setup', 'Raumschach\'s start (1907): White on levels A and B, Black on D and E. Level A has rook, knight, king, knight, rook; level B has bishop, unicorn, queen, bishop, unicorn; a row of pawns in front of each.'],
    ['Winning', 'Checkmate wins. No castling, no double steps and no en passant. At a stalemate the side whose kings are all on inactive timelines loses; otherwise it is a draw.'],
  ],
};
