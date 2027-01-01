// Multiverse renderer: every board of every timeline on one pannable, zoomable canvas.
//
// World layout (1 unit = 1 square): the board of timeline l at half-turn v = 2t + c (c = 1 for
// black's boards) has its top-left corner at (v * pitchX, row(l) * pitchY). Timelines are rows
// (positive lines below from White's side), half-turns are columns, so the present is a
// vertical band. Flipping mirrors the rows and turns every board around.

import { prefs } from './prefs.js';
import { hexCentre, hexAt, hexPath, hexShade, hexOutline } from './board-hex.js';
import { drawSpellUnder, drawSpellOver, drawAim, aimTarget, spellsAnimate, FX_MS } from './board-spells.js';
import { drawPerspective, toScreenPersp, toWorldPersp, arcArrow, boardMatrixAt, panDelta, faded, lying, VIEWS, FLAT, blendViews } from './board-persp.js';
import { CLASSIC, setClassicDark, classicGap, checkBoards, drawClassicBackground, drawClassicBoard, drawCoords, drawClassicLabels, sq, muteColor } from './board-classic.js';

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
/** The seat a square's piece belongs to: its `seat` (the rule variants), else its case (White upper). */
const seatOfPiece = (pc) => (pc.seat != null ? pc.seat : pc.p === pc.p.toLowerCase() ? 1 : 0);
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
  /**
   * Piece kind `k` (lower case) in a seat colour (a CSS colour: the white set multiplied by it),
   * at about `px` pixels: the rule variants' third and fourth players, a player who is out (grey).
   */
  tinted(k, color, px) {
    const size = Math.max(8, Math.min(256, 2 ** Math.ceil(Math.log2(px))));
    const key = `${k}|${color}|${size}`;
    let c = this.cache.get(key);
    if (c) return c;
    const img = this.images[k.toUpperCase()];
    if (!img || !img.complete || !img.naturalWidth) return null;
    c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = color;
    g.fillRect(0, 0, size, size);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(img, 0, 0, size, size);
    this.cache.set(key, c);
    return c;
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
/** Resolves once the piece images have loaded (or failed). */
export const piecesReady = pieces.ready;

/**
 * Draw a square's piece `pc` in the box (x, y, size): a FEN piece {p}, a piece in a seat's colour
 * {p, tint}, or the duck {duck: true}. Returns false while its image is loading.
 */
export function drawPiece(ctx, pc, x, y, size, px) {
  if (pc.duck) { drawDuck(ctx, x, y, size); return true; }
  const img = pc.tint ? pieces.tinted(pc.p.toLowerCase(), pc.tint, px) : pieces.get(pc.p, px);
  if (!img) return false;
  ctx.drawImage(img, x, y, size, size);
  return true;
}

/** The duck (Duck chess): a yellow body, a head and an orange beak. */
export function drawDuck(g, x, y, s) {
  g.save();
  g.fillStyle = '#f2c230';
  g.strokeStyle = 'rgba(0,0,0,.6)';
  g.lineWidth = s * 0.04;
  g.beginPath(); g.ellipse(x + s * 0.46, y + s * 0.64, s * 0.32, s * 0.2, 0, 0, Math.PI * 2); g.fill(); g.stroke();
  g.beginPath(); g.arc(x + s * 0.62, y + s * 0.36, s * 0.15, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = '#e8762c';
  g.beginPath(); g.moveTo(x + s * 0.74, y + s * 0.33); g.lineTo(x + s * 0.92, y + s * 0.38); g.lineTo(x + s * 0.74, y + s * 0.43); g.closePath(); g.fill();
  g.fillStyle = '#222';
  g.beginPath(); g.arc(x + s * 0.64, y + s * 0.32, s * 0.025, 0, Math.PI * 2); g.fill();
  g.restore();
}

/** `#rrggbb` with an alpha. */
export function hexAlpha(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
const luma = (hex) => { const n = parseInt(hex.replace('#', ''), 16); return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
/** A seat colour that reads on the dark background (Black's draws grey). */
const onDark = (hex) => (luma(hex) < 0.25 ? '#9aa0a8' : hex);
const prefersMotion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
const BOOM_MS = 750;
const FOG_BASE = '#3a3e46';
let FOG = null;
/**
 * The fog's texture (Fog of war): tileable fractal value noise, light wisps over dark grey, made
 * once. Drawn in two layers drifting different ways, it reads as moving cloud.
 */
function fogTexture() {
  if (FOG !== null) return FOG;
  const N = 128;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d');
  if (!g) return (FOG = undefined);
  const img = g.createImageData(N, N);
  let seed = 1234567;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const octaves = [4, 8, 16, 32].map((f) => ({ f, grid: Array.from({ length: f * f }, rnd) }));
  const smooth = (t) => t * t * (3 - 2 * t);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0, amp = 0.55, sum = 0;
    for (const { f, grid } of octaves) {
      const fx = (x / N) * f, fy = (y / N) * f;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = smooth(fx - x0), ty = smooth(fy - y0);
      const at = (i, j) => grid[((j % f) + f) % f * f + (((i % f) + f) % f)];
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
      v += (a + (b - a) * ty) * amp;
      sum += amp;
      amp *= 0.5;
    }
    v /= sum;
    const k = Math.max(0, Math.min(1, (v - 0.35) * 2.2));
    const i = (y * N + x) * 4;
    img.data[i] = 70 + 110 * k; img.data[i + 1] = 75 + 112 * k; img.data[i + 2] = 86 + 118 * k;
    img.data[i + 3] = Math.round(255 * (0.25 + 0.75 * k));
  }
  g.putImageData(img, 0, 0);
  return (FOG = c);
}

export class MultiverseView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.view = null;
    this.boards = new Map(); // "l,v" -> {l, t, c, v, squares}
    this.rot = 0; // the boards turned a quarter at a time (2: flipped, Black's side)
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
    // A study's: whether clicks and moves leave the drawings now (they are being recorded), and
    // what to do once they were cleared.
    this.keepMarks = null;
    this.onMarksCleared = null;
    this.pendingArrow = null;
    this.markDrag = null;
    this.colors = {};
    this.dirty = true;
    this.onSquare = null;
    this.onHover = null;
    // The board editor, while it is open: it takes the pointer (see `editorInfo`) and draws over
    // the boards (`drawWorld`, `drawScreen`).
    this.editor = null;
    // The camera around each move of the action being built (undoFollow), and how many there are.
    this.draftCams = [];
    this.drafted = 0;
    this.pointers = new Map();
    this.readColors();
    pieces.ready.then(() => this.redraw());
    // The perspective view is switched on any page (a preference): redraw, the camera re-framed.
    window.addEventListener('prefs-change', () => this.viewChanged());
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.bindInput();
    this.shownMode = this.perspMode; // the view shown (a change glides from it: viewChanged)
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
      bg: v('--mv-bg'), lane: v('--mv-lane'), tile: v('--mv-tile'), text: v('--mv-text'), textStrong: v('--mv-text-strong'),
      frameW: v('--mv-frame-w'), frameB: v('--mv-frame-b'), outline: v('--mv-outline'), present: v('--mv-present'),
      branch: v('--mv-branch'), presentEdge: v('--mv-present-edge'),
      // The present band, in the colour of the side to move (fill, edge); pages that don't set
      // these (the stream overlay) get the accent column.
      presentW: v('--mv-present-w'), presentWEdge: v('--mv-present-w-edge'), presentB: v('--mv-present-b'), presentBEdge: v('--mv-present-b-edge'), inactive: parseFloat(v('--mv-inactive')) || 0.5,
      light: v('--sq-light'), dark: v('--sq-dark'), last: v('--hl-last'), select: v('--hl-select'), target: v('--hl-target'),
      draft: v('--hl-draft'), check: v('--hl-check'), arMove: v('--ar-move'), arCheck: v('--ar-check'), arPv: v('--ar-pv'),
      arDraft: v('--ar-draft'), peek: v('--hl-peek'), peekSelect: v('--hl-peek-select'), accent: v('--accent'), font: getComputedStyle(document.body).fontFamily,
      // The perspective view's floor: timelines as the 5D Chess app's purple bands, boards' shadows.
      floorLine: 'rgba(150, 108, 182, 0.92)', floorLineInactive: 'rgba(150, 108, 182, 0.42)', floorShadow: 'rgba(0, 0, 0, 0.3)',
    };
    this.redraw();
  }

  redraw() { this.dirty = true; }

  /**
   * The 3D views (board-persp.js), as the 5D Chess app's Parallel and History views: a preference
   * of the whole site (setPref('perspective')). Never in the board editor, nor on a board that sets
   * `flatOnly`.
   */
  get perspOn() { return !!this.perspMode || !!this.glide; }
  /** The 3D view shown: 'parallel', 'history' (board-persp.js's VIEWS) or null (flat). */
  get perspMode() {
    if (this.editor || this.flatOnly) return null;
    const p = prefs.perspective;
    return p === true ? 'parallel' : p === 'parallel' || p === 'history' ? p : null;
  }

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
  /** Hexagonal cells (Hex 5D): see board-hex.js. */
  get hex() { return !!(this.view && this.view.hex); }
  /** Add cell (x, y)'s shape, its unit box at (X, Y) grown by `grow`, to the path: a square or a hexagon. */
  cellPath(ctx, X, Y, grow = 0) {
    if (this.hex) hexPath(this, ctx, X, Y, grow);
    else ctx.rect(X - grow, Y - grow, 1 + 2 * grow, 1 + 2 * grow);
  }
  /** Fill the cell whose unit box is at (X, Y), in the current fill style. */
  fillCell(X, Y) {
    if (!this.hex) { this.ctx.fillRect(X, Y, 1, 1); return; }
    this.ctx.beginPath();
    hexPath(this, this.ctx, X, Y);
    this.ctx.fill();
  }
  get bh() { return this.view ? this.view.size[1] : 8; }
  // The Classic style spaces boards as the app does: a quarter board apart both ways.
  get px() { return this.bw + (this.classic ? classicGap(this) : GAP_X); }
  get py() { return this.bh + (this.classic ? classicGap(this) : GAP_Y); }
  /** Seats per turn: board v = n * t + c. Standard 5D has two; the rule variants up to four. */
  get n() { return (this.view && this.view.seats) || 2; }
  /** Board index of turn t, seat c. */
  vOf(t, c) { return this.n * t + c; }
  /** Turned for Black (a half turn, two seats): its own timelines below, as standard 5D's flipped board. */
  get flipped() { return this.rot === 2; }
  get rowsFlipped() { return this.rot === 2 && this.n === 2; }
  /** The row of timeline l from the top; its own inverse (with even timelines -0 is stored as -1). */
  row(l) { return this.rowsFlipped ? (this.view && this.view.even ? -1 - l : -l) : l; }
  /** Screen cell [column, row from the top] of square (x, y) of a board, under the rotation. */
  cell(x, y) {
    if (this.hex) { const [cx, cy] = hexCentre(this, x, y); return [cx - 0.5, cy - 0.5]; }
    const W = this.bw, H = this.bh;
    switch (this.rot) {
      case 1: return [W - 1 - y, H - 1 - x];
      case 2: return [W - 1 - x, y];
      case 3: return [y, x];
      default: return [x, H - 1 - y];
    }
  }
  /** The square (x, y) at screen cell (column, row): `cell`'s inverse. */
  square(col, rw) {
    const W = this.bw, H = this.bh;
    switch (this.rot) {
      case 1: return [H - 1 - rw, W - 1 - col];
      case 2: return [W - 1 - col, rw];
      case 3: return [rw, col];
      default: return [col, H - 1 - rw];
    }
  }
  /** Whether (x, y) is a square of the boards (the 4-player board has notches). */
  onBoard(x, y) { return !this.view || !this.view.onBoard || this.view.onBoard(x, y); }
  boardX(v) { return v * this.px; }
  boardY(l) { return this.row(l) * this.py; }
  /** World coordinates of the centre of square (x, y) on board (l, v). */
  squareCenter(l, v, x, y) {
    const [col, rw] = this.cell(x, y);
    return [this.boardX(v) + col + 0.5, this.boardTop(l, v) + rw + 0.5];
  }
  /** The top of board (l, v) as drawn: its row, plus its offset while it slides in. */
  boardTop(l, v) {
    const a = this.anims.size ? this.anims.get(`${l},${v}`) : null;
    return this.boardY(l) + (a ? a.off : 0);
  }
  toScreen(wx, wy) {
    if (this.perspOn) return toScreenPersp(this, wx, wy);
    return [(wx - this.cam.x) * this.cam.s + this.w / 2, (wy - this.cam.y) * this.cam.s + this.h / 2];
  }
  toWorld(sx, sy) {
    if (this.perspOn) return toWorldPersp(this, sx, sy);
    return [(sx - this.w / 2) / this.cam.s + this.cam.x, (sy - this.h / 2) / this.cam.s + this.cam.y];
  }

  /**
   * The board slot under a screen point, whether or not a board is there: {l, v, t, c} plus
   * the square {x, y} when the point is on the board's squares (`inside`).
   */
  pickSlot(sx, sy) {
    const [wx, wy] = this.toWorld(sx, sy);
    const v = Math.floor(wx / this.px);
    const rowIdx = Math.floor(wy / this.py);
    const l = this.row(rowIdx);
    const bx = wx - v * this.px, by = wy - rowIdx * this.py;
    const col = Math.min(this.bw - 1, Math.max(0, Math.floor(bx))), rw = Math.min(this.bh - 1, Math.max(0, Math.floor(by)));
    const hc = this.hex ? hexAt(this, bx, by) : null;
    const [x, y] = this.hex ? hc || [-1, -1] : this.square(col, rw);
    const inside = bx >= 0 && by >= 0 && bx < this.bw && by < this.bh && (this.hex ? !!hc : this.onBoard(x, y));
    return { l, v, t: Math.floor(v / this.n), c: ((v % this.n) + this.n) % this.n, inside, x, y, wx, wy };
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
    const l = this.row(rowIdx);
    const bx = wx - v * this.px, by = wy - rowIdx * this.py;
    if (bx < 0 || by < 0 || bx >= this.bw || by >= this.bh) return null;
    if (!this.boards.has(`${l},${v}`)) return null;
    const hc = this.hex ? hexAt(this, bx, by) : null;
    if (this.hex && !hc) return null;
    const [x, y] = hc || this.square(Math.floor(bx), Math.floor(by));
    if (!this.onBoard(x, y)) return null;
    return { l, v, t: Math.floor(v / this.n), c: v % this.n, x, y };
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
    if (this.editor && !this.editor.snug) return [x0 - this.px, y0 - this.py, x1 + this.px, y1 + this.py];
    return [x0, y0, x1, y1];
  }

  /**
   * The part of the canvas boards can be seen in, {x0, y0, x1, y1}: without the labels along the
   * top and left, the view tools and the action being built (on a phone they take a strip each).
   */
  room() {
    const r = { x0: 28, y0: 24, x1: this.w, y1: this.h };
    const area = this.canvas.parentElement, c = this.canvas.getBoundingClientRect();
    if (area && !this.editor) for (const e of area.querySelectorAll('.draft-bar, .board-tools')) {
      const q = e.getBoundingClientRect();
      if (!q.width || !q.height) continue;
      const [x0, y0, x1, y1] = [q.left - c.left, q.top - c.top, q.right - c.left, q.bottom - c.top];
      if (y1 - y0 > x1 - x0) r.x1 = Math.min(r.x1, x0); // a column of tools on the right
      else if (y0 + y1 < this.h) r.y0 = Math.max(r.y0, y1);
      else r.y1 = Math.min(r.y1, y0);
    }
    // A canvas too small for them: rather under the bar than nothing.
    if (r.y1 - r.y0 < this.h * 0.35) { r.y0 = 24; r.y1 = this.h; }
    return r;
  }
  /** Where the world rectangle [x0, y0, x1, y1] is on the screen under camera `cam`, as drawn in the view shown. */
  screenBox([x0, y0, x1, y1], cam) {
    if (!this.perspOn) {
      const at = (x, y) => [(x - cam.x) * cam.s + this.w / 2, (y - cam.y) * cam.s + this.h / 2];
      return [...at(x0, y0), ...at(x1, y1)];
    }
    const keep = this.cam;
    this.cam = cam;
    const pts = [];
    for (const x of [x0, x1]) for (const y of [y0, y1]) pts.push(toScreenPersp(this, x, y));
    this.cam = keep;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    // A board standing on the rectangle's far edge rises a board above it.
    return [Math.min(...xs), Math.min(...ys) - this.bh * cam.s, Math.max(...xs), Math.max(...ys)];
  }
  /** Camera `cam` moved so that what it shows moves by (dx, dy) on the screen. */
  shifted(cam, dx, dy) {
    if (!this.perspOn) return { x: cam.x - dx / cam.s, y: cam.y - dy / cam.s, s: cam.s };
    const [mx, my] = panDelta(this, dx, dy, cam.s);
    return { x: cam.x + mx, y: cam.y + my, s: cam.s };
  }
  /** The largest scale at which `rect` fits in the room, `pad` px clear of its sides. */
  scaleFor(rect, pad = 0, room = this.room()) {
    const [x0, y0, x1, y1] = this.screenBox(rect, { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2, s: 10 });
    return 10 * Math.min((room.x1 - room.x0 - 2 * pad) / Math.max(1, x1 - x0), (room.y1 - room.y0 - 2 * pad) / Math.max(1, y1 - y0));
  }
  /** The camera at scale `s` with `rect` in the middle of the room. */
  centredOn(rect, s, room = this.room()) {
    let cam = { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2, s };
    for (let i = 0; i < 2; i++) {
      const [x0, y0, x1, y1] = this.screenBox(rect, cam);
      cam = this.shifted(cam, (room.x0 + room.x1 - x0 - x1) / 2, (room.y0 + room.y1 - y0 - y1) / 2);
    }
    return cam;
  }

  /** Move the camera so that a world rectangle fits (with margins). */
  frame(x0, y0, x1, y1, animate = true, maxScale = 80) {
    const rect = [x0, y0, x1, y1], room = this.room();
    const s = Math.max(2, Math.min(maxScale, this.scaleFor(rect, this.w < 560 || this.h < 420 ? 4 : 20, room)));
    this.moveTo(this.centredOn(rect, s, room), animate);
  }
  /** Pixels a square would get with the whole multiverse in view. */
  wholeScale() {
    const [x0, y0, x1, y1] = this.bounds();
    return Math.min((this.w - 80) / (x1 - x0 + 2), (this.h - 72) / (y1 - y0 + 2));
  }
  /** Column `v` of timeline `l` in view at `s` pixels a square, right of the middle: its past shows too. */
  lookAt(l, v, s, animate = true) {
    if (!this.w) return;
    this.fitted = true;
    this.moveTo({ x: this.boardX(v) + this.bw / 2 - (this.w * 0.15) / s, y: this.boardY(l) + this.bh / 2, s }, animate);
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
    const present = this.view ? this.boardX(this.presentV()) + this.bw / 2 : x1;
    const x = Math.min(present + vw * 0.15, x1 + 1 - vw / 2);
    this.moveTo({ x, y: (y0 + y1) / 2, s }, animate);
  }
  /**
   * The present's board column. While an action is being built it is where the present will be
   * once it is submitted, as the 5D Chess app shows it: the earliest end of an active timeline,
   * a half-turn on when every present board is played, back on a board a travel made.
   */
  presentV() {
    const v = this.view, base = this.n * v.present + v.player;
    if (!v.draft || !v.draft.length || !v.timelines) return base;
    const ends = v.timelines.filter((tl) => tl.active).map((tl) => this.n * tl.end[0] + tl.end[1]);
    return ends.length ? Math.min(...ends) : base;
  }
  /** The present's turn and the seat whose column it is: [t, seat]. */
  presentAt() {
    const pv = this.presentV(), n = this.n;
    return [Math.floor(pv / n), ((pv % n) + n) % n];
  }
  /**
   * Show the boards on the present, as large as they fit; with `also` ([{l, v}]), those boards too.
   * The timelines on the present keep their history in view; where it is shorter than the view (a
   * new timeline), they stand further left, and the room shows the boards ahead on the others.
   */
  goPresent(animate = true, also = []) {
    if (!this.view) return;
    const v = this.presentV();
    const [a0, a1] = this.view.active;
    // Two turns back on a wide board; on a phone the present and the board before it, so the
    // squares stay big enough to tap (four boards across 375 px left them about 8 px each).
    const back = this.w < 560 ? 1 : 3;
    const lines = new Map(); // each active timeline's first and last board column
    for (const b of this.boards.values()) {
      if (b.l < Math.min(a0, a1) || b.l > Math.max(a0, a1)) continue;
      const q = lines.get(b.l) || [b.v, b.v];
      lines.set(b.l, [Math.min(q[0], b.v), Math.max(q[1], b.v)]);
    }
    const [r0, r1] = this.presentRows(lines, v, also);
    const ends = [...lines].filter(([l]) => this.row(l) >= r0 && this.row(l) <= r1).map(([, q]) => q);
    const first = Math.min(v, ...ends.filter((q) => q[1] === v).map((q) => q[0]));
    // One board before the present always stays, for the last move.
    const history = Math.min(back, Math.max(1, v - first));
    const ahead = Math.min(Math.max(v, ...ends.map((q) => q[1])) - v, back - history);
    const x0 = this.boardX(Math.min(Math.max(0, v - back + ahead), ...also.map((b) => b.v)));
    const x1 = this.boardX(Math.max(v + ahead, ...also.map((b) => b.v))) + this.bw;
    this.frame(x0 - 1, r0 * this.py - 1.5, x1 + 1, r1 * this.py + this.bh + 0.5, animate, 60);
  }
  /**
   * The rows [first, last] Go to the present shows: every active timeline if they fit with squares
   * of a readable size, else as many as do, around the ones on the present (and those of `also`).
   */
  presentRows(lines, v, also) {
    const rows = [...lines.keys(), ...also.map((b) => b.l)].map((l) => this.row(l));
    if (!rows.length) return [0, 0];
    const all = [Math.min(...rows), Math.max(...rows)];
    const on = [...[...lines].filter(([, q]) => q[1] === v).map(([l]) => l), ...also.map((b) => b.l)].map((l) => this.row(l)).sort((a, b) => a - b);
    if (!on.length) on.push(Math.max(all[0], Math.min(all[1], 0)));
    // How many rows fit with squares of `px` (smaller on the larger boards of 4-player 5D).
    const room = this.room();
    const fits = (px) => {
      let n = 1;
      while (n <= all[1] - all[0] && this.scaleFor([0, -1.5, 1, n * this.py + this.bh + 0.5], 4, room) >= px * Math.min(1, 8 / this.bh)) n++;
      return n;
    };
    const near = fits(14), far = fits(10), span = on[on.length - 1] - on[0] + 1;
    if (all[1] - all[0] < near) return all;
    if (span > near && span <= far) return [on[0], on[on.length - 1]];
    let [r0, r1] = [on[0], on[on.length - 1]];
    if (span > far) {
      // Too far apart to show together: where most of them are, nearest the main line.
      let best = null;
      for (const r of on) {
        const inside = on.filter((q) => q >= r && q < r + far), mid = (r + inside[inside.length - 1]) / 2;
        if (!best || inside.length > best.n || (inside.length === best.n && Math.abs(mid) < Math.abs(best.mid))) best = { n: inside.length, mid, r0: r, r1: inside[inside.length - 1] };
      }
      ({ r0, r1 } = best);
    }
    // Room left: the timelines around them.
    while (r1 - r0 + 1 < near) {
      if (r1 < all[1] && (r0 <= all[0] || r1 - on[on.length - 1] <= on[0] - r0)) r1++;
      else if (r0 > all[0]) r0--;
      else break;
    }
    return [r0, r1];
  }
  moveTo(t, animate = true) {
    this.following = null;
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
    this.following = null;
    const base = this.target || this.cam;
    const s = Math.max(1.2, Math.min(220, base.s * factor));
    const [wx, wy] = [(sx - this.w / 2) / base.s + base.x, (sy - this.h / 2) / base.s + base.y];
    this.target = { x: wx - (sx - this.w / 2) / s, y: wy - (sy - this.h / 2) / s, s };
    this.targetMode = 'lerp';
    this.vel = { x: 0, y: 0, s: 0 };
    this.redraw();
  }
  setFlipped(f) { this.setRotation(f ? 2 : 0); }
  /** Turn the boards to rotation r (quarter turns); rows flip with a half turn of two seats, the camera with them. */
  setRotation(r) {
    r = ((r % 4) + 4) % 4;
    if (r === this.rot) return;
    const was = this.rowsFlipped;
    this.rot = r;
    if (was !== this.rowsFlipped) {
      // Mirror the camera with the rows (boardY(l) of one is -boardY(l) of the other, give or take a row).
      const k = -this.cam.y + this.bh - (this.view && this.view.even ? this.py : 0);
      this.cam = { ...this.cam, y: k };
      if (this.target) this.target = { ...this.target, y: -this.target.y + this.bh - (this.view && this.view.even ? this.py : 0) };
    }
    this.redraw();
  }

  // ---------------------------------------------------------------- data
  /** Show a position (a `view` from the rules core). */
  setView(view, { follow = true, live = false } = {}) {
    const prev = this.view;
    const old = this.boards;
    this.view = view;
    if (!prev || prev.position !== view.position) this.revealed.clear();
    this.boards = new Map();
    const [w, h] = view.size;
    // A board: [l, t, c, fen] (standard 5D), or squares already parsed ({p, tint?, duck?} each:
    // the rule variants) and its extras ({dim, boom, bornAt, passed, made}).
    let boomUntil = 0;
    for (const [l, t, c, fen, extra] of view.boards) {
      const v = this.n * t + c;
      const b = { l, t, c, v, squares: typeof fen === 'string' ? parseFen(fen, w, h) : fen, ...(extra || {}) };
      if (b.boom && b.bornAt) boomUntil = Math.max(boomUntil, b.bornAt + BOOM_MS);
      if (b.fx && b.bornAt) boomUntil = Math.max(boomUntil, b.bornAt + FX_MS); // a spell going off (Spell 5D)
      this.boards.set(`${l},${v}`, b);
    }
    for (const e of view.effects || []) if (e.bornAt) boomUntil = Math.max(boomUntil, e.bornAt + FX_MS);
    this.boomUntil = boomUntil;
    // Boards an action adds slide in (not in the editor, where boards are placed by hand).
    if (prev && prev.size[0] === w && prev.size[1] === h && !this.editor && prefs.animations) this.animateBoards(old, prev);
    // A phantom board comes as FEN (Kairos's view) or as its squares (a rule variant's).
    this.phantom = (view.phantom || []).map(([l, t, c, fen]) => ({ l, t, c, v: this.n * t + c, squares: Array.isArray(fen) ? fen : parseFen(fen, w, h) }));
    this.timelines = new Map(view.timelines.map((tl) => [tl.l, tl]));
    if (!prev || prev.size[0] !== w || prev.size[1] !== h || !this.fitted) {
      if (this.w) this.fit(false, true);
    } else if (follow && (prev.position !== view.position || (view.draft || []).length > (prev.draft || []).length)) {
      // Only a new position moves the camera: a page redrawing the same one (a clock, the server
      // confirming an action already shown, a realtime resync) leaves it where the user put it.
      // A position that arrives by itself (a spectator, or the opponent's action) moves the camera
      // only if it is on the present's boards; one looking at the past or elsewhere is left alone.
      // On the next frame: by then the page has drawn the bar over the board and a rule variant its
      // turn, and a camera move the page makes itself takes its place (moveTo).
      if (!this.following && (!live || this.watchingPresent(old, prev))) this.following = { before: old };
    }
    this.redraw();
  }

  /** Whether any board of the previous position's present is on screen now. */
  watchingPresent(old, prev) {
    if (prev.present == null) return true;
    const pv = this.n * prev.present + prev.player;
    for (const b of old.values()) if (b.v === pv && this.boardInView(b.l, b.v)) return true;
    return false;
  }

  boardInView(l, vv) {
    const c = this.target || this.cam;
    const sx = (this.boardX(vv) - c.x) * c.s + this.w / 2, sy = (this.boardY(l) - c.y) * c.s + this.h / 2;
    return sx + this.bw * c.s > 0 && sx < this.w && sy + this.bh * c.s > 24 && sy < this.h;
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
    const made = this.madeBoards(v.last || []);
    const present = this.n * v.present + v.player;
    const next = v.timelines.filter((tl) => tl.status === 'mandatory').map((tl) => [tl.l, present]);
    const has = (b) => this.boards.has(`${b[0]},${b[1]}`);
    const shown = made.filter((b) => has(b) && b[1] <= present);
    const sets = [[...shown, ...next].filter(has), shown, next.filter(has)];
    for (const set of sets) if (set.length && this.showBoards(set)) return;
    const last = shown.pop() || made.filter(has).pop();
    if (last) this.showBoards([last], true);
  }

  /**
   * The timeline that seat `c` branched off timeline `l` with its first board in column `v`, or
   * null: the newest of several from the same board, not one already in `taken` ([[l, v], ...]).
   */
  branchAt(l, v, c, taken = []) {
    const own = (b) => this.n !== 2 || (b[0] > 0) === (c === 0); // White's timelines go one way, Black's the other
    const on = (this.view.branches || []).filter((b) => b[1] === l && this.n * b[2] + b[3] === v && !taken.some((t) => t[0] === b[0] && t[1] === v));
    on.sort((a, b) => own(b) - own(a) || Math.abs(b[0]) - Math.abs(a[0]));
    return on.length ? on[0][0] : null;
  }

  /** The boards [l, v] that `moves` made: on each move's own timeline and where it arrived. */
  madeBoards(moves) {
    const v = this.view, made = [];
    for (const m of moves) {
      const c = m.c ?? v.player;
      const vf = this.n * m.from[1] + c, vt = this.n * m.to[1] + c;
      made.push([m.from[0], vf + 1]);
      // A move to a board that was not the latest of its timeline arrives on a new timeline.
      const sameBoard = m.from[0] === m.to[0] && m.from[1] === m.to[1];
      made.push([(!sameBoard && this.branchAt(m.to[0], vt + 1, c, made)) || m.to[0], vt + 1]);
    }
    return made;
  }

  /**
   * After a move of an action being built: the board it made is brought into view, whole, moving
   * no further than that takes and keeping the zoom (following every move by zooming out to all of
   * them was too much). A travel makes two boards: both if they fit, else the one it arrived on.
   */
  followDraft(before) {
    const at = this.view.draft[this.view.draft.length - 1].from[0];
    // The boards that were not there before the move (`before`), the one it arrived on last.
    const made = [...this.boards.values()].filter((b) => !b.passed && !before.has(`${b.l},${b.v}`)).map((b) => [b.l, b.v])
      .sort((a, b) => (b[0] === at) - (a[0] === at));
    if (!made.length) return;
    const room = this.room(), c = this.target || this.cam;
    const rect = (list) => {
      const xs = list.map((b) => this.boardX(b[1])), ys = list.map((b) => this.boardY(b[0])), m = 0.4;
      return [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + this.bw + m, Math.max(...ys) + this.bh + m];
    };
    const both = rect(made), one = rect(made.slice(-1));
    const r = this.scaleFor(both, 0, room) >= c.s ? both : one;
    const s = Math.min(c.s, this.scaleFor(r, 0, room));
    // Zooming out keeps the middle of the view where it is.
    let cam = { x: c.x, y: c.y, s };
    for (let i = 0; i < 2; i++) {
      const [x0, y0, x1, y1] = this.screenBox(r, cam);
      const by = (lo, hi, a, b) => (lo < a ? a - lo : hi > b ? b - hi : 0);
      const dx = by(x0, x1, room.x0, room.x1), dy = by(y0, y1, room.y0, room.y1);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) break;
      cam = this.shifted(cam, dx, dy);
    }
    if (cam.x !== c.x || cam.y !== c.y || cam.s !== c.s) this.moveTo(cam);
  }

  /**
   * Moves of the action being built were taken back, down to `n` of them: the camera goes back to
   * where it was before them, unless the user has moved it since. False if it was not that (the
   * action was submitted, or another position is shown).
   */
  undoFollow(n) {
    const back = this.draftCams[n], keys = back && [...back.before.keys()];
    if (!back || keys.length !== this.boards.size || !keys.every((k) => this.boards.has(k))) return false;
    const now = this.target || this.cam;
    let at = now;
    const same = (a, b) => Math.abs(a.x - b.x) * b.s < 1 && Math.abs(a.y - b.y) * b.s < 1 && Math.abs(a.s / b.s - 1) < 0.01;
    for (const c of this.draftCams.splice(n).reverse()) {
      if (!c || !same(at, c.to)) break;
      at = c.from;
    }
    if (at !== now) this.moveTo(at);
    return true;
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
      const vf = this.n * m.from[1] + c, vt = this.n * m.to[1] + c;
      const sameBoard = m.from[0] === m.to[0] && m.from[1] === m.to[1];
      list.push([m.from[0], vf], [m.from[0], vf + 1], [(!sameBoard && this.branchAt(m.to[0], vt + 1, c, list)) || m.to[0], vt + 1]);
    }
    const on = list.filter((b) => this.boards.has(`${b[0]},${b[1]}`));
    if (!on.length) return;
    const c = this.target || this.cam, rect = this.boardsRect(on);
    // Keep the zoom unless the boards do not fit; then zoom out, but not below readable.
    const s = Math.min(c.s, Math.max(this.scaleAround(rect), Math.min(c.s, MultiverseView.FOLLOW_MIN_SCALE)));
    this.moveTo(this.centredOn(rect, s));
  }

  /** Square size (px) below which following an action would make the boards unreadable. */
  static get FOLLOW_MIN_SCALE() { return 10; }

  /** The world rectangle around boards `[l, v]`. */
  boardsRect(list) {
    const xs = list.map((b) => this.boardX(b[1])), ys = list.map((b) => this.boardY(b[0]));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs) + this.bw, Math.max(...ys) + this.bh];
  }
  /**
   * The scale to show the boards in `rect` at: with half a board around them, or with less where
   * the room is small (a phone), so that they stay readable.
   */
  scaleAround(rect) {
    const min = MultiverseView.FOLLOW_MIN_SCALE;
    const at = (m) => this.scaleFor([rect[0] - m, rect[1] - m, rect[2] + m, rect[3] + m]);
    return Math.max(at(this.bw / 2), Math.min(min, at(0.4)));
  }

  /**
   * Bring boards `[l, v]` into view, zooming out (never in) to fit them with half a board around.
   * Returns false, moving nothing, if that needs a scale below `FOLLOW_MIN_SCALE` (unless `force`,
   * which then centres on them at that scale).
   */
  showBoards(list, force = false) {
    const rect = this.boardsRect(list), c = this.target || this.cam, room = this.room();
    // Already in view (with a little room)? Leave the camera where the user put it.
    const m = 0.4;
    const [sx0, sy0, sx1, sy1] = this.screenBox([rect[0] - m, rect[1] - m, rect[2] + m, rect[3] + m], c);
    if (sx0 >= room.x0 - 1 && sy0 >= room.y0 - 1 && sx1 <= room.x1 + 1 && sy1 <= room.y1 + 1) return true;
    let s = Math.min(c.s, this.scaleAround(rect));
    if (s < MultiverseView.FOLLOW_MIN_SCALE) {
      if (!force) return false;
      s = Math.min(c.s, MultiverseView.FOLLOW_MIN_SCALE);
    }
    this.moveTo(this.centredOn(rect, s, room));
    return true;
  }

  /**
   * The display mode: `mode` 'normal' or 'blindfold' (no pieces, no move, check or engine marks:
   * the squares, frames, present and timelines stay), and `reveal` to show everything for a
   * moment (a peek). The rules and the input are unchanged: only what is drawn.
   */
  setVisibility(v) {
    const next = { mode: 'normal', reveal: false, ...v };
    const cur = this.visibility;
    // Fog's `sees` is the position's own: a new one is a change too.
    if (next.mode === cur.mode && next.reveal === cur.reveal && next.own === cur.own && next.sees === cur.sees) return;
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
    if (vis.mode === 'fog') return !!vis.sees(l, v, x, y); // Fog of war: what this player's pieces see
    return false; // blindfold
  }

  /** Whether a move or check from square [l, t, x, y] to another, on boards of colour c, is shown. */
  /**
   * Whether the player's own marks on a square are shown: the selection, move targets, the turn
   * being built. Hidden with everything else in blindfold, unless the mode keeps them (`own`:
   * the rule variants' blindfold, played by clicking).
   */
  seesOwn(l, v, x, y) { return !!this.visibility.own || this.sees(l, v, x, y); }

  seesMove(from, to, c) {
    return this.sees(from[0], this.n * from[1] + c, from[2], from[3]) && this.sees(to[0], this.n * to[1] + c, to[2], to[3]);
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
        // A piece the page lets the player drag (onDragStart): moved with the pointer, not the camera.
        if (e.button === 0 && this.onDragStart) {
          const sq = this.pick(e.offsetX, e.offsetY);
          if (sq && this.onDragStart(sq)) down.piece = sq;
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
      if (down && down.piece) {
        if (!down.moved && Math.hypot(e.offsetX - down.x, e.offsetY - down.y) > prefs.dragThreshold) down.moved = true;
        if (down.moved) { this.dragPiece = { sq: down.piece, x: e.offsetX, y: e.offsetY }; this.redraw(); }
        return;
      }
      if (down) {
        const dx = e.offsetX - down.x, dy = e.offsetY - down.y;
        if (!down.moved && Math.hypot(dx, dy) > prefs.dragThreshold) {
          down.moved = true;
          cv.classList.add('dragging');
        }
        if (down.moved) {
          // In perspective the floor recedes and is turned: the floor follows the pointer.
          const [mx, my] = this.perspOn ? panDelta(this, dx, dy, this.cam.s) : [-dx / this.cam.s, -dy / this.cam.s];
          this.cam = { ...this.cam, x: down.cam.x + mx, y: down.cam.y + my };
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
      if (down && down.piece && down.moved) {
        // A piece dropped on a square (or off the boards: null).
        this.dragPiece = null;
        this.redraw();
        if (e.type === 'pointerup' && this.onDrop) this.onDrop(down.piece, this.pick(e.offsetX, e.offsetY));
      } else if (down && down.button === 2 && e.type === 'pointerup') {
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
            const boards = checks.flatMap((ch) => [[ch.from[0], this.n * ch.from[1] + ch.c], [ch.to[0], this.n * ch.to[1] + ch.c]]);
            if (boards.length) this.showBoards(boards, true);
          }
          this.redraw();
        } else if (this.passMarks()) {
          // A single left click (not a drag: that pans) clears the marks, and only that, as
          // on lichess: it does not also select a piece.
        } else {
          const sq = this.pick(e.offsetX, e.offsetY);
          // Lingering marks stay through clicks on the boards; a click on empty space clears them.
          if (!sq && this.hasMarks()) { this.clearMarks(); this.drawnByHand(); if (this.onMarksCleared) this.onMarksCleared(); }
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
    return !!pc && this.sees(sq.l, sq.v, sq.x, sq.y) && seatOfPiece(pc) === sq.c;
  }

  /** Squares worth a pointer cursor: own pieces on playable boards and move targets. */
  isInteresting(sq) {
    const o = this.overlay;
    if (aimTarget(this, sq)) return true;
    const tc = o.targetColor ?? this.view.player;
    if (o.targets.some((t) => t[0] === sq.l && this.n * t[1] + tc === sq.v && t[2] === sq.x && t[3] === sq.y)) return true;
    const b = this.boards.get(`${sq.l},${sq.v}`);
    const tl = this.timelines.get(sq.l);
    if (!b || !tl || sq.c !== this.view.player) return false;
    if (tl.end[0] !== sq.t || tl.end[1] !== sq.c) return false;
    const pc = b.squares[sq.y * this.bw + sq.x];
    return !!pc && seatOfPiece(pc) === this.view.player;
  }

  // ---------------------------------------------------------------- drawing
  step(now = performance.now()) {
    const dt = Math.min(0.05, Math.max(0, (now - (this.lastStep || now)) / 1000));
    this.lastStep = now;
    const drafted = this.view && this.view.draft ? this.view.draft.length : 0;
    const undone = drafted < this.drafted && this.undoFollow(drafted);
    if (this.following && this.w && this.view) {
      const { before } = this.following;
      this.following = null;
      if (drafted > this.drafted) {
        const from = this.target || this.cam;
        this.followDraft(before);
        this.draftCams[drafted - 1] = { before, from, to: this.target || this.cam };
      } else if (!drafted && !undone) this.followAction();
    }
    if (!drafted) this.draftCams = [];
    this.drafted = drafted;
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
    // The tutorial's marks pulse; the fog drifts (30 fps); a bomb goes off (Atomic).
    if (this.overlay.lesson) this.dirty = true;
    if (this.visibility.mode === 'fog' && !this.visibility.reveal && prefersMotion() && now - (this.lastFog || 0) > 33) { this.lastFog = now; this.dirty = true; }
    if (this.boomUntil > now) this.dirty = true;
    // Spell 5D: ice glints and rifts pulse (30 fps).
    if (spellsAnimate(this, now) && now - (this.lastSpell || 0) > 33) { this.lastSpell = now; this.dirty = true; }
    // The view: gliding from one to another, else the one chosen.
    if (this.glide) {
      const g = this.glide, p = Math.min(1, (now - g.t0) / g.dur);
      const e = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
      if (p >= 1) { this.glide = null; this.perspGeom = g.to; } else this.perspGeom = blendViews(g.from, g.to, e);
      this.dirty = true;
    } else this.perspGeom = this.viewGeom(this.perspMode);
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
    if (this.perspOn) { this.drawPersp(); return; }
    this.perspBoards = null;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (this.w / 2 - this.cam.x * s), dpr * (this.h / 2 - this.cam.y * s));
    const [vx0, vy0] = this.toWorld(0, 0);
    const [vx1, vy1] = this.toWorld(this.w, this.h);
    const vMin = Math.floor(vx0 / this.px) - 1, vMax = Math.ceil(vx1 / this.px) + 1;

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
    const tiles = this.drawFlatBackground(visible, [vx0, vy0, vx1, vy1], s);

    // Boards, then square highlights, then pieces (so highlights sit under them, as on
    // lichess), then move dots and arrows on top.
    for (const [b, alpha, tl, phantom, off] of visible) {
      if (this.classic) drawClassicBoard(this, b, alpha, s, tl, phantom, off);
      else this.drawBoard(b, alpha, s, tl, phantom, off);
    }
    this.drawHighlights();
    // Coordinates (Settings): the Classic style's square colours, or the theme's.
    const coordColors = this.classic ? [CLASSIC.light, CLASSIC.dark, CLASSIC.font] : [this.colors.light, this.colors.dark, this.colors.font];
    for (const [b, alpha, , phantom, off] of visible) if (!phantom) drawCoords(this, b, alpha, s, off, prefs.coords, ...coordColors);
    if (this.overlay.lesson) this.drawLesson(s, false);
    for (const [b, alpha, , , off] of visible) this.drawPieces(b, alpha, s, off);
    for (const [b, alpha, , phantom, off] of visible) if (!phantom) this.drawBoardTop(b, alpha, off);
    this.drawTargets();
    this.drawArrows(s);
    // A piece being dragged follows the pointer.
    const dp = this.dragPiece;
    const dpc = dp && this.pieceAt(dp.sq);
    if (dpc) {
      const [wx, wy] = this.toWorld(dp.x, dp.y);
      drawPiece(ctx, dpc, wx - 0.55, wy - 0.55, 1.1, s * this.dpr);
    }
    if (this.overlay.lesson) this.drawLesson(s, true);
    if (this.editor) this.editor.drawWorld(ctx, s);
    if (tiles) drawClassicLabels(this, ctx, tiles);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.classic) this.drawLabels(vMin, vMax, v.lines[0], v.lines[1]);
    this.drawCheckBadges();
    if (this.editor) this.editor.drawScreen(ctx);
  }

  /**
   * The frame in perspective (board-persp.js): the floor, then each board standing on it with all
   * that lies on it (drawn by the same code as the flat view, under the board's own transform),
   * then the arrows over them and the labels.
   */
  /**
   * Everything the flat view draws under the boards, in world units under the transform set:
   * lanes, the present, branches and timeline lines (Classic: its tiles, arrows and shadows).
   * `rect`: the world rectangle in view; `s`: pixels per world unit. Returns Classic's tiles
   * (for its labels). The 3D views fade it in as their boards lie down, so a glide ends on it.
   */
  drawFlatBackground(visible, [vx0, vy0, vx1, vy1], s) {
    const { ctx, colors: C, view: v } = this;
    const vMin = Math.floor(vx0 / this.px) - 1, vMax = Math.ceil(vx1 / this.px) + 1;
    const [lMin, lMax] = v.lines;
    const [aMin, aMax] = v.active;
    const presentV = this.presentV();
    const presentSeat = ((presentV % this.n) + this.n) % this.n;
    const firstV = Math.min(...v.timelines.map((t) => this.n * t.start[0] + t.start[1]));
    const lastV = Math.max(...v.timelines.map((t) => this.n * t.end[0] + t.end[1]), presentV);
    const px1 = 1 / s; // one screen pixel in world units
    let tiles = null;
    if (this.classic) {
      this.classicChecks = checkBoards(this, this.visibleChecks());
      tiles = drawClassicBackground(this, ctx, visible, [vx0, vy0, vx1, vy1]);
    } else {
      // The checkerboard of turns by timelines, as Classic's: every other tile faintly shaded, so
      // that the turns count at a glance and the boards of a timeline read as one row.
      {
        const tileW = this.n * this.px, tileH = this.py;
        const t0 = Math.floor((vx0 + GAP_X / 2) / tileW) - 1, t1 = Math.ceil((vx1 + GAP_X / 2) / tileW) + 1;
        const r0 = Math.floor((vy0 + GAP_Y / 2) / tileH) - 1, r1 = Math.ceil((vy1 + GAP_Y / 2) / tileH) + 1;
        const od = px1 / (this.dpr || 1); // overdraw by a device pixel: no seams
        ctx.fillStyle = C.tile || C.lane;
        for (let t = t0; t <= t1; t++) {
          for (let r = r0; r <= r1; r++) {
            if (((t + r) % 2 + 2) % 2 === 0) continue;
            ctx.fillRect(t * tileW - GAP_X / 2 - od / 2, r * tileH - GAP_Y / 2 - od / 2, tileW + od, tileH + od);
          }
        }
      }
      // The present: a band down the whole view through the present's boards, in the colour of
      // the side to move (as the 5D Chess app's), so that it reads apart from the accent rims
      // of the boards to play; each side's mark at its ends, with an arrow while that side can
      // still branch off an active timeline.
      if (!v.noPresent && this.n > 2 && v.seatColors) {
        // More than two seats: the band in the colour of the seat to move.
        const col = onDark(v.seatColors[presentSeat]);
        const w = this.bw * 0.86, x = this.boardX(presentV) + (this.bw - w) / 2;
        ctx.fillStyle = hexAlpha(col, 0.1);
        ctx.fillRect(x, vy0, w, vy1 - vy0);
        ctx.fillStyle = hexAlpha(col, 0.55);
        const ew = Math.max(0.06, 2 * px1);
        ctx.fillRect(x, vy0, ew, vy1 - vy0);
        ctx.fillRect(x + w - ew, vy0, ew, vy1 - vy0);
      } else if (!v.noPresent && C.presentW) {
        const white = presentSeat === 0;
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
      // Four players: each branch in the colour of the seat that made its timeline (its dot).
      const seatLines = this.n > 2 && v.seatColors;
      const branchColor = (l) => (seatLines && (this.timelines.get(l) || {}).dot) || C.branch;
      ctx.beginPath();
      for (const [l, from, t, c] of v.branches || []) {
        const v1 = this.n * t + c;
        const x0 = this.boardX(v1 - 1) + this.bw, y0 = this.boardY(from) + this.bh / 2;
        const x1 = this.boardX(v1), y1 = this.boardY(l) + this.bh / 2;
        if (seatLines) { ctx.stroke(); ctx.strokeStyle = branchColor(l); ctx.beginPath(); }
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(x0 + GAP_X * 0.8, y0, x1 - GAP_X * 0.8, y1, x1, y1);
      }
      if (seatLines) { ctx.stroke(); ctx.strokeStyle = C.branch; ctx.beginPath(); }
      for (const tl of v.timelines) {
        const y = this.boardY(tl.l) + this.bh / 2;
        if (y < vy0 - this.py || y > vy1 + this.py) continue;
        const a = Math.max(this.n * tl.start[0] + tl.start[1], vMin), b = Math.min(this.n * tl.end[0] + tl.end[1], vMax);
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
    return tiles;
  }

  drawPersp() {
    const { ctx, view: v } = this;
    const dpr = this.dpr || 1;
    const C = this.colors;
    const visible = [];
    for (const b of this.boards.values()) {
      const tl = this.timelines.get(b.l);
      const a = this.anims.size ? this.anims.get(`${b.l},${b.v}`) : null;
      visible.push([b, (tl && !tl.active ? C.inactive : 1) * (a ? a.alpha : 1), tl, false]);
    }
    for (const a of this.leaving) visible.push([a.b, a.alpha, null, false, a.off]);
    const shownLines = new Set(this.shownChecks().flatMap((ch) => [ch.from[0], ch.to[0]]));
    for (const b of this.phantom) if (shownLines.has(b.l)) visible.push([b, 0.35, null, true]);
    if (this.classic) this.classicChecks = checkBoards(this, this.visibleChecks());
    drawPerspective(this, visible, (b, alpha, k, tl, phantom, off) => {
      if (this.classic) drawClassicBoard(this, b, alpha, k, tl, phantom, off);
      else this.drawBoard(b, alpha, k, tl, phantom, off);
      this.drawHighlights();
      if (this.overlay.lesson) this.drawLesson(k, false);
      this.drawPieces(b, alpha, k, off);
      if (!phantom) this.drawBoardTop(b, alpha, off);
      this.drawTargets();
      if (this.overlay.lesson) this.drawLesson(k, true);
    }, (rect, s) => {
      const tiles = this.drawFlatBackground(visible, rect, s);
      if (tiles) drawClassicLabels(this, this.ctx, tiles);
    });
    this.drawArrows(this.cam.s);
    const dp = this.dragPiece;
    const dpc = dp && this.pieceAt(dp.sq);
    if (dpc) {
      const at = this.perspBoards && this.perspBoards.find((pb) => pb.l === dp.sq.l && pb.v === dp.sq.v);
      const size = at ? Math.hypot(at.m[0], at.m[1]) * 1.1 : this.cam.s * 1.1;
      drawPiece(ctx, dpc, dp.x - size / 2, dp.y - size / 2, size, size * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [vMin] = this.toWorldFloor(0, this.h), [vMax] = this.toWorldFloor(this.w, this.h);
    // The 3D views' labels fade out as the boards lie down, and the flat view's fade in (Classic's
    // with its floor).
    const lie = lying(this), v0 = Math.floor(vMin / this.px) - 1, v1 = Math.ceil(vMax / this.px) + 1;
    faded(this, 1 - lie, () => this.drawLabels(v0, v1, v.lines[0], v.lines[1]));
    if (!this.classic && lie > 0) {
      this.flatLabels = true;
      try { faded(this, lie, () => this.drawLabels(v0, v1, v.lines[0], v.lines[1])); } finally { this.flatLabels = false; }
    }
    this.drawCheckBadges();
  }

  /** The floor point under a screen point (perspective), for the turn labels' range. */
  toWorldFloor(sx, sy) {
    const keep = this.perspBoards;
    this.perspBoards = null;
    const p = toWorldPersp(this, sx, sy);
    this.perspBoards = keep;
    return p;
  }

  /** The geometry of a view: its 3D camera (FLAT for the flat view). */
  viewGeom(mode) { return mode ? VIEWS[mode] : FLAT; }

  /**
   * The view was changed (a preference): glide from what is shown to it, the camera re-framing
   * for it at the same time (as the 5D Chess app's camera moves between its views).
   */
  viewChanged() {
    const mode = this.perspMode;
    if (this.flatOnly || this.editor) { this.shownMode = null; this.glide = null; this.redraw(); return; }
    if (mode === this.shownMode) { this.redraw(); return; }
    const from = this.perspGeom || this.viewGeom(this.shownMode);
    this.shownMode = mode;
    const to = this.viewGeom(mode);
    if (prefs.animations && this.view && this.canvas.isConnected) this.glide = { from, to, t0: performance.now(), dur: 650 };
    else { this.glide = null; this.perspGeom = to; }
    if (this.view && this.w > 0 && this.canvas.isConnected) {
      // Frame for the view arrived at.
      const keep = this.perspGeom, glide = this.glide;
      this.perspGeom = to; this.glide = null;
      this.goPresent(!!glide);
      this.perspGeom = keep; this.glide = glide;
    }
    this.redraw();
  }

  /** Each square of the board's shape (all of them but the 4-player board's notches): f(col, row, x, y). */
  eachSquare(f) {
    if (this.hex) {
      for (let y = 0; y < this.bh; y++) for (let x = 0; x < this.bw; x++) {
        if (!this.onBoard(x, y)) continue;
        const [col, r] = this.cell(x, y);
        f(col, r, x, y);
      }
      return;
    }
    for (let r = 0; r < this.bh; r++) for (let col = 0; col < this.bw; col++) {
      const [x, y] = this.square(col, r);
      if (this.onBoard(x, y)) f(col, r, x, y);
    }
  }

  /** The board's outline (a cross for the 4-player board) at (x0, y0), grown by `o`, as a path. */
  outlinePath(x0, y0, o) {
    const ctx = this.ctx;
    ctx.beginPath();
    if (this.hex) { hexOutline(this, ctx, x0, y0, o); return; }
    if (!this.view.onBoard) { ctx.rect(x0 - o, y0 - o, this.bw + 2 * o, this.bh + 2 * o); return; }
    this.eachSquare((cx, cy) => {
      const on = (dx, dy) => {
        const ax = cx + dx, ay = cy + dy;
        if (ax < 0 || ay < 0 || ax >= this.bw || ay >= this.bh) return false;
        const [nx, ny] = this.square(ax, ay);
        return this.onBoard(nx, ny);
      };
      // How far an edge's end reaches: out at an outer corner, in at an inner one (the notches),
      // so the line never crosses a square.
      const end = (sx, sy, nx, ny) => (!on(sx, sy) ? -o : on(sx + nx, sy + ny) ? o : 0);
      const ax = x0 + cx, ay = y0 + cy;
      if (!on(0, -1)) { ctx.moveTo(ax + end(-1, 0, 0, -1), ay - o); ctx.lineTo(ax + 1 - end(1, 0, 0, -1), ay - o); }
      if (!on(0, 1)) { ctx.moveTo(ax + end(-1, 0, 0, 1), ay + 1 + o); ctx.lineTo(ax + 1 - end(1, 0, 0, 1), ay + 1 + o); }
      if (!on(-1, 0)) { ctx.moveTo(ax - o, ay + end(0, -1, -1, 0)); ctx.lineTo(ax - o, ay + 1 - end(0, 1, -1, 0)); }
      if (!on(1, 0)) { ctx.moveTo(ax + 1 + o, ay + end(0, -1, 1, 0)); ctx.lineTo(ax + 1 + o, ay + 1 - end(0, 1, 1, 0)); }
    });
  }

  /** The frame colour of seat c's boards: White light, Black dark (the variants' other seats, their colour). */
  frameColor(c) {
    const sc = this.view.seatColors;
    if (sc && this.n > 2) return sc[c];
    return c ? this.colors.frameB : this.colors.frameW;
  }

  drawBoard(b, alpha, s, tl, phantom = false, off = null) {
    const { ctx, colors: C, bw, bh } = this;
    const x0 = this.boardX(b.v), y0 = off == null ? this.boardTop(b.l, b.v) : this.boardY(b.l) + off;
    const px1 = 1 / s;
    // A passed board (Four players: its seat is out) is faded further. A faded board is drawn
    // solid and then veiled in the background colour: drawn translucent, its squares and the
    // 4-player board's frame (a square each, overlapping) showed as a grid of darker seams.
    alpha *= b.dim ?? 1;
    ctx.globalAlpha = 1;
    // Frame colour: whose move it is on that board (White light, Black dark).
    const fr = Math.max(0.12, Math.min(0.3, 4 * px1));
    ctx.fillStyle = b.dim != null && b.dim < 1 ? '#8d8d8d' : this.frameColor(b.c);
    const masked = !!this.view.onBoard && !this.hex;
    const hex = this.hex;
    if (hex) { this.outlinePath(x0, y0, fr); ctx.fill(); }
    else if (masked) this.eachSquare((col, r) => ctx.fillRect(x0 + col - fr, y0 + r - fr, 1 + 2 * fr, 1 + 2 * fr));
    else ctx.fillRect(x0 - fr, y0 - fr, bw + 2 * fr, bh + 2 * fr);
    ctx.strokeStyle = C.outline;
    ctx.lineWidth = px1;
    this.outlinePath(x0, y0, fr);
    ctx.stroke();
    ctx.fillStyle = this.muted ? muteColor(C.dark) : C.dark;
    if (hex) {
      // Gliński's three shades: dark, the light colour over it at half, and light. The cells are
      // drawn a hair large so no seam shows between them.
      const light = this.muted ? muteColor(C.light) : C.light;
      for (const shade of [2, 1, 0]) {
        ctx.fillStyle = shade === 2 ? ctx.fillStyle : light;
        ctx.globalAlpha = shade === 1 ? 0.5 : 1;
        if (shade < 2 && s < 2) continue;
        ctx.beginPath();
        this.eachSquare((col, r, x, y) => { if (shade === 2 || hexShade(x, y) === shade) hexPath(this, ctx, x0 + col, y0 + r, shade === 2 ? 0.01 : 0.005); });
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else if (masked) this.eachSquare((col, r) => ctx.fillRect(x0 + col, y0 + r, 1, 1));
    else ctx.fillRect(x0, y0, bw, bh);
    if (s >= 2 && !hex) {
      ctx.fillStyle = this.muted ? muteColor(C.light) : C.light;
      for (let r = 0; r < bh; r++) {
        for (let col = 0; col < bw; col++) {
          const [x, y] = this.square(col, r);
          if ((x + y) % 2 === 1 && this.onBoard(x, y)) ctx.fillRect(x0 + col, y0 + r, 1, 1);
        }
      }
    }
    this.drawBoardMarks(b, x0, y0, s);
    if (alpha < 1) {
      ctx.globalAlpha = 1 - alpha;
      ctx.fillStyle = C.bg;
      // One path (overlapping squares fill once): the board and its frame.
      const o = fr + px1;
      if (hex) this.outlinePath(x0, y0, o);
      else {
        ctx.beginPath();
        if (masked) this.eachSquare((col, r) => ctx.rect(x0 + col - o, y0 + r - o, 1 + 2 * o, 1 + 2 * o));
        else ctx.rect(x0 - o, y0 - o, bw + 2 * o, bh + 2 * o);
      }
      ctx.fill();
    }
    ctx.globalAlpha = alpha;
    // Boards the side to move can play: a thin accent outline (solid when it must be played).
    if (tl && !phantom && tl.status !== 'unplayable' && tl.end[0] === b.t && tl.end[1] === b.c && b.c === this.view.player) {
      const o = fr + 3 * px1;
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 2 * px1;
      if (tl.status !== 'mandatory') {
        ctx.globalAlpha = alpha * 0.55;
        ctx.setLineDash([4 * px1, 3 * px1]);
      }
      this.outlinePath(x0, y0, o);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * The rule variants' marks on a board's squares, under the highlights: the hill (King of the
   * Hill: `overlay.squareMarks`, on every board), the squares named (Hand and Brain:
   * `overlay.named`, [l, v, x, y]), a scorch where a bomb went off (Atomic: the board's `boom`),
   * and the promotion dot of the 4-player board (`view.promoDot`).
   */
  drawBoardMarks(b, x0, y0, s) {
    const { ctx } = this, o = this.overlay;
    for (const [x, y] of o.squareMarks || []) {
      const [col, r] = this.cell(x, y);
      ctx.fillStyle = 'rgba(230, 180, 40, .32)';
      this.fillCell(x0 + col, y0 + r);
    }
    for (const q of o.named || []) {
      if (q[0] !== b.l || q[1] !== b.v) continue;
      const [col, r] = this.cell(q[2], q[3]);
      ctx.fillStyle = 'rgba(70, 150, 255, .38)';
      this.fillCell(x0 + col, y0 + r);
    }
    if (b.boom) {
      const [col, r] = this.cell(b.boom.x, b.boom.y);
      const g = ctx.createRadialGradient(x0 + col + 0.5, y0 + r + 0.5, 0, x0 + col + 0.5, y0 + r + 0.5, 1.6);
      g.addColorStop(0, 'rgba(40, 20, 10, .45)');
      g.addColorStop(1, 'rgba(40, 20, 10, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x0 + col - 1.2, y0 + r - 1.2, 3.4, 3.4);
    }
    drawSpellUnder(this, b, x0, y0);
    if (this.view.promoDot && s >= 5) {
      ctx.fillStyle = 'rgba(20, 20, 20, .45)';
      ctx.beginPath();
      ctx.arc(x0 + this.bw / 2, y0 + this.bh / 2, 0.11, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** Over a board's pieces: the fog over what this player can't see, a bomb going off. */
  drawBoardTop(b, alpha, off = null) {
    const { ctx } = this;
    const x0 = this.boardX(b.v), y0 = off == null ? this.boardTop(b.l, b.v) : this.boardY(b.l) + off;
    const vis = this.visibility;
    ctx.globalAlpha = alpha * (b.dim ?? 1);
    if (vis.mode === 'fog' && !vis.reveal) {
      const cells = [];
      this.eachSquare((col, r, x, y) => { if (!this.sees(b.l, b.v, x, y)) cells.push([col, r]); });
      if (cells.length) this.drawFog(x0, y0, cells);
    }
    const now = performance.now();
    if (b.boom && b.bornAt && now - b.bornAt < BOOM_MS) {
      const p = (now - b.bornAt) / BOOM_MS;
      const [col, r] = this.cell(b.boom.x, b.boom.y);
      const x = x0 + col + 0.5, y = y0 + r + 0.5;
      const rad = 0.6 + 1.6 * easeOut(p);
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, `rgba(255, 245, 200, ${0.95 * (1 - p)})`);
      g.addColorStop(0.45, `rgba(255, 150, 40, ${0.8 * (1 - p)})`);
      g.addColorStop(1, 'rgba(200, 40, 10, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, 2 * rad, 2 * rad);
    }
    drawSpellOver(this, b, x0, y0);
    ctx.globalAlpha = 1;
  }

  /** Fog over the squares `cells` ([col, row]) of the board at (x0, y0): drifting clouds, as chess.com's. */
  drawFog(x0, y0, cells) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const [cx, cy] of cells) this.cellPath(ctx, x0 + cx, y0 + cy, 0.01);
    ctx.clip();
    ctx.fillStyle = FOG_BASE;
    ctx.fillRect(x0 - 1, y0 - 1, this.bw + 2, this.bh + 2);
    const tex = fogTexture();
    if (tex) {
      const t = prefersMotion() ? performance.now() / 1000 : 0;
      for (const [scale, sx, sy, a] of [[6, 0.21, 0.09, 0.85], [10, -0.13, 0.17, 0.5]]) {
        const pat = ctx.createPattern(tex, 'repeat');
        // The texture spans `scale` squares; it drifts slowly, each layer its own way.
        pat.setTransform(new DOMMatrix().translateSelf(x0 + t * sx, y0 + t * sy).scaleSelf(scale / tex.width));
        ctx.globalAlpha *= a;
        ctx.fillStyle = pat;
        ctx.fillRect(x0 - 1, y0 - 1, this.bw + 2, this.bh + 2);
        ctx.globalAlpha /= a;
      }
    }
    ctx.restore();
  }

  drawPieces(b, alpha, s, off = null) {
    const { ctx, bw, bh } = this;
    const x0 = this.boardX(b.v), y0 = off == null ? this.boardTop(b.l, b.v) : this.boardY(b.l) + off;
    ctx.globalAlpha = alpha * (b.dim ?? 1);
    // Classic pieces fill their squares, as the app's.
    const inset = this.classic ? 0 : 0.03;
    if (s >= 4) {
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const pc = b.squares[y * bw + x];
          if (!pc || !this.sees(b.l, b.v, x, y)) continue;
          const [col, r] = this.cell(x, y);
          drawPiece(ctx, pc, x0 + col + inset, y0 + r + inset, 1 - 2 * inset, s * this.dpr);
        }
      }
    } else if (s >= 1.5) {
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const pc = b.squares[y * bw + x];
          if (!pc || !this.sees(b.l, b.v, x, y)) continue;
          const [col, r] = this.cell(x, y);
          ctx.fillStyle = pc.duck ? '#f2c230' : pc.tint || (pc.p === pc.p.toLowerCase() ? '#111' : '#fff');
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
    // A square marked twice in one colour (a board's own move and the last action) once: the
    // colours are translucent.
    const done = new Set();
    const fill = (l, vv, x, y, color, own = false) => {
      if (!this.boards.has(`${l},${vv}`) || !(own ? this.seesOwn(l, vv, x, y) : this.sees(l, vv, x, y))) return;
      const key = `${l},${vv},${x},${y},${color}`;
      if (done.has(key)) return;
      done.add(key);
      const [x0, y0] = this.squareRect(l, vv, x, y);
      const a = this.anims.size ? this.anims.get(`${l},${vv}`) : null;
      const tl = this.timelines.get(l);
      // Classic colours are opaque square colours: faded with the board they are on.
      ctx.globalAlpha = (a ? a.alpha : 1) * (classic && tl && !tl.active ? C.inactive : 1);
      ctx.fillStyle = Array.isArray(color) ? sq(x, y, color[0], color[1]) : color;
      this.fillCell(x0, y0);
      ctx.globalAlpha = 1;
    };
    // A board the action made, and the boards it was passed on to after it (Four players: the
    // seats after are out), so the last action reads on the board now to play.
    const made = (l, vv, x, y, color) => {
      fill(l, vv, x, y, color);
      for (let u = vv + 1, b = this.boards.get(`${l},${u}`); b && b.passed; b = this.boards.get(`${l},${++u}`)) fill(l, u, x, y, color);
    };
    // Classic: the app's square colours (a light/dark pair) in place of lichess's tints.
    const K = CLASSIC;
    const sel = classic ? [K.selLight, K.selDark] : null;
    // The rule variants: every board shows the move that made it (`made`, its squares).
    const made2d = !classic ? C.last : [K.move2dLight, K.move2dDark];
    for (const b of this.boards.values()) if (b.made) for (const [x, y] of b.made) fill(b.l, b.v, x, y, made2d);
    // The last action: origin and destination, on the boards before and after it.
    for (const m of v.last || []) {
      const c = m.c;
      const [fl, ft, fx, fy] = m.from, [tl, tt, tx, ty] = m.to;
      const travel = fl !== tl || ft !== tt;
      const last = !classic ? C.last : travel ? [K.move5dLight, K.move5dDark] : [K.move2dLight, K.move2dDark];
      // Classic marks the boards the action made, as the app: not the ones it left.
      if (!classic) fill(fl, this.n * ft + c, fx, fy, last);
      made(fl, this.n * ft + c + 1, fx, fy, last);
      if (!classic) fill(tl, this.n * tt + c, tx, ty, last);
      let arrive = tl;
      const br = (v.branches || []).find((b) => b[1] === tl && this.n * b[2] + b[3] === this.n * tt + c + 1);
      if (br && travel) arrive = br[0];
      made(arrive, this.n * tt + c + 1, tx, ty, last);
    }
    for (const m of v.draft || []) {
      const travel = m.from[0] !== m.to[0] || m.from[1] !== m.to[1];
      const draft = !classic ? C.draft : travel ? [K.move5dLight, K.move5dDark] : [K.move2dLight, K.move2dDark];
      const c = m.c ?? v.player; // the seat whose board it is (the duck's: the next seat's)
      fill(m.from[0], this.n * m.from[1] + c, m.from[2], m.from[3], draft, true);
      fill(m.to[0], this.n * m.to[1] + c, m.to[2], m.to[3], draft, true);
    }
    // The user's marked squares (purple, as 5dcol's markers), and a teammate's in their colour.
    const tm = this.teamMarks;
    for (const [m, color] of [...[...this.marks.squares.values()].map((m) => [m, this.markSquare]), ...((tm && tm.squares) || []).map((m) => [m, hexAlpha(tm.color, 0.5)])]) {
      if (!m || !this.boards.has(`${m.l},${m.v}`)) continue;
      const [x0, y0] = this.squareRect(m.l, m.v, m.x, m.y);
      ctx.fillStyle = color;
      this.fillCell(x0, y0);
    }
    if (this.pendingArrow && this.boards.has(`${this.pendingArrow.l},${this.pendingArrow.v}`)) {
      const m = this.pendingArrow;
      const [x0, y0] = this.squareRect(m.l, m.v, m.x, m.y);
      ctx.strokeStyle = this.markArrow;
      ctx.lineWidth = 0.08;
      ctx.strokeRect(x0 + 0.04, y0 + 0.04, 0.92, 0.92);
    }
    // A royal in check: a red glow under the piece, as on lichess. (Classic shows checks by
    // their arrows and red frames alone, as the app.)
    for (const ch of classic ? [] : this.shownChecks()) {
      const [tl, tt, tx, ty] = ch.to;
      const vv = this.n * tt + ch.c;
      if (!this.boards.has(`${tl},${vv}`) && !this.phantom.some((b) => b.l === tl && b.v === vv)) continue;
      const [cx, cy] = this.squareCenter(tl, vv, tx, ty);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 0.7);
      g.addColorStop(0, ch.color || C.check);
      g.addColorStop(0.3, ch.color || C.check);
      g.addColorStop(1, 'rgba(169,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - 0.5, cy - 0.5, 1, 1);
    }
    if (o.hover && !o.readonly && !o.aim && this.isInteresting(o.hover)) fill(o.hover.l, o.hover.v, o.hover.x, o.hover.y, sel || 'rgba(255,255,255,.18)');
    drawAim(this); // a spell being aimed (Spell 5D)
    if (o.selected) fill(o.selected.l, this.n * o.selected.t + o.selected.c, o.selected.x, o.selected.y, o.peek ? C.peekSelect : sel || C.select, true);
    // Classic: where the selected piece can go, as green squares under the pieces (the app's).
    if (classic) {
      const tc = o.targetColor ?? v.player;
      const tsel = o.aim ? hexAlpha(o.aim.color, 0.6) : o.peek ? C.peek : sel;
      for (const t of o.targets) fill(t[0], this.n * t[1] + tc, t[2], t[3], tsel, true);
    }
    // A puzzle hint: a green ring on the square to move from (as lichess's).
    for (const h of o.hint || []) {
      const vv = this.n * h.t + h.c;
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
        const vv = this.n * q.t + q.c;
        if (!this.boards.has(`${q.l},${vv}`)) continue;
        const [x0, y0] = this.squareRect(q.l, vv, q.x, q.y);
        ctx.fillStyle = rgba(LESSON, 0.3 + 0.3 * pulse);
        ctx.fillRect(x0, y0, 1, 1);
      }
      return;
    }
    for (const b of o.boards || []) {
      const vv = this.n * b.t + b.c;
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
      const x0 = this.boardX(this.n * b.t + b.c), y0 = this.boardY(b.l);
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
      const vv = this.n * t[1] + tc;
      const b = this.boards.get(`${t[0]},${vv}`);
      if (!b || !this.seesOwn(t[0], vv, t[2], t[3])) continue;
      const [cx, cy] = this.squareCenter(t[0], vv, t[2], t[3]);
      ctx.fillStyle = o.aim ? hexAlpha(o.aim.color, 0.85) : o.peek ? C.peek : C.target;
      const sel = o.selected;
      if (b.squares[t[3] * this.bw + t[2]] && sel && sel.l === t[0] && sel.t === t[1]) {
        // A capture on the piece's own board: the square's corners, like lichess (the square
        // less a circle, cut to the square: the circle is wider than it).
        const [x0, y0] = [cx - 0.5, cy - 0.5];
        ctx.save();
        ctx.beginPath();
        this.cellPath(ctx, x0, y0);
        ctx.clip();
        ctx.beginPath();
        this.cellPath(ctx, x0, y0);
        ctx.arc(cx, cy, this.hex ? 0.52 : 0.6, 0, Math.PI * 2, true);
        ctx.fill('evenodd');
        ctx.restore();
      } else if (b.squares[t[3] * this.bw + t[2]]) {
        // A capture through time or across timelines: a ring around the piece, which reads at
        // a glance on another board.
        ctx.strokeStyle = o.peek ? C.peek : C.target;
        ctx.lineWidth = 0.1;
        ctx.beginPath();
        ctx.arc(cx, cy, 0.45, 0, Math.PI * 2);
        ctx.stroke();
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
    const shown = (m, c = m.c) => this.seesMove(m.from, m.to, c);
    // The 3D views: travels as the 5D Chess app's broad white arrows (they read across boards);
    // a move on one board as in the flat view.
    const travel = (m) => this.perspOn && (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]);
    // More than two seats: the moves in the mover's colour, so who moved reads at a glance.
    const seatCol = (c, a) => (this.n > 2 && v.seatColors ? hexAlpha(v.seatColors[c], a) : null);
    for (const m of v.last || []) {
      if (shown(m)) this.arrow(m.from, m.to, m.c, travel(m) ? 'rgba(255, 255, 255, 0.72)' : seatCol(m.c, 0.8) || C.arMove, travel(m) ? 0.3 : width);
    }
    for (const m of v.draft || []) {
      const c = m.c ?? v.player;
      const own = this.seesOwn(m.from[0], this.n * m.from[1] + c, m.from[2], m.from[3]) && this.seesOwn(m.to[0], this.n * m.to[1] + c, m.to[2], m.to[3]);
      if (own) this.arrow(m.from, m.to, c, travel(m) ? 'rgba(255, 255, 255, 0.95)' : seatCol(c, 0.95) || C.arDraft, travel(m) ? 0.3 : width);
    }
    // Engine lines: the best one on top, weaker ones fainter beneath it.
    for (const m of [...(o.pv || [])].reverse()) {
      if (!shown(m)) continue;
      this.ctx.globalAlpha = m.alpha ?? 1;
      this.arrow(m.from, m.to, m.c, C.arPv, width);
    }
    this.ctx.globalAlpha = 1;
    for (const m of o.best || []) if (shown(m)) this.arrow(m.from, m.to, m.c, BEST_ARROW, width);
    for (const ch of this.shownChecks()) this.arrow(ch.from, ch.to, ch.c, ch.arrow || C.arCheck, width * 0.85);
    // The user's arrows, and the one being dragged.
    const marks = [...this.marks.arrows.values()];
    if (this.markDrag && this.markDrag.to) marks.push(this.markDrag);
    const tm = this.teamMarks;
    for (const [m, color] of [...marks.map((m) => [m, this.markArrow]), ...((tm && tm.arrows) || []).map((m) => [m, hexAlpha(tm.color, 0.75)])]) {
      if (!m || !m.from || !m.to || !this.boards.has(`${m.from.l},${m.from.v}`) || !this.boards.has(`${m.to.l},${m.to.v}`)) continue;
      const [x0, y0] = this.squareCenter(m.from.l, m.from.v, m.from.x, m.from.y);
      const [x1, y1] = this.squareCenter(m.to.l, m.to.v, m.to.x, m.to.y);
      this.arrowAt(x0, y0, x1, y1, m.from.l === m.to.l && m.from.v === m.to.v, color, width * 1.15);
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
    if (ch.lines) return ch.lines; // given (the 4-player board's threats)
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
      const vv = this.n * tl.end[0] + tl.end[1];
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
    this.drawnByHand();
  }

  /** Toggle the arrow from square `a` to square `b`. */
  toggleArrowMark(a, b) {
    const key = `${a.l},${a.v},${a.x},${a.y}>${b.l},${b.v},${b.x},${b.y}`;
    if (this.marks.arrows.has(key)) this.marks.arrows.delete(key);
    else this.marks.arrows.set(key, { from: { l: a.l, v: a.v, x: a.x, y: a.y }, to: { l: b.l, v: b.v, x: b.x, y: b.y } });
    this.redraw();
    this.marksChanged();
    this.drawnByHand();
  }

  /** Tell `onDrawn` (a study) that the user drew or cleared markers. */
  drawnByHand() {
    if (this.onDrawn) this.onDrawn();
  }

  /** The markers drawn, as plain data ({squares: [...], arrows: [...]}): what a stream shows. */
  getMarks() {
    return { squares: [...this.marks.squares.values()], arrows: [...this.marks.arrows.values()] };
  }

  /**
   * The colour of the user's own markers: a seat's (#rrggbb) in a team game, so that both
   * teammates see them alike; null for the usual purple.
   */
  setMarkColor(color) {
    this.markColor = color || null;
    this.redraw();
  }
  get markArrow() { return this.markColor ? hexAlpha(this.markColor, 0.75) : MARK_ARROW; }
  get markSquare() { return this.markColor ? hexAlpha(this.markColor, 0.5) : MARK_SQUARE; }

  /** A teammate's markers ({squares, arrows}, as getMarks gives them), in their colour; null clears them. */
  setTeamMarks(m, color) {
    this.teamMarks = m ? { squares: m.squares || [], arrows: m.arrows || [], color } : null;
    this.redraw();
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

  /** A click or a move played: the markers go, unless they linger (the setting, or a study's). True if they went. */
  passMarks() {
    if (!this.hasMarks() || prefs.lingeringMarks || (this.keepMarks && this.keepMarks())) return false;
    this.clearMarks();
    if (this.onMarksCleared) this.onMarksCleared();
    return true;
  }

  /** Remove every marker. */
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
    const [x0, y0] = this.squareCenter(from[0], this.n * from[1] + c, from[2], from[3]);
    const [x1, y1] = this.squareCenter(to[0], this.n * to[1] + c, to[2], to[3]);
    this.arrowAt(x0, y0, x1, y1, from[0] === to[0] && from[1] === to[1], color, width);
  }

  /** An arrow between two world points (square centres); `sameBoard` ones are straight. */
  arrowAt(x0, y0, x1, y1, sameBoard, color, width) {
    const { ctx } = this;
    if (this.perspOn && !this.perspArrow) {
      if (!sameBoard) return arcArrow(this, x0, y0, x1, y1, color, width);
      // On one board: drawn on it, under its transform.
      const bm = boardMatrixAt(this, x0, y0);
      if (!bm) return;
      const dpr = this.dpr || 1;
      ctx.save();
      ctx.setTransform(...bm.m.map((x) => x * dpr));
      this.perspArrow = true;
      try { this.arrowAt(x0, y0, x1, y1, true, color, width); } finally { this.perspArrow = false; ctx.restore(); }
      return;
    }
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

  /**
   * The perspective view's labels: each timeline's name on the floor past its arrowhead (rows
   * are turned, so the left edge says nothing), and the present's turn over the top.
   */
  drawPerspLabels(size) {
    const { ctx, colors: C, view: v } = this;
    ctx.font = `${size}px ${C.font}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const tl of v.timelines) {
      const ve = this.n * tl.end[0] + tl.end[1];
      const [sx, sy] = this.toScreen(this.boardX(ve) + this.bw + 4.2, this.boardY(tl.l) + this.bh - 1.4);
      if (sx < 0 || sy < 26 || sx > this.w - 20 || sy > this.h - 4) continue;
      const text = 'L' + tl.label;
      const tw = ctx.measureText(text).width;
      const dot = tl.dot ? 12 : 0;
      ctx.fillStyle = C.bg;
      ctx.globalAlpha = 0.8;
      ctx.fillRect(sx - 4, sy - 9, tw + 8 + dot, 18);
      ctx.globalAlpha = 1;
      ctx.fillStyle = tl.status === 'mandatory' ? C.textStrong : C.text;
      ctx.fillText(text, sx, sy);
      if (tl.dot) { ctx.fillStyle = tl.dot; ctx.beginPath(); ctx.arc(sx + tw + 8, sy, 4, 0, Math.PI * 2); ctx.fill(); }
    }
    if (v.noPresent) return;
    const [pt, seat] = this.presentAt();
    const who = this.n > 2 && v.seatNames ? ` · ${v.seatNames[seat]}` : '';
    ctx.textAlign = 'center';
    ctx.fillStyle = C.presentEdge;
    ctx.fillText(`T${pt}${who} · present`, this.w / 2, 11);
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
    if (this.perspOn && !this.flatLabels) { this.drawPerspLabels(size); return; }
    for (let l = lMin; l <= lMax; l++) {
      const [, sy] = this.toScreen(0, this.boardY(l) + this.bh / 2);
      if (sy < 26 || sy > this.h - 4) continue;
      const tl = this.timelines.get(l);
      const text = 'L' + (tl ? tl.label : l);
      const tw = ctx.measureText(text).width;
      // The rule variants: a dot in the colour of who made the timeline.
      const dot = tl && tl.dot ? 12 : 0;
      ctx.fillStyle = C.bg;
      ctx.globalAlpha = 0.86;
      ctx.fillRect(0, sy - 9, tw + 14 + dot, 18);
      ctx.globalAlpha = 1;
      ctx.fillStyle = tl && tl.status === 'mandatory' ? C.textStrong : C.text;
      ctx.fillText(text, 7, sy);
      if (dot) {
        ctx.fillStyle = tl.dot;
        ctx.beginPath(); ctx.arc(tw + 15, sy, 4, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.textAlign = 'center';
    // An ended game has no present (`noPresent`): no column is marked or named for it.
    const [presentT, seat] = v.noPresent ? [null, null] : this.presentAt();
    const n = this.n;
    const step = Math.max(1, Math.ceil(44 / (s * this.px * n)));
    // More than two seats: a mark under each board column in its seat's colour.
    if (n > 2 && v.seatColors) {
      const colW = this.px * s;
      for (let vv = vMin; vv <= vMax; vv++) {
        const [sx] = this.toScreen(this.boardX(vv) + this.bw / 2, 0);
        if (sx < 34 || sx > this.w - 8) continue;
        const isP = vv === this.vOf(presentT, seat);
        if (colW <= 14 && !isP) continue;
        ctx.fillStyle = hexAlpha(onDark(v.seatColors[((vv % n) + n) % n]), isP ? 1 : 0.7);
        ctx.fillRect(sx - Math.min(colW * 0.3, 14), 19, Math.min(colW * 0.6, 28), isP ? 3 : 2);
      }
    }
    for (let t = Math.max(0, Math.floor(vMin / this.n) - 1); t <= Math.floor(vMax / this.n) + 1; t++) {
      if (t % step && t !== presentT) continue;
      // The present's label over its own column (more than two seats: the seat to move's, named).
      const here = t === presentT ? this.vOf(t, n > 2 ? seat : 0) : this.vOf(t, 0);
      const [sx] = this.toScreen(this.boardX(here) + this.bw / 2, 0);
      if (sx < 34 || sx > this.w - 16) continue;
      ctx.fillStyle = t === presentT ? C.presentEdge : C.text;
      const who = n > 2 && v.seatNames ? ` · ${v.seatNames[seat]}` : '';
      ctx.fillText(t === presentT && s * this.px > 70 ? `T${t}${who} · present` : 'T' + t, sx, 11);
    }
  }
}

