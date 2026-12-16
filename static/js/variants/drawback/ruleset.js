// Drawback 5D: standard 2-player 5D chess where each player has a secret drawback, a rule only
// they must keep (catalog.js has them all, ranked 1 to 5). As in Drawback Chess there is no
// check: you may leave your king attacked and you win by capturing a king, on any timeline. A
// player with no legal turn (their drawback may cause it) loses. A drawback's own loss condition
// ends the game at the start of a turn (either player's).
//
// Who has which drawback: the game's record carries `drawbacks` ([{id, p} | null] per seat, p
// its random details); forRecord makes the ruleset of that game. Online, the server deals them
// in secret (supabase/functions/game/variants.ts) and each page knows only what it may: its own
// player's, the other's once revealed or at the end. A drawback the page doesn't know is no
// restriction there (the server checks every turn with both).
//
// The core runs it through hooks: filterMove (a move the drawback forbids), turnOk (a turn that
// can't be submitted), turnStart (the turn's bookkeeping and the losses) and afterMove (what the
// drawbacks remember: the moves of this turn and the last, captures, king moves...).

import { classic } from '../classic/ruleset.js';
import {
  lineEnd, seatOf, sqIndex, onBoard, isActive, boardAt, pieceMoves, projectedAttacks, squareAttacked,
  replaceLatest, endGame, playable, presentV, seatMoves,
} from '../core/rules.js';
import { BY_ID, PIECE, cheb, DRAWBACKS as ALL, drawbackText as wordsOf, seeded as seededGen } from './catalog.js';

export { DRAWBACKS, LEVELS, BY_ID, drawbackText, deal, seeded } from './catalog.js';

/** A player's bookkeeping (st.vars.s[seat]), copied on change. */
const FRESH = {
  n: 0, // turns started
  cur: [], prev: [], last: null, // this turn's moves, the last turn's, the last move (summaries)
  att: false, checks: 0, // a king attacked at the start of this turn; how many turns started so
  kingMoves: 0, noKing: 0, noCap: 0, noTravel: 0, couldTravel: false,
  caps: 0, capSq: [], fromSq: [], capKinds: [], distUsed: 0,
  rooksMet: false, rook7: false, queenCapped: false, queenAxes: 0, lostKnight: false, tookRook: false,
};

function setMe(st, seat, patch) {
  const a = st.vars.s.slice();
  a[seat] = { ...a[seat], ...patch };
  st.vars.s = a;
}

/** The drawback of `seat` in this game ({id, p} and its definition), or null. */
function drawbackOf(st, seat) {
  const d = st.vars.db && st.vars.db[seat];
  const def = d && BY_ID[d.id];
  return def ? { d, def } : null;
}

const hash = (a, b) => { let h = (a ^ Math.imul(b + 0x9e3779b9, 0x85ebca6b)) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; return (h ^ (h >>> 16)) >>> 0; };

/** The raw moves (no drawback) of `seat`'s pieces on board (l, v), cached per position. */
const RAW = new WeakMap();
function rawOn(st, l, v) {
  let m = RAW.get(st.lines);
  if (!m) RAW.set(st.lines, (m = new Map()));
  const key = `${l},${v}`;
  let out = m.get(key);
  if (!out) {
    out = [];
    const b = boardAt(st, l, v);
    const w = st.rs.width;
    for (let i = 0; i < b.sq.length; i++) {
      const pc = b.sq[i];
      if (!pc || pc.s !== seatOf(st, v)) continue;
      const x = i % w, y = (i - x) / w;
      for (const mv of pieceMoves(st, l, v, x, y)) out.push({ ...mv, k: pc.k, to: mv.to });
    }
    m.set(key, out);
  }
  return out;
}

/** Each latest board: (q, line {l, active}, x, y, b) for every piece; stops at the first true. */
function anyPiece(st, fn) {
  const w = st.rs.width;
  for (const line of st.lines.values()) {
    const b = line.boards[line.boards.length - 1];
    const info = { l: line.l, active: isActive(st, line.l) };
    for (let i = 0; i < b.sq.length; i++) {
      const q = b.sq[i];
      if (q && q.s >= 0 && fn(q, info, i % w, (i - (i % w)) / w, b)) return true;
    }
  }
  return false;
}

