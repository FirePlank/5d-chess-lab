// The perspective view (as the 5D Chess app's): the multiverse seen from above and in front, its
// boards standing upright on a floor, timelines as bands on the floor ending in arrows,
// moves through time arcing over the boards between them.
//
// The world is the flat board's (board.js: 1 unit = 1 square, boards at (boardX(v), boardY(l))).
// In 3D, x stays x and the flat y becomes depth z (the floor: height 0), both spread out so that no
// board hides another (spread), and a board stands at the front edge of its flat rectangle, its rows
// rising up the board. Each board is drawn by the flat
// board's own code under one affine transform (its projection, linearised at its centre: a board
// is small next to its distance), so everything a board shows (squares, highlights, pieces, move
// dots, fog) is drawn once for both views. The floor and the arcs are projected point by point.
import { hexHull } from './board-hex.js';
import { CLASSIC, canMakeActive, drawTiles, lineColors, presentIcon, u } from './board-classic.js';

/**
 * The two views, as the 5D Chess app's (measured from its screenshots): Parallel looks across the
 * timelines, which stand one behind another (for moves between timelines: the boards of one turn
 * are stacked); History turns the camera down the timelines, time coming towards you, so each
 * board stands in front of the one before it (for travels back on one timeline). As the app's,
 * there is no perspective (a far camera: boards are one size at any depth), and boards stand
 * upright.
 * Degrees: phi, the camera's angle above the floor; yaw, how far it is turned from looking across
 * the time axis; board, the floor direction of a board's files (0: along the time axis, -90:
 * along the timelines; so the boards' tops rise a little to one side); lean, how far
 * a board leans back from upright (not at all: only on its way to flat). fov: the camera's distance
 * in view widths.
 */
export const VIEWS = {
  parallel: { phi: 38, yaw: -21, board: 0, lean: 0, fov: 60 },
  history: { phi: 38, yaw: -63, board: -87, lean: 0, fov: 60 },
};
/**
 * The flat view as the same camera: straight down, boards lying on the floor, so far away that
 * nothing shrinks with distance. A change of view glides between two of these (board.js), and
 * the flat renderer takes over once at FLAT. fov: the camera's distance in view widths.
 */
export const FLAT = { phi: 90, yaw: 0, board: 0, lean: 90, fov: 60 };

/** The geometry a fraction p (0..1, eased) of the way from a to b. */
export function blendViews(a, b, p) {
  const m = (k) => a[k] + (b[k] - a[k]) * p;
  return { phi: m('phi'), yaw: m('yaw'), board: m('board'), lean: m('lean'), fov: Math.exp(Math.log(a.fov) + (Math.log(b.fov) - Math.log(a.fov)) * p), mix: [a, b, p] };
}

/** Clear space between a board and the one before it in the view, frames included, in squares. */
const CLEAR = 0.9;

/**
 * How many times further apart than in the flat view the boards stand, along time and across the
 * timelines: [x, z]. Far enough that the next board in the direction a view looks down (time in
 * History, the timelines in Parallel) starts below the end of the one behind it. There is no
 * perspective, so this holds at every zoom. The app's boards are 1.42 widths apart; an 8x8 board
 * comes to about 1.35 here, as the app's in Parallel.
 */
function spread(mv, g) {
  if (g.mix) {
    const [a, b, p] = g.mix, q = spread(mv, a), r = spread(mv, b);
    return [q[0] + (r[0] - q[0]) * p, q[1] + (r[1] - q[1]) * p];
  }
  if (g === FLAT) return [1, 1];
  const sp = Math.sin(rad(g.phi)), sy = Math.abs(Math.sin(rad(g.yaw))), cy = Math.cos(rad(g.yaw));
  const turn = Math.abs(rad(g.board - g.yaw)); // the files' angle to the screen
  const slope = Math.tan(turn) * sp; // how fast a board's edges rise across the screen
  const high = mv.bh * Math.cos(rad(g.lean - g.phi)) + CLEAR;
  // One step of 1 moves a board down by `down` and aside by `side`, where the slope adds to it.
  const [down, side] = g === VIEWS.history ? [sy * sp, cy] : [cy * sp, sy];
  const step = high / (down + slope * side);
  // Across that direction the flat view's spacing already keeps them apart, and keeps them large.
  return g === VIEWS.history ? [Math.max(1, step / mv.px), 1] : [1, Math.max(1, step / mv.py)];
}
let FOV = 1.5;
/** Half the width of a timeline's band on the floor. */
const band = (mv) => mv.bw * 0.17;
const rad = (d) => (d * Math.PI) / 180;
let SIN_P, COS_P, SIN_L, COS_L, SIN_Y, COS_Y, SIN_B, COS_B, SX = 1, SZ = 1, LIE = 0, shown = null, size = '';

