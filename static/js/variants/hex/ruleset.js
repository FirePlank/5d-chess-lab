// Hex 5D: Gliński's hexagonal chess (1949) in the 5D multiverse.
//
// The board: 91 hexagons, files a-l (no j), a1-a6 ... f1-f11 ... l1-l6, flat sides up and down.
// Squares are stored on a lattice: x the file (0-10), y = R + 1 where R = rank - 1 + max(0, x - 5),
// so every direction is one fixed (dx, dy) on the whole board: up (0, 1), up-right (1, 1),
// down-right (1, 0), down (0, -1), down-left (-1, -1), up-left (-1, 0). Rows 0 and 12 are unused
// (the board's box is 11 x 13, which holds regular hexagons).
//
// Pieces in 5D, by how many unit steps they combine: a hex edge step is one, a hex corner step
// (the sum of two edge steps at 60 degrees, Gliński's bishop direction) two, a step in time (T) or
// across timelines (L) one each. Rook: one; bishop: two (a hex corner, an edge step and T or L,
// or T and L); unicorn three, dragon four; queen and king: any. The knight: two steps on one axis
// and one on another (Gliński's twelve on the board, two edge steps and one at 60 degrees). Pawns:
// forward along their file and across timelines; captures forward at 60 degrees on the board and
// forward across timelines with a step in time, as in 5D; the double step from any of their own
// side's pawn cells (Gliński's rule); en passant; promotion on the far end of their file. No
// castling. Stalemate wins for the player who gave it (Gliński scores it 3/4).

const FILES = 'abcdefghikl';
const len = (x) => 11 - Math.abs(x - 5);
const base = (x) => Math.max(0, x - 5);
/** Square (x, y) of file x, rank r (1-based). */
const at = (x, r) => [x, r - 1 + base(x) + 1];
/** The rank (1-based) of square (x, y). */
export const rankOf = (x, y) => y - 1 - base(x) + 1;
const onBoard = (x, y) => {
  if (x < 0 || x > 10) return false;
  const R = y - 1;
  return R >= base(x) && R <= Math.min(10, x + 5);
};

const ORTH = [[0, 1], [1, 1], [1, 0], [0, -1], [-1, -1], [-1, 0]];
const DIAG = ORTH.map((d, i) => { const e = ORTH[(i + 1) % 6]; return [d[0] + e[0], d[1] + e[1]]; });

/** Every vector, with its weight in unit steps (edge 1, corner 2, T 1, L 1). */
const ALL = [];
for (const [sp, w] of [[[0, 0], 0], ...ORTH.map((d) => [d, 1]), ...DIAG.map((d) => [d, 2])]) {
  for (let dt = -1; dt <= 1; dt++) for (let dl = -1; dl <= 1; dl++) {
    const weight = w + Math.abs(dt) + Math.abs(dl);
    if (weight) ALL.push({ d: [sp[0], sp[1], dt, dl], weight });
  }
}
const byWeight = (f) => ALL.filter((a) => f(a.weight)).map((a) => a.d);
// Knight: two unit steps on one axis and one on another. The axes: the six edge directions, T, L.
const AXES = [...ORTH.map(([x, y]) => [x, y, 0, 0]), [0, 0, 1, 0], [0, 0, -1, 0], [0, 0, 0, 1], [0, 0, 0, -1]];
const KNIGHT = [];
{
  const seen = new Set();
  for (let i = 0; i < AXES.length; i++) for (let j = 0; j < AXES.length; j++) {
    const a = AXES[i], b = AXES[j];
    const sa = i < 6, sb = j < 6;
    if (i === j) continue;
    if (sa && sb) {
      // On the board: one at 60 degrees (two apart is a corner step, opposite is going back).
      const diff = (j - i + 6) % 6;
      if (diff !== 1 && diff !== 5) continue;
    } else if (!sa && !sb && (a[2] && b[2] || a[3] && b[3])) continue; // T and T, or L and L
    const d = a.map((c, k) => 2 * c + b[k]);
    const key = d.join();
    if (!seen.has(key)) { seen.add(key); KNIGHT.push(d); }
  }
}