function around(st, b, x, y, pred, skip = null) {
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const x2 = x + dx, y2 = y + dy;
    if (!onBoard(st, x2, y2) || (skip && skip[0] === x2 && skip[1] === y2)) continue;
    const q = b.sq[sqIndex(st, x2, y2)];
    if (q && q.s >= 0 && pred(q)) return true;
  }
  return false;
}

const madeBy = (st, s) => { let n = 0; for (const line of st.lines.values()) if (line.creator === s) n++; return n; };
const relRank = (st, seat, y) => (seat === 0 ? y : st.rs.height - 1 - y);
const kingAttacked = (st, seat) => projectedAttacks(st, 1 - seat, (q) => q.s === seat && q.k === 'k').length > 0;

/** The context of drawback checks shared by moves, turns and losses. */
function baseCtx(st, seat, d) {
  const v = st.vars;
  const me = v.s[seat], them = v.s[1 - seat];
  return {
    st, seat, opp: 1 - seat, p: d.p || {}, me, them, side: st.rs.seats[seat].side,
    toMove: (() => { const pv = presentV(st); return Number.isFinite(pv) ? seatOf(st, pv) : -1; })(),
    relRank: (y) => relRank(st, seat, y),
    madeBy: (s) => madeBy(st, s),
    any: (fn) => anyPiece(st, fn),
    count: (pred) => { let n = 0; anyPiece(st, (q) => { if (pred(q)) n++; return false; }); return n; },
    around: (b, x, y, pred) => around(st, b, x, y, pred),
    countOn: (b, pred) => b.sq.reduce((n, q) => n + (q && pred(q) ? 1 : 0), 0),
    daily: (arr) => arr[hash(d.p.seed || 0, me.n) % arr.length],
    lucky: (x, y) => (hash(hash(d.p.seed || 0, me.n), x * 16 + y) & 1) === 0,
  };
}

/** The context of move m (by the seat to move on its board) for its drawback. */
function moveCtx(st, m, seat, d) {
  const c = baseCtx(st, seat, d);
  const [l, v, x, y] = m.from, [l2, v2, x2, y2] = m.to;
  const T = st.rs.seats.length;
  const b = boardAt(st, l, v), tb = boardAt(st, l2, v2);
  const pc = b.sq[sqIndex(st, x, y)];
  const sgn = seat === 0 ? 1 : -1;
  const dx = x2 - x, dy = y2 - y, dt = (v2 - v) / T, dl = l2 - l;
  // The board the piece lands on, as it will be (for the squares next to it and their defence).
  const after = () => {
    if (c._after) return c._after;
    const sq = tb.sq.slice();
    if (l === l2 && v === v2) sq[sqIndex(st, x, y)] = null;
    if (m.ep) sq[sqIndex(st, m.ep[0], m.ep[1])] = null;
    sq[sqIndex(st, x2, y2)] = pc;
    return (c._after = { sq });
  };
  Object.assign(c, {
    m, pc, k: pc.k, cap: m.cap || null, l, v, x, y, l2, v2, x2, y2, dx, dy, dt, dl, b, tb,
    dist: Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dt), Math.abs(dl)),
    travel: dt !== 0 || dl !== 0,
    branch: lineEnd(st.lines.get(l2)) !== v2,
    active2: isActive(st, l2),
    dark2: (x2 + y2) % 2 === 0,
    rank2: relRank(st, seat, y2),
    fwd: sgn,
    lx: Math.sign(dx * sgn), // + to the player's right, - to their left
    must: playable(st, seat).must.includes(l),
    made: madeBy(st, seat),
    board: () => rawOn(st, l, v),
    near: (pred) => around(st, b, x, y, pred),
    near2: (pred) => around(st, after(), x2, y2, pred, null) ,
    board2Has: (pred) => tb.sq.some((q, i) => q && pred(q, i % st.rs.width, Math.floor(i / st.rs.width))),
    at: (ax, ay, pred) => onBoard(st, ax, ay) && !!b.sq[sqIndex(st, ax, ay)] && pred(b.sq[sqIndex(st, ax, ay)]),
    passes: (px, py) => {
      if (x2 === px && y2 === py) return true;
      if (pc.k === 'n' || pc.k === 'k' || pc.k === 'p') return false;
      const n = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dt), Math.abs(dl));
      for (let i = 1; i < n; i++) if (x + Math.sign(dx) * i === px && y + Math.sign(dy) * i === py) return true;
      return false;
    },
    // Defended: on the board it lands on (as it will be), an own piece other than the mover attacks it.
    defended2: () => {
      const a = after();
      const sq = a.sq.slice();
      sq[sqIndex(st, x2, y2)] = null; // its own square, as if a piece took it there
      return squareAttacked(st, { sq }, x2, y2, 1 - seat);
    },
    attackedHere: () => squareAttacked(st, b, x, y, seat),
    kingDist: () => kingDistOn(st, b, x, y, 1 - seat),
    kingDist2: () => kingDistOn(st, after(), x2, y2, 1 - seat),
  });
  return c;
}