/** Take the angles of `mv`'s view now (every entry point calls this, through perspCamera). */
function use(mv) {
  const g = mv.perspGeom || VIEWS.parallel;
  const of = `${mv.bw},${mv.bh},${mv.px},${mv.py}`;
  if (shown === g && size === of) return;
  shown = g;
  size = of;
  [SX, SZ] = spread(mv, g);
  FOV = g.fov;
  SIN_P = Math.sin(rad(g.phi)); COS_P = Math.cos(rad(g.phi));
  SIN_L = Math.sin(rad(g.lean)); COS_L = Math.cos(rad(g.lean));
  SIN_Y = Math.sin(rad(g.yaw)); COS_Y = Math.cos(rad(g.yaw));
  SIN_B = Math.sin(rad(g.board)); COS_B = Math.cos(rad(g.board));
  // How far a board has lain down from standing (0) to flat (1): a lying board covers its flat
  // rectangle, as the flat view draws it, so that a glide to or from flat ends where flat begins.
  LIE = Math.max(0, Math.min(1, g.lean / 90));
}

/**
 * The camera this frame: it looks at the floor point under (cam.x, cam.y) from above, in front and a
 * little to the side; zooming moves it closer. Points are taken relative to that target and
 * turned by the yaw; the camera then sits at (0, D sinφ, D cosφ).
 */
export function perspCamera(mv) {
  use(mv);
  const s = mv.cam.s;
  const D = (FOV * Math.max(mv.w, mv.h)) / s;
  return { f: s * D, tx: mv.cam.x * SX, tz: mv.cam.y * SZ, cy: D * SIN_P, cz: D * COS_P, w: mv.w, h: mv.h };
}

/** A 3D point [x, height, z] on the screen: [sx, sy, px per unit there], or null behind the camera. */
export function project(cam, p) {
  const qx = p[0] - cam.tx, qz = p[2] - cam.tz;
  const dx = qx * COS_Y + qz * SIN_Y, dy = p[1] - cam.cy, dz = -qx * SIN_Y + qz * COS_Y - cam.cz;
  const zc = -dy * SIN_P - dz * COS_P;
  if (zc < 0.5) return null;
  const yc = dy * COS_P - dz * SIN_P;
  const k = cam.f / zc;
  return [cam.w / 2 + dx * k, cam.h / 2 - yc * k, k];
}

/**
 * The 3D point of a world point on the board whose top is at world y `top`. A board stands at the
 * middle of its flat rectangle's front edge, turned to face the camera (only where boards stand
 * turns with the view, as in the 5D Chess app): its files run along the camera's right, its rows
 * rise up it and lean back away from the camera.
 */
function onBoard(mv, wx, wy, top) {
  const left = Math.floor((wx + 1e-6) / mv.px) * mv.px;
  const lx = wx - (left + mv.bw / 2), up = top + mv.bh - wy; // across from its middle; up from its front edge
  const [x, z] = behind(mv, left, top, lx, up * SIN_L);
  return [x, up * COS_L, z];
}

/**
 * The floor point [x, z] `across` along a board's files and `back` behind its front edge, from
 * the middle of that edge. A board stands on the middle of its flat rectangle, its files along
 * the view's board direction (x0, top: its flat rectangle's left and top), `back` away from the camera.
 */
function behind(mv, x0, top, across, back) {
  const cx = (x0 + mv.bw / 2) * SX, cz = (top + mv.bh / 2) * SZ + (LIE * mv.bh) / 2;
  // Files along the board direction; leaning straight away from the camera (so a board's sides
  // stay upright on the screen, as the app's).
  return [cx + across * COS_B + back * SIN_Y, cz + across * SIN_B - back * COS_Y];
}

/** The 3D point of any world point: on its row's board, or on the floor between rows. */
export function point3(mv, wx, wy) {
  use(mv);
  const row = Math.floor(wy / mv.py), top = row * mv.py;
  if (wy - top <= mv.bh) return onBoard(mv, wx, wy, top);
  return [wx * SX, 0, wy * SZ];
}

