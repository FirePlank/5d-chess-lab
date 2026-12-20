// The rule-variant core: 5D chess for any number of seats on any board shape, in plain JS (no
// DOM: pages, tests and online checks all import it). A variant is a ruleset object (see
// docs/design/rule_variants.md): its seats, board, setup and rule switches, plus optional hooks.
// The Kairos engine (wasm) plays and checks the standard rules; this core is for the variants
// that change them.
//
// Model: the board at index v of a timeline belongs to seat v % N (N seats); one step in time (T)
// is one full round, N boards, so a piece only ever lands on boards of its own seat, as in
// 2-player 5D. Positions are immutable: every change returns a new one sharing what did not
// change (undo is a stack, replay a fold).
//
// Ruleset fields (see variants/four/ruleset.js for a full one):
//   id, width, height, files ('abc...'), onBoard(x, y)?, setup() -> [{x, y, s, k}]
//   seats: [{name, letter, color, fwd: [dx, dy], ldir, side}]  (pawn directions; branch side +1/-1)
//   promotes(seat, x, y, mode), castling, check: 'next' | 'none', stalemate: 'draw' | 'out' | 'win' | 'exiled',
//   enPassant (on the same board, 2-player 5D's rule), pawnTimelineDouble (an unmoved pawn may
//   step two timelines, through an empty square, as in 2-player 5D),
//   teams: [team per seat] | null (used in mode 'teams'), scoring: bool (FFA points)
//   hooks (optional): afterMove(st, m, created) mutates the new position, e.g. asks for a
//     placement by pushing to st.pending; placeOptions(st) -> [[l, v, x, y]];
//     place(st, [l, v, x, y]) -> new position (st.pending shifted); passable(st, pc) for pieces
//     that are neither capturable nor movable (the duck: pc.s === -1).
//   onCapture(st, m, created): runs before the core scores a capture (Atomic's explosion).
//   filterMove(st, m) -> bool: drop moves the variant forbids (Atomic: kings never capture).
//   extraMoves(st, seat) -> [{from: null, to: [l, v, x, y], drop: kind, cap: null}]: moves
//     that are not a piece's (Crazyhouse drops onto the seat's latest boards). A drop is that
//     board's move; afterMove sees m.drop.
//   turnOk(st, seat) -> bool: whether the turn built so far may be submitted (Drawback 5D: a
//     turn that must include a capture); turnText(st, seat) says why not.
//   turnStart(st, seat) mutates the position at the start of `seat`'s turn and may end the
//     game (Drawback 5D: the losses its drawbacks name).
//   castOptions(st, seat) -> [{spell, at: [l, v, x, y], dest?: [l, v, x, y]}]: spells `seat`
//     may cast now (Spell 5D); cast(st, c) -> the new position (a spell either acts on a latest
//     board as its move, appending the board, or changes only st.vars); castText(st, c) its
//     notation. A cast is recorded as [...at, ...dest?, '@spell']. Spells are never part of the
//     legal-turn search: they are always optional.
//   geo (optional): the board's own geometry (Hex 5D): {slides: {kind: [[dx, dy, dt, dl]...]},
//     leaps: {kind: [...]}, pawn: {fwd: [[dx, dy] per seat], caps: [[[dx, dy], ...] per seat],
//     home(seat, x, y) -> may step two, steps?: [[[dx, dy], ...] per seat] (pawns that move
//     forward in more than one direction, Actual 5D Chess: forward and up; no double step)},
//     ray?(x, y, x2, y2, dt, dl) -> [ux, uy, ut, ul, n] | null (the unit step and count of a
//     straight line between two squares, for a lattice where a vector's (dx, dy) alone does not
//     tell its direction: layers stacked in y)}; vectors are in the ruleset's (x, y), t in rounds.
//     Without it pieces move on the square grid. rankOf(x, y) (optional) names a square's rank;
//     squareName(x, y) (optional) the whole square's name (a layer, a file and a rank).
//   st.vars: the variant's own state (Crazyhouse hands), copied shallowly with the position:
//     replace what you change, never mutate it in place.
//   Helpers for hooks: removeAt, killRoyal, endGame (below).

/**
 * Default node budget of the legal-turn search (past it a legal turn is assumed). A ruleset may
 * set its own (rs.searchBudget): four players' nodes cost ~10x two players' (each tests three
 * opponents' captures), and the server checks every turn within its CPU limit (2 s).
 */
export const SEARCH_BUDGET = 40000;
/** FFA points for capturing a living player's piece; a royal is worth 20. */
export const VALUES = { p: 1, n: 3, b: 5, r: 5, q: 9, k: 20, c: 3, u: 4, d: 4, s: 8 };
const MATE_POINTS = 20;
const STALEMATE_POINTS = 20;
const MULTI_CHECK = [0, 0, 5, 20];

// Movement vectors in (x, y, t, l), t in full rounds.
const ALL = [];
for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dt = -1; dt <= 1; dt++) for (let dl = -1; dl <= 1; dl++) {
  if (dx || dy || dt || dl) ALL.push([dx, dy, dt, dl]);
}
const nonzero = (d) => d.filter((c) => c !== 0).length;
const ROOK = ALL.filter((d) => nonzero(d) === 1);
const BISHOP = ALL.filter((d) => nonzero(d) === 2);
const QUEEN = ALL;
const KNIGHT = [];
for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
  if (a === b) continue;
  for (const sa of [-2, 2]) for (const sb of [-1, 1]) {
    const d = [0, 0, 0, 0];
    d[a] = sa; d[b] = sb;
    KNIGHT.push(d);
  }
}
// The 2-player sets' extra pieces: unicorn (three axes at once), dragon (four), princess (rook or
// bishop), commoner (a king that is not royal).
const SLIDES = { r: ROOK, b: BISHOP, q: QUEEN, u: ALL.filter((d) => nonzero(d) === 3), d: ALL.filter((d) => nonzero(d) === 4), s: ROOK.concat(BISHOP) };
/** Piece kinds the core plays (a start position with others is not offered). */
export const KINDS = 'pnbrqkcuds';

// ------------------------------------------------------------------ geometry

export const seatCount = (st) => st.rs.seats.length;
export const seatOf = (st, v) => { const n = st.rs.seats.length; return ((v % n) + n) % n; };
/** Turn number (1-based) of board index v. */
export const turnOf = (st, v) => Math.floor(v / st.rs.seats.length) + 1;
export const onBoard = (st, x, y) => x >= 0 && y >= 0 && x < st.rs.width && y < st.rs.height && (!st.rs.onBoard || st.rs.onBoard(x, y));
export const sqIndex = (st, x, y) => y * st.rs.width + x;
export const partners = (st, a, b) => !!st.teams && st.teams[a] === st.teams[b];
const step = (st) => st.rs.seats.length;

// ------------------------------------------------------------------ positions

/** A new game: mode 'ffa' (everyone for themselves) or 'teams' (when the ruleset has teams). */
export function initialState(rs, mode = 'ffa') {
  const n = rs.seats.length;
  const sq = new Array(rs.width * rs.height).fill(null);
  if (!rs.start) for (const p of rs.setup()) sq[p.y * rs.width + p.x] = { s: p.s, k: p.k, m: !!p.m, pr: false };
  const lines = new Map();
  if (rs.start) {
    // A start position (see positions.js): boards [{l, v, sq}], consecutive on each timeline.
    for (const b of [...rs.start].sort((p, q) => p.v - q.v)) {
      const line = lines.get(b.l);
      const board = { sq: b.sq.map((p) => p && { ...p }), mv: null, pass: false };
      if (!line) lines.set(b.l, { l: b.l, start: b.v, boards: [board], creator: -1, parent: null, branchV: null });
      else line.boards.push(board);
    }
  } else lines.set(0, { l: 0, start: 0, boards: [{ sq, mv: null, pass: false }], creator: -1, parent: null, branchV: null });
  const ls = [...lines.keys()];
  const teams = mode === 'teams' && rs.teams ? rs.teams.slice() : null;
  return {
    rs,
    mode: teams ? 'teams' : 'ffa',
    teams,
    scoring: !!rs.scoring && !teams,
    lines,
    lmin: Math.min(...ls),
    lmax: Math.max(...ls),
    alive: new Array(n).fill(true),
    points: new Array(n).fill(0),
    outOrder: new Array(n).fill(0), // 1 for the first player out, 2 for the next...
    outs: 0,
    over: null,
    events: [],
    pending: [], // placements a hook asks for before the next move or the submit
    vars: rs.initVars ? rs.initVars(n) : {},
  };
}

function cloneState(st) {
  return { ...st, lines: new Map(st.lines), alive: st.alive.slice(), points: st.points.slice(), outOrder: st.outOrder.slice(), events: st.events.slice(), pending: st.pending.slice(), vars: { ...st.vars } };
}
export { cloneState };

export const lineEnd = (line) => line.start + line.boards.length - 1;

export function boardAt(st, l, v) {
  const line = st.lines.get(l);
  if (!line || v < line.start) return null;
  return line.boards[v - line.start] || null;
}

export function pieceAt(st, l, v, x, y) {
  const b = boardAt(st, l, v);
  return b && onBoard(st, x, y) ? b.sq[sqIndex(st, x, y)] : undefined;
}

/** The active timelines' range: 2-player 5D's rule, per side. */
export function activeRange(st) {
  return rangeOf(st.lmin, st.lmax, st.rs.even);
}
/**
 * Active timelines: each side's beyond the other's count plus one are inactive. With `even`
 * (positions that start with timelines -0 and +0) -0 is stored as -1, -1 as -2 and so on.
 */
function rangeOf(lmin, lmax, even = false) {
  if (even) {
    const p = lmax, n = -lmin - 1;
    return [-1 - Math.min(n, p + 1), Math.min(p, n + 1)];
  }
  const p = lmax, n = -lmin;
  return [-Math.min(n, p + 1), Math.min(p, n + 1)];
}

/** Whether each seat has its own timeline count (4-player free-for-all), not its side's. */
const seatLines = (st) => !!st.rs.seatLines && !st.teams;

/**
 * The active timelines (a Set of l). By side (2 players, teams): each side's timelines beyond the
 * other side's count plus one are inactive. By seat (free-for-all): a seat's own k-th timeline is
 * active while k is at most the fewest any other living seat has made, plus one; the timelines
 * the game starts with always are. `extra`: a timeline {l, creator} as if it were made.
 */
function activeSet(st, extra = null) {
  if (!seatLines(st)) {
    const lmin = extra ? Math.min(st.lmin, extra.l) : st.lmin, lmax = extra ? Math.max(st.lmax, extra.l) : st.lmax;
    const [a, b] = rangeOf(lmin, lmax, st.rs.even);
    const out = new Set();
    for (let l = a; l <= b; l++) if (st.lines.has(l) || (extra && extra.l === l)) out.add(l);
    return out;
  }
  const out = new Set(), by = new Map();
  const add = (l, c) => {
    if (c < 0) { out.add(l); return; }
    if (!by.has(c)) by.set(c, []);
    by.get(c).push(l);
  };
  for (const line of st.lines.values()) add(line.l, line.creator);
  if (extra) add(extra.l, extra.creator);
  const count = (s) => (by.get(s) || []).length;
  for (const [c, ls] of by) {
    // In the order made: away from 0 on the seat's side.
    ls.sort((a, b) => Math.abs(a) - Math.abs(b));
    let fewest = Infinity;
    for (let t = 0; t < st.alive.length; t++) if (t !== c && st.alive[t]) fewest = Math.min(fewest, count(t));
    ls.forEach((l, i) => { if (i + 1 <= fewest + 1) out.add(l); });
  }
  return out;
}

// activeSet of a position, kept while its timelines and living seats stay the same.
const ACTIVE = new WeakMap();
function active(st) {
  const key = `${st.lines.size}|${st.alive}`;
  const c = ACTIVE.get(st.lines);
  if (c && c.key === key) return c.set;
  const set = activeSet(st);
  ACTIVE.set(st.lines, { key, set });
  return set;
}

export function isActive(st, l) {
  return active(st).has(l);
}

/**
 * Timeline advantage, as the standard game's side panel shows it: `bySeat` (free-for-all: each
 * seat's own timelines made, and whether its next one would be active), or by side (`plus`: the
 * timelines made on the +L side, White's; `minus`: on the -L side), plus how many timelines are
 * inactive and the present's turn.
 */
