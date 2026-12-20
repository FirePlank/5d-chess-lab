// The rule variants' multiverse board: the site's own board (board.js, MultiverseView), shown a
// position of the variant core (core/rules.js). Everything is drawn, animated and handled there,
// as on the Play and Analysis pages: boards, pieces, highlights, move dots and capture rings,
// arrows, check badges, the user's marks, the camera. This file only translates.
//
// Coordinates: the core numbers a board by its index v (n per turn for n seats, from 0); the site's
// board by turn t (from 1) and seat c, with its own index n * t + c = v + n. Points the pages use
// are the core's [l, v, x, y]; `point` and `pt` convert.
import { MultiverseView } from '../board.js';
import * as R from './core/rules.js';

const DEAD = '#8d8d8d';
/** Each core board's squares as the site's board takes them, made once (boards are immutable). */
const SQUARES = new WeakMap();
/** When each core board was first shown (Atomic's explosions play then; long ago: they don't). */
const BORN = new WeakMap();
const prefersMotion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
/** A position's identity for the site's board (a new one moves the camera to what changed). */
const IDS = new WeakMap();
let nextId = 1;

/** The site's board turn and seat of core board index v. */
const tc = (n, v) => [Math.floor(v / n) + 1, ((v % n) + n) % n];
/** A core point [l, v, x, y] as the site's [l, t, x, y] (its seat: `tc`). */
const lt = (n, p) => [p[0], tc(n, p[1])[0], p[2], p[3]];

/** The squares of core board b: {p, seat, tint?} per piece ({duck: true} for the duck). */
function squaresOf(st, b) {
  const alive = st.alive.join();
  const cached = SQUARES.get(b);
  if (cached && cached.alive === alive) return cached.sq;
  const seats = st.rs.seats, n = seats.length;
  const sq = b.sq.map((pc) => {
    if (!pc) return null;
    if (pc.s < 0) return { duck: true, p: 'd', seat: -1 };
    const seat = seats[pc.s];
    const out = { p: n === 2 && !seat.sprite ? (pc.s === 0 ? pc.k.toUpperCase() : pc.k) : pc.k.toUpperCase(), seat: pc.s };
    // A player who is out goes grey with four players (the game goes on); with two the game is
    // over and the pieces keep their colours, as on the standard board.
    if (!st.alive[pc.s] && n > 2) out.tint = DEAD;
    else if (n > 2 || seat.sprite) out.tint = seat.sprite || seat.color;
    return out;
  });
  SQUARES.set(b, { alive, sq });
  return sq;
}

/**
 * The site's board view of core position st (board.js's `view`, as the rules engine makes it for
 * standard 5D). `o`: what the page shows on it: `must` and `may` (the timelines the seat to move
 * must or may play), `draft` (the turn's steps so far), `last` (the last turn: {seat, moves}),
 * `checks` ({from, to, color?, arrow?, lines?}, core points).
 */