/** The screen point of a world point (perspective). */
export function toScreenPersp(mv, wx, wy) {
  const p = project(perspCamera(mv), point3(mv, wx, wy));
  return p ? [p[0], p[1]] : [-1e4, -1e4];
}

/**
 * The world point under a screen point: on the frontmost board drawn there (its square), else on
 * the floor ([wx, wy] in the flat board's terms).
 */
export function toWorldPersp(mv, sx, sy) {
  for (const b of mv.perspBoards || []) {
    const [a, bb, c, d, e, f] = b.m;
    const det = a * d - bb * c;
    if (!det) continue;
    const x = sx - e, y = sy - f;
    const wx = (d * x - c * y) / det, wy = (-bb * x + a * y) / det;
    if (wx >= b.x0 && wx < b.x0 + mv.bw && wy >= b.y0 && wy < b.y0 + mv.bh) return [wx, wy];
  }
  // The floor: where the ray through the point meets height 0.
  const cam = perspCamera(mv);
  const rx = (sx - cam.w / 2) / cam.f, ry = -(sy - cam.h / 2) / cam.f;
  // The ray: forward (0, -sinφ, -cosφ) + rx * right (1, 0, 0) + ry * up (0, cosφ, -sinφ).
  const dx = rx, dy = -SIN_P + ry * COS_P, dz = -COS_P - ry * SIN_P;
  if (dy >= -1e-3) return [cam.tx + rx * 1e4, -1e4];
  const t = -cam.cy / dy;
  return unturn(cam, t * dx, cam.cz + t * dz);
}

/** A floor point in the camera's turned frame (relative to its target) back in the world. */
function unturn(cam, x, z) {
  return [(cam.tx + x * COS_Y - z * SIN_Y) / SX, (cam.tz + x * SIN_Y + z * COS_Y) / SZ];
}

/**
 * The camera's move (world units) for a drag of (dx, dy) screen px at scale s: the floor follows
 * the pointer, receding (a vertical drag moves further) and turned with the camera.
 */
export function panDelta(mv, dx, dy, s) {
  use(mv);
  const x = -dx / s, z = (-dy / s) / SIN_P;
  return [(x * COS_Y - z * SIN_Y) / SX, (x * SIN_Y + z * COS_Y) / SZ];
}

/** The affine transform (screen px) of board (x0, y0) linearised at its centre: [a, b, c, d, e, f]. */
function boardMatrix(mv, cam, x0, y0) {
  const cx = x0 + mv.bw / 2, cy = y0 + mv.bh / 2;
  const pc = project(cam, onBoard(mv, cx, cy, y0));
  const pr = project(cam, onBoard(mv, cx + mv.bw / 2, cy, y0));
  const pd = project(cam, onBoard(mv, cx, cy + mv.bh / 2, y0));
  if (!pc || !pr || !pd) return null;
  const a = (pr[0] - pc[0]) / (mv.bw / 2), b = (pr[1] - pc[1]) / (mv.bw / 2);
  const c = (pd[0] - pc[0]) / (mv.bh / 2), d = (pd[1] - pc[1]) / (mv.bh / 2);
  return { m: [a, b, c, d, pc[0] - a * cx - c * cy, pc[1] - b * cx - d * cy], k: pc[2] };
}

/** Fill a polygon of floor points [[x, z], ...]. */
function floorPoly(ctx, cam, pts) {
  const sp = pts.map(([x, z]) => project(cam, [x, 0, z]));
  if (sp.some((p) => !p)) return;
  ctx.beginPath();
  sp.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.fill();
}

/** A band of half-width hw along floor points [[x, z], ...], ending in an arrowhead if `head`. */
function floorBand(ctx, cam, pts, hw, head) {
  const left = [], right = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len; tz /= len;
    left.push([pts[i][0] - tz * hw, pts[i][1] + tx * hw]);
    right.push([pts[i][0] + tz * hw, pts[i][1] - tx * hw]);
  }
  const tip = [];
  if (head) {
    const [x, z] = pts[pts.length - 1];
    tip.push([x, z - hw * 2], [x + hw * 2.4, z], [x, z + hw * 2]);
  }
  floorPoly(ctx, cam, [...left, ...tip, ...right.reverse()]);
}