export function timelineCounts(st) {
  const act = active(st);
  const inactive = [...st.lines.keys()].filter((l) => !act.has(l)).length;
  const present = turnOf(st, presentV(st));
  if (seatLines(st)) {
    const count = st.alive.map(() => 0);
    for (const line of st.lines.values()) if (line.creator >= 0) count[line.creator]++;
    const bySeat = count.map((c, s) => {
      let fewest = Infinity;
      for (let t = 0; t < count.length; t++) if (t !== s && st.alive[t]) fewest = Math.min(fewest, count[t]);
      return { made: c, nextActive: c <= fewest };
    });
    return { bySeat, inactive, present };
  }
  let imin = Infinity, imax = -Infinity;
  for (const line of st.lines.values()) if (line.creator < 0) { imin = Math.min(imin, line.l); imax = Math.max(imax, line.l); }
  if (imin === Infinity) imin = imax = 0;
  return { plus: Math.max(0, st.lmax - imax), minus: Math.max(0, imin - st.lmin), inactive, present };
}

/** The present: the earliest latest board among the active timelines. */
export function presentV(st) {
  let p = Infinity;
  for (const l of active(st)) {
    const line = st.lines.get(l);
    if (line) p = Math.min(p, lineEnd(line));
  }
  return p;
}

/** The seat to move: the present's owner. */
export const toMove = (st) => seatOf(st, presentV(st));

/** Timelines whose latest board belongs to `seat`: those it must play and those it may. */
export function playable(st, seat) {
  const pv = presentV(st);
  const must = [], may = [];
  for (const line of st.lines.values()) {
    const e = lineEnd(line);
    if (seatOf(st, e) !== seat) continue;
    (e === pv && isActive(st, line.l) ? must : may).push(line.l);
  }
  must.sort((a, b) => a - b);
  may.sort((a, b) => a - b);
  return { must, may };
}

// ------------------------------------------------------------------ moves

/** Whether seat `s` may capture piece `pc`: anyone's but its own, its partner's and neutral pieces. */
function capturable(st, s, pc) {
  return pc.s >= 0 && pc.s !== s && !partners(st, s, pc.s);
}

/**
 * The moves of the piece at (l, v, x, y), whose seat is to move on that board, onto boards it may
 * reach: its own seat's boards (the latest of a timeline, or a past one, which branches).
 * `proj`: no castling (attack tests). Each move: {from: [l, v, x, y], to: [l, v, x, y], cap, castle}.
 */
export function pieceMoves(st, l, v, x, y, proj = false, out = []) {
  const b = boardAt(st, l, v);
  const pc = b && b.sq[sqIndex(st, x, y)];
  if (!pc || pc.s < 0) return out;
  const s = pc.s;
  const T = step(st);
  const from = [l, v, x, y];
  // What is at a point: undefined off the multiverse, null empty, else the piece.
  const at = (l2, v2, x2, y2) => {
    if (!onBoard(st, x2, y2)) return undefined;
    const b2 = boardAt(st, l2, v2);
    if (!b2) return undefined;
    return b2.sq[sqIndex(st, x2, y2)];
  };
  const add = (l2, v2, x2, y2, cap) => out.push({ from, to: [l2, v2, x2, y2], cap });
  const k = pc.k;
  if (st.rs.geo) return geoMoves(st, st.rs.geo, b, pc, from, at, add, out);
  if (k === 'p') {
    const [fx, fy] = st.rs.seats[s].fwd;
    // Spatial: one or two forward, captures diagonally forward.
    let p1 = at(l, v, x + fx, y + fy);
    if (p1 === null) {
      add(l, v, x + fx, y + fy, null);
      if (!pc.m && at(l, v, x + 2 * fx, y + 2 * fy) === null) add(l, v, x + 2 * fx, y + 2 * fy, null);
    }
    for (const side of [-1, 1]) {
      const cx = x + fx + (fx === 0 ? side : 0), cy = y + fy + (fy === 0 ? side : 0);
      const q = at(l, v, cx, cy);
      if (q && capturable(st, s, q)) add(l, v, cx, cy, q);
    }
    // En passant (rs.enPassant): an enemy pawn beside this one that has just made a double
    // step on this timeline (the board before this one had it unmoved two squares ahead, and
    // the square it crossed empty) is taken on the square it crossed.
    if (st.rs.enPassant) {
      const prev = boardAt(st, l, v - 1);
      if (prev) {
        for (const side of [-1, 1]) {
          const ax = x + (fx === 0 ? side : 0), ay = y + (fy === 0 ? side : 0);
          const q = at(l, v, ax, ay);
          if (!q || q.k !== 'p' || !capturable(st, s, q)) continue;
          const tx = ax + fx, ty = ay + fy, ox = ax + 2 * fx, oy = ay + 2 * fy;
          if (!onBoard(st, ox, oy) || at(l, v, tx, ty) !== null || at(l, v, ox, oy) !== null) continue;
          const pq = prev.sq[sqIndex(st, ax, ay)], pt = prev.sq[sqIndex(st, tx, ty)], po = prev.sq[sqIndex(st, ox, oy)];
          if (pq || pt || !po || po.k !== 'p' || po.m || po.s !== q.s) continue;
          out.push({ from, to: [l, v, tx, ty], cap: q, ep: [ax, ay] });
        }
      }
    }
    // Through timelines: one forward (two from the start with rs.pawnTimelineDouble, through an
    // empty square), captures one forward and one step in time.
    const dl = st.rs.seats[s].ldir;
    p1 = at(l + dl, v, x, y);
    if (p1 === null) {
      add(l + dl, v, x, y, null);
      if (!pc.m && st.rs.pawnTimelineDouble && at(l + 2 * dl, v, x, y) === null) add(l + 2 * dl, v, x, y, null);
    }
    for (const dt of [-1, 1]) {
      const q = at(l + dl, v + T * dt, x, y);
      if (q && capturable(st, s, q)) add(l + dl, v + T * dt, x, y, q);
    }
    return out;
  }
  if (k === 'n' || k === 'k' || k === 'c') {
    const vecs = k === 'n' ? KNIGHT : QUEEN;
    for (const [dx, dy, dt, dl] of vecs) {
      const q = at(l + dl, v + T * dt, x + dx, y + dy);
      if (q === undefined) continue;
      if (q === null) add(l + dl, v + T * dt, x + dx, y + dy, null);
      else if (capturable(st, s, q)) add(l + dl, v + T * dt, x + dx, y + dy, q);
    }
    if (k === 'k' && !pc.m && !proj && st.rs.castling) castles(st, b, l, v, x, y, s, out);
    return out;
  }
  for (const [dx, dy, dt, dl] of SLIDES[k] || []) {
    for (let i = 1; ; i++) {
      const q = at(l + dl * i, v + T * dt * i, x + dx * i, y + dy * i);
      if (q === undefined) break;
      if (q === null) { add(l + dl * i, v + T * dt * i, x + dx * i, y + dy * i, null); continue; }
      if (capturable(st, s, q)) add(l + dl * i, v + T * dt * i, x + dx * i, y + dy * i, q);
      break;
    }
  }
  return out;
}

/** pieceMoves on a board with its own geometry (rs.geo: Hex 5D). */
function geoMoves(st, G, b, pc, from, at, add, out) {
  const [l, v, x, y] = from;
  const s = pc.s, k = pc.k, T = step(st);
  const take = (l2, v2, x2, y2) => {
    const q = at(l2, v2, x2, y2);
    if (q === undefined) return false;
    if (q === null) { add(l2, v2, x2, y2, null); return true; }
    if (capturable(st, s, q)) add(l2, v2, x2, y2, q);
    return false;
  };
  if (k === 'p') {
    if (G.pawn.steps) {
      for (const [fx, fy] of G.pawn.steps[s]) if (at(l, v, x + fx, y + fy) === null) add(l, v, x + fx, y + fy, null);
    } else {
      const [fx, fy] = G.pawn.fwd[s];
      if (at(l, v, x + fx, y + fy) === null) {
        add(l, v, x + fx, y + fy, null);
        if (G.pawn.home(s, x, y) && at(l, v, x + 2 * fx, y + 2 * fy) === null) add(l, v, x + 2 * fx, y + 2 * fy, null);
      }
    }
    for (const [cx, cy] of G.pawn.caps[s]) {
      const q = at(l, v, x + cx, y + cy);
      if (q && capturable(st, s, q)) add(l, v, x + cx, y + cy, q);
    }
    // En passant: an enemy pawn that has just stepped two over one of this pawn's capture
    // squares (the board before had it two back, unmoved, and that square empty) is taken there.
    const prev = st.rs.enPassant ? boardAt(st, l, v - 1) : null;
    if (prev) {
      for (const [cx, cy] of G.pawn.caps[s]) {
        const tx = x + cx, ty = y + cy;
        if (at(l, v, tx, ty) !== null) continue;
        for (let e = 0; e < G.pawn.fwd.length; e++) {
          if (e === s || !capturable(st, s, { s: e })) continue;
          const [ex, ey] = G.pawn.fwd[e];
          const ax = tx + ex, ay = ty + ey, ox = tx - ex, oy = ty - ey;
          const q = at(l, v, ax, ay);
          if (!q || q.k !== 'p' || q.s !== e || !onBoard(st, ox, oy)) continue;
          const po = prev.sq[sqIndex(st, ox, oy)], pq = prev.sq[sqIndex(st, ax, ay)];
          if (!po || po.k !== 'p' || po.s !== e || pq || prev.sq[sqIndex(st, tx, ty)] || at(l, v, ox, oy) !== null) continue;
          out.push({ from, to: [l, v, tx, ty], cap: q, ep: [ax, ay] });
        }
      }
    }
    // Through timelines, as 2-player 5D: one forward, captures forward and a step in time.
    const dl = st.rs.seats[s].ldir;
    if (at(l + dl, v, x, y) === null) {
      add(l + dl, v, x, y, null);
      if (!pc.m && st.rs.pawnTimelineDouble && at(l + 2 * dl, v, x, y) === null) add(l + 2 * dl, v, x, y, null);
    }
    for (const dt of [-1, 1]) {
      const q = at(l + dl, v + T * dt, x, y);
      if (q && capturable(st, s, q)) add(l + dl, v + T * dt, x, y, q);
    }
    return out;
  }
  if (G.leaps[k]) {
    for (const [dx, dy, dt, dl] of G.leaps[k]) take(l + dl, v + T * dt, x + dx, y + dy);
    return out;
  }
  for (const [dx, dy, dt, dl] of G.slides[k] || []) {
    for (let i = 1; take(l + dl * i, v + T * dt * i, x + dx * i, y + dy * i); i++);
  }
  return out;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/** Per geometry: each kind's vectors as a set of keys, for `reaches`. */
const GEO_SETS = new WeakMap();
function geoSets(G) {
  let g = GEO_SETS.get(G);
  if (!g) {
    g = {};
    for (const [k, vs] of Object.entries({ ...G.slides, ...G.leaps })) g[k] = new Set(vs.map((d) => d.join()));
    GEO_SETS.set(G, g);
  }
  return g;
}

/** `reaches` on a board with its own geometry. */
function geoReaches(st, G, l, v, x, y, pc, t, dx, dy, dt, dl) {
  if (!capturable(st, pc.s, t.pc)) return false;
  const k = pc.k;
  if (k === 'p') {
    if (dt === 0 && dl === 0) return G.pawn.caps[pc.s].some(([cx, cy]) => cx === dx && cy === dy);
    return dx === 0 && dy === 0 && dl === st.rs.seats[pc.s].ldir && Math.abs(dt) === 1;
  }
  const sets = geoSets(G);
  if (G.leaps[k]) return sets[k].has(`${dx},${dy},${dt},${dl}`);
  if (!sets[k]) return false;
  let n, ux, uy, ut, ul;
  if (G.ray) {
    const r = G.ray(x, y, t.x, t.y, dt, dl);
    if (!r) return false;
    [ux, uy, ut, ul, n] = r;
  } else {
    n = gcd(gcd(Math.abs(dx), Math.abs(dy)), gcd(Math.abs(dt), Math.abs(dl)));
    ux = dx / n; uy = dy / n; ut = dt / n; ul = dl / n;
  }
  if (!sets[k].has(`${ux},${uy},${ut},${ul}`)) return false;
  const T = step(st);
  for (let i = 1; i < n; i++) {
    const x2 = x + ux * i, y2 = y + uy * i;
    if (!onBoard(st, x2, y2)) return false;
    const b2 = boardAt(st, l + ul * i, v + T * ut * i);
    if (!b2 || b2.sq[sqIndex(st, x2, y2)]) return false;
  }
  return true;
}

/** Castling along the back line (the axis across the seat's pawn direction). */
function castles(st, b, l, v, x, y, s, out) {
  const alongX = st.rs.seats[s].fwd[0] === 0;
  for (const d of [-1, 1]) {
    let i = 1;
    for (; ; i++) {
      const cx = alongX ? x + d * i : x, cy = alongX ? y : y + d * i;
      if (!onBoard(st, cx, cy)) { i = 0; break; }
      if (b.sq[sqIndex(st, cx, cy)]) break;
    }
    if (i < 2) continue; // the rook at least two squares away (with one square between, the king lands on it)
    const rx = alongX ? x + d * i : x, ry = alongX ? y : y + d * i;
    const rook = b.sq[sqIndex(st, rx, ry)];
    if (!rook || rook.k !== 'r' || rook.s !== s || rook.m) continue;
    let safe = true;
    if (st.rs.check !== 'none') {
      for (let j = 0; j <= 2 && safe; j++) {
        if (squareAttacked(st, b, alongX ? x + d * j : x, alongX ? y : y + d * j, s)) safe = false;
      }
    }
    if (!safe) continue;
    const kx = alongX ? x + 2 * d : x, ky = alongX ? y : y + 2 * d;
    out.push({ from: [l, v, x, y], to: [l, v, kx, ky], cap: null, castle: { from: [rx, ry], to: [alongX ? x + d : x, alongX ? y : y + d] } });
  }
}

/** Whether square (x, y) of board `b` is attacked on that board by a living opponent of `s`. */
export function squareAttacked(st, b, x, y, s) {
  const w = st.rs.width;
  for (let i = 0; i < b.sq.length; i++) {
    const pc = b.sq[i];
    if (!pc || pc.s < 0 || !st.alive[pc.s] || !capturable(st, pc.s, { s })) continue;
    const px = i % w, py = (i - px) / w;
    if (attacksOnBoard(st, b, pc, px, py, x, y)) return true;
  }
  return false;
}

/** Whether piece `pc` at (px, py) attacks (x, y) on board `b` (spatially). */
function attacksOnBoard(st, b, pc, px, py, x, y) {
  const dx = x - px, dy = y - py;
  if (!dx && !dy) return false;
  const ax = Math.abs(dx), ay = Math.abs(dy);
  switch (pc.k) {
    case 'p': {
      const [fx, fy] = st.rs.seats[pc.s].fwd;
      if (fx === 0) return dy === fy && ax === 1;
      return dx === fx && ay === 1;
    }
    case 'n': return (ax === 1 && ay === 2) || (ax === 2 && ay === 1);
    case 'k': case 'c': return ax <= 1 && ay <= 1;
    case 'r': case 'b': case 'q': case 's': {
      const straight = ax === 0 || ay === 0, diag = ax === ay;
      if (pc.k === 'r' && !straight) return false;
      if (pc.k === 'b' && !diag) return false;
      if ((pc.k === 'q' || pc.k === 's') && !straight && !diag) return false;
      const sx = Math.sign(dx), sy = Math.sign(dy);
      for (let i = 1; i < Math.max(ax, ay); i++) if (b.sq[sqIndex(st, px + sx * i, py + sy * i)]) return false;
      return true;
    }
    default: return false;
  }
}

/** Every move of `seat` from the boards it may play now (the latest boards of its seat). */
export function seatMoves(st, seat, filter) {
  const out = [];
  if (!st.alive[seat] || st.over || st.pending.length) return out;
  const w = st.rs.width;
  for (const line of st.lines.values()) {
    const e = lineEnd(line);
    if (seatOf(st, e) !== seat) continue;
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < b.sq.length; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== seat) continue;
      const x = i % w, y = (i - x) / w;
      for (const m of pieceMoves(st, line.l, e, x, y)) if (allowed(st, m) && (!filter || filter(m))) out.push(m);
    }
  }
  const h = st.rs.hooks;
  if (h && h.extraMoves) for (const m of h.extraMoves(st, seat)) if (!filter || filter(m)) out.push(m);
  return out;
}

