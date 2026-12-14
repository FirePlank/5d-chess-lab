// Hexagonal boards (Hex 5D: `view.hex`) for board.js. The rules store a hex board on a lattice
// (x, y) where every direction is one fixed step: up (0, 1), up-right (1, 1), down-right (1, 0)
// (see variants/hex/ruleset.js). Here each cell is a regular flat-topped hexagon in the board's
// box (bw x bh board units): column x at x * 3/4 of a hexagon's width, row y - x / 2 hexagon
// heights up, the whole board centred in its box. A cell still has a unit box (its "square",
// [col, row] from `cell`), centred on the hexagon, which pieces and marks are drawn in.

const LAYOUTS = new WeakMap();
const SHADES = 3;

/** The board's hex layout (cached per view): hexagon size, cell centres, the outline. */
export function hexLayout(mv) {
  const view = mv.view;
  let L = LAYOUTS.get(view);
  if (L) return L;
  const W = mv.bw, H = mv.bh;
  const cells = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mv.onBoard(x, y)) cells.push([x, y]);
  // In hexagon widths w: centres at (0.75 x, -(y - x / 2) * sqrt(3) / 2).
  const raw = cells.map(([x, y]) => [0.75 * x, -(y - x / 2) * Math.sqrt(3) / 2]);
  const xs = raw.map((p) => p[0]), ys = raw.map((p) => p[1]);
  const spanX = Math.max(...xs) - Math.min(...xs) + 1; // in widths, plus one cell
  const spanY = Math.max(...ys) - Math.min(...ys) + Math.sqrt(3) / 2;
  const w = Math.min(W / spanX, H / (spanY));
  const h = (w * Math.sqrt(3)) / 2;
  const ox = (W - (Math.max(...xs) - Math.min(...xs)) * w) / 2 - Math.min(...xs) * w;
  const oy = (H - (Math.max(...ys) - Math.min(...ys)) * w) / 2 - Math.min(...ys) * w;
  const centre = new Map();
  cells.forEach(([x, y], i) => centre.set(y * W + x, [ox + raw[i][0] * w, oy + raw[i][1] * w]));
  L = { w, h, r: w / 2, cells, centre, hulls: new Map() };
  LAYOUTS.set(view, L);
  return L;
}

/** The centre of cell (x, y) in the board's box, under the board's rotation (Black: a half turn). */
export function hexCentre(mv, x, y) {
  const L = hexLayout(mv);
  const c = L.centre.get(y * mv.bw + x);
  if (!c) return [0, 0];
  return mv.rot === 2 ? [mv.bw - c[0], mv.bh - c[1]] : c;
}

/** The cell [x, y] at point (bx, by) of the board's box, or null off the board. */
export function hexAt(mv, bx, by) {
  const L = hexLayout(mv);
  let best = null, bd = Infinity;
  for (const [x, y] of L.cells) {
    const [cx, cy] = hexCentre(mv, x, y);
    const d = (cx - bx) ** 2 + (cy - by) ** 2;
    if (d < bd) { bd = d; best = [x, y]; }
  }
  // Inside the hexagon: nearer its centre than any other's, and within its corners.
  return best && bd <= L.r * L.r ? best : null;
}

/** Add the hexagon of the cell whose unit box starts at (X, Y), grown by `grow`, to the path. */
export function hexPath(mv, ctx, X, Y, grow = 0) {
  const L = hexLayout(mv);
  const cx = X + 0.5, cy = Y + 0.5, r = L.r + grow * 2 / Math.sqrt(3);
  ctx.moveTo(cx + r, cy);
  for (let i = 1; i < 6; i++) ctx.lineTo(cx + r * Math.cos((i * Math.PI) / 3), cy + r * Math.sin((i * Math.PI) / 3));
  ctx.closePath();
}

/** The cell's shade, 0 (light), 1 (middle) or 2 (dark): Gliński's board has three. */
export const hexShade = (x, y) => (((x + y + 2) % SHADES) + SHADES) % SHADES;

/**
 * The board's outline grown by `o` at (x0, y0), as a path: the convex hull of its hexagons (a
 * large hexagon for Gliński's board), which reads cleaner than the cells' zigzag.
 */
export function hexOutline(mv, ctx, x0, y0, o) {
  const hull = hexHull(mv, o);
  ctx.moveTo(x0 + hull[0][0], y0 + hull[0][1]);
  for (let i = 1; i < hull.length; i++) ctx.lineTo(x0 + hull[i][0], y0 + hull[i][1]);
  ctx.closePath();
}

/** The outline's points ([x, y] in the board's box), grown by `o`. */
export function hexHull(mv, o) {
  const L = hexLayout(mv);
  const key = `${Math.round(o * 1000)},${mv.rot}`;
  let hull = L.hulls.get(key);
  if (!hull) {
    const pts = [];
    const r = L.r + o * 2 / Math.sqrt(3);
    for (const [x, y] of L.cells) {
      const [cx, cy] = hexCentre(mv, x, y);
      for (let i = 0; i < 6; i++) pts.push([cx + r * Math.cos((i * Math.PI) / 3), cy + r * Math.sin((i * Math.PI) / 3)]);
    }
    hull = convexHull(pts);
    L.hulls.set(key, hull);
  }
  return hull;
}

function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 1e-9) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 1e-9) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