/** The floor's z under timeline l's boards (the middle of their footprint). */
function lineZ(mv, l) { return (mv.boardY(l) + mv.bh / 2) * SZ + (LIE * mv.bh) / 2 - (COS_B * mv.bh * SIN_L) / 2; }

/** The floor's x under the middle of the boards of column v. */
function colX(mv, v) { return (mv.boardX(v) + mv.bw / 2) * SX; }
/** Where timeline tl's band ends, before its arrowhead: most of the way to where its next board will stand. */
function bandEnd(mv, tl) { return colX(mv, mv.n * tl.end[0] + tl.end[1]) + Math.max(mv.bw / 2 + 1.2, mv.px * SX * 0.7); }

/** The screen point just past timeline tl's arrowhead, for its name. */
export function lineTip(mv, tl) {
  const p = project(perspCamera(mv), [bandEnd(mv, tl) + band(mv) * 2.4 + 1.3, 0, lineZ(mv, tl.l)]);
  return p ? [p[0], p[1]] : [-1e4, -1e4];
}

/**
 * The present, as the 5D Chess app's: a raised bar right across the floor through the present's
 * boards, in the mover's colour, and past the outermost timelines each side's timeline icon (an
 * arrow while that side can still open an active timeline). Classic, which names the present in
 * the flat view too, has "The Present" written along it.
 */
function drawPresent(mv, cam, rows) {
  const { ctx, colors: P, view: v, n } = mv;
  const pv = mv.presentV(), seat = ((pv % n) + n) % n, white = seat === 0;
  const x = colX(mv, pv), hw = mv.bw * 0.33, edge = mv.bw * 0.022, drop = mv.bw * 0.1;
  const seats = n > 2 && v.seatColors;
  const [fill, rim] = seats ? [hexA(v.seatColors[seat], 0.22), hexA(v.seatColors[seat], 0.8)]
    : mv.classic ? (white ? [CLASSIC.dimW, CLASSIC.borderW] : [CLASSIC.dimB, CLASSIC.borderB])
      : white ? [P.presentW || P.present, P.presentWEdge || P.presentEdge] : [P.presentB || P.present, P.presentBEdge || P.presentEdge];
  // Past the screen's ends, wherever the camera looks.
  const far = (2 * (mv.w + mv.h)) / mv.cam.s, z0 = cam.tz - far, z1 = cam.tz + far;
  const strip = (a, b, color) => { ctx.fillStyle = color; floorPoly(ctx, cam, [[a, z0], [b, z0], [b, z1], [a, z1]]); };
  strip(x + hw, x + hw + drop, mv.classic ? CLASSIC.shadow : P.floorShadow);
  strip(x - hw, x + hw, fill);
  strip(x - hw, x - hw + edge, rim);
  strip(x + hw - edge, x + hw, rim);
  // What lies on the bar: drawn flat on the floor, reading up the screen along it.
  const dpr = mv.dpr || 1;
  const on = (z, draw) => {
    const o = project(cam, [x, 0, z]), r = project(cam, [x, 0, z - 1]), d = project(cam, [x + 1, 0, z]);
    if (!o || !r || !d) return;
    ctx.save();
    ctx.setTransform((r[0] - o[0]) * dpr, (r[1] - o[1]) * dpr, (d[0] - o[0]) * dpr, (d[1] - o[1]) * dpr, o[0] * dpr, o[1] * dpr);
    draw();
    ctx.restore();
  };
  // The ends of the timelines: a board hides the floor behind it, so the far icon stands further off.
  const step = mv.py * SZ, mid = (y) => (y + mv.bh / 2) * SZ;
  const back = mid(Math.min(...rows)) - step * 1.35, front = mid(Math.max(...rows)) + step * 0.8;
  if (mv.classic) {
    const px = hw * 1.05, font = `${px}px ${CLASSIC.serif}`, gap = seats ? 0 : mv.bw * 0.5;
    ctx.save();
    ctx.font = font;
    const half = ctx.measureText('The Present').width / 2;
    ctx.restore();
    for (const z of [back - gap - half, front + gap + half]) {
      on(z, () => {
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = seats ? v.seatColors[seat] : white ? CLASSIC.borderB : CLASSIC.borderW;
        ctx.fillText('The Present', 0, px * 0.05);
      });
    }
  }
  if (seats) return;
  // Black's timelines grow away from White's side of the view.
  for (const side of [0, 1]) {
    const away = (side === 1) !== !!mv.flipped;
    on(away ? back : front, () => {
      ctx.rotate(Math.PI / 2); // the icon's up is the bar's far end
      presentIcon(ctx, u(mv) * 1.15, 0, 0, away ? -1 : 1, canMakeActive(v, side), side ? (mv.classic ? CLASSIC.borderB : 'rgb(122, 119, 114)') : CLASSIC.borderW, side ? CLASSIC.dimB : CLASSIC.dimW);
    });
  }
}