const allowed = (st, m) => !st.rs.hooks || !st.rs.hooks.filterMove || st.rs.hooks.filterMove(st, m);

/** The spells `seat` may cast now (Spell 5D), each {spell, at, dest?}; `filter` picks some. */
export function castOptions(st, seat, filter) {
  const h = st.rs.hooks;
  if (!h || !h.castOptions || st.over || st.pending.length || !st.alive[seat]) return [];
  const all = h.castOptions(st, seat);
  return filter ? all.filter(filter) : all;
}

const samePt = (a, b) => !!a && !!b && a.length === b.length && a.every((c, i) => c === b[i]);
/** Whether record entry r is a spell: its last entry '@name'. */
export const isCastRecord = (r) => typeof r[r.length - 1] === 'string' && r[r.length - 1][0] === '@';
/** The cast of `seat` a record entry names, or null. */
export function findCast(st, seat, r) {
  const spell = r[r.length - 1].slice(1), at = r.slice(0, 4), dest = r.length === 9 ? r.slice(4, 8) : null;
  return castOptions(st, seat).find((c) => c.spell === spell && samePt(c.at, at) && (dest ? samePt(c.dest, dest) : !c.dest)) || null;
}

/** The extra moves (drops) of `seat` onto board (l, v). */
export function extraMovesOn(st, seat, l, v) {
  const h = st.rs.hooks;
  if (!h || !h.extraMoves || st.over || st.pending.length || !st.alive[seat]) return [];
  return h.extraMoves(st, seat).filter((m) => m.to[0] === l && m.to[1] === v);
}

/**
 * Moves of the piece at a square for `seat` (the seat whose turn it is: after its must-move
 * boards it may still play its other boards until it submits).
 */
export function movesFrom(st, seat, l, v, x, y) {
  const line = st.lines.get(l);
  if (!line || st.over || st.pending.length || lineEnd(line) !== v || seatOf(st, v) !== seat || !st.alive[seat]) return [];
  if (!onBoard(st, x, y)) return [];
  const pc = line.boards[line.boards.length - 1].sq[sqIndex(st, x, y)];
  if (!pc || pc.s !== seat) return [];
  return pieceMoves(st, l, v, x, y).filter((m) => allowed(st, m));
}

/** Find the legal move of `seat` from `from` to `to` (arrays [l, v, x, y]), or null. */
export function findMove(st, seat, from, to) {
  return movesFrom(st, seat, ...from).find((m) => m.to.every((c, i) => c === to[i])) || null;
}

// ------------------------------------------------------------------ making a move

export function copyBoard(b) { return { sq: b.sq.slice(), mv: null, pass: false }; }

export function appendBoard(st, l, board) {
  const line = st.lines.get(l);
  st.lines.set(l, { ...line, boards: line.boards.concat([board]) });
}

/** Replace the latest board of timeline `l` (hooks: a placement on a board made this turn). */
export function replaceLatest(st, l, board) {
  const line = st.lines.get(l);
  st.lines.set(l, { ...line, boards: line.boards.slice(0, -1).concat([board]) });
}

/** Out of the game: `seat`'s pieces turn grey everywhere. */
function eliminate(st, seat, how, by = null) {
  if (!st.alive[seat]) return;
  st.alive[seat] = false;
  st.outOrder[seat] = ++st.outs;
  st.events.push({ type: 'out', seat, how, by });
}

/** The position after move `m` (from `pieceMoves`) by the seat to move. */
export function applyMove(st, m) {
  if (m.spell) return st.rs.hooks.cast(st, m);
  if (m.drop) return applyDrop(st, m);
  const s1 = cloneState(st);
  const [l, v, x, y] = m.from;
  const [l2, v2, x2, y2] = m.to;
  const src = boardAt(st, l, v);
  const pc = src.sq[sqIndex(st, x, y)];
  const seat = pc.s;
  const moved = { ...pc, m: true };
  if (moved.k === 'p' && st.rs.promotes(seat, x2, y2, st.mode)) { moved.k = 'q'; moved.pr = true; }
  const target = boardAt(st, l2, v2);
  const cap = m.ep ? target.sq[sqIndex(st, m.ep[0], m.ep[1])] : target.sq[sqIndex(st, x2, y2)];
  const created = [];
  if (l === l2 && v === v2) {
    const nb = copyBoard(src);
    if (m.castle) {
      // The rook first: with one square between them the king lands where the rook stood.
      const [rx, ry] = m.castle.from, [tx, ty] = m.castle.to;
      nb.sq[sqIndex(st, tx, ty)] = { ...nb.sq[sqIndex(st, rx, ry)], m: true };
      nb.sq[sqIndex(st, rx, ry)] = null;
    }
    if (m.ep) nb.sq[sqIndex(st, m.ep[0], m.ep[1])] = null;
    nb.sq[sqIndex(st, x, y)] = null;
    nb.sq[sqIndex(st, x2, y2)] = moved;
    nb.mv = { seat, from: [x, y], to: [x2, y2] };
    appendBoard(s1, l, nb);
    created.push(l);
  } else {
    const arrivesOnEnd = lineEnd(st.lines.get(l2)) === v2;
    const dep = copyBoard(src);
    dep.sq[sqIndex(st, x, y)] = null;
    dep.mv = { seat, from: [x, y], to: null };
    appendBoard(s1, l, dep);
    created.push(l);
    const arr = copyBoard(target);
    arr.sq[sqIndex(st, x2, y2)] = moved;
    arr.mv = { seat, from: null, to: [x2, y2] };
    if (arrivesOnEnd) {
      appendBoard(s1, l2, arr);
      created.push(l2);
    } else {
      // A new timeline, on the mover's side.
      const nl = st.rs.seats[seat].side > 0 ? s1.lmax + 1 : s1.lmin - 1;
      if (nl > 0) s1.lmax = nl; else s1.lmin = nl;
      s1.lines.set(nl, { l: nl, start: v2 + 1, boards: [arr], creator: seat, parent: l2, branchV: v2 });
      created.push(nl);
    }
  }
  if (cap && st.rs.hooks && st.rs.hooks.onCapture) st.rs.hooks.onCapture(s1, m, created);
  if (cap) capture(s1, seat, cap, created[created.length - 1]);
  if (st.rs.hooks && st.rs.hooks.afterMove && !s1.over) st.rs.hooks.afterMove(s1, m, created);
  wakeLosses(s1);
  return s1;
}

/** A drop: piece `m.drop` of the seat to move onto an empty square of one of its latest boards. */
function applyDrop(st, m) {
  const s1 = cloneState(st);
  const [l, v, x, y] = m.to;
  const seat = seatOf(st, v);
  const nb = copyBoard(boardAt(st, l, v));
  nb.sq[sqIndex(st, x, y)] = { s: seat, k: m.drop, m: true, pr: false };
  nb.mv = { seat, from: null, to: [x, y] };
  appendBoard(s1, l, nb);
  if (st.rs.hooks.afterMove && !s1.over) st.rs.hooks.afterMove(s1, m, [l]);
  return s1;
}

// ---- helpers for hooks (they work on a position the hook owns: the one afterMove is given)

/** Remove the piece at (x, y) of timeline l's latest board (copying the board). */
export function removeAt(st, l, x, y) {
  const line = st.lines.get(l);
  const b = line.boards[line.boards.length - 1];
  const nb = { ...b, sq: b.sq.slice() };
  nb.sq[sqIndex(st, x, y)] = null;
  replaceLatest(st, l, nb);
}

/** `seat` lost a royal to `by` (an explosion, say): out, and the game may end. */
export function killRoyal(st, seat, by, how = 'royal', l = null) {
  if (!st.alive[seat] || st.over) return;
  if (l != null && st.rs.royalsSleep && !isActive(st, l)) { sleepLoss(st, seat, by, how, l); return; }
  if (st.scoring && by != null && by !== seat) st.points[by] += VALUES.k;
  if (st.sleeping) st.sleeping = st.sleeping.filter((d) => d.pts || d.seat !== seat); // out already
  eliminate(st, seat, how, by);
  if (st.teams) endTeams(st, by != null && by !== seat ? st.teams[by] : st.teams.find((t) => t !== st.teams[seat]), how);
  else checkLastStanding(st);
}

