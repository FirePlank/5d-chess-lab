// Multiverse renderer: every board of every timeline on one pannable, zoomable canvas.
//
// World layout (1 unit = 1 square): the board of timeline l at half-turn v = 2t + c (c = 1 for
// black's boards) has its top-left corner at (v * pitchX, row(l) * pitchY). Timelines are rows
// (positive lines below from White's side), half-turns are columns, so the present is a
// vertical band. Flipping mirrors the rows and turns every board around.

import { prefs } from './prefs.js';
import { CLASSIC, setClassicDark, classicArrow, classicGap, checkBoards, drawClassicBackground, drawClassicBoard, drawClassicCoords, drawClassicLabels, sq, muteColor } from './board-classic.js';

const PIECE_FILES = {
  k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn',
  u: 'unicorn', d: 'dragon', w: 'brawn', s: 'princess', y: 'royalqueen', c: 'commonking',
};
const GAP_X = 1.7;
const GAP_Y = 2.4;
// The user's markers (5dcol's default author colour, purple).
const MARK_ARROW = 'rgba(155, 89, 182, 0.72)';
/** Game review: the best action on a lapse (lichess's pale green). */
const BEST_ARROW = 'rgba(21, 120, 27, 0.62)';
const MARK_SQUARE = 'rgba(155, 89, 182, 0.5)';
// The tutorial's marks (see `drawLesson`): gold, and red for a place with no board (the void).
const LESSON = [255, 190, 30];
const LESSON_VOID = [231, 76, 60];
// Boards that an action adds slide in (and boards an undo removes slide out) over this long.
const ENTER_MS = 240;
const LEAVE_MS = 180;
// Larger changes (jumping to another position) just redraw.
const MAX_ANIMATED = 12;
// The camera follows on a critically damped spring of this rate (1/s): it eases in and out,
// settles in about a third of a second, and a new target mid-flight bends its path without a
// jolt.
const CAMERA_RATE = 16;
const easeOut = (p) => 1 - (1 - p) ** 3;
const easeIn = (p) => p * p * p;
/** A check's identity within a position (its attacker's square and the royal's). */
const checkKey = (ch) => `${ch.from.join(',')}>${ch.to.join(',')}`;

/** Parse a board FEN (rows top to bottom, `*` after unmoved pieces) into a W*H array. */
export function parseFen(fen, w, h) {
  const sq = new Array(w * h).fill(null);
  const rows = fen.split('/');
  for (let r = 0; r < rows.length && r < h; r++) {
    const y = h - 1 - r;
    let x = 0;
    for (const ch of rows[r]) {
      if (ch >= '0' && ch <= '9') x += ch.charCodeAt(0) - 48;
      else if (ch === '*') { if (x > 0 && sq[y * w + x - 1]) sq[y * w + x - 1].unmoved = true; }
      else { if (x < w) sq[y * w + x] = { p: ch, unmoved: false }; x++; }
    }
  }
  return sq;
}

class PieceSet {
  constructor() {
    this.images = {};
    this.cache = new Map();
    this.ready = Promise.all(Object.entries(PIECE_FILES).flatMap(([k, name]) => ['white', 'black'].map((col) => new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve();
      img.onerror = () => resolve();
      img.src = `pieces/${name}-${col}.svg`;
      this.images[(col === 'white' ? k.toUpperCase() : k)] = img;
    }))));
  }
  /** A raster of piece `p` at about `px` pixels (power-of-two buckets). */
  get(p, px) {
    const size = Math.max(8, Math.min(256, 2 ** Math.ceil(Math.log2(px))));
    const key = p + size;
    let c = this.cache.get(key);
    if (!c) {
      const img = this.images[p];
      if (!img || !img.complete || !img.naturalWidth) return null;
      c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, 0, 0, size, size);
      this.cache.set(key, c);
    }
    return c;
  }
}

const pieces = new PieceSet();

/** A raster of piece `p` (FEN letter) at about `px` pixels, once the images are loaded. */
export function pieceImage(p, px) { return pieces.get(p, px); }