export function viewOf(st, o = {}) {
  const rs = st.rs, seats = rs.seats, n = seats.length;
  const now = performance.now();
  // Boards new since the last position play their explosion: a few at a time, after the first
  // showing, with motion allowed (a game loaded, or a jump through it, just shows them).
  let fresh = 0;
  for (const line of st.lines.values()) for (const b of line.boards) if (!BORN.has(b)) fresh++;
  const born = o.animate && fresh <= 12 && prefersMotion() ? now : -1e9;
  const boards = [];
  let lmin = Infinity, lmax = -Infinity, amin = Infinity, amax = -Infinity;
  const timelines = [], branches = [];
  const must = o.must || new Set(), may = o.may || new Set();
  for (const line of st.lines.values()) {
    lmin = Math.min(lmin, line.l); lmax = Math.max(lmax, line.l);
    const active = R.isActive(st, line.l);
    if (active) { amin = Math.min(amin, line.l); amax = Math.max(amax, line.l); }
    line.boards.forEach((b, j) => {
      const v = line.start + j;
      if (!BORN.has(b)) BORN.set(b, born);
      const [t, c] = tc(n, v);
      const next = line.boards[j + 1];
      // A skipped board (its seat is out): the one the next board was passed from, faded.
      // The move that made each board (`made`: its squares), through the whole game; a passed
      // board (copied on to the next seat) shows the move it was passed on from.
      let mv = b.mv;
      for (let k = j; !mv && k > 0 && line.boards[k].pass; k--) mv = line.boards[k - 1].mv;
      const made = mv ? [mv.from, mv.to].filter(Boolean) : null;
      const extra = {
        ...(next && next.pass ? { dim: 0.4 } : {}), ...(b.pass ? { passed: true } : {}), ...(made && made.length ? { made } : {}),
        ...(b.boom ? { boom: b.boom, bornAt: BORN.get(b) } : {}), ...(b.fx ? { fx: b.fx, bornAt: BORN.get(b) } : {}),
      };
      boards.push([line.l, t, c, squaresOf(st, b), extra]);
    });
    timelines.push({
      l: line.l, label: R.lineName(st, line.l), start: tc(n, line.start), end: tc(n, R.lineEnd(line)), active,
      status: must.has(line.l) ? 'mandatory' : may.has(line.l) ? 'optional' : 'unplayable',
      dot: line.creator >= 0 ? seats[line.creator].color : null,
    });
    if (line.parent != null) branches.push([line.l, line.parent, ...tc(n, line.start)]);
  }
  const pv = R.presentV(st);
  const [present, pc] = pv < Infinity ? tc(n, pv) : [1, 0];
  const player = st.over ? pc : R.toMove(st);
  // A move [l, v, x, y, l2, v2, x2, y2], a drop [l, v, x, y, piece] or a placement [l, v, x, y];
  // a spell (Spell 5D) [...at, ...dest?, '@name']: a board spell shows as a move, a free one not.
  const free = new Set(rs.freeSpells || []);
  const isFree = (r) => R.isCastRecord(r) && free.has(r[r.length - 1].slice(1));
  const move = (r) => {
    if (R.isCastRecord(r)) r = r.slice(0, -1);
    const from = r.slice(0, 4), to = r.length === 8 ? r.slice(4, 8) : from;
    return { from: lt(n, from), to: lt(n, to), c: tc(n, from[1])[1] };
  };
  const last = o.last && o.last.moves ? o.last.moves.filter((r) => r.length >= 4 && !isFree(r)).map(move) : [];
  const draft = (o.draft || []).filter((s) => !(s.spell && free.has(s.spell))).map((s) => {
    if (s.spell) return { from: lt(n, s.at), to: lt(n, s.dest || s.at), c: tc(n, s.at[1])[1] };
    const a = s.from || s.to || s.place, b = s.to || s.place || s.from;
    return { from: lt(n, a), to: lt(n, b), c: tc(n, a[1])[1] };
  });
  const checks = (o.checks || []).filter((c) => c.from && c.to).map((c) => ({
    from: lt(n, c.from), to: lt(n, c.to), c: tc(n, c.from[1])[1],
    ...(c.color ? { color: c.color } : {}), ...(c.arrow ? { arrow: c.arrow } : {}), ...(c.lines ? { lines: c.lines } : {}),
  }));
  // Spell 5D's lasting effects: frozen areas and sealed timelines, each with when it appeared.
  const effects = rs.hooks && rs.hooks.effects ? rs.hooks.effects(st).map((e) => {
    if (!BORN.has(e)) BORN.set(e, born);
    return { ...e, bornAt: BORN.get(e) };
  }) : null;
  if (!IDS.has(st)) IDS.set(st, nextId++);
  return {
    position: `v${IDS.get(st)}`, size: [rs.width, rs.height], seats: n, even: !!rs.even,
    seatColors: seats.map((s) => s.color), seatNames: seats.map((s) => s.name),
    onBoard: rs.onBoard ? (x, y) => rs.onBoard(x, y) : null, hex: !!rs.hex,
    // Boards with levels (Actual 5D Chess): each rank's label and each square's name.
    rankLabel: rs.rankLabel || null, squareLabel: rs.squareName || null,
    promoDot: !!(rs.promoRank && rs.promoRank(st.mode) === 8),
    boards, timelines, branches, present, player, noPresent: !!st.over,
    lines: [lmin, lmax], active: amin <= amax ? [amin, amax] : [0, 0],
    last, draft, checks, effects, status: st.over && st.over.reason === 'checkmate' ? 'checkmate' : null,
    // The passed boards checks come from, drawn faded (the standard board's phantom boards).
    phantom: (o.phantom || []).map(([l, v, b]) => [l, ...tc(n, v), squaresOf(st, b)]),
  };
}

/**
 * The site's board, for the rule variants' pages: `setState(st)` shows a core position,
 * `setOverlay(o)` what the page marks on it (in the core's points): `must`, `may`, `selected`,
 * `targets`, `draft` (the turn's steps), `last` (the last turn), `checks` (shown now) and
 * `badgeChecks` (behind the "!" badges, each with its timelines `lines`), `pv` (engine arrows
 * [{from, to, alpha}]), `visible` (Fog of war:
 * (l, v, x, y) => seen), `blind`, `marks` (squares marked on every board: the hill), `hl` (named
 * squares). Input comes back in the core's points through onSquare, onDragStart and onDrop.
 */
export class VariantBoard extends MultiverseView {
  constructor(canvas) {
    super(canvas);
    this.st = null;
    this.vo = {};
  }