/** From when eliminated seats pass every board where they are to move, not only the present's (rulesAt, skipDead). */
export const DEAD_PASS_FROM = '2026-12-14T20:30:00Z';
/** 4 players: from then on a piece attacking two kings at once (a fork) counts both for the
 * multi-check points; before, each piece counted only the first king it reached. */
export const FORK_CHECKS_FROM = '2026-12-15T13:30:00Z';

/** From when a royal lost on an inactive timeline counts at once (rulesAt, killRoyal). */
export const ROYALS_COUNT_FROM = '2026-12-14T18:00:00Z';

/** End the game with `winners` (seats) for `reason`. */
export function endGame(st, winners, reason) {
  if (st.over) return;
  st.over = { reason, winners, draw: !winners.length };
  st.events.push({ type: 'win', seats: winners, reason });
}

/**
 * Games created before ROYALS_COUNT_FROM (rs.royalsSleep): a royal lost on an inactive timeline
 * counted only once that timeline was active (it was "sleeping", st.sleeping, and wakeLosses
 * ended it when it woke). Now a royal lost anywhere counts at once, as checkmate in standard 5D,
 * where a king that any move could take (one that creates an inactive timeline too) is in check:
 * otherwise after the first travel a side's new timelines could never threaten a king.
 */
function sleepLoss(st, seat, by, how, l) {
  st.sleeping = (st.sleeping || []).concat({ seat, by, how, l });
  st.events.push({ type: 'sleeping', seat, by, how, l });
}

/** Royals lost on timelines that are active now: the players are out. */
function wakeLosses(st) {
  if (!st.sleeping || !st.sleeping.length) return;
  const now = st.sleeping.filter((d) => isActive(st, d.l));
  if (!now.length) return;
  st.sleeping = st.sleeping.filter((d) => !isActive(st, d.l));
  for (const d of now) {
    if (d.pts) st.points[d.seat] += d.pts;
    else killRoyal(st, d.seat, d.by, d.how);
  }
}

function capture(st, seat, cap, l) {
  const live = st.alive[cap.s];
  if (cap.k === 'k') {
    if (!live) return;
    if (st.rs.royalsSleep && !isActive(st, l)) { sleepLoss(st, cap.s, seat, 'royal', l); return; }
    if (st.scoring) st.points[seat] += VALUES.k;
    eliminate(st, cap.s, 'royal', seat);
    if (st.teams) endTeams(st, st.teams[seat], 'royal');
    else checkLastStanding(st);
    return;
  }
  if (live && st.scoring) {
    const pts = cap.pr ? 1 : VALUES[cap.k];
    // On an inactive timeline the points wait until it is active (as a lost royal does).
    if (isActive(st, l)) st.points[seat] += pts;
    else st.sleeping = (st.sleeping || []).concat({ seat, pts, l });
  }
}

/** Placements a hook asks for (e.g. the duck) before the next move or the submit. */
export const pendingOf = (st) => st.pending;

export function placeOptions(st) {
  const h = st.rs.hooks;
  return st.pending.length && h && h.placeOptions ? h.placeOptions(st) : [];
}

/** Make the first pending placement at point p = [l, v, x, y], or return null if it is not allowed. */
export function place(st, p) {
  if (!placeOptions(st).some((o) => o.every((c, i) => c === p[i]))) return null;
  return st.rs.hooks.place(st, p);
}

// ------------------------------------------------------------------ check, turns, legality

/** Pass the present's boards of a seat (an eliminated one, or a phantom pass). */
function passPresent(st) {
  const pv = presentV(st);
  for (const l of [...active(st)]) {
    const line = st.lines.get(l);
    if (line && lineEnd(line) === pv) {
      const nb = copyBoard(line.boards[line.boards.length - 1]);
      nb.pass = true;
      appendBoard(st, l, nb);
    }
  }
}

/**
 * Pass the boards of eliminated seats. Mutates `st`. Every timeline whose latest board is an
 * eliminated seat's to move passes it on to the next living seat, wherever it is (ahead of the
 * present too): with two players left the game is 5D chess between them, and a board left ahead
 * of the present by a travel stays playable (a counter-travel from it, say). Games created
 * before DEAD_PASS_FROM (rs.deadPassPresent) passed only the present's boards, so a timeline
 * waiting on an eliminated seat ahead of the present was frozen until the present reached it.
 */
function skipDead(st) {
  const n = seatCount(st);
  if (st.rs.deadPassPresent) {
    for (let guard = 0; guard < 2 * n && !st.over && st.alive.some(Boolean) && !st.alive[toMove(st)]; guard++) passPresent(st);
    return;
  }
  if (st.over || !st.alive.some(Boolean) || st.alive.every(Boolean)) return;
  for (const l of [...st.lines.keys()]) {
    for (let guard = 0; guard < n && !st.alive[seatOf(st, lineEnd(st.lines.get(l)))]; guard++) {
      const line = st.lines.get(l);
      const nb = copyBoard(line.boards[line.boards.length - 1]);
      nb.pass = true;
      appendBoard(st, l, nb);
    }
  }
}

/** Whether some timeline's latest board waits on an eliminated seat (skipDead would pass it). */
function waitsOnDead(st) {
  if (st.over || st.alive.every(Boolean)) return false;
  if (st.rs.deadPassPresent) return !st.alive[toMove(st)];
  for (const line of st.lines.values()) if (!st.alive[seatOf(st, lineEnd(line))]) return true;
  return false;
}

/**
 * A turn being built as it will stand once submitted: the eliminated seats after it pass their
 * boards on (a preview: the page shows where the new boards end up). `st` itself when none pass.
 */
export function withPasses(st) {
  if (!waitsOnDead(st)) return st;
  const s1 = cloneState(st);
  skipDead(s1);
  return s1;
}

// Royal captures are found from the royals' side: the royals are few (one per board, cached by
// board), so each piece is tested against each royal on the boards it could land on, instead of
// walking all its rays through every board.
const ROYALS = new WeakMap();
function royalsOf(b) {
  let r = ROYALS.get(b);
  if (!r) {
    r = [];
    for (let i = 0; i < b.sq.length; i++) if (b.sq[i] && b.sq[i].k === 'k') r.push(i);
    ROYALS.set(b, r);
  }
  return r;
}

/** Royals that `isTarget` accepts on the boards `boardOk(v)` accepts: [{l, v, x, y, pc}]. */
function royalTargets(st, boardOk, isTarget) {
  const out = [];
  const w = st.rs.width;
  for (const line of st.lines.values()) {
    for (let j = 0; j < line.boards.length; j++) {
      const v = line.start + j;
      if (!boardOk(v)) continue;
      const b = line.boards[j];
      for (const i of royalsOf(b)) {
        const pc = b.sq[i];
        if (isTarget(pc)) out.push({ l: line.l, v, x: i % w, y: Math.floor(i / w), pc });
      }
    }
  }
  return out;
}

/** Whether `pc` at (l, v, x, y) can capture on target point `t` (its own turn assumed). */
function reaches(st, l, v, x, y, pc, t) {
  // Geometry first, without allocating: this runs for every piece against every royal.
  const T = step(st);
  const dv = t.v - v;
  if (dv % T) return false;
  const dx = t.x - x, dy = t.y - y, dt = dv / T, dl = t.l - l;
  const ax = Math.abs(dx), ay = Math.abs(dy), at = Math.abs(dt), al = Math.abs(dl);
  const nz = (ax > 0) + (ay > 0) + (at > 0) + (al > 0);
  if (!nz) return false;
  if (st.rs.geo) return geoReaches(st, st.rs.geo, l, v, x, y, pc, t, dx, dy, dt, dl);
  const n = Math.max(ax, ay, at, al);
  switch (pc.k) {
    case 'p': {
      const [fx, fy] = st.rs.seats[pc.s].fwd;
      if (dt === 0 && dl === 0) {
        if (!(fx === 0 ? dy === fy && ax === 1 : dx === fx && ay === 1)) return false;
      } else if (!(dx === 0 && dy === 0 && dl === st.rs.seats[pc.s].ldir && at === 1)) return false;
      break;
    }
    case 'n': if (!(nz === 2 && n === 2 && ax + ay + at + al === 3)) return false; break;
    case 'k': case 'c': if (n !== 1) return false; break;
    case 'r': case 'b': case 'q': case 'u': case 'd': case 's': {
      if ((ax && ax !== n) || (ay && ay !== n) || (at && at !== n) || (al && al !== n)) return false;
      if (pc.k === 'r' && nz !== 1) return false;
      if (pc.k === 'b' && nz !== 2) return false;
      if (pc.k === 'u' && nz !== 3) return false;
      if (pc.k === 'd' && nz !== 4) return false;
      if (pc.k === 's' && nz > 2) return false;
      if (!capturable(st, pc.s, t.pc)) return false;
      const ux = Math.sign(dx), uy = Math.sign(dy), ut = Math.sign(dt), ul = Math.sign(dl);
      for (let i = 1; i < n; i++) {
        const x2 = x + ux * i, y2 = y + uy * i;
        if (!onBoard(st, x2, y2)) return false;
        const b2 = boardAt(st, l + ul * i, v + T * ut * i);
        if (!b2 || b2.sq[sqIndex(st, x2, y2)]) return false;
      }
      return true;
    }
    default: return false;
  }
  return capturable(st, pc.s, t.pc);
}

/**
 * The first royal capture by a piece of `seat` on a latest board that `fromOk(v)` accepts, onto
 * a board `toOk(v)` accepts, of a royal `isTarget` accepts: {from, to, cap, by}, or null.
 */
function scanCaptures(st, fromOk, seat, isTarget, toOk = fromOk, all = null) {
  const targets = royalTargets(st, toOk, isTarget);
  if (!targets.length) return null;
  // Leapers reach at most two timelines away: they only test the royals there. A slider that
  // moves across the board moves at most D squares, so it reaches only royals within D timelines
  // and D turns, or royals on its own square (moving through time and timelines alone): it tests
  // those (bySq for the rest). Long games keep many royals behind the present.
  const byLine = new Map();
  const bySq = new Map();
  const w = st.rs.width;
  const T = step(st);
  const D = Math.max(w, st.rs.height) - 1;
  const near = !st.rs.geo;
  for (const t of targets) {
    const a = byLine.get(t.l);
    if (a) a.push(t); else byLine.set(t.l, [t]);
    if (near) {
      const i = t.y * w + t.x;
      const q = bySq.get(i);
      if (q) q.push(t); else bySq.set(i, [t]);
    }
  }
  const NONE = [];
  for (const line of st.lines.values()) {
    const e = lineEnd(line);
    if (!fromOk(e)) continue;
    const b = line.boards[line.boards.length - 1];
    const l = line.l;
    for (let i = 0; i < b.sq.length; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== seat) continue;
      const x = i % w, y = (i - x) / w;
      const r = pc.k === 'n' ? 2 : pc.k === 'k' || pc.k === 'p' || pc.k === 'c' ? 1 : -1;
      if (r < 0) {
        if (!near) {
          for (const t of targets) {
            if (reaches(st, l, e, x, y, pc, t)) { const c = { from: [l, e, x, y], to: [t.l, t.v, t.x, t.y], cap: t.pc, by: seat }; if (!all) return c; all.push(c); }
          }
          continue;
        }
        for (let l2 = l - D; l2 <= l + D; l2++) {
          for (const t of byLine.get(l2) || NONE) {
            const dt = (t.v - e) / T;
            if (dt > D || dt < -D) continue;
            if (reaches(st, l, e, x, y, pc, t)) { const c = { from: [l, e, x, y], to: [t.l, t.v, t.x, t.y], cap: t.pc, by: seat }; if (!all) return c; all.push(c); }
          }
        }
        for (const t of bySq.get(i) || NONE) {
          const dt = (t.v - e) / T;
          if (t.l - l <= D && l - t.l <= D && dt <= D && dt >= -D) continue; // (tested above)
          if (reaches(st, l, e, x, y, pc, t)) { const c = { from: [l, e, x, y], to: [t.l, t.v, t.x, t.y], cap: t.pc, by: seat }; if (!all) return c; all.push(c); }
        }
        continue;
      }
      for (let l2 = l - r; l2 <= l + r; l2++) {
        for (const t of byLine.get(l2) || NONE) {
          if (reaches(st, l, e, x, y, pc, t)) { const c = { from: [l, e, x, y], to: [t.l, t.v, t.x, t.y], cap: t.pc, by: seat }; if (!all) return c; all.push(c); }
        }
      }
    }
  }
  return null;
}