/** The flat view's checkerboard of turns by timelines, on the floor. */
function drawFloorTiles(mv, cam) {
  const { ctx, colors: C } = mv, dpr = mv.dpr || 1;
  const o = project(cam, [0, 0, 0]), ex = project(cam, [SX, 0, 0]), ez = project(cam, [0, 0, SZ]);
  if (!o || !ex || !ez) return;
  const m = [ex[0] - o[0], ex[1] - o[1], ez[0] - o[0], ez[1] - o[1], o[0], o[1]], det = m[0] * m[3] - m[1] * m[2];
  const [x0, y0, x1, y1] = floorInView(mv, m, det);
  ctx.save();
  ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr);
  if (mv.classic) drawTiles(mv, ctx, x0, y0, x1, y1);
  else if (C.tile) {
    const w = mv.n * mv.px, h = mv.py, gx = (mv.px - mv.bw) / 2, gy = (mv.py - mv.bh) / 2;
    ctx.fillStyle = C.tile;
    for (let t = Math.floor((x0 + gx) / w); t * w - gx < x1; t++) {
      for (let q = Math.floor((y0 + gy) / h); q * h - gy < y1; q++) if ((t + q) % 2) ctx.fillRect(t * w - gx, q * h - gy, w, h);
    }
  }
  ctx.restore();
}