function kingDistOn(st, b, x, y, kingSeat) {
  let best = 99;
  const w = st.rs.width;
  for (let i = 0; i < b.sq.length; i++) {
    const q = b.sq[i];
    if (q && q.k === 'k' && q.s === kingSeat) best = Math.min(best, cheb(x, y, i % w, (i - (i % w)) / w));
  }
  return best;
}

function turnCtx(st, seat, d) {
  const c = baseCtx(st, seat, d);
  c.moves = c.me.cur;
  // Boards of `seat` still to play with a move its drawback allows.
  c.optionalLeft = () => {
    let n = 0;
    for (const line of st.lines.values()) {
      const e = lineEnd(line);
      if (seatOf(st, e) !== seat) continue;
      if (seatMoves(st, seat, (mv) => mv.from && mv.from[0] === line.l && mv.from[1] === e).length) n++;
    }
    return n;
  };
  c.attacking = () => projectedAttacks(st, seat, (q) => q.s === 1 - seat && q.k === 'k').length > 0;
  return c;
}

/** Whether `seat` (its turn starting) can travel at all: a raw move to another board. */
function canTravel(st, seat) {
  for (const line of st.lines.values()) {
    const e = lineEnd(line);
    if (seatOf(st, e) !== seat) continue;
    if (rawOn(st, line.l, e).some((mv) => mv.to[0] !== mv.from[0] || mv.to[1] !== mv.from[1])) return true;
  }
  return false;
}

/** Whether two of `seat`'s rooks stand connected on a latest board. */
function rooksConnected(st, seat) {
  const w = st.rs.width;
  for (const line of st.lines.values()) {
    const b = line.boards[line.boards.length - 1];
    const rooks = [];
    for (let i = 0; i < b.sq.length; i++) if (b.sq[i] && b.sq[i].s === seat && b.sq[i].k === 'r') rooks.push([i % w, Math.floor(i / w)]);
    for (let a = 0; a < rooks.length; a++) for (let c = a + 1; c < rooks.length; c++) {
      const [x1, y1] = rooks[a], [x2, y2] = rooks[c];
      if (x1 !== x2 && y1 !== y2) continue;
      const sx = Math.sign(x2 - x1), sy = Math.sign(y2 - y1);
      let clear = true;
      for (let k = 1; k < Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)); k++) if (b.sq[sqIndex(st, x1 + sx * k, y1 + sy * k)]) { clear = false; break; }
      if (clear) return true;
    }
  }
  return false;
}

const totalBoards = (st) => { let n = 0; for (const line of st.lines.values()) n += line.boards.length; return n; };