/** A move by `attacker` (to move on that board) that captures a royal of `defender`, or null. */
export function royalCapture(st, attacker, defender) {
  if (!st.alive[attacker] || st.over) return null;
  return scanCaptures(st, (e) => seatOf(st, e) === attacker, attacker, (q) => q.k === 'k' && q.s === defender);
}

/**
 * A royal capture against `seat` after it submits `st`, or null (with `all`, every one is pushed
 * there). Check 'next': the next player's, from the boards where they are to move (2-player 5D's
 * test). Check 'all' (4-player, as chess.com's): any opponent's before `seat` moves again, from
 * the boards that will be theirs: their own latest boards, and the present's boards once the
 * players before them have passed them on (the present must move, boards ahead need not).
 */
function nextCaptures(st, seat, all = null) {
  if (st.over || st.rs.check === 'none') return null;
  const s1 = cloneState(st);
  skipDead(s1);
  if (s1.over) return null;
  const king = (q) => q.k === 'k' && q.s === seat;
  if (st.rs.check !== 'all') {
    const next = toMove(s1);
    if (next === seat) return null;
    if (!all) return royalCapture(s1, next, seat);
    scanCaptures(s1, (e) => seatOf(s1, e) === next, next, king, undefined, all);
    return all[0] || null;
  }
  let s = s1;
  for (let k = 1; k < seatCount(st); k++) {
    const a = toMove(s);
    if (a === seat) break;
    if (s.alive[a] && !partners(s, a, seat)) {
      if (!all) {
        const c = royalCapture(s, a, seat);
        if (c) return c;
      } else {
        const found = [];
        scanCaptures(s, (e) => seatOf(s, e) === a, a, king, undefined, found);
        for (const c of found) all.push(c);
      }
    }
    if (k === seatCount(st) - 1) break;
    s = cloneState(s);
    passPresent(s);
    skipDead(s);
    if (s.over) break;
  }
  return all ? all[0] || null : null;
}

/**
 * Every check `seat` is in at the start of its turn (as the standard game's "!" badges): the
 * royal captures the next player would have if `seat` passed, on the boards as they stand.
 */
export function passChecks(st, seat = toMove(st), { phantoms = null } = {}) {
  if (st.rs.check === 'none' || st.over) return [];
  const s1 = cloneState(st);
  passPresent(s1);
  skipDead(s1);
  if (s1.over) return [];
  const next = toMove(s1);
  if (next === seat) return [];
  const all = [];
  nextCaptures(s1, seat, all);
  // `phantoms`: the checks as they are, and the passed boards they start or end on pushed there
  // as [l, v, board] (the standard board draws them faded: its phantom boards).
  if (phantoms) {
    // Four players check on the board each opponent moves next, which may be past even the
    // passed boards: those points move to the line's last board drawn (a copy of it).
    const drawn = (p) => (boardAt(st, p[0], p[1]) || boardAt(s1, p[0], p[1]) || !s1.lines.get(p[0]) ? p : [p[0], Math.min(p[1], lineEnd(s1.lines.get(p[0]))), p[2], p[3]]);
    for (let i = 0; i < all.length; i++) all[i] = { ...all[i], from: drawn(all[i].from), to: drawn(all[i].to) };
    const seen = new Set(phantoms.map(([l, v]) => `${l},${v}`));
    for (const c of all) {
      for (const p of [c.from, c.to]) {
        const k = `${p[0]},${p[1]}`;
        if (boardAt(st, p[0], p[1]) || seen.has(k)) continue;
        const b = boardAt(s1, p[0], p[1]);
        if (b) { seen.add(k); phantoms.push([p[0], p[1], b]); }
      }
    }
    return all;
  }
  // Else the passed boards are copies: point at the boards that stand.
  const real = (p) => (boardAt(st, p[0], p[1]) ? p : [p[0], Math.min(p[1], lineEnd(st.lines.get(p[0]))), p[2], p[3]]);
  return all.map((c) => ({ ...c, from: real(c.from), to: real(c.to) }));
}

/**
 * At a checkmate that ended the game, the checks that made it (as the standard board draws them
 * then): every royal capture the mated seat faced, from the position as it was judged. [] otherwise.
 */
export function mateChecks(st, opts = {}) {
  if (!st.over || st.over.reason !== 'checkmate') return [];
  const out = st.events.findLast((e) => e.type === 'out' && e.how === 'checkmate');
  const seat = out ? out.seat : toMove(st);
  const s0 = cloneState(st);
  s0.over = null;
  s0.alive = st.alive.slice();
  s0.alive[seat] = true;
  return passChecks(s0, seat, opts);
}

/** Whether `seat` is in check at the start of its turn: if it passed, the next player could take a royal. */
export function inCheck(st, seat = toMove(st)) {
  if (st.rs.check === 'none') return null;
  const s1 = cloneState(st);
  passPresent(s1);
  return nextCaptures(s1, seat);
}

/**
 * Who checkmated `seat` (as chess.com's): of the opponents whose pieces check its king, the one
 * that moved most recently, so the move that made the mate scores it. `check` is one check.
 */
function mateCredit(st, seat, check) {
  const s1 = cloneState(st);
  passPresent(s1);
  const all = [];
  nextCaptures(s1, seat, all);
  const by = new Set(all.map((c) => c.by));
  const n = seatCount(st);
  for (let k = 1; k < n; k++) {
    const a = (seat - k + n) % n;
    if (by.has(a)) return a;
  }
  return check.by;
}

/**
 * Whether the turn so far (in which `seat` is moving) may be submitted: {ok, reason, check}.
 * `check` is the next player's royal capture when that is the reason.
 */
export function submitStatus(st, seat) {
  if (st.over) return { ok: true };
  if (st.pending.length) return { ok: false, reason: st.rs.hooks.pendingText ? st.rs.hooks.pendingText(st) : 'Finish the move' };
  if (toMove(st) === seat) {
    const left = playable(st, seat).must.length;
    return { ok: false, reason: left === 1 ? 'Move on the board that must move' : `Move on ${left} more boards` };
  }
  const h = st.rs.hooks;
  if (h && h.turnOk && !h.turnOk(st, seat)) return { ok: false, reason: h.turnText ? h.turnText(st, seat) : 'This turn is not allowed' };
  const check = nextCaptures(st, seat);
  if (check) return { ok: false, reason: 'Your king would be in check', check };
  return { ok: true };
}

/**
 * Every check a turn being built leaves `seat` in (the standard board draws them all): once its
 * boards are all played, the royal captures the next players would have; before, those it would
 * face if it stopped here.
 */
export function draftChecks(st, seat, opts = {}) {
  if (st.over || st.rs.check === 'none' || st.pending.length) return [];
  if (toMove(st) === seat) return passChecks(st, seat, opts);
  const all = [];
  nextCaptures(st, seat, all);
  return onDrawnBoards(st, all, opts.phantoms);
}

/**
 * Checks as the board can draw them on `st`. Four players check from the boards each opponent
 * will move on, made by passing the present on (copies of the latest boards, not drawn yet):
 * a point on one moves to its line's last board that is drawn (or a phantom board, if there is
 * one there), so no line ends in empty space.
 */
export function onDrawnBoards(st, checks, phantoms = null) {
  const seen = new Set((phantoms || []).map(([l, v]) => `${l},${v}`));
  const at = (p) => {
    if (boardAt(st, p[0], p[1]) || seen.has(`${p[0]},${p[1]}`)) return p;
    const line = st.lines.get(p[0]);
    return line ? [p[0], Math.min(p[1], lineEnd(line)), p[2], p[3]] : p;
  };
  return checks.map((c) => ({ ...c, from: at(c.from), to: at(c.to) }));
}

/** The first living seat after `seat` in turn order. */
export function nextAlive(st, seat) {
  const n = seatCount(st);
  for (let i = 1; i < n; i++) if (st.alive[(seat + i) % n]) return (seat + i) % n;
  return seat;
}

/**
 * Threats: royals of `seat` that a living opponent other than the next player attacks, as if it
 * were that opponent's turn on every board. [{by, from, to}]
 */
export function threats(st, seat) {
  const out = [];
  // Check 'all': every opponent's attack that can land is a check already.
  if (st.rs.check === 'all') return out;
  // Hidden information: attacks are not the player's to see.
  if (st.over || !st.alive[seat] || (st.rs.hooks && st.rs.hooks.visibility)) return out;
  const s1 = cloneState(st);
  skipDead(s1);
  let next = s1.over ? -1 : toMove(s1);
  if (next === seat) next = nextAlive(st, seat);
  for (let a = 0; a < seatCount(st); a++) {
    if (a === seat || (st.rs.check !== 'none' && a === next) || !st.alive[a] || partners(st, a, seat)) continue;
    for (const m of projectedAttacks(st, a, (pc) => pc.s === seat)) out.push({ by: a, from: m.from, to: m.to });
  }
  return out;
}

/** Royal captures by `a`'s pieces on every latest board, ignoring whose turn it is (one per piece). */
export function projectedAttacks(st, a, isTarget) {
  const out = [];
  if (!st.alive[a]) return out;
  const targets = royalTargets(st, () => true, (q) => st.alive[q.s] && isTarget(q));
  if (!targets.length) return out;
  const w = st.rs.width;
  for (const line of st.lines.values()) {
    const e = lineEnd(line);
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < b.sq.length; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== a) continue;
      const x = i % w, y = (i - x) / w;
      const t = targets.find((tt) => reaches(st, line.l, e, x, y, pc, tt));
      if (t) out.push({ from: [line.l, e, x, y], to: [t.l, t.v, t.x, t.y], cap: t.pc });
    }
  }
  return out;
}

/**
 * Search for a legal turn of `seat` from `st` (where it is to move): the list of steps (moves,
 * and placements as {place: [l, v, x, y]}), null if there is none, or 'unknown' past the node
 * budget. `random` (a function returning [0, 1)) shuffles the order (random play).
 */