/** The flat world's rectangle [x0, y0, x1, y1] that the screen shows, under the floor's transform `m`. */
function floorInView(mv, m, det) {
  const pts = [[0, 0], [mv.w, 0], [0, mv.h], [mv.w, mv.h]].map(([x, y]) => {
    const dx = x - m[4], dy = y - m[5];
    return [(m[3] * dx - m[2] * dy) / det, (-m[1] * dx + m[0] * dy) / det];
  });
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The floor: the present, the timelines and their branches, the boards' shadows. */
function drawFloor(mv, cam, visible) {
  const { ctx, colors: C, view: v } = mv;
  const n = mv.n;
  const rows = v.timelines.map((tl) => mv.boardY(tl.l));
  drawFloorTiles(mv, cam);
  if (!v.noPresent) drawPresent(mv, cam, rows);
  // Timelines: a band from the first board (or the branch point) past the last, with an arrowhead,
  // all their shadows first.
  const branchOf = new Map((v.branches || []).map(([l, from, t, c]) => [l, { from, v1: n * t + c }]));
  const hw = band(mv), lines = [];
  for (const tl of v.timelines) {
    const z = lineZ(mv, tl.l), vs = n * tl.start[0] + tl.start[1];
    const br = branchOf.get(tl.l), pts = [];
    if (br && br.from !== tl.l && mv.timelines.has(br.from)) {
      // From the parent's band straight across the floor, in the gap before its first board, then
      // round a corner into its own row.
      const dir = z > lineZ(mv, br.from) ? 1 : -1, z0 = lineZ(mv, br.from) + dir * hw * 0.9;
      const x0 = colX(mv, br.v1) - (mv.px * SX) / 2, r = Math.min(hw * 1.7, Math.abs(z - z0));
      pts.push([x0, z0]);
      for (let i = 0; i <= 10; i++) {
        const a = (i / 10) * (Math.PI / 2);
        pts.push([x0 + r * (1 - Math.cos(a)), z - dir * r * (1 - Math.sin(a))]);
      }
    } else pts.push([colX(mv, vs) - mv.bw / 2 - 1, z]);
    pts.push([bandEnd(mv, tl), z]);
    lines.push({ tl, pts });
  }
  const shade = mv.classic ? CLASSIC.shadow : C.floorShadow;
  const aside = mv.bw * 0.03, below = mv.bw * 0.13; // the light: from behind, a little to the left
  for (const { tl, pts } of lines) {
    ctx.globalAlpha = tl.active ? 1 : 0.5;
    ctx.fillStyle = shade;
    floorBand(ctx, cam, pts.map(([x, z]) => [x + aside, z + below]), hw, true);
  }
  for (const { tl, pts } of lines) {
    ctx.globalAlpha = tl.active || !mv.classic ? 1 : 0.8;
    ctx.fillStyle = mv.classic ? lineColors(tl).fill : tl.active ? C.floorLine : C.floorLineInactive;
    floorBand(ctx, cam, pts, hw, true);
  }
  // Each board's shadow, behind it and to its right.
  ctx.fillStyle = shade;
  for (const [b, alpha, , phantom, off] of visible) {
    if (phantom) continue;
    const x0 = mv.boardX(b.v), y0 = off == null ? mv.boardTop(b.l, b.v) : mv.boardY(b.l) + off;
    const half = mv.bw / 2, far = mv.bh * SIN_L + mv.bh * 0.2, right = half + mv.bw * 0.17;
    ctx.globalAlpha = alpha;
    if (mv.hex) {
      // A hexagonal board stands on its bottom edge: the shadow of that, as wide as the board's foot.
      const sx = (mv.bw + 0.4) / mv.bw, sz = (far + 0.35) / mv.bh;
      floorPoly(ctx, cam, hexHull(mv, 0).map(([px, py]) => behind(mv, x0, y0, -half + 0.5 + px * sx, -0.35 + (mv.bh - py) * sz)));
      continue;
    }
    floorPoly(ctx, cam, [behind(mv, x0, y0, -half + 1, far), behind(mv, x0, y0, right, far), behind(mv, x0, y0, right, -0.35), behind(mv, x0, y0, -half + 1, -0.35)]);
  }
  ctx.globalAlpha = 1;
}

function hexA(hex, a) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/**
 * Draw the frame in perspective. `visible`: the boards to draw ([board, alpha, timeline,
 * phantom, offset], as draw() collects them); `drawOne(b, alpha, k, tl, phantom, off)` draws one
 * board and what lies on it, in world units, under the transform set for it.
 */
export function drawPerspective(mv, visible, drawOne, flatFloor = null) {
  const { ctx } = mv;
  const dpr = mv.dpr || 1;
  const cam = perspCamera(mv);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (LIE > 0 && flatFloor) {
    // Boards lying down (a glide to or from flat): the flat view's floor fades in over the 3D
    // one, drawn through the floor's projection (affine: no perspective), so that the last
    // frame of the glide is the flat view's.
    const o = project(cam, [0, 0, 0]), ex = project(cam, [SX, 0, 0]), ez = project(cam, [0, 0, SZ]);
    const lie = LIE;
    const under = layer(mv, 0, () => drawFloor(mv, cam, visible));
    const flat = o && ex && ez && layer(mv, 1, () => {
      const m = [ex[0] - o[0], ex[1] - o[1], ez[0] - o[0], ez[1] - o[1], o[0], o[1]];
      const det = m[0] * m[3] - m[1] * m[2];
      mv.ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr);
      flatFloor(floorInView(mv, m, det), Math.sqrt(Math.abs(det)));
    });
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = flat ? 1 - lie : 1;
    ctx.drawImage(under, 0, 0);
    if (flat) { ctx.globalAlpha = lie; ctx.drawImage(flat, 0, 0); }
    ctx.restore();
    use(mv);
  } else drawFloor(mv, cam, visible);
  // Boards from the back to the front, so nearer ones stand in front of farther ones.
  const order = visible.map((e) => {
    const [b, , , , off] = e;
    const y0 = off == null ? mv.boardTop(b.l, b.v) : mv.boardY(b.l) + off;
    return { e, x0: mv.boardX(b.v), y0 };
  }).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const drawn = [];
  for (const o of order) {
    const bm = boardMatrix(mv, cam, o.x0, o.y0);
    if (!bm) continue;
    const [a, b, c, d, e, f] = bm.m;
    // Off screen: skip (its corners all on one side).
    const xs = [], ys = [];
    for (const [wx, wy] of [[o.x0, o.y0], [o.x0 + mv.bw, o.y0], [o.x0, o.y0 + mv.bh], [o.x0 + mv.bw, o.y0 + mv.bh]]) {
      xs.push(a * wx + c * wy + e); ys.push(b * wx + d * wy + f);
    }
    if (Math.max(...xs) < 0 || Math.min(...xs) > mv.w || Math.max(...ys) < 0 || Math.min(...ys) > mv.h) continue;
    if (bm.k < 1.2) continue; // too far to read: the floor shows the timeline
    ctx.save();
    ctx.setTransform(a * dpr, b * dpr, c * dpr, d * dpr, e * dpr, f * dpr);
    ctx.beginPath();
    ctx.rect(o.x0 - 0.75, o.y0 - 0.75, mv.bw + 1.5, mv.bh + 1.5);
    ctx.clip();
    const [bd, alpha, tl, phantom, off] = o.e;
    drawOne(bd, alpha, bm.k, tl, phantom, off);
    ctx.restore();
    if (!phantom) drawn.push({ m: bm.m, x0: o.x0, y0: o.y0, l: bd.l, v: bd.v });
  }
  // Front to back, for picking.
  mv.perspBoards = drawn.reverse();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/** How far the boards have lain down (0 standing, 1 flat): a glide to or from flat. */
export function lying(mv) { use(mv); return LIE; }

/** Draw `draw` at opacity `alpha` (through an offscreen layer, so its own alphas keep). */
export function faded(mv, alpha, draw) {
  if (alpha >= 1) { draw(); return; }
  if (alpha <= 0) return;
  const c = layer(mv, 2, draw), ctx = mv.ctx;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.drawImage(c, 0, 0);
  ctx.restore();
}

/** Draw into offscreen layer i (the canvas's size, cleared), with mv.ctx pointed at it; returns it. */
function layer(mv, i, draw) {
  const main = mv.ctx, W = main.canvas.width, H = main.canvas.height;
  mv.layers = mv.layers || [];
  let c = mv.layers[i];
  if (!c) c = mv.layers[i] = document.createElement('canvas');
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const lc = c.getContext('2d');
  lc.setTransform(1, 0, 0, 1, 0, 0);
  lc.clearRect(0, 0, W, H);
  lc.setTransform(main.getTransform());
  mv.ctx = lc;
  try { draw(); } finally { mv.ctx = main; }
  return c;
}

/** The transform of the board at world point (wx, wy), as drawn this frame, or null. */
export function boardMatrixAt(mv, wx, wy) {
  return (mv.perspBoards || []).find((b) => wx >= b.x0 - 0.01 && wx <= b.x0 + mv.bw + 0.01 && wy >= b.y0 - 0.01 && wy <= b.y0 + mv.bh + 0.01) || null;
}

/**
 * An arrow between two world points on boards, arcing over the boards between them (a move
 * through time or to another timeline), in screen space; `width` in world units.
 */
export function arcArrow(mv, x0, y0, x1, y1, color, width) {
  const { ctx } = mv;
  const cam = perspCamera(mv);
  const a = point3(mv, x0, y0), b = point3(mv, x1, y1);
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const lift = Math.min(9, 0.4 * dist + 1.5);
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + lift, (a[2] + b[2]) / 2];
  const pts = [];
  const N = 28;
  for (let i = 0; i <= N; i++) {
    const t = i / N, u = 1 - t;
    const p = project(cam, [0, 1, 2].map((j) => u * u * a[j] + 2 * u * t * mid[j] + t * t * b[j]));
    if (!p) return;
    pts.push(p);
  }
  // The head: three world widths long, at the end, along the curve's last stretch.
  const end = pts[N];
  const headLen = Math.max(0.32, width * 3) * end[2];
  let back = N;
  while (back > 0 && Math.hypot(pts[back][0] - end[0], pts[back][1] - end[1]) < headLen) back--;
  const base = pts[back];
  let ex = end[0] - base[0], ey = end[1] - base[1];
  const el = Math.hypot(ex, ey) || 1;
  ex /= el; ey /= el;
  const hb = [end[0] - ex * headLen, end[1] - ey * headLen];
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // The shaft, thicker where it is nearer.
  for (let i = 0; i < back; i++) {
    ctx.lineWidth = Math.max(1, width * (pts[i][2] + pts[i + 1][2]) / 2);
    ctx.beginPath();
    ctx.moveTo(pts[i][0], pts[i][1]);
    ctx.lineTo(i + 1 === back ? hb[0] : pts[i + 1][0], i + 1 === back ? hb[1] : pts[i + 1][1]);
    ctx.stroke();
  }
  const hw = headLen * 0.62;
  ctx.beginPath();
  ctx.moveTo(end[0], end[1]);
  ctx.lineTo(hb[0] - ey * hw, hb[1] + ex * hw);
  ctx.lineTo(hb[0] + ey * hw, hb[1] - ex * hw);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