export class MultiverseView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.view = null;
    this.boards = new Map(); // "l,v" -> {l, t, c, v, squares}
    this.flipped = false;
    this.cam = { x: 0, y: 0, s: 40 };
    this.target = null; // camera animation target
    this.targetMode = 'spring'; // 'spring' (moves to show something) or 'lerp' (wheel zoom)
    this.vel = { x: 0, y: 0, s: 0 }; // spring velocity; s in log scale
    this.anims = new Map(); // "l,v" -> {t0, dur, dy, off, alpha}: boards sliding in
    this.leaving = []; // {b, t0, dur, dy, off, alpha}: boards sliding out
    this.lastStep = 0;
    this.overlay = { selected: null, targets: [], pv: [], hint: [], hover: null, readonly: false, lesson: null };
    // What the player is shown (a display mode: see `setVisibility` and `sees`).
    this.visibility = { mode: 'normal', reveal: false };
    // Checks: those shown by clicking a "!" badge (by `checkKey`), the badges drawn last frame
    // (for clicks), and the badge under the pointer.
    this.revealed = new Set();
    this.badges = [];
    this.hoverBadge = null;
    // The user's markers (as 5dcol): squares and arrows, by board (l, v) and square, kept
    // until a new game; `pendingArrow` is a Ctrl+right-clicked square awaiting its end.
    this.marks = { squares: new Map(), arrows: new Map() };
    this.pendingArrow = null;
    this.markDrag = null;
    this.colors = {};
    this.dirty = true;
    this.onSquare = null;
    this.onHover = null;
    // The board editor, while it is open: it takes the pointer (see `editorInfo`) and draws over
    // the boards (`drawWorld`, `drawScreen`).
    this.editor = null;
    this.pointers = new Map();
    this.readColors();
    pieces.ready.then(() => this.redraw());
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.bindInput();
    this.resize();
    const loop = (now) => {
      this.step(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement);
    // The Classic board style (board-classic.js) draws the boards as the 5D Chess app does.
    const board = document.documentElement.dataset.board;
    const classic = board === 'classic';
    // It follows the site's theme: the app's light scene, or a dark one; a page may choose
    // with data-classic="light" or "dark" (the stream overlay, which has no theme setting).
    const root = document.documentElement;
    setClassicDark((root.dataset.classic || root.dataset.theme) === 'dark');
    if (classic !== !!this.classic) {
      this.classic = classic;
      this.classicChecks = new Set();
      // Boards sit further apart: keep the same part of the multiverse in view.
      if (this.view && this.w > 0) this.fit(false, true);
    }
    const v = (n) => cs.getPropertyValue(n).trim();
    this.colors = {
      bg: v('--mv-bg'), lane: v('--mv-lane'), text: v('--mv-text'), textStrong: v('--mv-text-strong'),
      frameW: v('--mv-frame-w'), frameB: v('--mv-frame-b'), outline: v('--mv-outline'), present: v('--mv-present'),
      branch: v('--mv-branch'), presentEdge: v('--mv-present-edge'),
      // The present band, in the colour of the side to move (fill, edge); pages that don't set
      // these (the stream overlay) get the accent column.
      presentW: v('--mv-present-w'), presentWEdge: v('--mv-present-w-edge'), presentB: v('--mv-present-b'), presentBEdge: v('--mv-present-b-edge'), inactive: parseFloat(v('--mv-inactive')) || 0.5,
      light: v('--sq-light'), dark: v('--sq-dark'), last: v('--hl-last'), select: v('--hl-select'), target: v('--hl-target'),
      draft: v('--hl-draft'), check: v('--hl-check'), arMove: v('--ar-move'), arCheck: v('--ar-check'), arPv: v('--ar-pv'),
      arDraft: v('--ar-draft'), peek: v('--hl-peek'), peekSelect: v('--hl-peek-select'), accent: v('--accent'), font: getComputedStyle(document.body).fontFamily,
    };
    this.redraw();
  }

  redraw() { this.dirty = true; }

  /** Paler, less saturated squares: the board shows analysis, not the game (the stream). */
  setMuted(on) {
    if (!!this.muted === !!on) return;
    this.muted = !!on;
    this.redraw();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
    if (!this.fitted && this.view && this.w > 0) this.fit(false, true);
    this.redraw();
  }

  // ---------------------------------------------------------------- geometry
  get bw() { return this.view ? this.view.size[0] : 8; }
  get bh() { return this.view ? this.view.size[1] : 8; }
  // The Classic style spaces boards as the app does: a quarter board apart both ways.
  get px() { return this.bw + (this.classic ? classicGap(this) : GAP_X); }
  get py() { return this.bh + (this.classic ? classicGap(this) : GAP_Y); }
  row(l) { return this.flipped ? -l : l; }
  boardX(v) { return v * this.px; }
  boardY(l) { return this.row(l) * this.py; }
  /** World coordinates of the centre of square (x, y) on board (l, v). */
  squareCenter(l, v, x, y) {
    const col = this.flipped ? this.bw - 1 - x : x;
    const rw = this.flipped ? y : this.bh - 1 - y;
    return [this.boardX(v) + col + 0.5, this.boardTop(l, v) + rw + 0.5];
  }
  /** The top of board (l, v) as drawn: its row, plus its offset while it slides in. */
  boardTop(l, v) {
    const a = this.anims.size ? this.anims.get(`${l},${v}`) : null;
    return this.boardY(l) + (a ? a.off : 0);
  }
  toScreen(wx, wy) { return [(wx - this.cam.x) * this.cam.s + this.w / 2, (wy - this.cam.y) * this.cam.s + this.h / 2]; }
  toWorld(sx, sy) { return [(sx - this.w / 2) / this.cam.s + this.cam.x, (sy - this.h / 2) / this.cam.s + this.cam.y]; }

  /**
   * The board slot under a screen point, whether or not a board is there: {l, v, t, c} plus
   * the square {x, y} when the point is on the board's squares (`inside`).
   */
  pickSlot(sx, sy) {
    const [wx, wy] = this.toWorld(sx, sy);
    const v = Math.floor(wx / this.px);
    const rowIdx = Math.floor(wy / this.py);
    const l = this.flipped ? -rowIdx : rowIdx;
    const bx = wx - v * this.px, by = wy - rowIdx * this.py;
    const inside = bx >= 0 && by >= 0 && bx < this.bw && by < this.bh;
    const col = Math.min(this.bw - 1, Math.max(0, Math.floor(bx))), rw = Math.min(this.bh - 1, Math.max(0, Math.floor(by)));
    return { l, v, t: v >> 1, c: v & 1, inside, x: this.flipped ? this.bw - 1 - col : col, y: this.flipped ? rw : this.bh - 1 - rw, wx, wy };
  }

  /** What the editor gets with a pointer event: the screen point and the slot under it. */
  editorInfo(e) {
    return { sx: e.offsetX, sy: e.offsetY, slot: this.pickSlot(e.offsetX, e.offsetY), e };
  }

  /** The square under a screen point: {l, t, c, v, x, y} or null. */
  pick(sx, sy) {
    if (!this.view) return null;
    const [wx, wy] = this.toWorld(sx, sy);
    const v = Math.floor(wx / this.px);
    const rowIdx = Math.floor(wy / this.py);
    const l = this.flipped ? -rowIdx : rowIdx;
    const bx = wx - v * this.px, by = wy - rowIdx * this.py;
    if (bx < 0 || by < 0 || bx >= this.bw || by >= this.bh) return null;
    if (!this.boards.has(`${l},${v}`)) return null;
    const col = Math.floor(bx), rw = Math.floor(by);
    const x = this.flipped ? this.bw - 1 - col : col;
    const y = this.flipped ? rw : this.bh - 1 - rw;
    return { l, v, t: v >> 1, c: v & 1, x, y };
  }

  bounds() {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const b of this.boards.values()) {
      const bx = this.boardX(b.v), by = this.boardY(b.l);
      x0 = Math.min(x0, bx); x1 = Math.max(x1, bx + this.bw);
      y0 = Math.min(y0, by); y1 = Math.max(y1, by + this.bh);
    }
    if (x0 === Infinity) return [0, 0, this.bw, this.bh];
    // In the editor, room around the boards for the slots where boards can be added.
    if (this.editor) return [x0 - this.px, y0 - this.py, x1 + this.px, y1 + this.py];
    return [x0, y0, x1, y1];
  }

  /** Move the camera so that a world rectangle fits (with margins). */
  frame(x0, y0, x1, y1, animate = true, maxScale = 80) {
    const padX = 48, padY = 56;
    const s = Math.max(2, Math.min(maxScale, (this.w - 2 * padX) / Math.max(1, x1 - x0), (this.h - 2 * padY) / Math.max(1, y1 - y0)));
    this.moveTo({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, s }, animate);
  }
  /**
   * The whole multiverse in view. With `readable` (on load), a multiverse too long to show at a
   * readable size keeps every timeline in view around the present.
   */
  fit(animate = true, readable = false) {
    if (!this.w) return;
    this.fitted = true;
    const [x0, y0, x1, y1] = this.bounds();
    const sx = (this.w - 80) / (x1 - x0 + 2), sy = (this.h - 72) / (y1 - y0 + 2);
    const MIN = 4;
    if (!readable || Math.min(sx, sy) >= MIN) return this.frame(x0 - 1.5, y0 - 1.5, x1 + 0.5, y1 + 0.5, animate, 60);
    const s = Math.max(MIN, Math.min(sy, 18));
    // The present a little left of centre, so the boards after it show too; never past the end.
    const vw = this.w / s;
    const present = this.view ? this.boardX(2 * this.view.present + this.view.player) + this.bw / 2 : x1;
    const x = Math.min(present + vw * 0.15, x1 + 1 - vw / 2);
    this.moveTo({ x, y: (y0 + y1) / 2, s }, animate);
  }
  /** Show the boards on the present, as large as they fit. */
  goPresent(animate = true) {
    if (!this.view) return;
    const v = 2 * this.view.present + this.view.player;
    const [a0, a1] = this.view.active;
    const ys = [this.boardY(a0), this.boardY(a1)];
    const x0 = this.boardX(Math.max(0, v - 3)), x1 = this.boardX(v) + this.bw;
    let [y0, y1] = [Math.min(...ys) - 1.5, Math.max(...ys) + this.bh + 0.5];
    // Many timelines: keep squares readable, centred on the main line.
    const maxRows = Math.max(1, Math.floor((this.h - 112) / 14 / this.py));
    if ((y1 - y0) / this.py > maxRows) {
      const mid = this.boardY(0) + this.bh / 2;
      y0 = mid - (maxRows * this.py) / 2;
      y1 = mid + (maxRows * this.py) / 2;
    }
    this.frame(x0 - 1, y0, x1 + 1, y1, animate, 60);
  }
  moveTo(t, animate = true) {
    if (animate && prefs.animations) {
      if (this.targetMode !== 'spring') this.vel = { x: 0, y: 0, s: 0 };
      this.target = t;
      this.targetMode = 'spring';
    } else this.stopCamera(t);
    this.redraw();
  }
  /** Stop any camera motion (at `at`, if given). */
  stopCamera(at = null) {
    if (at) this.cam = { ...at };
    this.target = null;
    this.vel = { x: 0, y: 0, s: 0 };
  }
  zoomAt(factor, sx = this.w / 2, sy = this.h / 2) {
    const base = this.target || this.cam;
    const s = Math.max(1.2, Math.min(220, base.s * factor));
    const [wx, wy] = [(sx - this.w / 2) / base.s + base.x, (sy - this.h / 2) / base.s + base.y];
    this.target = { x: wx - (sx - this.w / 2) / s, y: wy - (sy - this.h / 2) / s, s };
    this.targetMode = 'lerp';
    this.vel = { x: 0, y: 0, s: 0 };
    this.redraw();
  }
  setFlipped(f) {
    if (f === this.flipped) return;
    const c = this.cam;
    this.flipped = f;
    this.cam = { ...c, y: -c.y + (this.bh) };
    if (this.target) this.target = { ...this.target, y: -this.target.y + this.bh };
    this.redraw();
  }

  // ---------------------------------------------------------------- data
  /** Show a position (a `view` from the rules core). */
  setView(view, { follow = true } = {}) {
    const prev = this.view;
    const old = this.boards;
    this.view = view;
    if (!prev || prev.position !== view.position) this.revealed.clear();
    this.boards = new Map();
    const [w, h] = view.size;
    for (const [l, t, c, fen] of view.boards) {
      const v = 2 * t + c;
      this.boards.set(`${l},${v}`, { l, t, c, v, squares: parseFen(fen, w, h) });
    }
    // Boards an action adds slide in (not in the editor, where boards are placed by hand).
    if (prev && prev.size[0] === w && prev.size[1] === h && !this.editor && prefs.animations) this.animateBoards(old, prev);
    this.phantom = (view.phantom || []).map(([l, t, c, fen]) => ({ l, t, c, v: 2 * t + c, squares: parseFen(fen, w, h) }));
    this.timelines = new Map(view.timelines.map((tl) => [tl.l, tl]));
    if (!prev || prev.size[0] !== w || prev.size[1] !== h || !this.fitted) {
      if (this.w) this.fit(false, true);
    } else if (follow && prev.position !== view.position) {
      // Only a new position moves the camera: a page redrawing the same one (a clock, the server
      // confirming an action already shown, a realtime resync) leaves it where the user put it.
      this.followAction();
    }
    this.redraw();
  }

  /**
   * Slide the boards an action added in, and the boards an undo took away out: a board that
   * continues its timeline drops in from above, the first board of a new timeline comes from
   * the timeline it branched off.
   */
  animateBoards(old, prev) {
    const added = [...this.boards.keys()].filter((k) => !old.has(k));
    const removed = [...old.keys()].filter((k) => !this.boards.has(k));
    if (!added.length && !removed.length) return;
    if (added.length + removed.length > MAX_ANIMATED) {
      this.anims.clear();
      this.leaving = [];
      return;
    }
    const now = performance.now();
    const rows = (boards) => new Set([...boards.values()].map((b) => b.l));
    const oldRows = rows(old), newRows = rows(this.boards);
    // Where a board starts from (or leaves to), relative to its place.
    const offset = (b, otherRows, branches) => {
      if (!otherRows.has(b.l)) {
        const br = (branches || []).find((x) => x[0] === b.l);
        if (br) return Math.max(-this.py, Math.min(this.py, this.boardY(br[1]) - this.boardY(b.l)));
      }
      return -0.5 * this.bh;
    };
    this.leaving = this.leaving.filter((a) => !this.boards.has(`${a.b.l},${a.b.v}`));
    for (const k of added) {
      const b = this.boards.get(k);
      this.anims.set(k, { t0: now, dur: ENTER_MS, dy: offset(b, oldRows, this.view.branches), off: 0, alpha: 0 });
    }
    for (const k of removed) {
      this.anims.delete(k);
      const b = old.get(k);
      this.leaving.push({ b, t0: now, dur: LEAVE_MS, dy: offset(b, newRows, prev.branches), off: 0, alpha: 1 });
    }
    this.tickBoards(now);
  }

  /** Advance the board animations to `now`. */
  tickBoards(now) {
    for (const [k, a] of this.anims) {
      const p = Math.min(1, (now - a.t0) / a.dur);
      if (p >= 1) { this.anims.delete(k); continue; }
      a.off = a.dy * (1 - easeOut(p));
      a.alpha = Math.min(1, easeOut(p) * 1.4);
    }
    this.leaving = this.leaving.filter((a) => {
      const p = Math.min(1, (now - a.t0) / a.dur);
      a.off = a.dy * easeIn(p);
      a.alpha = 1 - easeOut(p);
      return p < 1;
    });
  }

  /**
   * After an action (played, taken back or stepped through): show the boards it made and the
   * boards that must be played next, as 5dcol does. The camera zooms out as far as needed to
   * fit them (never in) and centres on them; when they cannot all be shown at a readable size,
   * it shows the boards the action made. Nothing moves when they are all in view already.
   * Boards after the present are left out: an action that travelled back and moved the present
   * with it made one board where it left, now in the future, and framing it would take in every
   * board between the present and there.
   */
  followAction() {
    const v = this.view;
    // While an action is being built the camera stays where the player put it: following each
    // move would zoom out to fit the boards it will make, before it is even submitted.
    if (v.draft && v.draft.length) return;
    const made = [];
    for (const m of [...(v.last || []), ...(v.draft || [])]) {
      const c = m.c ?? v.player;
      const vf = 2 * m.from[1] + c, vt = 2 * m.to[1] + c;
      made.push([m.from[0], vf + 1]);
      // A move to a board that was not the latest of its timeline arrives on a new timeline.
      const br = (v.branches || []).find((b) => b[1] === m.to[0] && 2 * b[2] + b[3] === vt + 1);
      const sameBoard = m.from[0] === m.to[0] && m.from[1] === m.to[1];
      made.push([br && !sameBoard ? br[0] : m.to[0], vt + 1]);
    }
    const present = 2 * v.present + v.player;
    const next = v.timelines.filter((tl) => tl.status === 'mandatory').map((tl) => [tl.l, present]);
    const has = (b) => this.boards.has(`${b[0]},${b[1]}`);
    const shown = made.filter((b) => has(b) && b[1] <= present);
    const sets = [[...shown, ...next].filter(has), shown, next.filter(has)];
    for (const set of sets) if (set.length && this.showBoards(set)) return;
    const last = shown.pop() || made.filter(has).pop();
    if (last) this.showBoards([last], true);
  }

  /**
   * Centre the camera on the boards of the action shown (the boards it was played on and the ones
   * it made), even if they are in view already: clicking the current move in a move list.
   */
  focusAction() {
    const v = this.view;
    if (!v || !(v.last || []).length) return;
    const list = [];
    for (const m of v.last) {
      const c = m.c ?? v.player;
      const vf = 2 * m.from[1] + c, vt = 2 * m.to[1] + c;
      const br = (v.branches || []).find((b) => b[1] === m.to[0] && 2 * b[2] + b[3] === vt + 1);
      const sameBoard = m.from[0] === m.to[0] && m.from[1] === m.to[1];
      list.push([m.from[0], vf], [m.from[0], vf + 1], [br && !sameBoard ? br[0] : m.to[0], vt + 1]);
    }
    const on = list.filter((b) => this.boards.has(`${b[0]},${b[1]}`));
    if (!on.length) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [l, vv] of on) {
      const x = this.boardX(vv), y = this.boardY(l);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x + this.bw);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y + this.bh);
    }
    const c = this.target || this.cam, top = 24;
    const fit = Math.min(this.w / (x1 - x0 + this.bw), (this.h - top) / (y1 - y0 + this.bh));
    // Keep the zoom unless the boards do not fit; then zoom out, but not below readable.
    const s = Math.min(c.s, Math.max(fit, Math.min(c.s, MultiverseView.FOLLOW_MIN_SCALE)));
    this.moveTo({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 - top / 2 / s, s });
  }

  /** Square size (px) below which following an action would make the boards unreadable. */
  static get FOLLOW_MIN_SCALE() { return 10; }

  /**
   * Bring boards `[l, v]` into view, zooming out (never in) to fit them with half a board around.
   * Returns false, moving nothing, if that needs a scale below `FOLLOW_MIN_SCALE` (unless `force`,
   * which then centres on them at that scale).
   */
  showBoards(list, force = false) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [l, vv] of list) {
      const x = this.boardX(vv), y = this.boardY(l);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x + this.bw);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y + this.bh);
    }
    const c = this.target || this.cam;
    const top = 24; // the turn labels along the top
    // Already in view (with a little room)? Leave the camera where the user put it.
    const m = 0.4;
    const [sx0, sy0] = [(x0 - m - c.x) * c.s + this.w / 2, (y0 - m - c.y) * c.s + this.h / 2];
    const [sx1, sy1] = [(x1 + m - c.x) * c.s + this.w / 2, (y1 + m - c.y) * c.s + this.h / 2];
    if (sx0 >= 28 && sy0 >= top && sx1 <= this.w && sy1 <= this.h) return true;
    const fit = Math.min(this.w / (x1 - x0 + this.bw), (this.h - top) / (y1 - y0 + this.bh));
    let s = Math.min(c.s, fit);
    if (s < MultiverseView.FOLLOW_MIN_SCALE) {
      if (!force) return false;
      s = Math.min(c.s, MultiverseView.FOLLOW_MIN_SCALE);
    }
    this.moveTo({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 - top / 2 / s, s });
    return true;
  }

  /**
   * The display mode: `mode` 'normal' or 'blindfold' (no pieces, no move, check or engine marks:
   * the squares, frames, present and timelines stay), and `reveal` to show everything for a
   * moment (a peek). The rules and the input are unchanged: only what is drawn.
   */
  setVisibility(v) {
    const next = { mode: 'normal', reveal: false, ...v };
    if (next.mode === this.visibility.mode && next.reveal === this.visibility.reveal) return;
    this.visibility = next;
    this.hoverKey = null;
    this.redraw();
  }

  /**
   * Whether square (x, y) of board (l, v) is shown to the player: its piece, and the marks on it
   * (last action, selection, targets, checks, engine arrows). The one place that decides what a
   * display mode hides; the user's own markers are always drawn.
   */
  sees(l, v, x, y) {
    const vis = this.visibility;
    if (vis.reveal || vis.mode === 'normal') return true;
    return false; // blindfold
  }

  /** Whether a move or check from square [l, t, x, y] to another, on boards of colour c, is shown. */
  seesMove(from, to, c) {
    return this.sees(from[0], 2 * from[1] + c, from[2], from[3]) && this.sees(to[0], 2 * to[1] + c, to[2], to[3]);
  }

  /** The position's checks whose both ends are shown. */
  visibleChecks() {
    const checks = (this.view && this.view.checks) || [];
    return checks.filter((ch) => this.seesMove(ch.from, ch.to, ch.c));
  }

  setOverlay(o) {
    Object.assign(this.overlay, o);
    this.redraw();
  }

  // ---------------------------------------------------------------- input
  bindInput() {
    const cv = this.canvas;
    let down = null, pinch = null;
    cv.addEventListener('pointerdown', (e) => {
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not an active pointer */ }
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pointers.size === 1) {
        down = { x: e.offsetX, y: e.offsetY, cam: { ...this.cam }, moved: false, button: e.button };
        if (this.editor) {
          // The editor takes what it uses (placing, dragging, selecting); the rest pans, with
          // either button (the right one too: there are no markers in the editor).
          if (this.editor.pointerDown(this.editorInfo(e))) { down.editor = true; return; }
          down.button = 0;
          down.pan = true;
          this.stopCamera();
          return;
        }
        if (e.button === 2) {
          // Right button: markers, never the camera. With a piece selected it only deselects.
          if (this.onRightPress && this.onRightPress()) { down = null; return; }
          down.start = this.pick(e.offsetX, e.offsetY);
          return;
        }
        this.stopCamera();
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cam: { ...this.cam }, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        // A second finger: a pinch, which undoes what the first one started in the editor.
        if (down && down.editor) this.editor.cancel();
        down = null;
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const s = Math.max(1.2, Math.min(220, pinch.cam.s * d / Math.max(1, pinch.d)));
        const wx = (pinch.mx - this.w / 2) / pinch.cam.s + pinch.cam.x;
        const wy = (pinch.my - this.h / 2) / pinch.cam.s + pinch.cam.y;
        this.cam = { x: wx - (mx - this.w / 2) / s, y: wy - (my - this.h / 2) / s, s };
        this.redraw();
        return;
      }
      if (down && down.editor) {
        this.editor.pointerMove(this.editorInfo(e));
        return;
      }
      if (down && down.button === 2) {
        if (!down.moved && Math.hypot(e.offsetX - down.x, e.offsetY - down.y) > prefs.dragThreshold) down.moved = true;
        if (down.moved && down.start) {
          const sq = this.pick(e.offsetX, e.offsetY);
          const to = sq && !(sq.l === down.start.l && sq.v === down.start.v && sq.x === down.start.x && sq.y === down.start.y) ? sq : null;
          this.markDrag = { from: down.start, to };
          this.redraw();
        }
        return;
      }
      if (down) {
        const dx = e.offsetX - down.x, dy = e.offsetY - down.y;
        if (!down.moved && Math.hypot(dx, dy) > prefs.dragThreshold) {
          down.moved = true;
          cv.classList.add('dragging');
        }
        if (down.moved) {
          this.cam = { ...this.cam, x: down.cam.x - dx / this.cam.s, y: down.cam.y - dy / this.cam.s };
          this.redraw();
        }
        return;
      }
      if (this.editor) {
        const info = this.editorInfo(e);
        this.editor.hover(info);
        cv.classList.toggle('pointing', false);
        const sq = info.slot.inside && this.boards.has(`${info.slot.l},${info.slot.v}`) ? info.slot : null;
        const key = sq ? `${sq.l},${sq.v},${sq.x},${sq.y}` : null;
        if (key !== this.hoverKey) {
          this.hoverKey = key;
          if (this.onHover) this.onHover(sq);
        }
        return;
      }
      const badge = this.badgeAt(e.offsetX, e.offsetY);
      if (badge !== this.hoverBadge) {
        this.hoverBadge = badge;
        this.redraw();
      }
      const sq = badge == null ? this.pick(e.offsetX, e.offsetY) : null;
      const key = badge != null ? `badge${badge}` : sq ? `${sq.l},${sq.v},${sq.x},${sq.y}` : null;
      if (key !== this.hoverKey) {
        this.hoverKey = key;
        this.overlay.hover = sq;
        cv.classList.toggle('pointing', badge != null || (!!sq && this.sees(sq.l, sq.v, sq.x, sq.y) && ((!this.overlay.readonly && this.isInteresting(sq)) || this.isPeekable(sq))));
        if (this.onHover) this.onHover(sq);
        this.redraw();
      }
    });
    const up = (e) => {
      this.pointers.delete(e.pointerId);
      cv.classList.remove('dragging');
      if (this.pointers.size < 2) pinch = null;
      if (down && down.editor) {
        if (e.type === 'pointerup') this.editor.pointerUp(this.editorInfo(e));
        else this.editor.cancel();
        down = null;
        return;
      }
      if (down && down.pan) {
        if (!down.moved && e.type === 'pointerup') this.editor.emptyClick(this.editorInfo(e));
        down = null;
        return;
      }
      if (down && down.button === 2 && e.type === 'pointerup') {
        const sq = this.pick(e.offsetX, e.offsetY);
        const same = (a, b) => a && b && a.l === b.l && a.v === b.v && a.x === b.x && a.y === b.y;
        if (down.moved && down.start && sq && !same(sq, down.start)) this.toggleArrowMark(down.start, sq);
        else if (!down.moved && sq && e.ctrlKey) { this.pendingArrow = sq; this.redraw(); }
        else if (!down.moved && sq && this.pendingArrow) {
          // Ctrl+right-click a square, then right-click another: an arrow (across boards too).
          if (!same(sq, this.pendingArrow)) this.toggleArrowMark(this.pendingArrow, sq);
          this.pendingArrow = null;
        } else if (down.start && (!down.moved || same(sq, down.start))) this.toggleSquareMark(down.start);
        this.markDrag = null;
        this.redraw();
      } else if (down && !down.moved && e.type === 'pointerup' && down.button === 0) {
        const badge = this.badgeAt(e.offsetX, e.offsetY);
        if (badge != null) {
          // The "!": show (or hide again) that timeline's checks. Another badge standing for the
          // same checks turns with it.
          const checks = this.badgeChecks(badge);
          if (this.badgeOn(badge)) for (const ch of checks) this.revealed.delete(checkKey(ch));
          else {
            for (const ch of checks) this.revealed.add(checkKey(ch));
            // Bring the check into view: the attacker's board and the board it captures on.
            const boards = checks.flatMap((ch) => [[ch.from[0], 2 * ch.from[1] + ch.c], [ch.to[0], 2 * ch.to[1] + ch.c]]);
            if (boards.length) this.showBoards(boards, true);
          }
          this.redraw();
        } else if (this.hasMarks() && !prefs.lingeringMarks) {
          // A single left click (not a drag: that pans) clears the marks, and only that, as
          // on lichess: it does not also select a piece.
          this.clearMarks();
        } else {
          const sq = this.pick(e.offsetX, e.offsetY);
          // Lingering marks stay through clicks on the boards; a click on empty space clears them.
          if (!sq && this.hasMarks()) this.clearMarks();
          if (this.onSquare) this.onSquare(sq, e);
        }
      }
      down = null;
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => {
      if (this.editor) this.editor.hover(null);
      if (this.overlay.hover) { this.overlay.hover = null; this.hoverKey = null; this.redraw(); if (this.onHover) this.onHover(null); }
    });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.shiftKey && !e.ctrlKey) {
        const c = this.target || this.cam;
        this.moveTo({ ...c, x: c.x + (e.deltaY || e.deltaX) / c.s }, false);
        return;
      }
      const k = e.deltaMode === 1 ? 0.06 : 0.0022;
      this.zoomAt(Math.exp(-e.deltaY * k * (e.ctrlKey ? 2.5 : 1)), e.offsetX, e.offsetY);
    }, { passive: false });
    cv.addEventListener('dblclick', (e) => {
      if (this.editor) return;
      const sq = this.pick(e.offsetX, e.offsetY);
      if (!sq) return;
      const x = this.boardX(sq.v), y = this.boardY(sq.l);
      this.frame(x - 0.6, y - 0.6, x + this.bw + 0.6, y + this.bh + 0.6, true, 110);
    });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** The piece on a square, if any. */
  pieceAt(sq) {
    const b = this.boards.get(`${sq.l},${sq.v}`);
    return b ? b.squares[sq.y * this.bw + sq.x] : null;
  }

  /** A piece on a board of its own colour (its side's turn there): its moves can be shown. */
  isPeekable(sq) {
    const pc = this.pieceAt(sq);
    return !!pc && this.sees(sq.l, sq.v, sq.x, sq.y) && (pc.p === pc.p.toLowerCase() ? 1 : 0) === sq.c;
  }

  /** Squares worth a pointer cursor: own pieces on playable boards and move targets. */
  isInteresting(sq) {
    const o = this.overlay;
    if (o.targets.some((t) => t[0] === sq.l && 2 * t[1] + this.view.player === sq.v && t[2] === sq.x && t[3] === sq.y)) return true;
    const b = this.boards.get(`${sq.l},${sq.v}`);
    const tl = this.timelines.get(sq.l);
    if (!b || !tl || sq.c !== this.view.player) return false;
    if (tl.end[0] !== sq.t || tl.end[1] !== sq.c) return false;
    const pc = b.squares[sq.y * this.bw + sq.x];
    return !!pc && (pc.p === pc.p.toLowerCase()) === (this.view.player === 1);
  }

  // ---------------------------------------------------------------- drawing
  step(now = performance.now()) {
    const dt = Math.min(0.05, Math.max(0, (now - (this.lastStep || now)) / 1000));
    this.lastStep = now;
    if (this.target) {
      const t = this.target;
      if (this.targetMode === 'lerp') {
        const k = 1 - Math.exp(-14 * dt);
        const c = this.cam;
        const ls = Math.log(c.s) + (Math.log(t.s) - Math.log(c.s)) * k;
        this.cam = { x: c.x + (t.x - c.x) * k, y: c.y + (t.y - c.y) * k, s: Math.exp(ls) };
      } else {
        // A critically damped spring, in small steps so that it stays stable on slow frames.
        const w = CAMERA_RATE, vel = this.vel, lt = Math.log(t.s);
        let { x, y } = this.cam, ls = Math.log(this.cam.s);
        for (let left = dt; left > 1e-6; left -= 1 / 240) {
          const h = Math.min(left, 1 / 240);
          vel.x += (w * w * (t.x - x) - 2 * w * vel.x) * h;
          vel.y += (w * w * (t.y - y) - 2 * w * vel.y) * h;
          vel.s += (w * w * (lt - ls) - 2 * w * vel.s) * h;
          x += vel.x * h; y += vel.y * h; ls += vel.s * h;
        }
        this.cam = { x, y, s: Math.exp(ls) };
      }
      const c = this.cam, v = this.vel;
      const slow = Math.hypot(v.x, v.y) * c.s < 6 && Math.abs(v.s) < 0.02;
      if (slow && Math.abs(t.x - c.x) * c.s < 0.3 && Math.abs(t.y - c.y) * c.s < 0.3 && Math.abs(t.s - c.s) < 0.01) this.stopCamera(t);
      this.dirty = true;
    }
    if (this.anims.size || this.leaving.length) {
      this.tickBoards(now);
      this.dirty = true;
    }
    // The tutorial's marks pulse.
    if (this.overlay.lesson) this.dirty = true;
    if (this.dirty) {
      this.dirty = false;
      this.draw();
    }
  }

  draw() {
    const { ctx, colors: C } = this;
    const dpr = this.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, this.w, this.h);
    if (!this.view) return;
    const v = this.view;
    const s = this.cam.s;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (this.w / 2 - this.cam.x * s), dpr * (this.h / 2 - this.cam.y * s));
    const [vx0, vy0] = this.toWorld(0, 0);
    const [vx1, vy1] = this.toWorld(this.w, this.h);
    const vMin = Math.floor(vx0 / this.px) - 1, vMax = Math.ceil(vx1 / this.px) + 1;
    const [lMin, lMax] = v.lines;
    const [aMin, aMax] = v.active;
    const presentV = 2 * v.present + v.player;
    const firstV = Math.min(...v.timelines.map((t) => 2 * t.start[0] + t.start[1]));
    const lastV = Math.max(...v.timelines.map((t) => 2 * t.end[0] + t.end[1]), presentV);
    const px1 = 1 / s; // one screen pixel in world units

    // The boards drawn: on screen, sliding out, and the phantom boards of checks shown.
    const visible = [];
    for (const b of this.boards.values()) {
      if (b.v < vMin || b.v > vMax) continue;
      const by = this.boardY(b.l);
      if (by > vy1 || by + this.bh < vy0) continue;
      const tl = this.timelines.get(b.l);
      const a = this.anims.size ? this.anims.get(`${b.l},${b.v}`) : null;
      visible.push([b, (tl && !tl.active ? C.inactive : 1) * (a ? a.alpha : 1), tl, false]);
    }
    for (const a of this.leaving) {
      if (a.b.v >= vMin && a.b.v <= vMax) visible.push([a.b, a.alpha, null, false, a.off]);
    }
    const shownLines = new Set(this.shownChecks().flatMap((ch) => [ch.from[0], ch.to[0]]));
    for (const b of this.phantom) {
      if (b.v >= vMin && b.v <= vMax && shownLines.has(b.l)) visible.push([b, 0.35, null, true]);
    }
    let tiles = null;
    if (this.classic) {
      this.classicChecks = checkBoards(this, this.visibleChecks());
      tiles = drawClassicBackground(this, ctx, visible, [vx0, vy0, vx1, vy1]);
    } else {
      // Timeline lanes: every other line faintly shaded, like table rows.
      const laneX0 = this.boardX(firstV) - GAP_X / 2, laneX1 = this.boardX(lastV + 1) - GAP_X / 2;
      ctx.fillStyle = C.lane;
      for (let l = lMin; l <= lMax; l++) {
        if ((l & 1) === 0) continue;
        const y = this.boardY(l) - GAP_Y / 2;
        if (y > vy1 || y + this.py < vy0) continue;
        ctx.fillRect(laneX0, y, laneX1 - laneX0, this.py);
      }
      // The present: a band down the whole view through the present's boards, in the colour of
      // the side to move (as the 5D Chess app's), so that it reads apart from the accent rims
      // of the boards to play; each side's mark at its ends, with an arrow while that side can
      // still branch off an active timeline.
      if (!v.noPresent && C.presentW) {
        const white = v.player === 0;
        const w = this.bw * 0.8, x = this.boardX(presentV) + (this.bw - w) / 2;
        ctx.fillStyle = white ? C.presentW : C.presentB;
        ctx.fillRect(x, vy0, w, vy1 - vy0);
        ctx.fillStyle = white ? C.presentWEdge : C.presentBEdge;
        const ew = Math.max(0.12, 3 * px1);
        ctx.fillRect(x, vy0, ew, vy1 - vy0);
        ctx.fillRect(x + w - ew, vy0, ew, vy1 - vy0);
        const ya = this.boardY(lMin), yb = this.boardY(lMax);
        const top = Math.min(ya, yb), bottom = Math.max(ya, yb) + this.bh;
        const cx = x + w / 2, r = Math.min(1.1, this.bw * 0.14);
        const [wl, bl] = [v.lines[1], -v.lines[0]];
        const mark = (cy, dir, side) => {
          const can = side === 0 ? wl <= bl : bl <= wl;
          ctx.beginPath();
          ctx.arc(cx, cy, can ? r : r * 0.65, 0, Math.PI * 2);
          ctx.fillStyle = side === 0 ? '#f2f2ee' : '#1d1c1b';
          ctx.fill();
          ctx.lineWidth = Math.max(0.08, 2 * px1);
          ctx.strokeStyle = side === 0 ? 'rgba(0,0,0,.35)' : 'rgba(255,255,255,.35)';
          ctx.stroke();
          if (!can) return;
          // An arrow pointing the way that side's new timelines grow.
          const a = r * 0.55;
          ctx.beginPath();
          ctx.moveTo(cx, cy + dir * a);
          ctx.lineTo(cx - a * 0.8, cy - dir * a * 0.1);
          ctx.lineTo(cx - a * 0.3, cy - dir * a * 0.1);
          ctx.lineTo(cx - a * 0.3, cy - dir * a);
          ctx.lineTo(cx + a * 0.3, cy - dir * a);
          ctx.lineTo(cx + a * 0.3, cy - dir * a * 0.1);
          ctx.lineTo(cx + a * 0.8, cy - dir * a * 0.1);
          ctx.closePath();
          ctx.fillStyle = side === 0 ? '#1d1c1b' : '#f2f2ee';
          ctx.fill();
        };
        // Black's timelines grow up the view (down when flipped), White's the other way.
        const up = this.flipped ? 1 : -1;
        mark(this.flipped ? bottom + GAP_Y / 2 + r : top - GAP_Y / 2 - r, up, 1);
        mark(this.flipped ? top - GAP_Y / 2 - r : bottom + GAP_Y / 2 + r, -up, 0);
      } else if (!v.noPresent) {
        // The present: a faint column over the active timelines.
        const ya = this.boardY(aMin), yb = this.boardY(aMax);
        const lo = Math.min(ya, yb) - GAP_Y / 2, hi = Math.max(ya, yb) + this.bh + GAP_Y / 2;
        const px0 = this.boardX(presentV) - GAP_X / 2;
        ctx.fillStyle = C.present;
        ctx.fillRect(px0, lo, this.px, hi - lo);
        // Its edges, so the present reads as a line through the active timelines.
        ctx.fillStyle = C.presentEdge;
        const ew = Math.max(0.06, 2 * px1);
        ctx.fillRect(px0, lo, ew, hi - lo);
        ctx.fillRect(px0 + this.px - ew, lo, ew, hi - lo);
      }
      // Branch connectors and timeline continuity, behind the boards.
      ctx.strokeStyle = C.branch;
      ctx.lineWidth = Math.max(0.06, 1.25 * px1);
      ctx.beginPath();
      for (const [l, from, t, c] of v.branches || []) {
        const v1 = 2 * t + c;
        const x0 = this.boardX(v1 - 1) + this.bw, y0 = this.boardY(from) + this.bh / 2;
        const x1 = this.boardX(v1), y1 = this.boardY(l) + this.bh / 2;
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(x0 + GAP_X * 0.8, y0, x1 - GAP_X * 0.8, y1, x1, y1);
      }
      for (const tl of v.timelines) {
        const y = this.boardY(tl.l) + this.bh / 2;
        if (y < vy0 - this.py || y > vy1 + this.py) continue;
        const a = Math.max(2 * tl.start[0] + tl.start[1], vMin), b = Math.min(2 * tl.end[0] + tl.end[1], vMax);
        if (b <= a) continue;
        // Broken where a board is missing (a timeline with gaps, in the editor).
        for (let s0 = a; s0 < b; s0++) {
          if (!this.boards.has(`${tl.l},${s0}`)) continue;
          let s1 = s0;
          while (s1 < b && this.boards.has(`${tl.l},${s1 + 1}`)) s1++;
          if (s1 > s0) {
            ctx.moveTo(this.boardX(s0) + this.bw, y);
            ctx.lineTo(this.boardX(s1), y);
          }
          s0 = s1;
        }
      }
      ctx.stroke();

    }

    // Boards, then square highlights, then pieces (so highlights sit under them, as on
    // lichess), then move dots and arrows on top.
    for (const [b, alpha, tl, phantom, off] of visible) {
      if (this.classic) drawClassicBoard(this, b, alpha, s, tl, phantom, off);
      else this.drawBoard(b, alpha, s, tl, phantom, off);
    }
    this.drawHighlights();
    if (this.classic) for (const [b, alpha, , phantom, off] of visible) if (!phantom) drawClassicCoords(this, b, alpha, s, off);
    if (this.overlay.lesson) this.drawLesson(s, false);
    for (const [b, alpha, , , off] of visible) this.drawPieces(b, alpha, s, off);
    this.drawTargets();
    this.drawArrows(s);
    if (this.overlay.lesson) this.drawLesson(s, true);
    if (this.editor) this.editor.drawWorld(ctx, s);
    if (tiles) drawClassicLabels(this, ctx, tiles);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.classic) this.drawLabels(vMin, vMax, lMin, lMax);
    this.drawCheckBadges();
    if (this.editor) this.editor.drawScreen(ctx);
  }

  drawBoard(b, alpha, s, tl, phantom = false, off = null) {
    const { ctx, colors: C, bw, bh } = this;
    const x0 = this.boardX(b.v), y0 = off == null ? this.boardTop(b.l, b.v) : this.boardY(b.l) + off;
    const px1 = 1 / s;
    ctx.globalAlpha = alpha;
    // Frame colour: whose move it is on that board (White light, Black dark).
    const fr = Math.max(0.12, Math.min(0.3, 4 * px1));
    ctx.fillStyle = b.c ? C.frameB : C.frameW;
    ctx.fillRect(x0 - fr, y0 - fr, bw + 2 * fr, bh + 2 * fr);
    ctx.strokeStyle = C.outline;
    ctx.lineWidth = px1;
    ctx.strokeRect(x0 - fr, y0 - fr, bw + 2 * fr, bh + 2 * fr);
    ctx.fillStyle = this.muted ? muteColor(C.dark) : C.dark;
    ctx.fillRect(x0, y0, bw, bh);
    if (s >= 2) {
      ctx.fillStyle = this.muted ? muteColor(C.light) : C.light;
      for (let r = 0; r < bh; r++) {
        for (let col = 0; col < bw; col++) {
          const x = this.flipped ? bw - 1 - col : col;
          const y = this.flipped ? r : bh - 1 - r;
          if ((x + y) % 2 === 1) ctx.fillRect(x0 + col, y0 + r, 1, 1);
        }
      }
    }
    // Boards the side to move can play: a thin accent outline (solid when it must be played).
    if (tl && !phantom && tl.end[0] === b.t && tl.end[1] === b.c && b.c === this.view.player) {
      const o = fr + 3 * px1;
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 2 * px1;
      if (tl.status !== 'mandatory') {
        ctx.globalAlpha = alpha * 0.55;
        ctx.setLineDash([4 * px1, 3 * px1]);
      }
      ctx.strokeRect(x0 - o, y0 - o, bw + 2 * o, bh + 2 * o);
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }

  drawPieces(b, alpha, s, off = null) {
    const { ctx, bw, bh } = this;
    const x0 = this.boardX(b.v), y0 = off == null ? this.boardTop(b.l, b.v) : this.boardY(b.l) + off;
    ctx.globalAlpha = alpha;
    // Classic pieces fill their squares, as the app's.
    const inset = this.classic ? 0 : 0.03;
    if (s >= 4) {
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const pc = b.squares[y * bw + x];
          if (!pc || !this.sees(b.l, b.v, x, y)) continue;
          const col = this.flipped ? bw - 1 - x : x;
          const r = this.flipped ? y : bh - 1 - y;
          const img = pieces.get(pc.p, s * this.dpr);
          if (img) ctx.drawImage(img, x0 + col + inset, y0 + r + inset, 1 - 2 * inset, 1 - 2 * inset);
        }
      }
    } else if (s >= 1.5) {
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const pc = b.squares[y * bw + x];
          if (!pc || !this.sees(b.l, b.v, x, y)) continue;
          const col = this.flipped ? bw - 1 - x : x;
          const r = this.flipped ? y : bh - 1 - y;
          ctx.fillStyle = pc.p === pc.p.toLowerCase() ? '#111' : '#fff';
          ctx.fillRect(x0 + col + 0.2, y0 + r + 0.2, 0.6, 0.6);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  squareRect(l, v, x, y) {
    const [cx, cy] = this.squareCenter(l, v, x, y);
    return [cx - 0.5, cy - 0.5];
  }

  drawHighlights() {
    const { ctx, colors: C, view: v, overlay: o, classic } = this;
    const fill = (l, vv, x, y, color) => {
      if (!this.boards.has(`${l},${vv}`) || !this.sees(l, vv, x, y)) return;
      const [x0, y0] = this.squareRect(l, vv, x, y);
      const a = this.anims.size ? this.anims.get(`${l},${vv}`) : null;
      const tl = this.timelines.get(l);
      // Classic colours are opaque square colours: faded with the board they are on.
      ctx.globalAlpha = (a ? a.alpha : 1) * (classic && tl && !tl.active ? C.inactive : 1);
      ctx.fillStyle = Array.isArray(color) ? sq(x, y, color[0], color[1]) : color;
      ctx.fillRect(x0, y0, 1, 1);
      ctx.globalAlpha = 1;
    };
    // Classic: the app's square colours (a light/dark pair) in place of lichess's tints.
    const K = CLASSIC;
    const sel = classic ? [K.selLight, K.selDark] : null;
    // The last action: origin and destination, on the boards before and after it.
    for (const m of v.last || []) {
      const c = m.c;
      const [fl, ft, fx, fy] = m.from, [tl, tt, tx, ty] = m.to;
      const travel = fl !== tl || ft !== tt;
      const last = !classic ? C.last : travel ? [K.move5dLight, K.move5dDark] : [K.move2dLight, K.move2dDark];
      // Classic marks the boards the action made, as the app: not the ones it left.
      if (!classic) fill(fl, 2 * ft + c, fx, fy, last);
      fill(fl, 2 * ft + c + 1, fx, fy, last);
      if (!classic) fill(tl, 2 * tt + c, tx, ty, last);
      let arrive = tl;
      const br = (v.branches || []).find((b) => b[1] === tl && 2 * b[2] + b[3] === 2 * tt + c + 1);
      if (br && travel) arrive = br[0];
      fill(arrive, 2 * tt + c + 1, tx, ty, last);
    }
    for (const m of v.draft || []) {
      const travel = m.from[0] !== m.to[0] || m.from[1] !== m.to[1];
      const draft = !classic ? C.draft : travel ? [K.move5dLight, K.move5dDark] : [K.move2dLight, K.move2dDark];
      fill(m.from[0], 2 * m.from[1] + v.player, m.from[2], m.from[3], draft);
      fill(m.to[0], 2 * m.to[1] + v.player, m.to[2], m.to[3], draft);
    }
    // The user's marked squares (purple, as 5dcol's markers).
    for (const [, m] of this.marks.squares) {
      if (!this.boards.has(`${m.l},${m.v}`)) continue;
      const [x0, y0] = this.squareRect(m.l, m.v, m.x, m.y);
      ctx.fillStyle = MARK_SQUARE;
      ctx.fillRect(x0, y0, 1, 1);
    }
    if (this.pendingArrow && this.boards.has(`${this.pendingArrow.l},${this.pendingArrow.v}`)) {
      const m = this.pendingArrow;
      const [x0, y0] = this.squareRect(m.l, m.v, m.x, m.y);
      ctx.strokeStyle = MARK_ARROW;
      ctx.lineWidth = 0.08;
      ctx.strokeRect(x0 + 0.04, y0 + 0.04, 0.92, 0.92);
    }
    // A royal in check: a red glow under the piece, as on lichess. (Classic shows checks by
    // their arrows and red frames alone, as the app.)
    for (const ch of classic ? [] : this.shownChecks()) {
      const [tl, tt, tx, ty] = ch.to;
      const vv = 2 * tt + ch.c;
      if (!this.boards.has(`${tl},${vv}`) && !this.phantom.some((b) => b.l === tl && b.v === vv)) continue;
      const [cx, cy] = this.squareCenter(tl, vv, tx, ty);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 0.7);
      g.addColorStop(0, C.check);
      g.addColorStop(0.3, C.check);
      g.addColorStop(1, 'rgba(169,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - 0.5, cy - 0.5, 1, 1);
    }
    if (o.hover && !o.readonly && this.isInteresting(o.hover)) fill(o.hover.l, o.hover.v, o.hover.x, o.hover.y, sel || 'rgba(255,255,255,.18)');
    if (o.selected) fill(o.selected.l, 2 * o.selected.t + o.selected.c, o.selected.x, o.selected.y, o.peek ? C.peekSelect : sel || C.select);
    // Classic: where the selected piece can go, as green squares under the pieces (the app's).
    if (classic) {
      const tc = o.targetColor ?? v.player;
      for (const t of o.targets) fill(t[0], 2 * t[1] + tc, t[2], t[3], o.peek ? C.peek : sel);
    }
    // A puzzle hint: a green ring on the square to move from (as lichess's).
    for (const h of o.hint || []) {
      const vv = 2 * h.t + h.c;
      if (!this.boards.has(`${h.l},${vv}`)) continue;
      const [cx, cy] = this.squareCenter(h.l, vv, h.x, h.y);
      ctx.strokeStyle = 'rgba(21, 120, 27, .9)';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.arc(cx, cy, 0.43, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /**
   * The tutorial's marks (`overlay.lesson`): `squares` lit (under the pieces), then `boards`
   * ringed, `arrows` (gold), `threats` (red) and `voids`: places with no board, drawn as a dashed
   * red outline with a cross. Boards and squares are {l, t, c[, x, y]}; arrows {from, to, c} as moves. All pulse.
   */
  drawLesson(s, top) {
    const { ctx, bw, bh } = this;
    const o = this.overlay.lesson;
    const px1 = 1 / s;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 260);
    const rgba = (c, a) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
    if (!top) {
      for (const q of o.squares || []) {
        const vv = 2 * q.t + q.c;
        if (!this.boards.has(`${q.l},${vv}`)) continue;
        const [x0, y0] = this.squareRect(q.l, vv, q.x, q.y);
        ctx.fillStyle = rgba(LESSON, 0.3 + 0.3 * pulse);
        ctx.fillRect(x0, y0, 1, 1);
      }
      return;
    }
    for (const b of o.boards || []) {
      const vv = 2 * b.t + b.c;
      if (!this.boards.has(`${b.l},${vv}`)) continue;
      const x0 = this.boardX(vv), y0 = this.boardTop(b.l, vv);
      const pad = 0.42 + 0.14 * pulse;
      ctx.strokeStyle = rgba(LESSON, 0.55 + 0.45 * pulse);
      ctx.lineWidth = Math.max(0.14, 4 * px1);
      ctx.strokeRect(x0 - pad, y0 - pad, bw + 2 * pad, bh + 2 * pad);
    }
    const width = Math.max(0.1, Math.min(0.18, 2.8 / s));
    for (const a of o.arrows || []) this.arrow(a.from, a.to, a.c, rgba(LESSON, 0.6 + 0.35 * pulse), width);
    for (const a of o.threats || []) this.arrow(a.from, a.to, a.c, rgba(LESSON_VOID, 0.6 + 0.35 * pulse), width);
    for (const b of o.voids || []) {
      const x0 = this.boardX(2 * b.t + b.c), y0 = this.boardY(b.l);
      ctx.save();
      ctx.strokeStyle = rgba(LESSON_VOID, 0.55 + 0.45 * pulse);
      ctx.lineWidth = Math.max(0.1, 3 * px1);
      ctx.setLineDash([0.4, 0.3]);
      ctx.strokeRect(x0, y0, bw, bh);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x0 + bw * 0.3, y0 + bh * 0.3); ctx.lineTo(x0 + bw * 0.7, y0 + bh * 0.7);
      ctx.moveTo(x0 + bw * 0.7, y0 + bh * 0.3); ctx.lineTo(x0 + bw * 0.3, y0 + bh * 0.7);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Where the selected piece can go: dots on empty squares, corners on captures. */
  drawTargets() {
    const { ctx, colors: C, view: v, overlay: o } = this;
    if (this.classic) return; // drawn as squares, in drawHighlights
    const tc = o.targetColor ?? v.player;
    for (const t of o.targets) {
      const vv = 2 * t[1] + tc;
      const b = this.boards.get(`${t[0]},${vv}`);
      if (!b || !this.sees(t[0], vv, t[2], t[3])) continue;
      const [cx, cy] = this.squareCenter(t[0], vv, t[2], t[3]);
      ctx.fillStyle = o.peek ? C.peek : C.target;
      if (b.squares[t[3] * this.bw + t[2]]) {
        // A capture: the square's corners, like lichess (the square less a circle, cut to
        // the square: the circle is wider than it).
        const [x0, y0] = [cx - 0.5, cy - 0.5];
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, y0, 1, 1);
        ctx.clip();
        ctx.beginPath();
        ctx.rect(x0, y0, 1, 1);
        ctx.arc(cx, cy, 0.6, 0, Math.PI * 2, true);
        ctx.fill('evenodd');
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, 0.17, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  drawArrows(s) {
    const { colors: C, view: v, overlay: o } = this;
    const width = Math.max(0.09, Math.min(0.16, 2.6 / s));
    if (this.classic) {
      this.drawClassicArrows(s, width);
      return;
    }
    const shown = (m, c = m.c) => this.seesMove(m.from, m.to, c);
    for (const m of v.last || []) if (shown(m)) this.arrow(m.from, m.to, m.c, C.arMove, width);
    for (const m of v.draft || []) if (shown(m, v.player)) this.arrow(m.from, m.to, v.player, C.arDraft, width);
    // Engine lines: the best one on top, weaker ones fainter beneath it.
    for (const m of [...(o.pv || [])].reverse()) {
      if (!shown(m)) continue;
      this.ctx.globalAlpha = m.alpha ?? 1;
      this.arrow(m.from, m.to, m.c, C.arPv, width);
    }
    this.ctx.globalAlpha = 1;
    for (const m of o.best || []) if (shown(m)) this.arrow(m.from, m.to, m.c, BEST_ARROW, width);
    for (const ch of this.shownChecks()) this.arrow(ch.from, ch.to, ch.c, C.arCheck, width * 0.85);
    // The user's arrows, and the one being dragged.
    const marks = [...this.marks.arrows.values()];
    if (this.markDrag && this.markDrag.to) marks.push(this.markDrag);
    for (const m of marks) {
      if (!this.boards.has(`${m.from.l},${m.from.v}`) || !this.boards.has(`${m.to.l},${m.to.v}`)) continue;
      const [x0, y0] = this.squareCenter(m.from.l, m.from.v, m.from.x, m.from.y);
      const [x1, y1] = this.squareCenter(m.to.l, m.to.v, m.to.x, m.to.y);
      this.arrowAt(x0, y0, x1, y1, m.from.l === m.to.l && m.from.v === m.to.v, MARK_ARROW, width * 1.15);
    }
  }

  /**
   * Classic arrows, as the app's: travels in lavender edged in the mover's colour (moves on one
   * board show by their squares alone), checks in red; engine lines and the user's own arrows
   * keep their colours, in the app's shape.
   */
  drawClassicArrows(s, width) {
    const { colors: C, view: v, overlay: o } = this;
    const K = CLASSIC;
    const edge = (c) => (c ? K.borderB : K.borderW);
    // Far out, arrows widen so that they stay visible.
    const grow = Math.max(1, (width / 0.3125) * 0.9);
    const travel = (m) => m.from[0] !== m.to[0] || m.from[1] !== m.to[1];
    const draw = (from, to, c, fill, stroke) => {
      if (!this.seesMove(from, to, c)) return;
      const [x0, y0] = this.squareCenter(from[0], 2 * from[1] + c, from[2], from[3]);
      const [x1, y1] = this.squareCenter(to[0], 2 * to[1] + c, to[2], to[3]);
      classicArrow(this, x0, y0, x1, y1, from[0] === to[0] && from[1] === to[1], fill, stroke, c, grow);
    };
    for (const m of v.last || []) if (travel(m)) draw(m.from, m.to, m.c, K.arrow5d, edge(m.c));
    for (const m of v.draft || []) if (travel(m)) draw(m.from, m.to, v.player, K.arrow5d, edge(v.player));
    for (const m of [...(o.pv || [])].reverse()) {
      this.ctx.globalAlpha = m.alpha ?? 1;
      draw(m.from, m.to, m.c, C.arPv, null);
    }
    this.ctx.globalAlpha = 1;
    for (const m of o.best || []) draw(m.from, m.to, m.c, BEST_ARROW, null);
    for (const ch of this.shownChecks()) draw(ch.from, ch.to, ch.c, K.arrowCheck, edge(ch.c));
    const marks = [...this.marks.arrows.values()];
    if (this.markDrag && this.markDrag.to) marks.push(this.markDrag);
    for (const m of marks) {
      if (!this.boards.has(`${m.from.l},${m.from.v}`) || !this.boards.has(`${m.to.l},${m.to.v}`)) continue;
      const [x0, y0] = this.squareCenter(m.from.l, m.from.v, m.from.x, m.from.y);
      const [x1, y1] = this.squareCenter(m.to.l, m.to.v, m.to.x, m.to.y);
      classicArrow(this, x0, y0, x1, y1, m.from.l === m.to.l && m.from.v === m.to.v, MARK_ARROW, null, m.from.v & 1, grow);
    }
  }

  /**
   * The checks drawn: while an action is being built, every check it leaves (as 5dcol shows
   * a pending move's checks), and at checkmate all of them; otherwise only those of timelines
   * whose "!" was clicked.
   */
  shownChecks() {
    const v = this.view;
    const checks = this.visibleChecks();
    // At checkmate every check is shown, to see why and how it is mate; in the editor, always.
    if ((v.draft && v.draft.length) || v.status === 'checkmate' || v.allChecks) return checks;
    return checks.filter((ch) => this.revealed.has(checkKey(ch)));
  }

  /** The checks timeline `l`'s "!" badge stands for. */
  badgeChecks(l) {
    return this.visibleChecks().filter((ch) => this.checkLines(ch).includes(l));
  }

  /**
   * Whether timeline `l`'s badge is on: all of its checks are shown. A check between two
   * playable timelines has a badge on each, and they go on and off together.
   */
  badgeOn(l) {
    const checks = this.badgeChecks(l);
    return checks.length > 0 && checks.every((ch) => this.revealed.has(checkKey(ch)));
  }

  /**
   * The timelines whose "!" badge stands for check `ch`: the attacker's and the royal's, each
   * only if the side to move must play it this turn (not moving there is what lets the check
   * happen, as 5dcol's pass warnings). A timeline ahead of the present, which it needn't play,
   * gets none: moving there can't stop a check (say on its king's past self on that timeline).
   */
  checkLines(ch) {
    return [...new Set([ch.from[0], ch.to[0]])].filter((l) => {
      const tl = this.timelines.get(l);
      return tl && tl.status === 'mandatory';
    });
  }

  /**
   * The "!" badges (as 5dcol's): beside the playable board of each timeline where not moving
   * would leave a royal in check; a click shows that check. None while building an action
   * (its checks are shown).
   */
  drawCheckBadges() {
    const { ctx, view: v } = this;
    this.badges = [];
    if (!v || (v.draft && v.draft.length) || v.status === 'checkmate' || v.allChecks) return;
    const lines = [...new Set(this.visibleChecks().flatMap((ch) => this.checkLines(ch)))];
    // The badges standing for the same checks as the one under the pointer light up with it.
    const same = (l) => this.badgeChecks(l).map(checkKey).sort().join(' ');
    const hovered = this.hoverBadge != null ? same(this.hoverBadge) : null;
    for (const l of lines) {
      const tl = this.timelines.get(l);
      if (!tl) continue;
      const vv = 2 * tl.end[0] + tl.end[1];
      const [sx, sy] = this.toScreen(this.boardX(vv) + this.bw, this.boardTop(l, vv));
      // Keep the original offset, but grow enough to cover the outer corner.
      const scale = Math.max(6, Math.min(14, this.cam.s * 0.3)) / 9;
      const corner = Math.max(0.12, Math.min(0.3, 4 / this.cam.s)) * this.cam.s + 3;
      const x = sx + 4 * scale, y = sy - 4 * scale;
      const r = Math.max(9 * scale, Math.SQRT2 * Math.abs(corner - 4 * scale) + 1);
      const badgeScale = r / 9;
      if (x < -r || y < -r || x > this.w + r || y > this.h + r) continue;
      this.badges.push({ l, x, y, r });
      const on = this.badgeOn(l), hover = hovered != null && same(l) === hovered;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.45)';
      ctx.shadowBlur = 4 * badgeScale;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = hover ? 'rgb(92,135,95)' : on ? 'rgb(150,70,52)' : 'rgb(212,105,80)';
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 1.5 * badgeScale;
      ctx.strokeStyle = hover ? 'rgb(70,110,74)' : 'rgb(184,84,61)';
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${13 * badgeScale}px ${this.colors.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', x, y + 0.5 * badgeScale);
      ctx.restore();
    }
  }

  /** The "!" badge at screen point (x, y), if any. */
  badgeAt(x, y) {
    const b = this.badges.find((b) => Math.hypot(b.x - x, b.y - y) <= b.r * 4 / 3);
    return b ? b.l : null;
  }

  /** Toggle the marker on square `sq` ({l, v, x, y}). */
  toggleSquareMark(sq) {
    const key = `${sq.l},${sq.v},${sq.x},${sq.y}`;
    if (this.marks.squares.has(key)) this.marks.squares.delete(key);
    else this.marks.squares.set(key, { l: sq.l, v: sq.v, x: sq.x, y: sq.y });
    this.redraw();
    this.marksChanged();
  }

  /** Toggle the arrow from square `a` to square `b`. */
  toggleArrowMark(a, b) {
    const key = `${a.l},${a.v},${a.x},${a.y}>${b.l},${b.v},${b.x},${b.y}`;
    if (this.marks.arrows.has(key)) this.marks.arrows.delete(key);
    else this.marks.arrows.set(key, { from: { l: a.l, v: a.v, x: a.x, y: a.y }, to: { l: b.l, v: b.v, x: b.x, y: b.y } });
    this.redraw();
    this.marksChanged();
  }

  /** The markers drawn, as plain data ({squares: [...], arrows: [...]}): what a stream shows. */
  getMarks() {
    return { squares: [...this.marks.squares.values()], arrows: [...this.marks.arrows.values()] };
  }

  /** Show markers drawn elsewhere (the stream overlay draws the caster's). */
  setMarks(m) {
    this.marks.squares.clear();
    this.marks.arrows.clear();
    for (const s of (m && m.squares) || []) this.marks.squares.set(`${s.l},${s.v},${s.x},${s.y}`, s);
    for (const a of (m && m.arrows) || []) {
      this.marks.arrows.set(`${a.from.l},${a.from.v},${a.from.x},${a.from.y}>${a.to.l},${a.to.v},${a.to.x},${a.to.y}`, a);
    }
    this.redraw();
  }

  /** Tell `onMarks` (a page casting to a stream) that the markers changed. */
  marksChanged() {
    if (this.onMarks) this.onMarks(this.getMarks());
  }

  /** Whether any marker is drawn (or an arrow is awaiting its end). */
  hasMarks() {
    return this.marks.squares.size > 0 || this.marks.arrows.size > 0 || !!this.pendingArrow;
  }

  /** Remove every marker (a click, a move played, a new game). */
  clearMarks() {
    const had = this.marks.squares.size > 0 || this.marks.arrows.size > 0;
    this.marks.squares.clear();
    this.marks.arrows.clear();
    this.pendingArrow = null;
    this.markDrag = null;
    this.redraw();
    if (had) this.marksChanged();
  }

  /** An arrow between squares; jumps between boards bend so they clear the boards between. */
  arrow(from, to, c, color, width) {
    const [x0, y0] = this.squareCenter(from[0], 2 * from[1] + c, from[2], from[3]);
    const [x1, y1] = this.squareCenter(to[0], 2 * to[1] + c, to[2], to[3]);
    this.arrowAt(x0, y0, x1, y1, from[0] === to[0] && from[1] === to[1], color, width);
  }

  /** An arrow between two world points (square centres); `sameBoard` ones are straight. */
  arrowAt(x0, y0, x1, y1, sameBoard, color, width) {
    const { ctx } = this;
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) return;
    const bend = sameBoard ? 0 : Math.min(1.6, 0.12 * len);
    const nx = -dy / len, ny = dx / len;
    const mx = (x0 + x1) / 2 + nx * bend, my = (y0 + y1) / 2 + ny * bend;
    const head = Math.max(0.32, width * 3);
    let ex = x1 - mx, ey = y1 - my;
    const el = Math.hypot(ex, ey) || 1;
    ex /= el; ey /= el;
    const bx = x1 - ex * head, by = y1 - ey * head;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    if (bend) ctx.quadraticCurveTo(mx, my, bx, by);
    else ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(bx - ey * head * 0.62, by + ex * head * 0.62);
    ctx.lineTo(bx + ey * head * 0.62, by - ex * head * 0.62);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /** Timeline names down the left edge and turn numbers along the top, in screen space. */
  drawLabels(vMin, vMax, lMin, lMax) {
    const { ctx, colors: C, view: v } = this;
    const s = this.cam.s;
    const size = Math.round(Math.max(11, Math.min(13, s * 0.42)));
    ctx.font = `${size}px ${C.font}`;
    ctx.textBaseline = 'middle';
    // Gutters so labels never sit on a board.
    ctx.fillStyle = C.bg;
    ctx.globalAlpha = 0.86;
    ctx.fillRect(0, 0, this.w, 22);
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    for (let l = lMin; l <= lMax; l++) {
      const [, sy] = this.toScreen(0, this.boardY(l) + this.bh / 2);
      if (sy < 26 || sy > this.h - 4) continue;
      const tl = this.timelines.get(l);
      const text = 'L' + (tl ? tl.label : l);
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = C.bg;
      ctx.globalAlpha = 0.86;
      ctx.fillRect(0, sy - 9, tw + 14, 18);
      ctx.globalAlpha = 1;
      ctx.fillStyle = tl && tl.status === 'mandatory' ? C.textStrong : C.text;
      ctx.fillText(text, 7, sy);
    }
    ctx.textAlign = 'center';
    const presentT = v.present;
    const step = Math.max(1, Math.ceil(44 / (s * this.px * 2)));
    for (let t = Math.max(0, (vMin >> 1) - 1); t <= (vMax >> 1) + 1; t++) {
      if (t % step && t !== presentT) continue;
      const [sx] = this.toScreen(this.boardX(2 * t) + this.bw / 2, 0);
      if (sx < 34 || sx > this.w - 16) continue;
      ctx.fillStyle = t === presentT ? C.presentEdge : C.text;
      ctx.fillText(t === presentT && s * this.px > 70 ? `T${t} · present` : 'T' + t, sx, 11);
    }
  }
}

