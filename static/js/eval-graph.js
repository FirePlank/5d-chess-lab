// The evaluation graph under the move list (lichess's): White's winning chances along the line,
// the book's region, the review's lapses as dots and the position shown. The standard analysis
// board and the rule variants' boards draw it with this.
import { winChance } from './util.js';

/**
 * Draw on canvas `cv`: `scores` per position of the line (a score {cp}|{mate}, or null), the
 * first `book` positions shaded, `marks` per position (a lapse kind for its colour, or null), and
 * the position `cur` (an index, -1 for none). Returns {X, n}: the x of index i, and the count.
 */
export function drawEvalGraph(cv, { scores, book = 0, marks = [], cur = -1 }) {
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const css = getComputedStyle(document.documentElement);
  const text = css.getPropertyValue('--muted').trim();
  const accent = css.getPropertyValue('--accent').trim();
  const dark = document.documentElement.dataset.theme === 'dark';
  const n = scores.length;
  const X = (i) => 6 + (W - 12) * (i / Math.max(1, n - 1));
  const Y = (w) => H / 2 - (H / 2 - 6) * w;
  // Book region.
  if (book > 0) {
    ctx.fillStyle = css.getPropertyValue('--warn').trim();
    ctx.globalAlpha = 0.09;
    ctx.fillRect(0, 0, X(book), H);
    ctx.globalAlpha = 1;
  }
  // Area under the curve.
  const pts = scores.map((s, i) => [X(i), s]).filter((p) => p[1]);
  if (pts.length) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], Y(0));
    for (const [x, s] of pts) ctx.lineTo(x, Y(winChance(s)));
    ctx.lineTo(pts[pts.length - 1][0], Y(0));
    ctx.closePath();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = dark ? 'rgba(235,235,245,.85)' : 'rgba(255,255,255,1)';
    ctx.fillRect(0, 0, W, H / 2);
    ctx.fillStyle = dark ? 'rgba(0,0,0,.55)' : 'rgba(40,40,52,.85)';
    ctx.fillRect(0, H / 2, W, H / 2);
    ctx.restore();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    pts.forEach(([x, s], i) => (i ? ctx.lineTo(x, Y(winChance(s))) : ctx.moveTo(x, Y(winChance(s)))));
    ctx.stroke();
  }
  ctx.strokeStyle = text;
  ctx.globalAlpha = 0.35;
  ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
  ctx.globalAlpha = 1;
  // The review's lapses, as dots in their colours (lichess's chart points).
  marks.forEach((kind, i) => {
    const s = scores[i];
    if (!kind || !s) return;
    ctx.fillStyle = css.getPropertyValue(`--c-${kind}`).trim();
    ctx.beginPath();
    ctx.arc(X(i), Y(winChance(s)), kind === 'inaccuracy' ? 2.5 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  });
  if (cur >= 0) {
    ctx.strokeStyle = '#e8590c';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(X(cur), 0); ctx.lineTo(X(cur), H); ctx.stroke();
  }
  return { X, n };
}

/** The index of the position under client x on graph canvas `cv` drawn with `n` positions. */
export function graphIndexAt(cv, n, clientX) {
  const r = cv.getBoundingClientRect();
  return Math.max(0, Math.min(n - 1, Math.round(((clientX - r.left - 6) / (r.width - 12)) * (n - 1))));
}