export function findLegalTurn(st, seat, { budget = st.rs.searchBudget || SEARCH_BUDGET, random = null } = {}) {
  let nodes = 0;
  const n = seatCount(st);
  // A royal capture the next player has mid-turn stays to the end of the turn: boards never
  // change, the next player's latest boards are not ours to extend, and paths only gain boards.
  // So such a move is cut at once, unless a later move could remove the next player (a royal
  // capture this turn) or the next player could change (a branch can move the present).
  const nextSeat = (seat + 1) % n;
  const checks = st.rs.check !== 'none';
  const canKill = !!scanCaptures(st, (e) => seatOf(st, e) === seat, seat, (q) => q.k === 'k' && st.alive[q.s]);
  const cutOk = checks && !canKill && st.alive[nextSeat] && !partners(st, seat, nextSeat);
  // The quick pass with four players (check 'all': a check by any opponent before `seat` moves
  // again, which the cut above, the next player's, does not see until the turn's end). Mid-turn,
  // each check `seat` would face if it stopped here (its boards at the present passed) stays
  // unless a board on its path changes: when no board on its path is one `seat` can still move
  // from or land on, the quick pass gives up on this line of moves; otherwise it moves a
  // timeline on a check's path first. Returns null (give up) or those timelines. (Only for a
  // player in check at the turn's start: elsewhere the test costs more than it saves.)
  const allChecks = cutOk && st.rs.check === 'all' && !st.over && !!inCheck(st, seat);
  const checkLines = (s) => {
    const s2 = cloneState(s);
    passPresent(s2);
    const found = [];
    nextCaptures(s2, seat, found);
    const focus = new Set();
    for (const c of found) {
      let open = false;
      for (let l = Math.min(c.from[0], c.to[0]); l <= Math.max(c.from[0], c.to[0]); l++) {
        const line = s.lines.get(l);
        if (line && seatOf(s, lineEnd(line)) === seat) { open = true; focus.add(l); }
      }
      if (!open) return null;
    }
    return focus;
  };
  const order = (ms) => {
    if (!random) return ms;
    for (let i = ms.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [ms[i], ms[j]] = [ms[j], ms[i]];
    }
    return ms;
  };
  // The moves that make timeline l's one move: from its board, or onto it from another board.
  const candidates = (s, l) => {
    const v = lineEnd(s.lines.get(l));
    return seatMoves(s, seat, (m) => (m.from && m.from[0] === l && m.from[1] === v) || (m.to[0] === l && m.to[1] === v))
      .map((m) => ({ m, onEnd: lineEnd(s.lines.get(m.to[0])) === m.to[1] }));
  };
  // Whether a move found earlier in the turn is still possible: its boards are still latest.
  const stillValid = (s, c) => (!c.m.from || lineEnd(s.lines.get(c.m.from[0])) === c.m.from[1])
    && (!c.onEnd || lineEnd(s.lines.get(c.m.to[0])) === c.m.to[1]);
  const startPv = presentV(st);
  const startMust = new Set(playable(st, seat).must);
  let handing = false;
  // The second search (see the end): turns whose moves must come in an order the first one does
  // not try; `wanted` when the first met such a move.
  let extra = false, wanted = false;
  const rec = (s, branched, pools, quick = false) => {
    if (++nodes > budget) throw SEARCH_OUT;
    if (s.over) return s.alive[seat] ? [] : null;
    if (s.pending.length) {
      // Placements cannot make a turn illegal unless there is nowhere to place.
      for (const p of order(placeOptions(s)).slice(0, 3)) {
        const r = rec(s.rs.hooks.place(s, p), branched, null, quick);
        if (r) return [{ place: p }, ...r];
      }
      return null;
    }
    if (toMove(s) !== seat) {
      if (s.rs.hooks && s.rs.hooks.turnOk && !s.rs.hooks.turnOk(s, seat)) return null;
      if (!nextCaptures(s, seat)) return [];
      // A branch took the present back past timelines `seat` had still to move: it may move on
      // them all the same, and such a move can end the check (game 86 of seed 773685840,
      // Timeline Fragments: two travels that branch, either first). Only then, only branches
      // (without one the check stays, as the cut above holds), one deep, in the full search.
      if (!quick && !handing && presentV(s) < startPv && (extra || !(wanted = true))) {
        handing = true;
        try {
          for (const l of playable(s, seat).may) {
            if (!startMust.has(l)) continue;
            for (const { m, onEnd } of order(candidates(s, l))) {
              if (!m.from || m.from[0] !== l || onEnd || m.to[0] === l) continue;
              const r = rec(applyMove(s, m), true, null);
              if (r) return [m, ...r];
            }
          }
        } finally {
          handing = false;
        }
      }
      if (!canKill) return null;
      // A royal capture elsewhere may remove the checking player.
      for (const m of order(seatMoves(s, seat, (mv) => mv.cap && mv.cap.k === 'k' && s.alive[mv.cap.s]))) {
        const r = rec(applyMove(s, m), true, null, quick);
        if (r) return [m, ...r];
      }
      return null;
    }
    const { must } = playable(s, seat);
    // (The quick pass cuts after a branch too: a turn it finds is checked at its end all the same,
    // and when its cuts lose every turn the full search decides.)
    if (!cutOk || (branched && !quick)) {
      for (const { m } of order(candidates(s, must[0]))) {
        const r = rec(applyMove(s, m), true, null, quick);
        if (r) return [m, ...r];
      }
      return quick ? null : shifts(s, must[0]);
    }
    if (quick) {
      // The quick pass: one timeline's moves, each checked only when tried (see below).
      const focus = allChecks ? checkLines(s) : null;
      if (allChecks && !focus) return null;
      const first = (focus && must.find((l) => focus.has(l))) ?? must[0];
      for (const { m } of order(candidates(s, first))) {
        const s1 = applyMove(s, m);
        if (++nodes > budget) throw SEARCH_OUT;
        const branches = s1.lines.size !== s.lines.size;
        if (!branches && !s1.over && !s1.pending.length && royalCapture(s1, nextSeat, seat)) continue;
        const r = rec(s1, branches || s1.pending.length > 0, null, true);
        if (r) return [m, ...r];
      }
      return null;
    }
    // Forward checking: every must-move timeline's moves that do not hand the next player a
    // royal; the timeline with the fewest goes first, and one with none fails at once.
    let best = null, bestLine = null, spare = null, spareLine = null, wakes = null;
    const next = new Map();
    // A drop found earlier in the turn is still possible only if the hand still holds the piece
    // (an earlier drop this turn may have used it): check against the drops of this position.
    let dropKeys = null;
    const dropOk = (c) => {
      if (!c.m.drop) return true;
      if (!dropKeys) dropKeys = new Set(s.rs.hooks.extraMoves(s, seat).map(dropKey));
      return dropKeys.has(dropKey(c.m));
    };
    for (const l of must) {
      // An earlier level's moves of this timeline, still possible. A move that landed on another
      // timeline's latest board lands on a past one once that timeline has moved this turn: it
      // branches now, so it is tried again even if it was cut before, when such a branch wakes a
      // timeline behind the present (which can lift the check; other branches cannot). Game 10 of seed 1714545841, Timeline Invasion: Black's only
      // turns travel to a timeline it has just moved on, making a branch that wakes a timeline
      // behind the present; the reused moves left that travel out and Black was called mated.
      // (`ends`: every move of the timeline onto a latest board, cut or not, carried down.)
      const cached = pools && pools.get(l);
      let pool, ends;
      if (cached) {
        pool = cached.ok.filter((c) => stillValid(s, c) && dropOk(c));
        ends = [];
        for (const c of cached.ends) {
          if (lineEnd(s.lines.get(c.m.from[0])) !== c.m.from[1]) continue;
          if (lineEnd(s.lines.get(c.m.to[0])) === c.m.to[1]) ends.push(c);
          else if (wakes ?? (wakes = wakesEarlier(s))) { if (extra) pool.push({ m: c.m, onEnd: false }); else wanted = true; }
        }
      } else {
        pool = candidates(s, l);
        ends = pool.filter((c) => c.onEnd && c.m.from && !c.m.drop);
      }
      const ok = [];
      for (const c of pool) {
        const s1 = applyMove(s, c.m);
        if (++nodes > budget) throw SEARCH_OUT;
        const branches = s1.lines.size !== s.lines.size;
        if (!branches && !s1.over && !s1.pending.length && royalCapture(s1, nextSeat, seat)) continue;
        ok.push({ m: c.m, onEnd: c.onEnd, s1, branches });
      }
      next.set(l, { ok, ends });
      // A travel of this timeline onto another one that must move turns into a branch once that
      // one has moved, and if such a branch wakes a timeline behind the present it can make the
      // turn legal (cut now or not): then this timeline's moves now are not all its moves, and
      // the search branches on another timeline (game 10 of seed 1714545841, Timeline Invasion).
      let deferred = false;
      for (const c of ends) {
        if (c.m.from[0] !== l || c.m.to[0] === l || !must.includes(c.m.to[0])) continue;
        if (wakes === null) wakes = wakesEarlier(s);
        if (wakes && !extra) wanted = true;
        deferred = wakes && extra;
        break;
      }
      if (!ok.length && !deferred) return shifts(s, null); // (its branches were not cut: it has none)
      if (deferred) { if (!spare || ok.length < spare.length) { spare = ok; spareLine = l; } continue; }
      if (!best || ok.length < best.length) { best = ok; bestLine = l; }
    }
    // (Every timeline's moves may be such: then the fewest, as before.)
    if (!best) { best = spare; bestLine = spareLine; }
    for (const c of order(best.slice())) {
      const r = rec(c.s1, c.branches || c.s1.pending.length > 0, next);
      if (r) return [c.m, ...r];
    }
    // Branches do not commute: the first gets the next timeline number and the second the one
    // after, which can be inactive. So a turn whose branch on this timeline must come second
    // starts with another timeline's branch (game 37 of seed 318913002, Standard: white's two
    // travels are legal only in one order). Searched in the second search only.
    if (best.some((c) => c.branches)) {
      for (const [l2, { ok }] of next) {
        if (l2 === bestLine) continue;
        const firsts = ok.filter((c) => c.branches);
        if (!firsts.length) continue;
        if (!extra) { wanted = true; break; }
        for (const c of order(firsts)) {
          const r = rec(c.s1, true, next);
          if (r) return [c.m, ...r];
        }
      }
    }
    return shifts(s, bestLine);
  };
  // Whether a branch by `seat` would wake a timeline that ends before the present, moving the
  // present back (a travel onto another timeline's board at the present makes a new timeline that
  // starts after it, which cannot).
  const wakesEarlier = (s) => {
    const pv = presentV(s);
    const nl = s.rs.seats[seat].side > 0 ? s.lmax + 1 : s.lmin - 1;
    for (const l of activeSet(s, { l: nl, creator: seat })) {
      const line = s.lines.get(l);
      if (line && lineEnd(line) < pv) return true;
    }
    return false;
  };
  // A turn need not move on a timeline that had to move: a branch can take the present back
  // (to the new timeline, or to one it makes active), and then other timelines must move, or
  // none. When the turns through `skip`'s board fail, try branches that move the present.
  const shifts = (s, skip) => {
    // Every branch of `seat` makes the same new timeline and the same active range: the present
    // moves if a timeline that range activates ends earlier, or if the new one is active and
    // starts earlier (its first board follows the one the branch lands on).
    const pv = presentV(s);
    const nl = s.rs.seats[seat].side > 0 ? s.lmax + 1 : s.lmin - 1;
    const act = activeSet(s, { l: nl, creator: seat });
    let others = Infinity;
    for (const l of act) {
      const line = s.lines.get(l);
      if (line) others = Math.min(others, lineEnd(line));
    }
    const nlActive = act.has(nl);
    if (others === pv && !nlActive) return null;
    const branchOk = (m) => m.from && m.from[0] !== skip && (m.to[0] !== m.from[0] || m.to[1] !== m.from[1])
      && lineEnd(s.lines.get(m.to[0])) !== m.to[1] && (others !== pv || m.to[1] + 1 < pv);
    const shiftsNow = seatMoves(s, seat, branchOk);
    for (const m of order(shiftsNow)) {
      const r = rec(applyMove(s, m), true, null);
      if (r) return [m, ...r];
    }
    // An optional branch can give the time travel a different timeline number and so
    // avoid a check (seed 848147897, Simple - No Bishops: +6 instead of +5). Try that
    // order in the second pass, while the present still belongs to this player.
    if (shiftsNow.length && others === pv && nlActive) {
      if (!extra) { wanted = true; return null; }
      const optional = new Set(playable(s, seat).may);
      const firsts = seatMoves(s, seat, (m) => m.from && optional.has(m.from[0])
        && m.to[1] + 1 >= pv && lineEnd(s.lines.get(m.to[0])) !== m.to[1]);
      for (const m of order(firsts)) {
        if (++nodes > budget) throw SEARCH_OUT;
        const s1 = applyMove(s, m);
        if (s1.over || s1.pending.length || presentV(s1) !== pv) continue;
        const r = shifts(s1, null);
        if (r) return [m, ...r];
      }
    }
    return null;
  };
  // First a quick pass: depth first, each move checked only when it is tried, no branches that
  // move the present. Most positions have a legal turn and it finds one in a few moves, where the
  // full search below checks every move of every timeline at each step (to fail first at a mate).
  // A turn it finds is legal by the same tests; if it finds none within QUICK_BUDGET nodes, the
  // full search decides, so the answer (a turn, none, or 'unknown') never depends on it.
  // (Without the cut, as with four players, the full search is depth first already.)
  if (fixedCheck(st, seat, cutOk && !canKill)) return null;
  const full = budget;
  if (cutOk) {
    try {
      budget = Math.min(QUICK_BUDGET, full);
      const r = rec(st, false, null, true);
      if (r) return r;
    } catch (e) {
      if (e !== SEARCH_OUT) throw e;
    }
  }
  nodes = 0;
  budget = full;
  try {
    const r = rec(st, false, null);
    if (r || !wanted) return r;
    // No turn, and the search met a travel or branch whose turn needs another order of moves
    // (above: `extra`): the search again with those orders, within the same budget. Only here:
    // most positions have a turn the first search finds, and these orders cost time.
    extra = true;
    return rec(st, false, null);
  } catch (e) {
    if (e === SEARCH_OUT) return 'unknown';
    throw e;
  }
}
/**
 * Four players: whether `seat`, to move, faces a check no turn of its own can touch, so it has no
 * legal turn (the search, which finds checks by players after the next only at a turn's end,
 * could not prove that within its budget: game TMggU6, three timelines to move, 50 x 161 x 88).
 * Such a check runs only across timelines whose latest boards are not `seat`'s (it cannot move
 * from them or land on them), so a turn that makes no new timeline leaves its boards as they
 * are, and leaves every timeline ending where passing it would: the check stands. A new
 * timeline adds boards but changes none; it matters only if it moves the present or changes
 * which timelines are active (then who moves where next), so neither may be possible.
 * `ok`: the caller's conditions (checks on, no royal capture of its own, a next player).
 */
