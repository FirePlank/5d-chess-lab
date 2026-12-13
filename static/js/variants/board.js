// The multiverse board of the rule variants: every board of every timeline on one pannable,
// zoomable canvas, for any ruleset of the variant core (core/rules.js). Timelines are rows
// (positive lines below), board indexes are columns (N per turn for N seats), as on the
// 2-player board. What a page wants shown (selection, targets, arrows, checks, fog, blindfold)
// comes in through `overlay`; pointer input goes out through `onSquare` / `onDrop`.
import { boardAt, lineEnd, seatOf, turnOf, presentV, isActive, sqIndex, onBoard } from './core/rules.js';

const PIECE_FILES = { k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn', u: 'unicorn', d: 'dragon', s: 'princess', c: 'commonking' };
const DEAD = '#8d8d8d';
const MARK = 'rgba(155, 89, 182, 0.75)';
const CHECK_ARROW = 'rgba(170, 30, 30, .82)'; // the standard board's --ar-check
const checkKey = (c) => `${c.from}>${c.to}`; // the user's marks, as the standard board's
const samePt = (a, b) => !!a && !!b && a.every((c, i) => c === b[i]);
const FADE_MS = 260;
const BOOM_MS = 750;
const FOG_BASE = '#3a3e46';
const easeOut = (p) => 1 - (1 - p) ** 3;
const luma = (hex) => { const n = parseInt(hex.replace('#', ''), 16); return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
/** When each board was first shown (boards are immutable objects, so they are their own keys). */
const BORN = new WeakMap();
const prefersMotion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;

let FOG = null;
/**
 * The fog's texture: tileable fractal value noise, light wisps over dark grey, made once. Drawn
 * in two layers drifting different ways, it reads as moving cloud.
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

/** Piece images, tinted to any seat colour (the white set multiplied by the colour). */
class Sprites {
  constructor() {
    this.img = {};
    this.cache = new Map();
    this.ready = Promise.all(Object.entries(PIECE_FILES).flatMap(([k, name]) => ['white', 'black'].map((c) => new Promise((resolve) => {
      const im = new Image();
      im.onload = im.onerror = () => resolve();
      im.src = `pieces/${name}-${c}.svg`;
      this.img[k + c[0]] = im;
    }))));
  }
  /** Piece `k` in `color` ('white'/'black' for the plain sets, else a CSS colour) at about `px` pixels. */
  get(k, color, px) {
    const size = Math.max(16, Math.min(256, 2 ** Math.ceil(Math.log2(px))));
    const key = `${k}|${color}|${size}`;
    let c = this.cache.get(key);
    if (c) return c;
    const plain = color === 'white' || color === 'black';
    const im = this.img[k + (plain ? color[0] : 'w')];
    if (!im || !im.complete || !im.naturalWidth) return null;
    c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.drawImage(im, 0, 0, size, size);
    if (!plain) {
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = color;
      g.fillRect(0, 0, size, size);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(im, 0, 0, size, size);
    }
    this.cache.set(key, c);
    return c;
  }
}
const sprites = new Sprites();

export class VariantBoard {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.st = null;
    this.cam = { x: 0, y: 0, s: 6 };
    this.goal = null;
    this.rot = 0;
    this.overlay = {};
    this.onSquare = null; // (point [l, v, x, y]) => void, a click
    this.onDragStart = null; // (point) => bool: may a drag start here
    this.onDrop = null; // (from, to) => void
    this.drag = null;
    this.pointers = new Map();
    this.dirty = true;
    this.colors = {};
    this.dpr = window.devicePixelRatio || 1;
    this.fitted = false;
    this.readColors();
    sprites.ready.then(() => { this.dirty = true; });
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.bind();
    this.animUntil = 0;
    this.marks = { squares: new Map(), arrows: new Map() }; // the user's marks, by key
    this.revealed = new Set(); // the checks shown by a click on a "!" badge
    this.badges = [];
    this.hoverBadge = null;
    const loop = (t) => { this.frame(t); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    this.colors = {
      light: v('--sq-light') || '#f0d9b5', dark: v('--sq-dark') || '#b58863', bg: v('--mv-bg') || '#161512',
      text: v('--mv-text') || '#888', strong: v('--mv-text-strong') || '#ccc', last: v('--hl-last') || 'rgba(155,199,0,.41)',
      select: v('--hl-select') || 'rgba(20,85,30,.5)', target: v('--hl-target') || 'rgba(20,85,30,.45)', check: v('--hl-check') || '#e22',
      lane: v('--mv-lane') || 'rgba(255,255,255,.02)', accent: v('--accent') || '#3692e7',
    };
    this.dirty = true;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
    this.dirty = true;
    // The first real size: show the present. A big change of size (a phone turned, a room's small
    // board growing when the game starts) shows it again rather than a cut-off view.
    const last = this.lastSize;
    this.lastSize = [r.width, r.height];
    if (this.st && !this.fitted && r.width > 50) { this.fitted = true; this.goPresent(true); }
    else if (this.st && last && r.width > 50 && (Math.abs(r.width - last[0]) > last[0] * 0.25 || Math.abs(r.height - last[1]) > last[1] * 0.25)) this.goPresent(true);
  }

  /** Show position `st` (from the core), keeping the camera. */
  setState(st) {
    const first = !this.st || this.st.rs !== st.rs;
    if (first) this.st = null;
    this.noteNewBoards(st);
    this.st = st;
    this.dirty = true;
    if (first) { this.fitted = false; this.resize(); }
  }

  toggleMark(kind, key, m) {
    const map = this.marks[kind];
    if (map.has(key)) map.delete(key); else map.set(key, m);
    this.dirty = true;
    if (this.onMarks) this.onMarks(this.marksData());
  }
  clearMarks() {
    this.marks.squares.clear();
    this.marks.arrows.clear();
    this.dirty = true;
    if (this.onMarks) this.onMarks(this.marksData());
  }
  /** The user's marks as plain data (for a teammate). */
  marksData() {
    return { squares: [...this.marks.squares.values()], arrows: [...this.marks.arrows.values()] };
  }
  /** A teammate's marks ({squares, arrows}), drawn in their seat's colour; null clears them. */
  setTeamMarks(m, color) {
    this.teamMarks = m ? { ...m, color } : null;
    this.dirty = true;
  }

  setOverlay(o) {
    this.overlay = o || {};
    // Shown checks stay shown while they stand (a new position drops the others).
    const keys = new Set((this.overlay.badgeChecks || []).map(checkKey));
    for (const k of this.revealed) if (!keys.has(k)) this.revealed.delete(k);
    this.dirty = true;
  }
  setRotation(r) { this.rot = ((r % 4) + 4) % 4; this.dirty = true; }

  // ---- geometry (1 unit = 1 square)
  get W() { return this.st.rs.width; }
  get H() { return this.st.rs.height; }
  get gapX() { return Math.max(2, this.W * 0.22); }
  get gapY() { return Math.max(2.4, this.H * 0.3); }
  boardX(v) { return v * (this.W + this.gapX); }
  boardY(l) { return this.lineRow(l) * (this.H + this.gapY); }

  /**
   * The row of timeline l from the top. Turned for Black (two players, rotation 2) the timelines
   * turn too, as standard 5D's flipped board: your own new timelines below, the other side's
   * above. Its own inverse (with even timelines -0 is stored as -1).
   */
  lineRow(l) {
    if (this.rot !== 2 || !this.st || this.st.rs.seats.length !== 2) return l;
    return this.st.rs.even ? -1 - l : -l;
  }

  /** Screen cell (column, row from the top) of square (x, y) under the rotation. */
  cell(x, y) {
    const W = this.W, H = this.H;
    switch (this.rot) {
      case 1: return [W - 1 - y, H - 1 - x];
      case 2: return [W - 1 - x, y];
      case 3: return [y, x];
      default: return [x, H - 1 - y];
    }
  }
  square(cx, cy) {
    const W = this.W, H = this.H;
    switch (this.rot) {
      case 1: return [H - 1 - cy, W - 1 - cx];
      case 2: return [W - 1 - cx, cy];
      case 3: return [cy, cx];
      default: return [cx, H - 1 - cy];
    }
  }
  /** World centre of square p = [l, v, x, y]. */
  center(p) {
    const [cx, cy] = this.cell(p[2], p[3]);
    return [this.boardX(p[1]) + cx + 0.5, this.boardY(p[0]) + cy + 0.5];
  }
  toScreen(wx, wy) {
    return [(wx - this.cam.x) * this.cam.s + this.canvas.width / 2, (wy - this.cam.y) * this.cam.s + this.canvas.height / 2];
  }
  toWorld(sx, sy) {
    return [(sx - this.canvas.width / 2) / this.cam.s + this.cam.x, (sy - this.canvas.height / 2) / this.cam.s + this.cam.y];
  }
  /** The square [l, v, x, y] under client point (px, py), or null. */
  hit(px, py) {
    if (!this.st) return null;
    const r = this.canvas.getBoundingClientRect();
    const [wx, wy] = this.toWorld((px - r.left) * this.dpr, (py - r.top) * this.dpr);
    const v = Math.floor(wx / (this.W + this.gapX)), row = Math.floor(wy / (this.H + this.gapY)), l = this.lineRow(row);
    const cx = Math.floor(wx - this.boardX(v)), cy = Math.floor(wy - this.boardY(l));
    if (cx < 0 || cy < 0 || cx >= this.W || cy >= this.H || !boardAt(this.st, l, v)) return null;
    const [x, y] = this.square(cx, cy);
    return onBoard(this.st, x, y) ? [l, v, x, y] : null;
  }

  /** The world box of all boards. */
  bounds() {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const line of this.st.lines.values()) {
      x0 = Math.min(x0, this.boardX(line.start));
      x1 = Math.max(x1, this.boardX(lineEnd(line)) + this.W);
      y0 = Math.min(y0, this.boardY(line.l));
      y1 = Math.max(y1, this.boardY(line.l) + this.H);
    }
    return { x0: x0 - this.W * 0.6, x1, y0: y0 - this.H * 0.35, y1 };
  }
  /** Fit every board in view. */
  fit(now = false) {
    if (!this.st) return;
    const b = this.bounds();
    const s = Math.min(this.canvas.width / (b.x1 - b.x0 + 2), this.canvas.height / (b.y1 - b.y0 + 2));
    this.moveTo({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, s: Math.max(2, Math.min(s, 64 * this.dpr)) }, now);
  }
  /** Show the present boards (and fit them when they fit). */
  goPresent(now = false) {
    if (!this.st) return;
    const v = presentV(this.st);
    // The present column and a round before it, on the timelines that reach it.
    let y0 = Infinity, y1 = -Infinity, vlo = v, vhi = v;
    const n = this.st.rs.seats.length;
    for (const line of this.st.lines.values()) {
      const e = lineEnd(line);
      if (e < v - n) continue;
      y0 = Math.min(y0, this.boardY(line.l)); y1 = Math.max(y1, this.boardY(line.l) + this.H);
      vlo = Math.min(vlo, Math.max(line.start, v - n + 1)); vhi = Math.max(vhi, Math.min(e, v + 1));
    }
    const x0 = this.boardX(vlo), x1 = this.boardX(vhi) + this.W;
    const s = Math.min(this.canvas.width / (x1 - x0 + this.gapX * 2), this.canvas.height / (y1 - y0 + this.gapY * 2.5), 56 * this.dpr);
    this.moveTo({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, s: Math.max(s, 3) }, now);
  }
  /** Centre on boards [[l, v], ...] (a move clicked again in the list), zooming out only to fit them. */
  focus(list) {
    if (!this.st) return;
    const on = list.filter(([l, v]) => boardAt(this.st, l, v));
    if (!on.length) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [l, v] of on) {
      x0 = Math.min(x0, this.boardX(v)); x1 = Math.max(x1, this.boardX(v) + this.W);
      y0 = Math.min(y0, this.boardY(l)); y1 = Math.max(y1, this.boardY(l) + this.H);
    }
    const fit = Math.min(this.canvas.width / (x1 - x0 + this.W * 0.4), this.canvas.height / (y1 - y0 + this.H * 0.4));
    const s = Math.min(this.cam.s, Math.max(fit, Math.min(this.cam.s, 6 * this.dpr)));
    this.moveTo({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, s });
  }
  /** Pan (keeping the zoom) so board (l, v) is in view, if it is not. */
  show(l, v) {
    if (!this.st) return;
    const x0 = this.boardX(v), y0 = this.boardY(l);
    const [sx0, sy0] = this.toScreen(x0, y0), [sx1, sy1] = this.toScreen(x0 + this.W, y0 + this.H);
    const m = 8 * this.dpr;
    if (sx0 >= m && sy0 >= m && sx1 <= this.canvas.width - m && sy1 <= this.canvas.height - m) return;
    const s = Math.min(this.cam.s, this.canvas.width / (this.W * 1.4), this.canvas.height / (this.H * 1.4));
    this.moveTo({ x: x0 + this.W / 2, y: y0 + this.H / 2, s });
  }
  zoomAt(f, sx = this.canvas.width / 2, sy = this.canvas.height / 2) {
    const [wx, wy] = this.toWorld(sx, sy);
    const s = Math.max(1.5, Math.min(140 * this.dpr, this.cam.s * f));
    this.goal = null;
    this.cam = { s, x: wx - (sx - this.canvas.width / 2) / s, y: wy - (sy - this.canvas.height / 2) / s };
    this.dirty = true;
  }
  moveTo(c, now = false) {
    if (now) { this.cam = { ...c }; this.goal = null; } else this.goal = { ...c };
    this.dirty = true;
  }

  // ---- input
  bind() {
    const c = this.canvas;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      this.zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), (e.clientX - r.left) * this.dpr, (e.clientY - r.top) * this.dpr);
    }, { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      try { c.setPointerCapture(e.pointerId); } catch (err) { /* a pointer that is already gone */ }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size > 1) { this.drag = null; this.pinch = this.pinchInfo(); return; }
      if (e.button === 2) {
        // Right button: the user's marks (a square, or an arrow dragged to another square), as on
        // the standard board; never the camera.
        this.drag = { right: true, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, p: this.hit(e.clientX, e.clientY), moved: false };
        return;
      }
      if (e.button === 0 && this.badgeAt(e.clientX, e.clientY) != null) { this.drag = { badge: this.badgeAt(e.clientX, e.clientY), x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false }; return; }
      const p = e.button === 0 ? this.hit(e.clientX, e.clientY) : null;
      const piece = p && this.onDragStart && this.onDragStart(p);
      this.drag = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, p, piece, moved: false, cam: { ...this.cam } };
    });
    c.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.pointers.size > 1) {
        const p = this.pinchInfo();
        // Two fingers: spread to zoom about their middle, move together to pan.
        this.zoomAt(p.d / this.pinch.d, p.x * this.dpr, p.y * this.dpr);
        this.cam = { ...this.cam, x: this.cam.x - ((p.x - this.pinch.x) * this.dpr) / this.cam.s, y: this.cam.y - ((p.y - this.pinch.y) * this.dpr) / this.cam.s };
        this.dirty = true;
        this.pinch = p;
        return;
      }
      const d = this.drag;
      if (!d) {
        const badge = this.badgeAt(e.clientX, e.clientY);
        if (badge !== this.hoverBadge) { this.hoverBadge = badge; this.dirty = true; }
        const h = badge == null ? this.hit(e.clientX, e.clientY) : null;
        c.classList.toggle('pointing', badge != null || !!(h && this.onDragStart && this.onDragStart(h)));
        return;
      }
      if (d.badge != null) return;
      d.x = e.clientX; d.y = e.clientY;
      if (!d.moved && Math.hypot(d.x - d.x0, d.y - d.y0) > 4) d.moved = true;
      if (!d.moved) return;
      if (d.right) { d.to = this.hit(e.clientX, e.clientY); this.dirty = true; return; }
      if (d.piece) { this.dirty = true; return; }
      this.goal = null;
      this.cam = { ...d.cam, x: d.cam.x - (d.x - d.x0) * this.dpr / this.cam.s, y: d.cam.y - (d.y - d.y0) * this.dpr / this.cam.s };
      c.classList.add('dragging');
      this.dirty = true;
    });
    const end = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      const d = this.drag;
      this.drag = null;
      c.classList.remove('dragging');
      this.dirty = true;
      if (!d || e.type === 'pointercancel') return;
      if (d.badge != null) { if (!d.moved) this.toggleBadge(d.badge); return; }
      if (d.right) {
        const to = this.hit(e.clientX, e.clientY);
        if (d.p && to && !samePt(d.p, to)) this.toggleMark('arrows', `${d.p}>${to}`, { from: d.p, to });
        else if (d.p && (!d.moved || samePt(d.p, to))) this.toggleMark('squares', String(d.p), d.p);
        return;
      }
      // A left click clears the marks (as on the standard board).
      if (!d.moved && (this.marks.squares.size || this.marks.arrows.size)) this.clearMarks();
      if (!d.moved) { if (this.onSquare) this.onSquare(d.p); return; }
      if (d.piece && this.onDrop) this.onDrop(d.p, this.hit(e.clientX, e.clientY));
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }
  pinchInfo() {
    const [a, b] = [...this.pointers.values()];
    const r = this.canvas.getBoundingClientRect();
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
  }

  // ---- drawing
  frame(now) {
    if (this.goal) {
      const k = 0.2;
      const c = this.cam, g = this.goal;
      const ls = Math.log(c.s) + (Math.log(g.s) - Math.log(c.s)) * k;
      this.cam = { x: c.x + (g.x - c.x) * k, y: c.y + (g.y - c.y) * k, s: Math.exp(ls) };
      if (Math.abs(g.x - c.x) * c.s < 0.5 && Math.abs(g.y - c.y) * c.s < 0.5 && Math.abs(g.s / c.s - 1) < 0.005) { this.cam = { ...g }; this.goal = null; }
      this.dirty = true;
    }
    // Things that move on their own: the fog drifts (at 30 fps), boards fade in, bombs go off.
    if (this.overlay.visible && now - (this.lastFog || 0) > 33) { this.lastFog = now; this.dirty = true; }
    if (this.animUntil > now) this.dirty = true;
    if (!this.dirty || !this.st) return;
    this.dirty = false;
    this.draw(now);
  }

  /** Boards new since the last position fade in (a few at a time; a jump just shows). */
  noteNewBoards(st) {
    const now = performance.now();
    const fresh = [];
    for (const line of st.lines.values()) for (const b of line.boards) if (!BORN.has(b)) fresh.push(b);
    const animate = this.st && fresh.length <= 12 && prefersMotion();
    for (const b of fresh) {
      BORN.set(b, animate ? now : -1e9);
      if (animate) this.animUntil = Math.max(this.animUntil || 0, now + (b.boom ? BOOM_MS : FADE_MS));
    }
  }

  draw(now = performance.now()) {
    const g = this.ctx, st = this.st, o = this.overlay, C = this.colors;
    const W = this.W, H = this.H, S = this.cam.s;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(S, 0, 0, S, this.canvas.width / 2 - this.cam.x * S, this.canvas.height / 2 - this.cam.y * S);
    const [vx0, vy0] = this.toWorld(0, 0), [vx1, vy1] = this.toWorld(this.canvas.width, this.canvas.height);
    const seats = st.rs.seats;
    const pv = presentV(st);
    const px = this.dpr / S; // one screen pixel in world units
    let lmin = Infinity, lmax = -Infinity, vmin = Infinity, vmax = 0;
    for (const line of st.lines.values()) {
      lmin = Math.min(lmin, line.l); lmax = Math.max(lmax, line.l);
      vmin = Math.min(vmin, line.start); vmax = Math.max(vmax, lineEnd(line));
    }
    // Timeline lanes, like table rows.
    g.fillStyle = C.lane;
    const lx0 = this.boardX(vmin) - this.gapX / 2, lx1 = this.boardX(vmax + 1) - this.gapX / 2;
    for (let l = lmin; l <= lmax; l++) if ((l - lmin) % 2) g.fillRect(lx0, this.boardY(l) - this.gapY / 2, lx1 - lx0, H + this.gapY);
    // The present: a band in the colour of the seat to move, with edges.
    if (!st.over && pv < Infinity) {
      // (A seat colour too dark to show on the dark background, Black's, draws grey.)
      const c0 = seats[seatOf(st, pv)].color;
      const col = luma(c0) < 0.25 ? '#9aa0a8' : c0;
      const w = W * 0.86, x = this.boardX(pv) + (W - w) / 2;
      g.fillStyle = hexAlpha(col, 0.1);
      g.fillRect(x, vy0, w, vy1 - vy0);
      g.fillStyle = hexAlpha(col, 0.55);
      const ew = Math.max(0.06, 2 * px);
      g.fillRect(x, vy0, ew, vy1 - vy0);
      g.fillRect(x + w - ew, vy0, ew, vy1 - vy0);
    }
    // Branch connectors: from the board a timeline left to its first board.
    g.lineWidth = Math.max(0.08, 1.5 * px);
    for (const line of st.lines.values()) {
      if (line.parent == null) continue;
      const ax = this.boardX(line.branchV) + W, ay = this.boardY(line.parent) + H / 2;
      const bx = this.boardX(line.start), by = this.boardY(line.l) + H / 2;
      g.strokeStyle = hexAlpha(line.creator >= 0 ? seats[line.creator].color : '#999999', 0.55);
      g.beginPath(); g.moveTo(ax, ay); g.bezierCurveTo((ax + bx) / 2, ay, (ax + bx) / 2, by, bx, by); g.stroke();
    }
    // The boards.
    const must = o.must || new Set(), may = o.may || new Set();
    for (const line of st.lines.values()) {
      const by = this.boardY(line.l);
      if (by > vy1 || by + H < vy0) continue;
      const active = isActive(st, line.l);
      const end = lineEnd(line);
      for (let j = 0; j < line.boards.length; j++) {
        const v = line.start + j;
        const bx = this.boardX(v);
        if (bx > vx1 || bx + W < vx0) continue;
        const b = line.boards[j];
        const born = BORN.get(b);
        const fade = born == null ? 1 : Math.min(1, (now - born) / FADE_MS);
        // A skipped board (its seat is out): the one the next board was passed from, faded. (The
        // passed copy after it, marked `pass`, is the next seat's to play.)
        const next = line.boards[j + 1];
        const skipped = !!(next && next.pass);
        // Inactive timelines and skipped boards are dimmed by one veil over the whole board
        // after it is drawn, not by drawing its squares translucent: the squares overlap a
        // little, and translucent overlaps showed as a grid of darker seams.
        const dim = 1 - (active ? 1 : 0.5) * (skipped ? 0.4 : 1);
        g.globalAlpha = easeOut(fade);
        const role = v === end ? (must.has(line.l) ? 'must' : may.has(line.l) ? 'may' : null) : null;
        this.drawBoard(b, bx, by + (1 - easeOut(fade)) * H * 0.08, line.l, v, role, S, now, skipped, dim);
        g.globalAlpha = 1;
      }
    }
    // Arrows (the turn's moves, the last turn's travels), then checks and threats.
    for (const a of o.arrows || []) this.drawArrow(a.from, a.to, a.color, a.width || 0.28);
    const shown = (o.checks || []).concat((o.badgeChecks || []).filter((c) => this.revealed.has(checkKey(c))));
    for (const c of shown) {
      const [x, y] = this.center(c.to);
      const r = g.createRadialGradient(x, y, 0, x, y, 0.75);
      r.addColorStop(0, c.color || C.check);
      r.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = r;
      g.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      if (c.from) this.drawArrow(c.from, c.to, c.arrow || CHECK_ARROW, 0.22);
    }
    // The user's marks: squares ringed, arrows (the one being dragged too), in the standard board's purple.
    g.lineWidth = 0.12;
    g.strokeStyle = MARK;
    for (const q of this.marks.squares.values()) {
      if (!boardAt(st, q[0], q[1])) continue;
      const [x, y] = this.center(q);
      g.beginPath(); g.arc(x, y, 0.45, 0, Math.PI * 2); g.stroke();
    }
    const marks = [...this.marks.arrows.values()];
    if (this.drag && this.drag.right && this.drag.moved && this.drag.p && this.drag.to && !samePt(this.drag.p, this.drag.to)) marks.push({ from: this.drag.p, to: this.drag.to });
    for (const a of marks) if (boardAt(st, a.from[0], a.from[1]) && boardAt(st, a.to[0], a.to[1])) this.drawArrow(a.from, a.to, MARK, 0.26);
    // A teammate's marks (teams), in their colour.
    const tm = this.teamMarks;
    if (tm) {
      const col = hexAlpha(tm.color, 0.75);
      g.lineWidth = 0.12;
      g.strokeStyle = col;
      for (const q of tm.squares || []) {
        if (!Array.isArray(q) || !boardAt(st, q[0], q[1])) continue;
        const [x, y] = this.center(q);
        g.beginPath(); g.arc(x, y, 0.45, 0, Math.PI * 2); g.stroke();
      }
      for (const a of tm.arrows || []) {
        if (a && Array.isArray(a.from) && Array.isArray(a.to) && boardAt(st, a.from[0], a.from[1]) && boardAt(st, a.to[0], a.to[1])) this.drawArrow(a.from, a.to, col, 0.26);
      }
    }
    // A piece being dragged follows the pointer.
    const d = this.drag;
    if (d && d.piece && d.moved && d.p) {
      const b = boardAt(st, d.p[0], d.p[1]);
      const pc = b && b.sq[sqIndex(st, d.p[2], d.p[3])];
      const r = this.canvas.getBoundingClientRect();
      const [wx, wy] = this.toWorld((d.x - r.left) * this.dpr, (d.y - r.top) * this.dpr);
      if (pc) this.drawPiece(pc, wx - 0.55, wy - 0.55, 1.1, S);
    }
    this.drawLabels(lmin, lmax, vmin, vmax, pv);
    this.drawBadges();
  }

  /**
   * The "!" badges (as the standard board's): beside the playable board of each timeline where
   * not moving leaves a king in check (o.badgeChecks, each with its timelines `lines`); a click
   * shows those checks (this.revealed), hover lights up the badges standing for the same ones.
   */
  drawBadges() {
    const g = this.ctx, st = this.st, dpr = this.dpr;
    this.badges = [];
    const checks = this.overlay.badgeChecks || [];
    if (!checks.length) return;
    const lines = [...new Set(checks.flatMap((c) => c.lines))];
    const same = (l) => checks.filter((c) => c.lines.includes(l)).map(checkKey).sort().join(' ');
    const hovered = this.hoverBadge != null ? same(this.hoverBadge) : null;
    g.setTransform(1, 0, 0, 1, 0, 0);
    for (const l of lines) {
      const line = st.lines.get(l);
      if (!line) continue;
      const [sx, sy] = this.toScreen(this.boardX(lineEnd(line)) + this.W, this.boardY(l));
      const r = Math.max(7, Math.min(13, this.cam.s * 0.3 / dpr)) * dpr;
      const x = sx + r * 0.4, y = sy - r * 0.4;
      if (x < -r || y < -r || x > this.canvas.width + r || y > this.canvas.height + r) continue;
      this.badges.push({ l, x, y, r });
      const on = this.badgeOn(l), hover = hovered != null && same(l) === hovered;
      g.save();
      g.shadowColor = 'rgba(0,0,0,.45)';
      g.shadowBlur = 4 * dpr;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = hover ? 'rgb(92,135,95)' : on ? 'rgb(150,70,52)' : 'rgb(212,105,80)';
      g.fill();
      g.shadowColor = 'transparent';
      g.lineWidth = 1.5 * dpr;
      g.strokeStyle = hover ? 'rgb(70,110,74)' : 'rgb(184,84,61)';
      g.stroke();
      g.fillStyle = '#fff';
      g.font = `bold ${Math.round(r * 1.4)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('!', x, y + r * 0.05);
      g.restore();
    }
  }

  /** Whether timeline `l`'s badge is on: all of its checks shown. */
  badgeOn(l) {
    const cs = (this.overlay.badgeChecks || []).filter((c) => c.lines.includes(l));
    return cs.length > 0 && cs.every((c) => this.revealed.has(checkKey(c)));
  }

  /** The badge at client point (px, py), if any: its timeline. */
  badgeAt(px, py) {
    const rc = this.canvas.getBoundingClientRect();
    const x = (px - rc.left) * this.dpr, y = (py - rc.top) * this.dpr;
    const b = (this.badges || []).find((b) => Math.hypot(b.x - x, b.y - y) <= b.r * 4 / 3);
    return b ? b.l : null;
  }

  /** A click on a badge: show its checks, or hide them again. */
  toggleBadge(l) {
    const cs = (this.overlay.badgeChecks || []).filter((c) => c.lines.includes(l));
    const on = this.badgeOn(l);
    for (const c of cs) { if (on) this.revealed.delete(checkKey(c)); else this.revealed.add(checkKey(c)); }
    this.dirty = true;
  }

  /** Timeline names down the left edge and turn numbers along the top, in screen space (as the 2-player board). */
  drawLabels(lmin, lmax, vmin, vmax, pv) {
    const g = this.ctx, st = this.st, C = this.colors, dpr = this.dpr;
    const seats = st.rs.seats, n = seats.length;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = this.canvas.width / dpr, h = this.canvas.height / dpr;
    g.font = `600 12px Inter, system-ui, sans-serif`;
    g.textBaseline = 'middle';
    g.fillStyle = C.bg;
    g.globalAlpha = 0.86;
    g.fillRect(0, 0, w, 22);
    g.globalAlpha = 1;
    // Turns: a mark per board column in its seat's colour, the turn number at each round.
    const colW = (this.W + this.gapX) * this.cam.s / dpr;
    const every = Math.max(1, Math.ceil(46 / (colW * n)));
    for (let v = Math.max(0, vmin - n); v <= vmax + n; v++) {
      const [sx] = this.toScreen(this.boardX(v) + this.W / 2, 0);
      const x = sx / dpr;
      if (x < 40 || x > w - 8) continue;
      const s = seatOf(st, v);
      const isP = v === pv && !st.over;
      if (colW > 14 || isP) {
        g.fillStyle = hexAlpha(luma(seats[s].color) < 0.25 ? '#9aa0a8' : seats[s].color, isP ? 1 : 0.7);
        g.fillRect(x - Math.min(colW * 0.3, 14), 19, Math.min(colW * 0.6, 28), isP ? 3 : 2);
      }
      if (isP) {
        g.textAlign = 'center';
        g.fillStyle = C.strong;
        g.fillText(colW > 70 ? `T${turnOf(st, v)} · ${seats[s].name} · present` : `T${turnOf(st, v)}`, x, 10);
      } else if (s === 0 && ((turnOf(st, v) - 1) % every === 0) && Math.abs(v - pv) >= n) {
        g.textAlign = 'center';
        g.fillStyle = C.text;
        g.fillText(`T${turnOf(st, v)}`, x + (colW * (n - 1)) / 2, 10);
      }
    }
    // Timelines: a chip on the left with the name and the colour of who made it.
    g.textAlign = 'left';
    for (let l = lmin; l <= lmax; l++) {
      const line = st.lines.get(l);
      if (!line) continue;
      const [, sy] = this.toScreen(0, this.boardY(l) + this.H / 2);
      const y = sy / dpr;
      if (y < 30 || y > h - 6) continue;
      const text = 'L' + (l > 0 ? '+' + l : l);
      const tw = g.measureText(text).width;
      const dot = line.creator >= 0 ? 12 : 0;
      g.fillStyle = C.bg;
      g.globalAlpha = 0.86;
      g.fillRect(0, y - 10, tw + 16 + dot, 20);
      g.globalAlpha = 1;
      g.fillStyle = isActive(st, l) ? C.strong : C.text;
      g.fillText(text, 7, y);
      if (dot) {
        g.fillStyle = seats[line.creator].color;
        g.beginPath(); g.arc(tw + 15, y, 4, 0, Math.PI * 2); g.fill();
      }
    }
  }

  eachSquare(f) {
    for (let cy = 0; cy < this.H; cy++) for (let cx = 0; cx < this.W; cx++) {
      const [x, y] = this.square(cx, cy);
      if (onBoard(this.st, x, y)) f(cx, cy, x, y);
    }
  }

  /** The outline of the board's squares (a cross for the 4-player board), grown by `o`. */
  outline(bx, by, o) {
    const g = this.ctx;
    g.beginPath();
    this.eachSquare((cx, cy) => {
      const on = (dx, dy) => {
        const ax = cx + dx, ay = cy + dy;
        if (ax < 0 || ay < 0 || ax >= this.W || ay >= this.H) return false;
        const [nx, ny] = this.square(ax, ay);
        return onBoard(this.st, nx, ny);
      };
      // How far an edge's end reaches: out at an outer corner, in at an inner one (the notches
      // of the 4-player board), so the line never crosses a square.
      const end = (sx, sy, nx, ny) => (!on(sx, sy) ? -o : on(sx + nx, sy + ny) ? o : 0);
      const x0 = bx + cx, y0 = by + cy;
      if (!on(0, -1)) { g.moveTo(x0 + end(-1, 0, 0, -1), y0 - o); g.lineTo(x0 + 1 - end(1, 0, 0, -1), y0 - o); }
      if (!on(0, 1)) { g.moveTo(x0 + end(-1, 0, 0, 1), y0 + 1 + o); g.lineTo(x0 + 1 - end(1, 0, 0, 1), y0 + 1 + o); }
      if (!on(-1, 0)) { g.moveTo(x0 - o, y0 + end(0, -1, -1, 0)); g.lineTo(x0 - o, y0 + 1 - end(0, 1, -1, 0)); }
      if (!on(1, 0)) { g.moveTo(x0 + 1 + o, y0 + end(0, -1, 1, 0)); g.lineTo(x0 + 1 + o, y0 + 1 - end(0, 1, 1, 0)); }
    });
  }

  /**
   * As chess.com's board: one dot at the centre, where the four 8th ranks meet (free-for-all's
   * promotion line runs through it). Teams promote on the 11th rank, which has no mark.
   */
  promoDots(bx, by) {
    const g = this.ctx, st = this.st;
    if (st.rs.promoRank(st.mode) !== 8) return;
    g.fillStyle = 'rgba(20, 20, 20, .45)';
    g.beginPath();
    g.arc(bx + this.W / 2, by + this.H / 2, 0.11, 0, Math.PI * 2);
    g.fill();
  }

  drawBoard(b, bx, by, l, v, role, S, now, skipped = false, dim = 0) {
    const g = this.ctx, st = this.st, o = this.overlay, C = this.colors;
    const px = this.dpr / S;
    const color = skipped ? DEAD : st.rs.seats[seatOf(st, v)].color;
    // The frame: thin, in the colour of the seat to move on this board (as the 2-player board).
    const fr = Math.max(0.1, Math.min(0.28, 4 * px));
    g.fillStyle = color;
    this.eachSquare((cx, cy) => g.fillRect(bx + cx - fr, by + cy - fr, 1 + 2 * fr, 1 + 2 * fr));
    const vis = o.visible ? o.visible : null;
    this.eachSquare((cx, cy, x, y) => {
      g.fillStyle = (x + y) % 2 ? C.light : C.dark;
      g.fillRect(bx + cx, by + cy, 1.02, 1.02);
    });
    // The promotion ranks (4 players, as chess.com's): dots on the line a pawn crosses to promote.
    if (st.rs.promoRank && S / this.dpr >= 5) this.promoDots(bx, by);
    // Marked squares (the hill), a scorch where a bomb went off.
    for (const [x, y] of o.marks || []) {
      const [cx, cy] = this.cell(x, y);
      g.fillStyle = 'rgba(230, 180, 40, .32)';
      g.fillRect(bx + cx, by + cy, 1, 1);
    }
    // Highlighted squares of this board (Hand and Brain: the pieces the brain named).
    for (const q of o.hl || []) {
      if (q[0] !== l || q[1] !== v) continue;
      const [cx, cy] = this.cell(q[2], q[3]);
      g.fillStyle = 'rgba(70, 150, 255, .38)';
      g.fillRect(bx + cx, by + cy, 1, 1);
    }
    if (b.boom) {
      const [cx, cy] = this.cell(b.boom.x, b.boom.y);
      const r = g.createRadialGradient(bx + cx + 0.5, by + cy + 0.5, 0, bx + cx + 0.5, by + cy + 0.5, 1.6);
      r.addColorStop(0, 'rgba(40, 20, 10, .45)');
      r.addColorStop(1, 'rgba(40, 20, 10, 0)');
      g.fillStyle = r;
      g.fillRect(bx + cx - 1.2, by + cy - 1.2, 3.4, 3.4);
    }
    // Highlights: the move that made this board, the selection.
    // A passed board (the seat before was out) shows the move it was passed on from too, so the
    // last move played reads on the board now to play, not only on the faded one.
    let mv = b.mv;
    for (let u = v - 1, p = b; !mv && p && p.pass; u--) { p = boardAt(st, l, u); mv = p && p.mv; }
    if (mv && !o.blind) {
      g.fillStyle = C.last;
      for (const s of [mv.from, mv.to]) if (s && (!vis || vis(l, v, s[0], s[1]))) { const [cx, cy] = this.cell(s[0], s[1]); g.fillRect(bx + cx, by + cy, 1, 1); }
    }
    const sel = o.selected;
    if (sel && sel[0] === l && sel[1] === v) { const [cx, cy] = this.cell(sel[2], sel[3]); g.fillStyle = C.select; g.fillRect(bx + cx, by + cy, 1, 1); }
    // Pieces (dots when far out), and the fog over what this player cannot see.
    const near = S / this.dpr >= 5;
    const fogged = [];
    this.eachSquare((cx, cy, x, y) => {
      if (vis && !vis(l, v, x, y)) { fogged.push([cx, cy]); return; }
      const pc = b.sq[sqIndex(st, x, y)];
      if (!pc || o.blind) return;
      if (near) this.drawPiece(pc, bx + cx, by + cy, 1, S);
      else {
        g.fillStyle = pc.s < 0 ? '#f2c230' : st.alive[pc.s] ? (st.rs.seats.length === 2 ? ['#f4f4f0', '#1c1c1c'][pc.s] : st.rs.seats[pc.s].color) : DEAD;
        g.fillRect(bx + cx + 0.2, by + cy + 0.2, 0.6, 0.6);
      }
    });
    if (fogged.length) this.drawFog(bx, by, fogged, now);
    // Targets.
    for (const t of o.targets || []) {
      if (t[0] !== l || t[1] !== v) continue;
      const [cx, cy] = this.cell(t[2], t[3]);
      const occupied = b.sq[sqIndex(st, t[2], t[3])] && !(vis && !vis(l, v, t[2], t[3]));
      g.fillStyle = C.target;
      g.strokeStyle = C.target;
      if (occupied) {
        g.lineWidth = 0.1;
        g.beginPath(); g.arc(bx + cx + 0.5, by + cy + 0.5, 0.45, 0, Math.PI * 2); g.stroke();
      } else {
        g.beginPath(); g.arc(bx + cx + 0.5, by + cy + 0.5, 0.16, 0, Math.PI * 2); g.fill();
      }
    }
    // A bomb going off (Atomic): a flash and a ring over the explosion's squares.
    const born = BORN.get(b);
    if (b.boom && born != null && now - born < BOOM_MS) {
      const p = (now - born) / BOOM_MS;
      const [cx, cy] = this.cell(b.boom.x, b.boom.y);
      const x = bx + cx + 0.5, y = by + cy + 0.5;
      const r = 0.6 + 1.6 * easeOut(p);
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgba(255, 245, 200, ${0.95 * (1 - p)})`);
      grad.addColorStop(0.45, `rgba(255, 150, 40, ${0.8 * (1 - p)})`);
      grad.addColorStop(1, 'rgba(200, 40, 10, 0)');
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    // The veil: one path over the board and its frame, filled once (see the caller).
    if (dim > 0) {
      g.beginPath();
      this.eachSquare((cx, cy) => g.rect(bx + cx - fr, by + cy - fr, 1 + 2 * fr, 1 + 2 * fr));
      const a = g.globalAlpha;
      g.globalAlpha = a * dim;
      g.fillStyle = C.bg;
      g.fill();
      g.globalAlpha = a;
    }
    // Boards the player can play: an accent outline, solid when it must be played (as the 2-player board).
    if (role) {
      const lw = 2 * px;
      this.outline(bx, by, fr + 3 * px);
      g.strokeStyle = C.accent;
      g.lineWidth = lw;
      g.lineCap = 'butt';
      if (role === 'may') { g.save(); g.globalAlpha *= 0.6; g.setLineDash([5 * px, 4 * px]); g.stroke(); g.restore(); } else g.stroke();
    }
  }

  /** Fog over the squares `cells` of the board at (bx, by): drifting clouds, as chess.com's. */
  drawFog(bx, by, cells, now) {
    const g = this.ctx;
    g.save();
    g.beginPath();
    for (const [cx, cy] of cells) g.rect(bx + cx - 0.01, by + cy - 0.01, 1.02, 1.02);
    g.clip();
    g.fillStyle = FOG_BASE;
    g.fillRect(bx - 1, by - 1, this.W + 2, this.H + 2);
    const tex = fogTexture();
    if (tex) {
      const t = prefersMotion() ? now / 1000 : 0;
      for (const [scale, sx, sy, a] of [[6, 0.21, 0.09, 0.85], [10, -0.13, 0.17, 0.5]]) {
        const pat = g.createPattern(tex, 'repeat');
        // The texture spans `scale` squares; it drifts slowly, each layer its own way.
        pat.setTransform(new DOMMatrix().translateSelf(bx + t * sx, by + t * sy).scaleSelf(scale / tex.width));
        g.globalAlpha = a;
        g.fillStyle = pat;
        g.fillRect(bx - 1, by - 1, this.W + 2, this.H + 2);
      }
    }
    g.restore();
  }

  drawPiece(pc, x, y, size, S) {
    const g = this.ctx, st = this.st;
    if (pc.s < 0) return drawDuck(g, x, y, size);
    const d = this.drag;
    const seat = st.rs.seats[pc.s];
    const color = !st.alive[pc.s] ? DEAD : seat.sprite || (st.rs.seats.length === 2 ? ['white', 'black'][pc.s] : seat.color);
    const img = sprites.get(pc.k, color, size * S);
    if (!img) return;
    if (!st.alive[pc.s]) g.globalAlpha *= 0.85;
    g.drawImage(img, x + size * 0.04, y + size * 0.04, size * 0.92, size * 0.92);
    if (!st.alive[pc.s]) g.globalAlpha /= 0.85;
    void d;
  }

  drawArrow(from, to, color, w) {
    const g = this.ctx;
    const [ax, ay] = this.center(from), [bx, by] = this.center(to);
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    if (len < 0.1) return;
    const ux = dx / len, uy = dy / len;
    const head = Math.min(0.9, len * 0.4);
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = w;
    g.lineCap = 'round';
    g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx - ux * head, by - uy * head); g.stroke();
    g.beginPath();
    g.moveTo(bx, by);
    g.lineTo(bx - ux * head - uy * head * 0.55, by - uy * head + ux * head * 0.55);
    g.lineTo(bx - ux * head + uy * head * 0.55, by - uy * head - ux * head * 0.55);
    g.closePath(); g.fill();
  }
}