export const geo = {
  slides: {
    r: byWeight((w) => w === 1),
    b: byWeight((w) => w === 2),
    u: byWeight((w) => w === 3),
    d: byWeight((w) => w === 4),
    q: byWeight(() => true),
    s: byWeight((w) => w <= 2),
  },
  leaps: { n: KNIGHT, k: byWeight(() => true), c: byWeight(() => true) },
  pawn: {
    fwd: [[0, 1], [0, -1]],
    // White captures up-left and up-right, Black down-right and down-left.
    caps: [[[-1, 0], [1, 1]], [[1, 0], [-1, -1]]],
    home: (s, x, y) => HOME[s].has(`${x},${y}`),
  },
};

// Gliński's start: White K g1, Q e1, R c1 i1, N d1 h1, B f1 f2 f3, pawns b1 c2 d3 e4 f5 g4 h3 i2
// k1; Black the same mirrored along each file.
const WHITE = [['k', 'g', 1], ['q', 'e', 1], ['r', 'c', 1], ['r', 'i', 1], ['n', 'd', 1], ['n', 'h', 1],
  ['b', 'f', 1], ['b', 'f', 2], ['b', 'f', 3],
  ...[['b', 1], ['c', 2], ['d', 3], ['e', 4], ['f', 5], ['g', 4], ['h', 3], ['i', 2], ['k', 1]].map(([f, r]) => ['p', f, r])];
const HOME = [new Set(), new Set()];
const SETUP = [];
for (const [k, f, r] of WHITE) {
  const x = FILES.indexOf(f);
  const [wx, wy] = at(x, r);
  const [bx, by] = at(x, len(x) + 1 - r);
  SETUP.push({ x: wx, y: wy, s: 0, k }, { x: bx, y: by, s: 1, k });
  if (k === 'p') { HOME[0].add(`${wx},${wy}`); HOME[1].add(`${bx},${by}`); }
}

export const hex = {
  id: 'hex',
  width: 11,
  height: 13,
  files: FILES,
  onBoard,
  rankOf,
  hex: true, // drawn as hexagons (board.js)
  geo,
  seats: [
    { name: 'White', letter: 'w', color: '#f0f0f0', fwd: [0, 1], ldir: -1, side: 1 },
    { name: 'Black', letter: 'b', color: '#202020', fwd: [0, -1], ldir: 1, side: -1 },
  ],
  setup: () => SETUP.map((p) => ({ ...p })),
  // The far end of the pawn's file.
  promotes: (s, x, y) => (s === 0 ? y - 1 === Math.min(10, x + 5) : y - 1 === base(x)),
  castling: false,
  enPassant: true,
  pawnTimelineDouble: true,
  check: 'next',
  stalemate: 'out', // two players: the one who stalemated wins
  teams: null,
  scoring: false,
};

export const ruleset = hex;

export const meta = {
  id: 'hex',
  name: 'Hex 5D',
  players: 2,
  startDesc: '91 hexagons, Gliński\'s start',
  tagline: 'Gliński\'s hexagonal chess on 91 hexagons, travelling through time and timelines.',
  // The rules card: [title, text] (the variants page shows the first three).
  rules: [
    ['The board', 'A hexagonal board of 91 cells in three colours, files a to l without j. Each side has a king, queen, two rooks, two knights, three bishops (one per colour) and nine pawns.'],
    ['Pieces', 'Rooks move through the six edges of a cell, bishops through its six corners (keeping their colour on a board), queens both. The king steps one cell in any of those twelve directions. Knights jump two cells straight, then one more at 60°.'],
    ['Through time', 'As in 5D chess, pieces combine steps in space, time and timelines. A step in time or across timelines counts as one; on the board an edge step counts as one and a corner step as two. Rooks move one unit per step, bishops two (so a bishop can change colour by travelling), queens and kings either. Knights jump two along one axis and one along another.'],
    ['Pawns', 'Pawns move one cell forward (two from their starting cells) and capture one cell forward at 60°. Across timelines they move and capture as in 5D. En passant applies, and they promote to a queen at the end of their file.'],
    ['Winning', 'No castling. Checkmate wins, and so does stalemating your opponent.'],
  ],
};