const hooks = {
  filterMove(st, m) {
    if (!m.from || st.over) return true;
    const seat = seatOf(st, m.from[1]);
    const x = drawbackOf(st, seat);
    if (!x || !x.def.move) return true;
    return !!x.def.move(moveCtx(st, m, seat, x.d));
  },

  turnOk(st, seat) {
    const x = drawbackOf(st, seat);
    if (!x || !x.def.turn || st.over) return true;
    return !!x.def.turn(turnCtx(st, seat, x.d));
  },

  turnText(st, seat) {
    const x = drawbackOf(st, seat);
    return x ? `Your drawback (${x.def.name}) forbids ending the turn like this` : 'Finish the move';
  },

  /** The bookkeeping of the turn that ended and the one starting, then the drawbacks' losses. */
  turnStart(st, seat) {
    const mark = `${seat}:${totalBoards(st)}`;
    if (st.vars.mark === mark) return;
    st.vars.mark = mark;
    const o = 1 - seat;
    const done = st.vars.s[o];
    if (done.n > 0) {
      const cur = done.cur;
      setMe(st, o, {
        prev: cur, cur: [],
        noCap: cur.some((t) => t.cap) ? 0 : done.noCap + 1,
        noKing: cur.some((t) => t.k === 'k') ? 0 : done.noKing + 1,
        noTravel: cur.some((t) => t.travel) ? 0 : done.noTravel + 1,
      });
    }
    const x = drawbackOf(st, seat);
    const att = !!x && kingAttacked(st, seat);
    const me = st.vars.s[seat];
    setMe(st, seat, {
      n: me.n + 1, cur: [], att, checks: me.checks + (att ? 1 : 0),
      couldTravel: !!x && x.def.id === 'time-lord' && canTravel(st, seat),
      rooksMet: me.rooksMet || (!!x && x.def.id === 'rook-buddies' && rooksConnected(st, seat)),
    });
    // The player whose turn just ended first: their own last turn may have broken it.
    for (const s of [o, seat]) {
      const y = drawbackOf(st, s);
      if (!y || !y.def.lose || !st.vars.s[s].n) continue;
      if (y.def.lose(baseCtx(st, s, y.d))) {
        st.events.push({ type: 'drawback', seat: s, id: y.d.id });
        st.vars.broke = { seat: s, id: y.d.id };
        endGame(st, [1 - s], 'drawback');
        return;
      }
    }
  },

  /** What the drawbacks remember of move m (and Bishop Fan Club's promotions). */
  afterMove(st, m, created) {
    if (!m.from) return;
    const [l, v, x, y] = m.from, [l2, v2, x2, y2] = m.to;
    const pc = boardAt(st, l, v).sq[sqIndex(st, x, y)];
    const seat = pc.s;
    const T = st.rs.seats.length;
    const dx = x2 - x, dy = y2 - y, dt = (v2 - v) / T, dl = l2 - l;
    const dist = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dt), Math.abs(dl));
    const lineL = created[created.length - 1];
    const line = st.lines.get(lineL);
    const nb = line.boards[line.boards.length - 1];
    const cap = m.cap || null;
    const summary = {
      k: pc.k, cap: cap ? cap.k : null, l2: lineL, x2, y2, dist, dark: (x2 + y2) % 2 === 0,
      lx: Math.sign(dx * (seat === 0 ? 1 : -1)), travel: dt !== 0 || dl !== 0, branch: lineL !== l2,
      nearKing: around(st, nb, x2, y2, (q) => q.s === 1 - seat && q.k === 'k'),
    };
    const me = st.vars.s[seat];
    const patch = {
      cur: me.cur.concat([summary]), last: summary, distUsed: me.distUsed + dist,
      fromSq: me.fromSq.includes(`${l},${x},${y}`) ? me.fromSq : me.fromSq.concat([`${l},${x},${y}`]),
    };
    if (pc.k === 'k') patch.kingMoves = me.kingMoves + 1;
    if (cap && cap.k !== 'k') {
      patch.caps = me.caps + 1;
      if (!me.capSq.includes(`${lineL},${x2},${y2}`)) patch.capSq = me.capSq.concat([`${lineL},${x2},${y2}`]);
      if (!me.capKinds.includes(pc.k)) patch.capKinds = me.capKinds.concat([pc.k]);
      if (pc.k === 'q') patch.queenCapped = true;
      if (cap.k === 'r') patch.tookRook = true;
      if (cap.k === 'n') setMe(st, 1 - seat, { lostKnight: true });
    }
    if (pc.k === 'q' && !me.queenAxes) patch.queenAxes = (dx !== 0) + (dy !== 0) + (dt !== 0) + (dl !== 0);
    if (pc.k === 'r' && relRank(st, seat, y2) === 6) patch.rook7 = true;
    setMe(st, seat, patch);
    const x0 = drawbackOf(st, seat);
    if (x0 && x0.def.id === 'rook-buddies' && !st.vars.s[seat].rooksMet && rooksConnected(st, seat)) setMe(st, seat, { rooksMet: true });
    // Bishop Fan Club: its pawns promote to bishops.
    if (x0 && x0.def.promote && pc.k === 'p') {
      const i = sqIndex(st, x2, y2);
      const q = nb.sq[i];
      if (q && q.pr && q.s === seat && q.k === 'q') {
        const sq = nb.sq.slice();
        sq[i] = { ...q, k: x0.def.promote };
        replaceLatest(st, lineL, { ...nb, sq });
      }
    }
  },

  /** For the page: `seat`'s drawback (known or not) and today's random draw. */
  drawback(st, seat) {
    const x = drawbackOf(st, seat);
    if (!x) return null;
    const me = st.vars.s[seat];
    const c = baseCtx(st, seat, x.d);
    let today = null;
    const kinds = ['p', 'n', 'b', 'r', 'q'];
    if (x.def.id === 'gambler') today = `This turn: no ${PIECE[c.daily(kinds)]} moves`;
    if (x.def.id === 'brainless') today = `This turn: the ${PIECE[c.daily(kinds)]} must move`;
    if (x.def.id === 'winds') today = `This turn: no moves to your ${c.daily([-1, 1]) < 0 ? 'left' : 'right'}`;
    if (x.def.id === 'colorblind') today = `This turn: no moves to ${c.daily([true, false]) ? 'dark' : 'light'} squares`;
    if (x.def.id === 'unlucky') today = 'This turn: the marked squares are off limits';
    if (x.def.id === 'unspooling') today = `${120 - me.distUsed} squares of movement left`;
    if (x.def.id === 'octopus') today = `${8 - me.caps} captures left`;
    if (x.def.id === 'out-of-breath') today = me.kingMoves ? 'Your king has moved' : 'Your king has not moved yet';
    if (x.def.id === 'three-check') today = `Checks so far: ${me.checks}`;
    return { ...x.d, def: x.def, today, n: me.n };
  },
};