/**
 * A still picture of board (l, v) of `st` on a canvas `px` CSS pixels wide (the home page's game
 * cards). The pieces appear once their images have loaded.
 */
export function boardThumb(st, l, v, px = 180) {
  const W = st.rs.width, H = st.rs.height, dpr = window.devicePixelRatio || 1;
  const c = document.createElement('canvas');
  c.width = Math.round(px * dpr);
  c.height = Math.round(px * H / W * dpr);
  c.style.width = `${px}px`;
  c.style.height = `${px * H / W}px`;
  const css = getComputedStyle(document.documentElement);
  const light = css.getPropertyValue('--sq-light').trim() || '#f0d9b5', dark = css.getPropertyValue('--sq-dark').trim() || '#b58863';
  const draw = () => {
    const g = c.getContext('2d'), q = c.width / W;
    g.clearRect(0, 0, c.width, c.height);
    const b = boardAt(st, l, v);
    if (!b) return;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!onBoard(st, x, y)) continue;
      const sx = x * q, sy = (H - 1 - y) * q;
      g.fillStyle = (x + y) % 2 ? light : dark;
      g.fillRect(sx, sy, q + 0.5, q + 0.5);
      const pc = b.sq[sqIndex(st, x, y)];
      if (!pc) continue;
      if (pc.s < 0) { drawDuck(g, sx, sy, q); continue; }
      const seat = st.rs.seats[pc.s];
      const color = !st.alive[pc.s] ? DEAD : seat.sprite || (st.rs.seats.length === 2 ? ['white', 'black'][pc.s] : seat.color);
      const img = sprites.get(pc.k, color, q);
      if (img) g.drawImage(img, sx + q * 0.04, sy + q * 0.04, q * 0.92, q * 0.92);
    }
  };
  draw();
  sprites.ready.then(draw);
  return c;
}

/** The duck: a yellow body, a head and an orange beak. */
function drawDuck(g, x, y, s) {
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
