// The multiverse board of the rule variants: every board of every timeline on one pannable,
// zoomable canvas, for any ruleset of the variant core (core/rules.js). Timelines are rows
// (positive lines below), board indexes are columns (N per turn for N seats), as on the
// 2-player board. What a page wants shown (selection, targets, arrows, checks, fog, blindfold)
// comes in through `overlay`; pointer input goes out through `onSquare` / `onDrop`.
import { boardAt, lineEnd, seatOf, turnOf, presentV, isActive, sqIndex, onBoard } from './core/rules.js';

const PIECE_FILES = { k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn' };
const DEAD = '#8d8d8d';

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
    const loop = () => { this.frame(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    this.colors = {
      light: v('--sq-light') || '#f0d9b5', dark: v('--sq-dark') || '#b58863', bg: v('--mv-bg') || '#161512',
      text: v('--mv-text') || '#888', strong: v('--mv-text-strong') || '#ccc', last: v('--hl-last') || 'rgba(155,199,0,.41)',
      select: v('--hl-select') || 'rgba(20,85,30,.5)', target: v('--hl-target') || 'rgba(20,85,30,.45)', check: v('--hl-check') || '#e22',
      lane: v('--mv-lane') || 'rgba(255,255,255,.02)',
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
    // The first real size: show the present.
    if (this.st && !this.fitted && r.width > 50) { this.fitted = true; this.goPresent(true); }
  }

  /** Show position `st` (from the core), keeping the camera. */
  setState(st) {
    const first = !this.st || this.st.rs !== st.rs;
    this.st = st;
    this.dirty = true;
    if (first) { this.fitted = false; this.resize(); }
  }

  setOverlay(o) { this.overlay = o || {}; this.dirty = true; }
  setRotation(r) { this.rot = ((r % 4) + 4) % 4; this.dirty = true; }

  // ---- geometry (1 unit = 1 square)
  get W() { return this.st.rs.width; }
  get H() { return this.st.rs.height; }
  get gapX() { return Math.max(2, this.W * 0.22); }
  get gapY() { return Math.max(2.4, this.H * 0.3); }
  boardX(v) { return v * (this.W + this.gapX); }
  boardY(l) { return l * (this.H + this.gapY); }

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
    const v = Math.floor(wx / (this.W + this.gapX)), l = Math.floor(wy / (this.H + this.gapY));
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
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size > 1) { this.drag = null; this.pinch = this.pinchInfo(); return; }
      const p = e.button === 0 ? this.hit(e.clientX, e.clientY) : null;
      const piece = p && this.onDragStart && this.onDragStart(p);
      this.drag = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, p, piece, moved: false, cam: { ...this.cam } };
    });
    c.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.pointers.size > 1) {
        const p = this.pinchInfo();
        this.zoomAt(p.d / this.pinch.d, p.x * this.dpr, p.y * this.dpr);
        this.pinch = p;
        return;
      }
      const d = this.drag;
      if (!d) {
        const h = this.hit(e.clientX, e.clientY);
        c.classList.toggle('pointing', !!(h && this.onDragStart && this.onDragStart(h)));
        return;
      }
      d.x = e.clientX; d.y = e.clientY;
      if (!d.moved && Math.hypot(d.x - d.x0, d.y - d.y0) > 4) d.moved = true;
      if (!d.moved) return;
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
  frame() {
    if (this.goal) {
      const k = 0.2;
      const c = this.cam, g = this.goal;
      const ls = Math.log(c.s) + (Math.log(g.s) - Math.log(c.s)) * k;
      this.cam = { x: c.x + (g.x - c.x) * k, y: c.y + (g.y - c.y) * k, s: Math.exp(ls) };
      if (Math.abs(g.x - c.x) * c.s < 0.5 && Math.abs(g.y - c.y) * c.s < 0.5 && Math.abs(g.s / c.s - 1) < 0.005) { this.cam = { ...g }; this.goal = null; }
      this.dirty = true;
    }
    if (!this.dirty || !this.st) return;
    this.dirty = false;
    this.draw();
  }

  draw() {
    const g = this.ctx, st = this.st, o = this.overlay, C = this.colors;
    const W = this.W, H = this.H, S = this.cam.s;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(S, 0, 0, S, this.canvas.width / 2 - this.cam.x * S, this.canvas.height / 2 - this.cam.y * S);
    const [vx0, vy0] = this.toWorld(0, 0), [vx1, vy1] = this.toWorld(this.canvas.width, this.canvas.height);
    const seats = st.rs.seats;
    const n = seats.length;
    const pv = presentV(st);
    let lmin = Infinity, lmax = -Infinity, vmax = 0;
    for (const line of st.lines.values()) { lmin = Math.min(lmin, line.l); lmax = Math.max(lmax, line.l); vmax = Math.max(vmax, lineEnd(line)); }
    const top = this.boardY(lmin) - this.gapY * 0.5, bottom = this.boardY(lmax) + H + this.gapY * 0.5;
    // Timeline lanes, the present band, the turn labels.
    for (let l = lmin; l <= lmax; l++) {
      if ((l - lmin) % 2) { g.fillStyle = C.lane; g.fillRect(vx0, this.boardY(l) - this.gapY / 2, vx1 - vx0, H + this.gapY); }
    }
    if (!st.over && pv < Infinity) {
      const s = seatOf(st, pv);
      g.fillStyle = hexAlpha(seats[s].color, 0.13);
      g.fillRect(this.boardX(pv) - this.gapX * 0.4, top, W + this.gapX * 0.8, bottom - top);
    }
    const fs = Math.max(0.8, W * 0.075, (11 * this.dpr) / S);
    g.textBaseline = 'middle';
    g.font = `600 ${fs}px Inter, system-ui, sans-serif`;
    for (let v = 0; v <= vmax + 1; v++) {
      const x = this.boardX(v);
      if (x > vx1 || x + W < vx0) continue;
      const s = seatOf(st, v);
      g.fillStyle = hexAlpha(seats[s].color, 0.85);
      g.fillRect(x + W * 0.3, top - fs * 0.35, W * 0.4, fs * 0.25);
      if (s === 0) { g.fillStyle = C.text; g.textAlign = 'left'; g.fillText(`T${turnOf(st, v)}`, x, top - fs * 1.1); }
    }
    // Branch connectors: from the board a timeline left to its first board.
    g.lineWidth = Math.max(0.12, W * 0.012);
    for (const line of st.lines.values()) {
      if (line.parent == null) continue;
      const [ax, ay] = [this.boardX(line.branchV) + W / 2, this.boardY(line.parent) + H / 2];
      const [bx, by] = [this.boardX(line.start) + W / 2, this.boardY(line.l) + H / 2];
      g.strokeStyle = hexAlpha(line.creator >= 0 ? seats[line.creator].color : '#999', 0.5);
      g.beginPath(); g.moveTo(ax, ay); g.bezierCurveTo(ax, by, ax, by, bx, by); g.stroke();
    }
    // Timeline labels.
    for (const line of st.lines.values()) {
      const y = this.boardY(line.l) + H / 2;
      const x = this.boardX(line.start) - this.gapX * 0.5;
      const name = line.l > 0 ? `+${line.l}` : `${line.l}`;
      g.textAlign = 'right';
      g.fillStyle = isActive(st, line.l) ? C.strong : C.text;
      g.font = `700 ${fs * 1.3}px Inter, system-ui, sans-serif`;
      g.fillText(`L${name}`, x, y);
      if (line.creator >= 0) {
        g.fillStyle = seats[line.creator].color;
        g.beginPath(); g.arc(x - fs * 0.9, y + fs * 1.3, fs * 0.35, 0, Math.PI * 2); g.fill();
      }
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
        g.globalAlpha = active ? 1 : 0.55;
        const key = `${line.l},${v}`;
        const latest = v === end;
        const role = latest ? (must.has(line.l) ? 'must' : may.has(line.l) ? 'may' : null) : null;
        this.drawBoard(b, bx, by, line.l, v, role, S);
        g.globalAlpha = 1;
        if (b.pass) {
          g.fillStyle = 'rgba(0,0,0,.35)';
          this.eachSquare((cx, cy) => g.fillRect(bx + cx, by + cy, 1, 1));
          g.fillStyle = '#fff';
          g.textAlign = 'center';
          g.font = `700 ${W * 0.12}px Inter, system-ui, sans-serif`;
          g.fillText('pass', bx + W / 2, by + H / 2);
        }
        void key;
      }
    }
    // Arrows (the turn's moves, the last turn's travels), then checks and threats.
    for (const a of o.arrows || []) this.drawArrow(a.from, a.to, a.color, a.width || 0.28);
    for (const c of o.checks || []) {
      const [x, y] = this.center(c.to);
      const r = g.createRadialGradient(x, y, 0, x, y, 0.75);
      r.addColorStop(0, c.color || C.check);
      r.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = r;
      g.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      if (c.from) this.drawArrow(c.from, c.to, c.arrow || 'rgba(170, 30, 30, .8)', 0.22);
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
  }

  eachSquare(f) {
    for (let cy = 0; cy < this.H; cy++) for (let cx = 0; cx < this.W; cx++) {
      const [x, y] = this.square(cx, cy);
      if (onBoard(this.st, x, y)) f(cx, cy, x, y);
    }
  }

  drawBoard(b, bx, by, l, v, role, S) {
    const g = this.ctx, st = this.st, o = this.overlay, C = this.colors;
    const seat = seatOf(st, v);
    const color = st.rs.seats[seat].color;
    const fw = role === 'must' ? 0.42 : role === 'may' ? 0.28 : 0.18;
    // The frame: each square grown by the frame width, so a cross gets a cross-shaped frame.
    g.fillStyle = color;
    this.eachSquare((cx, cy) => g.fillRect(bx + cx - fw, by + cy - fw, 1 + 2 * fw, 1 + 2 * fw));
    const vis = o.visible ? o.visible : null;
    this.eachSquare((cx, cy, x, y) => {
      g.fillStyle = (x + y) % 2 ? C.light : C.dark;
      g.fillRect(bx + cx, by + cy, 1.02, 1.02);
    });
    // Highlights: the move that made this board, the selection, the targets.
    if (b.mv && !o.blind) {
      g.fillStyle = C.last;
      for (const s of [b.mv.from, b.mv.to]) if (s && (!vis || vis(l, v, s[0], s[1]))) { const [cx, cy] = this.cell(s[0], s[1]); g.fillRect(bx + cx, by + cy, 1, 1); }
    }
    const sel = o.selected;
    if (sel && sel[0] === l && sel[1] === v) { const [cx, cy] = this.cell(sel[2], sel[3]); g.fillStyle = C.select; g.fillRect(bx + cx, by + cy, 1, 1); }
    // Pieces.
    const showPieces = !o.blind && S * 1 >= 2.5;
    this.eachSquare((cx, cy, x, y) => {
      if (vis && !vis(l, v, x, y)) {
        g.fillStyle = 'rgba(40, 40, 46, .82)';
        g.fillRect(bx + cx, by + cy, 1.02, 1.02);
        return;
      }
      const pc = b.sq[sqIndex(st, x, y)];
      if (pc && showPieces) this.drawPiece(pc, bx + cx, by + cy, 1, S);
    });
    if (!showPieces && !o.blind) {
      // Far out: pieces as dots in their colours.
      this.eachSquare((cx, cy, x, y) => {
        const pc = b.sq[sqIndex(st, x, y)];
        if (!pc || (vis && !vis(l, v, x, y))) return;
        g.fillStyle = pc.s < 0 ? '#f2c230' : st.alive[pc.s] ? st.rs.seats[pc.s].color : DEAD;
        g.fillRect(bx + cx + 0.2, by + cy + 0.2, 0.6, 0.6);
      });
    }
    for (const t of o.targets || []) {
      if (t[0] !== l || t[1] !== v) continue;
      const [cx, cy] = this.cell(t[2], t[3]);
      const occupied = b.sq[sqIndex(st, t[2], t[3])] && !(vis && !vis(l, v, t[2], t[3]));
      g.fillStyle = C.target;
      g.strokeStyle = C.target;
      if (occupied) {
        g.lineWidth = 0.12;
        g.beginPath(); g.arc(bx + cx + 0.5, by + cy + 0.5, 0.44, 0, Math.PI * 2); g.stroke();
      } else {
        g.beginPath(); g.arc(bx + cx + 0.5, by + cy + 0.5, 0.17, 0, Math.PI * 2); g.fill();
      }
    }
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