function fixedCheck(st, seat, ok) {
  if (!ok || st.rs.check !== 'all' || st.over || st.pending.length) return false;
  const nl = st.rs.seats[seat].side > 0 ? st.lmax + 1 : st.lmin - 1;
  const cur = active(st), act = activeSet(st, { l: nl, creator: seat });
  if (act.has(nl) || act.size !== cur.size + 0 || [...cur].some((l) => !act.has(l))) return false;
  const untouched = (l) => { const line = st.lines.get(l); return !!line && seatOf(st, lineEnd(line)) !== seat; };
  for (const c of passChecks(st, seat)) {
    let fixed = true;
    for (let l = Math.min(c.from[0], c.to[0]); l <= Math.max(c.from[0], c.to[0]); l++) if (!untouched(l)) { fixed = false; break; }
    if (fixed) return true;
  }
  return false;
}
const SEARCH_OUT = { searchOut: true };
const QUICK_BUDGET = 200;
const dropKey = (m) => m.to.join() + m.drop;

// ------------------------------------------------------------------ game flow

function endTeams(st, winTeam, reason) {
  if (st.over) return;
  const seats = [...st.alive.keys()];
  st.over = { reason, winners: winTeam === null ? [] : seats.filter((s) => st.teams[s] === winTeam), draw: winTeam === null };
}

function ranking(st) {
  return [...st.alive.keys()].sort((a, b) => (st.scoring ? st.points[b] - st.points[a] : 0)
    || (st.alive[b] - st.alive[a]) || (st.outOrder[b] - st.outOrder[a]));
}

function checkLastStanding(st, reason = 'last') {
  if (st.over || st.teams) return;
  if (st.alive.filter(Boolean).length <= 1) {
    const r = ranking(st);
    st.over = { reason, ranking: r, winners: [r[0]], draw: false };
  }
}

/**
 * Start the turn of the present's owner: pass eliminated seats' boards, and end the turn of a
 * player without a legal turn (checkmate or stalemate) at once. Returns the new position.
 */
export function beginTurn(st, opts = {}) {
  const s1 = cloneState(st);
  wakeLosses(s1);
  for (let guard = 0; guard < 2 * seatCount(st); guard++) {
    skipDead(s1);
    if (s1.over) return s1;
    const seat = toMove(s1);
    if (s1.rs.hooks && s1.rs.hooks.turnStart) {
      s1.rs.hooks.turnStart(s1, seat);
      if (s1.over) return s1;
    }
    // opts.played: the seat whose recorded turn comes next (a replay): it had a legal turn, that
    // one (playTurn checks it), so no search. Else a turn, or 'unknown': assume one exists.
    if (opts.played === seat || findLegalTurn(s1, seat, opts)) return s1;
    const check = inCheck(s1, seat);
    if (check) {
      const by = s1.rs.mateByMover ? mateCredit(s1, seat, check) : check.by;
      eliminate(s1, seat, 'checkmate', by);
      if (s1.teams) { endTeams(s1, s1.teams[by], 'checkmate'); return s1; }
      if (s1.scoring) s1.points[by] += MATE_POINTS;
    } else if (s1.rs.stalemate === 'exiled' && !s1.teams && seatCount(s1) === 2) {
      // The standard game's tournament rule: at a stalemate, a side whose kings all stand on
      // inactive timelines loses; if both or neither are exiled, a draw.
      const ex = [exiled(s1, 0), exiled(s1, 1)];
      s1.over = ex[0] !== ex[1] ? { reason: 'exiled', winners: [ex[0] ? 1 : 0], draw: false } : { reason: 'stalemate', winners: [], draw: true };
      return s1;
    } else if (s1.rs.stalemate === 'win' && !s1.teams) {
      // Duck chess: a player without a legal turn wins.
      s1.over = { reason: 'stalemate', winners: [seat], draw: false };
      return s1;
    } else {
      eliminate(s1, seat, 'stalemate');
      if (s1.teams || s1.rs.stalemate === 'draw') {
        s1.over = { reason: 'stalemate', winners: [], draw: true };
        return s1;
      }
      if (s1.scoring) s1.points[seat] += STALEMATE_POINTS;
    }
    // Two players: the game ends by the checkmate or the stalemate itself.
    checkLastStanding(s1, seatCount(s1) === 2 ? (check ? 'checkmate' : 'stalemate') : 'last');
  }
  return s1;
}

/** Whether `seat` has kings on the latest boards but none on an active timeline's. */
export function exiled(st, seat) {
  let any = false;
  for (const line of st.lines.values()) {
    const b = line.boards[line.boards.length - 1];
    // Its royals: the pieces check and mate are about.
    if (!royalsOf(b).some((i) => b.sq[i].s === seat)) continue;
    if (isActive(st, line.l)) return false;
    any = true;
  }
  return any;
}

/** The seats whose living royals `a`'s pieces attack from every latest board (whoever's turn). */
function kingsAttacked(st, a) {
  const hit = new Set();
  if (!st.alive[a]) return hit;
  const targets = royalTargets(st, () => true, (q) => st.alive[q.s] && q.s !== a);
  if (!targets.length) return hit;
  const w = st.rs.width;
  for (const line of st.lines.values()) {
    const e = lineEnd(line);
    const b = line.boards[line.boards.length - 1];
    for (let i = 0; i < b.sq.length; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== a) continue;
      const x = i % w, y = (i - x) / w;
      for (const t of targets) if (!hit.has(t.pc.s) && reaches(st, line.l, e, x, y, pc, t)) hit.add(t.pc.s);
    }
  }
  return hit;
}

/** Submit `seat`'s turn: points for attacking several kings, then the next turn begins. */
export function submitTurn(st, seat, opts = {}) {
  const s1 = cloneState(st);
  if (!s1.over && s1.scoring) {
    const hit = s1.rs.forkChecksOne
      ? new Set(projectedAttacks(s1, seat, (pc) => pc.s !== seat).map((m) => m.cap.s))
      : kingsAttacked(s1, seat);
    if (MULTI_CHECK[hit.size]) {
      s1.points[seat] += MULTI_CHECK[hit.size];
      s1.events.push({ type: 'multicheck', seat, n: hit.size });
    }
  }
  return beginTurn(s1, opts);
}

/** `seat` leaves the game (resignation or flag). */
export function leave(st, seat, how) {
  const s1 = cloneState(st);
  if (s1.over || !s1.alive[seat]) return s1;
  s1.pending = [];
  eliminate(s1, seat, how);
  if (s1.teams) {
    const other = s1.teams.find((t) => t !== s1.teams[seat]);
    endTeams(s1, other, how);
    return s1;
  }
  // As chess.com's: leaving when two are left gives the other their king's 20 points, so a
  // player ahead by less than 21 can't win by resigning or letting the clock run out.
  const left = [...s1.alive.keys()].filter((t) => s1.alive[t]);
  if (s1.scoring && left.length === 1) {
    s1.points[left[0]] += VALUES.k;
    s1.events.push({ type: 'kingpoints', seat: left[0], from: seat });
  }
  checkLastStanding(s1, how);
  return s1;
}

/**
 * The ruleset a game is played under: a game keeps the rules it was created with, so its record
 * replays. 4-player games created before chess.com's check rule (rs.checkAllFrom) keep check by
 * the next player only; before own timeline counts (rs.seatLinesFrom), counts by side. Atomic
 * games outside rs.branchSparesFrom..branchSparesTo let branching captures kill kings.
 */
export function rulesAt(rs, created) {
  if (created == null) return rs;
  let out = rs;
  // 4 players: games created before eliminated seats passed every board passed only the present's.
  if (created < Date.parse(DEAD_PASS_FROM)) out = { ...out, deadPassPresent: true };
  if (created < Date.parse(FORK_CHECKS_FROM)) out = { ...out, forkChecksOne: true };
  // Games created before kings taken on inactive timelines counted at once: they waited (sleepLoss).
  if (created < Date.parse(ROYALS_COUNT_FROM)) out = { ...out, royalsSleep: true };
  // 4 players: games created before king capture (rs.kingCaptureFrom) keep the check rule.
  if (rs.kingCaptureFrom && created < Date.parse(rs.kingCaptureFrom)) out = { ...out, check: 'all' };
  if (out.check === 'all' && rs.checkAllFrom && created < Date.parse(rs.checkAllFrom)) out = { ...out, check: 'next' };
  // Free-for-all games created before each seat counted its own timelines count them by side.
  if (rs.seatLines && rs.seatLinesFrom && created < Date.parse(rs.seatLinesFrom)) out = { ...out, seatLines: false };
  // Atomic games created before branching captures spared kings keep the old rule.
  if (rs.branchSparesKings && ((rs.branchSparesFrom && created < Date.parse(rs.branchSparesFrom)) || (rs.branchSparesTo && created >= Date.parse(rs.branchSparesTo)))) out = { ...out, branchSparesKings: false };
  // Atomic: the shield (captures on a new timeline's first board spare kings) only for games created
  // between youngSparesFrom and youngSparesTo; the plus-shaped blast from plusBlastFrom.
  if (rs.youngSparesKings && ((rs.youngSparesFrom && created < Date.parse(rs.youngSparesFrom)) || (rs.youngSparesTo && created >= Date.parse(rs.youngSparesTo)))) out = { ...out, youngSparesKings: false };
  if (rs.plusBlast && rs.plusBlastFrom && created < Date.parse(rs.plusBlastFrom)) out = { ...out, plusBlast: false };
  // Crazyhouse games created before only active timelines' captures filled hands count them all.
  if (rs.activeHands && rs.activeHandsFrom && created < Date.parse(rs.activeHandsFrom)) out = { ...out, activeHands: false };
  // Two-player variants: games created before the exiled-kings rule (rs.exiledFrom) draw every stalemate.
  if (rs.stalemate === 'exiled' && rs.exiledFrom && created < Date.parse(rs.exiledFrom)) out = { ...out, stalemate: 'draw' };
  // 4-player games created before mates went to the latest checking mover credit the first checker after the mated seat.
  if (rs.mateByMover && rs.mateByMoverFrom && created < Date.parse(rs.mateByMoverFrom)) out = { ...out, mateByMover: false };
  return out;
}

/** Whether `seat` may claim the win: two players left and a lead of 21 or more (FFA scoring). */
export function canClaim(st, seat) {
  if (st.over || !st.scoring || !st.alive[seat]) return false;
  const left = [...st.alive.keys()].filter((s) => st.alive[s]);
  if (left.length !== 2) return false;
  const other = left.find((s) => s !== seat);
  return st.points[seat] >= st.points[other] + 21;
}

export function claim(st, seat) {
  if (!canClaim(st, seat)) return st;
  const s1 = cloneState(st);
  // A claim is a resignation that still wins: the other gets the king's 20 points.
  const other = [...s1.alive.keys()].find((t) => s1.alive[t] && t !== seat);
  s1.points[other] += VALUES.k;
  const r = ranking(s1);
  s1.over = { reason: 'claim', ranking: r, winners: [r[0]], draw: false };
  s1.events.push({ type: 'claim', seat });
  return s1;
}

/** Agreed draw (all living players). */
export function agreeDraw(st) {
  const s1 = cloneState(st);
  if (!s1.over) s1.over = { reason: 'agreement', winners: [], draw: true };
  return s1;
}