export const drawback = {
  ...classic,
  id: 'drawback',
  check: 'none',
  // No legal turn loses (as in Drawback Chess): the drawback may leave a player without one.
  stalemate: 'out',
  reasonText: { stalemate: 'no legal turn', drawback: 'drawback broken' },
  // For the page: the catalog, the words of one and the seeded generator (the analysis board's picker).
  drawbackList: ALL,
  drawbackText: wordsOf,
  drawbackSeeded: seededGen,
  initVars: (n) => ({ db: Array(n).fill(null), s: Array.from({ length: n }, () => ({ ...FRESH })), mark: null }),
  hooks,
};
export const ruleset = drawback;

/** The ruleset of a game whose record deals `rec.drawbacks` ([{id, p} | null] per seat). */
export function forRecord(rs, rec) {
  const db = rec && Array.isArray(rec.drawbacks) ? rec.drawbacks.map((d) => (d && BY_ID[d.id] ? { id: d.id, p: d.p || {} } : null)) : null;
  if (!db) return rs;
  const init = rs.initVars;
  return { ...rs, initVars: (n) => ({ ...init(n), db }) };
}
drawback.forRecord = forRecord;

export const meta = {
  id: 'drawback',
  name: 'Drawback 5D',
  players: 2,
  drawbacks: true,
  tagline: 'Each side has a secret drawback, a rule only they must keep. No check: capture the king.',
  // The rules card: [title, text] (the variants page shows the first three).
  rules: [
    ['Your drawback', `Standard 5D chess, but each player has a secret drawback: one extra rule only they must obey, such as "you can't capture knights". There are ${ALL.length}, from level 1 (Light) to 5 (Brutal), and the site won't let you break yours.`],
    ['Winning', 'There is no check. You win by capturing a king on any timeline. A player with no legal turn loses, so your drawback can cost you the game.'],
    ['Losing conditions', 'Some drawbacks are a way to lose instead ("you lose if ..."). They are checked at the start of every turn.'],
    ['Secret', 'Only you see your drawback. You can reveal it to your opponent at any time. Spectators see neither, and both are shown when the game ends.'],
    ['Difficulty', 'The game\'s creator picks each side\'s level, or random, and the drawback is dealt at random from that level. Give the stronger player a harder one.'],
    ['Words used', '"Attacked": an enemy piece on a latest board could capture there, at the start of your turn. "Travel": a move to another board, back in time or to another timeline. "Turn": all your moves until you submit.'],
  ],
};