  /**
   * A big change of size (a phone turned, a room's small board growing when the game starts)
   * shows the present again rather than a cut-off view.
   */
  resize() {
    const last = this.lastSize;
    super.resize();
    this.lastSize = [this.w, this.h];
    if (this.view && this.fitted && last && this.w > 50
      && (Math.abs(this.w - last[0]) > last[0] * 0.25 || Math.abs(this.h - last[1]) > last[1] * 0.25)) this.goPresent(true);
  }

  /** The site's square {l, v, t, c, x, y} as a core point [l, v, x, y]. */
  point(sq) { return sq ? [sq.l, sq.v - this.n, sq.x, sq.y] : null; }
  /** A core point as the site's square. */
  pt(p) { const [t, c] = tc(this.n, p[1]); return { l: p[0], v: p[1] + this.n, t, c, x: p[2], y: p[3] }; }

  // Callbacks in the core's points.
  get onSquare() { return this.cbSquare ? (sq) => this.cbSquare(this.point(sq)) : null; }
  set onSquare(f) { this.cbSquare = f; }
  get onDragStart() { return this.cbDrag ? (sq) => this.cbDrag(this.point(sq)) : null; }
  set onDragStart(f) { this.cbDrag = f; }
  get onDrop() { return this.cbDrop ? (a, b) => this.cbDrop(this.point(a), this.point(b)) : null; }
  set onDrop(f) { this.cbDrop = f; }

  setState(st) {
    const first = !this.st || this.st.rs !== st.rs;
    this.st = st;
    this.refresh(first);
  }

  setOverlay(o) {
    this.vo = o || {};
    this.refresh(false);
  }

  /** Show the position and the page's marks (both feed the view: playable timelines, checks). */
  refresh(first) {
    const st = this.st, o = this.vo;
    if (!st) return;
    const n = st.rs.seats.length;
    // While a turn is being built every check it leaves is drawn (as the standard board), with the
    // 4-player board's threats (coloured) and king-capture checks (drawn); else they wait behind
    // the "!" badges.
    const badge = o.draft && o.draft.length ? (o.badgeChecks || []).filter((c) => c.color || c.drawn) : (o.badgeChecks || []);
    this.setView(viewOf(st, { ...o, checks: [...(o.checks || []), ...badge], animate: !first }), { follow: !first });
    if (first) { this.fitted = false; this.resize(); }
    const vis = o.visible ? { mode: 'fog', sees: (l, v, x, y) => o.visible(l, v - n, x, y) } : o.blind ? { mode: 'blindfold', own: true } : { mode: 'normal' };
    this.setVisibility(vis);
    const sel = o.selected ? (({ l, t, c, x, y }) => ({ l, t, c, x, y }))(this.pt(o.selected)) : null;
    super.setOverlay({
      selected: sel, targets: (o.targets || []).map((p) => lt(n, p)),
      targetColor: o.targets && o.targets.length ? tc(n, o.targets[0][1])[1] : null, peek: !!o.peek,
      squareMarks: o.marks || [], named: (o.hl || []).map((q) => [q[0], q[1] + n, q[2], q[3]]),
      aim: o.aim || null, aimBoards: (o.aimBoards || []).map(([l, v]) => [l, v + n]),
      // Engine lines' arrows (Kairos on the analysis board): core points as the site's.
      pv: (o.pv || []).map((m) => { const [t, c] = tc(n, m.from[1]); const [t2] = tc(n, m.to[1]); return { from: [m.from[0], t, m.from[2], m.from[3]], to: [m.to[0], t2, m.to[2], m.to[3]], c, alpha: m.alpha }; }),
      // A review's lapse: the best action's arrows (the standard board's green).
      best: (o.best || []).map((m) => { const [t, c] = tc(n, m.from[1]); const [t2] = tc(n, m.to[1]); return { from: [m.from[0], t, m.from[2], m.from[3]], to: [m.to[0], t2, m.to[2], m.to[3]], c }; }),
    });
  }

  /** The square [l, v, x, y] under client point (px, py), or null. */
  hit(px, py) {
    const r = this.canvas.getBoundingClientRect();
    return this.point(this.pick(px - r.left, py - r.top));
  }
  /** Bring core board (l, v) into view. */
  show(l, v) { this.showBoards([[l, v + this.n]], true); }
  /** Centre on core boards [[l, v], ...] (a move clicked again in the list). */
  focus(list) {
    const on = list.map(([l, v]) => [l, v + this.n]).filter(([l, v]) => this.boards.has(`${l},${v}`));
    if (on.length) this.showBoards(on, true);
  }
  /** The user's marks as data for a teammate (the site's points: both pages use the same board). */
  marksData() { return this.getMarks(); }
}