// ------------------------------------------------------------------ records and notation

/** A step as a record entry: a move [l, v, x, y, l2, v2, x2, y2], a placement [l, v, x, y]. */
export const stepRecord = (m) => (m.spell ? [...m.at, ...(m.dest || []), '@' + m.spell]
  : m.place ? m.place.slice() : m.drop ? [...m.to, m.drop] : [...m.from, ...m.to]);

/** Apply one recorded step (a move or a placement) of `seat`; throws if it is not legal. */
export function playStep(st, seat, r) {
  if (st.over) throw new Error('The game is over');
  if (isCastRecord(r)) {
    const c = findCast(st, seat, r);
    if (!c) throw new Error('Illegal spell ' + r.join(','));
    return applyMove(st, c);
  }
  if (r.length === 5) {
    const m = extraMovesOn(st, seat, r[0], r[1]).find((d) => d.drop === r[4] && d.to[2] === r[2] && d.to[3] === r[3]);
    if (!m) throw new Error('Illegal drop ' + r.join(','));
    return applyMove(st, m);
  }
  if (r.length === 4) {
    const s1 = place(st, r);
    if (!s1) throw new Error('Illegal placement ' + r.join(','));
    return s1;
  }
  const m = findMove(st, seat, r.slice(0, 4), r.slice(4, 8));
  if (!m) throw new Error('Illegal move ' + r.join(','));
  return applyMove(st, m);
}

/** Play one recorded turn {seat, moves} or {seat, event}; throws if it is not legal. */
export function playTurn(st, t, opts = {}) {
  if (st.over) throw new Error('The game is over');
  if (t.event === 'resign' || t.event === 'flag') return beginTurn(leave(st, t.seat, t.event), opts);
  if (t.event === 'claim') {
    if (!canClaim(st, t.seat)) throw new Error('No win to claim');
    return claim(st, t.seat);
  }
  if (t.event === 'draw') return agreeDraw(st);
  // Bughouse: the other board ended the match (`seat` lost there with its partner, or a draw).
  if (t.event === 'partner') {
    const s1 = cloneState(st);
    s1.pending = [];
    s1.over = t.draw ? { reason: 'partner', why: t.why || null, winners: [], draw: true }
      : { reason: 'partner', why: t.why || null, winners: [...s1.alive.keys()].filter((x) => x !== t.seat), draw: false };
    return s1;
  }
  const seat = toMove(st);
  if (t.seat !== seat) throw new Error(`${st.rs.seats[t.seat].name} is not to move`);
  let s = st;
  for (const r of t.moves) s = playStep(s, seat, r);
  if (s.over) return s;
  const status = submitStatus(s, seat);
  if (!status.ok) throw new Error(status.reason);
  return submitTurn(s, seat, opts);
}

/** The positions of a record {turns}: [start, after turn 1, ...] (throws on an illegal turn). */
export function replay(rs, rec, opts = {}) {
  let st;
  const out = [];
  // A seat whose recorded turn follows had a legal turn: beginTurn skips the search for it
  // (only the last position's player is searched; a 4-player game's searches cost up to 0.5 s each).
  // opts.next: the seat of a turn about to be played on the last position (the server, checking
  // one): it is checked as it is played, so no search there either.
  // A resignation, a flag or a claim also shows its seat still in the game then (one out cannot).
  const shows = (t) => t.moves || t.event === 'resign' || t.event === 'flag' || t.event === 'claim';
  const played = (i) => (rec.turns[i] ? (shows(rec.turns[i]) ? rec.turns[i].seat : undefined) : opts.next);
  st = beginTurn(initialState(rs, rec.mode), { ...opts, played: played(0) });
  out[0] = st;
  rec.turns.forEach((t, i) => {
    st = playTurn(st, t, { ...opts, played: played(i + 1) });
    out.push(st);
  });
  return out;
}

export const squareName = (st, x, y) => (st.rs.squareName ? st.rs.squareName(x, y) : st.rs.files[x] + (st.rs.rankOf ? st.rs.rankOf(x, y) : y + 1));
/** A timeline's name: +1, 0, -1 (or with even timelines -0 for the stored -1, +0 for 0). */
export const lineName = (st, l) => (st.rs.even ? (l >= 0 ? '+' + l : '-' + (-l - 1)) : String(l));
/** A board's name: (lTt) as in 5D notation, with the seat's letter when there are more than two: (0T3y). */
export const boardName = (st, l, v) => `(${lineName(st, l)}T${turnOf(st, v)}${st.rs.seats.length > 2 ? st.rs.seats[seatOf(st, v)].letter : ''})`;

/** How a move goes: on its board (0), travelling to a board's end (1), or branching (2). */
function travelKind(st, m) {
  if (m.from[0] === m.to[0] && m.from[1] === m.to[1]) return 0;
  return lineEnd(st.lines.get(m.to[0])) === m.to[1] ? 1 : 2;
}

/**
 * A move in 5D notation, as the standard game writes it (short 5dpgn): (0T3)Nf3, (0T5)Q>>xg4,
 * with only as much of the source square and the target board as tells it apart from the other
 * moves of that kind of piece from that board to that square; with the variants' marks as
 * lichess writes them: a drop N@e5, the duck's square @e5. `full`: every move's whole source
 * square and target board. `lone`: leave out the source board.
 */
export function moveText(st, m, { full = false, lone = false } = {}) {
  const board = (l, v) => (lone ? '' : boardName(st, l, v));
  if (m.place) return `@${board(m.place[0], m.place[1])}${squareName(st, m.place[2], m.place[3])}`;
  if (m.drop) return `${board(m.to[0], m.to[1])}${m.drop.toUpperCase()}@${squareName(st, m.to[2], m.to[3])}`;
  const [l, v, x, y] = m.from, [l2, v2, x2, y2] = m.to;
  const b = boardAt(st, l, v), w = st.rs.width;
  const pc = b.sq[sqIndex(st, x, y)];
  if (m.castle) return board(l, v) + (Math.abs(m.castle.from[0] - x) + Math.abs(m.castle.from[1] - y) === 3 ? 'O-O' : 'O-O-O');
  const kind = travelKind(st, m);
  const p = pc.k === 'p' ? '' : pc.k.toUpperCase();
  // As the standard game's short notation (Kairos's short_core): the least of source file, rank
  // and target board that reads back as this move alone (`>>` only branches, `x` only captures).
  const rivals = [];
  for (let i = 0; i < b.sq.length; i++) {
    const q = b.sq[i];
    if (!q || q.s !== pc.s || q.k !== pc.k) continue;
    const ox = i % w, oy = (i - ox) / w;
    for (const o of pieceMoves(st, l, v, ox, oy)) {
      if (o.to[2] !== x2 || o.to[3] !== y2 || !!o.cap !== !!m.cap || travelKind(st, o) !== kind || !allowed(st, o)) continue;
      if (ox === x && oy === y && o.to[0] === l2 && o.to[1] === v2) continue;
      rivals.push(o);
    }
  }
  let file = full, rank = full, target = full && kind > 0;
  const rankOf = (fx, fy) => (st.rs.rankOf ? st.rs.rankOf(fx, fy) : fy + 1);
  if (!full) {
    const pawnFile = pc.k === 'p' && (m.cap || kind > 0);
    for (const [f, r, tb] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
      if (tb && !kind) continue;
      const fileOn = f || pawnFile;
      const left = rivals.filter((o) => (!fileOn || o.from[2] === x) && (!r || rankOf(o.from[2], o.from[3]) === rankOf(x, y)) && (!tb || (o.to[0] === l2 && o.to[1] === v2)));
      file = !!fileOn; rank = !!r; target = !!tb;
      if (!left.length) break;
    }
  }
  // A board with layers (rs.squareName): a file and rank don't name a square, so a rival means the
  // whole source square.
  const from = st.rs.squareName && rank ? st.rs.squareName(x, y) : (file ? st.rs.files[x] : '') + (rank ? String(rankOf(x, y)) : '');
  const x_ = m.cap ? 'x' : '';
  const promo = pc.k === 'p' && st.rs.promotes(pc.s, x2, y2, st.mode) ? '=Q' : '';
  if (!kind) return `${board(l, v)}${p}${from}${x_}${squareName(st, x2, y2)}${promo}`;
  return `${board(l, v)}${p}${from}${kind === 2 ? '>>' : '>'}${x_}${target ? boardName(st, l2, v2) : ''}${squareName(st, x2, y2)}${promo}`;
}

/** Marks for events in a move list (as chess.com's four-player list): resign, time, claim, draw. */
export const EVENT_MARK = { resign: 'R', flag: 'T', claim: 'C', draw: '½' };

/**
 * A recorded turn as notation, from the position `st` before it to `after`: the moves (a duck's
 * square after its move: e4@e5), new timelines (>L1), the present moved (~), then + for check,
 * # for a king lost (mate, capture, explosion) or a won game, as in 5D and lichess notation.
 */
export function turnText(st, t, after, opts = {}) {
  if (t.event) return EVENT_MARK[t.event] || t.event;
  const parts = []; // {t: the move, note: what follows it (a new timeline)}
  let s = st, last = null;
  // The present as the standard game keeps it through an action: the turn's, lowered by branches.
  let present = turnOf(st, presentV(st));
  for (const r of t.moves) {
    let step;
    if (isCastRecord(r)) {
      // A spell: as the ruleset writes it, in its place among the moves.
      step = findCast(s, t.seat, r);
      if (!step) { parts.push({ t: '?', note: '' }); break; }
      parts.push({ t: s.rs.hooks.castText ? s.rs.hooks.castText(s, step, opts) : '@' + step.spell, note: '', l: step.at[0], branch: false });
      s = applyMove(s, step);
      last = null;
      continue;
    }
    if (r.length === 4) step = { place: r };
    else if (r.length === 5) step = extraMovesOn(s, t.seat, r[0], r[1]).find((m) => m.drop === r[4] && m.to[2] === r[2] && m.to[3] === r[3]);
    else step = findMove(s, t.seat, r.slice(0, 4), r.slice(4, 8));
    if (!step) { parts.push({ t: '?', note: '' }); break; }
    if (step.place) {
      // The duck: its square right after the move that made its board: e4@e5.
      const same = last && last[0] === r[0] && parts.length;
      const text = `@${same ? '' : boardName(s, r[0], r[1])}${squareName(s, r[2], r[3])}`;
      if (same) parts[parts.length - 1].t += text; else parts.push({ t: text, note: '' });
      s = place(s, r);
      continue;
    }
    const lines = s.lines.size;
    const text = moveText(s, step, opts);
    const s1 = applyMove(s, step);
    let note = '';
    if (s1.lines.size > lines) {
      // ~: the present moved back (the new timeline is active and starts before it).
      const nl = [...s1.lines.keys()].find((k) => !s.lines.has(k));
      const t1 = turnOf(s1, lineEnd(s1.lines.get(nl)));
      if (isActive(s1, nl) && t1 < present) { note = '~'; present = t1; }
      note += ` (>L${lineName(s1, nl)})`;
    }
    // Branching moves keep their place; the rest are listed by timeline (see below).
    parts.push({ t: text, note, l: step.drop ? step.to[0] : step.from[0], branch: s1.lines.size > lines });
    last = step.to;
    s = s1;
  }
  if (after && parts.length) {
    const outs = after.events.slice(st.events.length).filter((e) => e.type === 'out' && e.how !== 'stalemate' && e.how !== 'resign' && e.how !== 'flag');
    const won = after.over && !after.over.draw && after.over.winners.includes(t.seat);
    if (outs.length || won) parts[parts.length - 1].t += '#';
    else if (!after.over && after.rs.check !== 'none' && after.alive[toMove(after)] && inCheck(after, toMove(after))) parts[parts.length - 1].t += '+';
  }
  // As the standard game lists an action: the moves on one board first, by timeline (from the
  // mover's side), then the time travels in the order played.
  const dir = st.rs.seats[t.seat].side > 0 ? 1 : -1;
  const still = parts.filter((p) => !p.branch).sort((a, b) => (a.l == null || b.l == null ? 0 : dir * (a.l - b.l)));
  return still.concat(parts.filter((p) => p.branch)).map((p) => p.t + p.note).join(' ');
}
