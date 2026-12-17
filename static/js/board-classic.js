// The Classic board style: the multiverse drawn as the 5D Chess With Multiverse Time Travel app
// draws it (grey turn tiles, purple timeline arrows behind the boards, the present as a band
// with its timeline icons, hard drop shadows), for `MultiverseView` when html[data-board] is
// "classic".
//
// Colours, sizes and shapes follow 5dcol (https://github.com/ForkKILLET/5dcol), which recreates
// the app's look in the browser. 5dcol is MIT licensed:
//
//   Copyright (c) 2026 5dcol contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this
//   software and associated documentation files (the "Software"), to deal in the Software
//   without restriction, including without limitation the rights to use, copy, modify, merge,
//   publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
//   to whom the Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or
//   substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
//   INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
//   PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
//   FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.
//
// 5dcol measures in pixels of a 128 px board (16 px squares); `u(mv)` is one such pixel in the
// view's world units (squares), so its sizes carry over as `n * U`.

import { hexOutline, hexPath, hexShade } from './board-hex.js';

const rgb = (r, g, b) => `rgb(${r}, ${g}, ${b})`;

/**
 * A square colour a little paler and less saturated: the squares of a board showing analysis
 * instead of the game (as chess.com's broadcasts tint theirs). Only the squares change.
 */
const muted = new Map();
let probe = null;
export function muteColor(color) {
  let m = muted.get(color);
  if (m) return m;
  probe ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  const grey = 0.299 * r + 0.587 * g + 0.114 * b;
  const f = (c) => { const d = grey + (c - grey) * 0.75; return Math.round(d + (255 - d) * 0.12); };
  m = `rgba(${f(r)}, ${f(g)}, ${f(b)}, ${(a / 255).toFixed(3)})`;
  muted.set(color, m);
  return m;
}
/** The view's light and dark squares (muted while it shows analysis). */
const squares = (mv, light, dark) => (mv.muted ? [muteColor(light), muteColor(dark)] : [light, dark]);

const LIGHT = {
  shadow: rgb(56, 56, 56),
  light: rgb(250, 212, 164),
  dark: rgb(211, 169, 115),
  // The selected piece, where it can go, and the square under the pointer.
  selLight: rgb(149, 170, 106),
  selDark: rgb(133, 156, 96),
  // The last action's squares: yellow for a move on its board, lavender for a travel.
  move2dLight: rgb(237, 222, 124),
  move2dDark: rgb(220, 206, 96),
  move5dLight: rgb(158, 153, 226),
  move5dDark: rgb(140, 136, 219),
  arrow5d: rgb(150, 144, 223),
  arrowCheck: rgb(212, 107, 84),
  // Turn tiles behind the boards; an ended game turns them blue-grey (mate) or brown (draw).
  tileW: rgb(200, 200, 195),
  tileB: rgb(191, 191, 187),
  tileEndW: rgb(162, 167, 176),
  tileEndB: rgb(155, 161, 171),
  tileDrawW: rgb(168, 164, 157),
  tileDrawB: rgb(162, 158, 151),
  borderW: rgb(249, 250, 246),
  borderB: rgb(39, 39, 39),
  dimW: rgb(225, 226, 216),
  dimB: rgb(64, 64, 74),
  lineInactiveW: rgb(244, 245, 237),
  purple: rgb(153, 113, 169),
  purpleDark: rgb(132, 93, 156),
  checkBorder: rgb(184, 84, 61),
  checkFill: rgb(212, 105, 80),
  font: '"Inter", -apple-system, "Segoe UI", system-ui, Roboto, Arial, sans-serif', // the site's type
  // The app's serif, only for "Present" along the present band.
  serif: '"Times New Roman", Georgia, "Palatino Linotype", "Liberation Serif", serif',
};

// Classic in the dark site theme: the same scene at night. Darker tiles and
// shadows, the boards a shade dimmer, the present band and rims kept in each side's colour.
const DARK = {
  ...LIGHT,
  shadow: rgb(14, 14, 16),
  light: rgb(232, 198, 154),
  dark: rgb(190, 151, 103),
  selLight: rgb(140, 160, 100),
  selDark: rgb(122, 145, 88),
  move2dLight: rgb(224, 208, 112),
  move2dDark: rgb(204, 190, 88),
  move5dLight: rgb(150, 145, 220),
  move5dDark: rgb(130, 126, 208),
  tileW: rgb(54, 54, 60),
  tileB: rgb(47, 47, 53),
  tileEndW: rgb(48, 54, 66),
  tileEndB: rgb(43, 49, 60),
  tileDrawW: rgb(58, 54, 49),
  tileDrawB: rgb(52, 48, 44),
  borderW: rgb(226, 227, 220),
  borderB: rgb(18, 18, 20),
  dimW: rgb(176, 177, 168),
  dimB: rgb(30, 30, 35),
  lineInactiveW: rgb(200, 201, 193),
  purple: rgb(136, 98, 153),
  purpleDark: rgb(104, 72, 122),
};

/** The palette drawn with: the app's (light), or the dark one in the dark site theme. */
export let CLASSIC = LIGHT;
let C = CLASSIC;

/** Switch between the light (the app's) and the dark palette. */
export function setClassicDark(dark) {
  CLASSIC = C = dark ? DARK : LIGHT;
}

/** One 5dcol pixel (1/16 of a square of an 8x8 board) in world units. */
export function u(mv) { return Math.min(mv.bw, mv.bh) / 128; }

/** The gap between boards, both ways: a quarter board (two squares on 8x8). */
export function classicGap(mv) { return Math.min(mv.bw, mv.bh) / 4; }

/** The colour of square (x, y) from a light/dark pair (a1 is dark). */
export function sq(x, y, light, dark) { return (x + y) % 2 === 1 ? light : dark; }

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/**
 * A board's outline grown by `o` as a path: a rounded rectangle, or the 4-player board's cross
 * (its squares grown, in one path so the overlaps fill once).
 */
function shapePath(mv, ctx, x0, y0, o, r) {
  if (mv.hex) { ctx.beginPath(); hexOutline(mv, ctx, x0, y0, o); return; }
  if (!mv.view.onBoard) { roundRect(ctx, x0 - o, y0 - o, mv.bw + 2 * o, mv.bh + 2 * o, r); return; }
  ctx.beginPath();
  mv.eachSquare((col, row) => ctx.rect(x0 + col - o, y0 + row - o, 1 + 2 * o, 1 + 2 * o));
}

const mod2 = (n) => ((n % 2) + 2) % 2;

/** The tile colours: a checkerboard of turns by timelines, greyed when the game is over. */
function tileColors(v) {
  if (v.status === 'checkmate') return [C.tileEndW, C.tileEndB];
  if (v.status === 'stalemate') return [C.tileDrawW, C.tileDrawB];
  return [C.tileW, C.tileB];
}

/** Turn tiles across the whole visible area: two board slots wide, one timeline tall. */
function drawTiles(mv, ctx, vx0, vy0, vx1, vy1) {
  const [tw, tb] = tileColors(mv.view);
  const g = classicGap(mv);
  const tileW = mv.n * mv.px, tileH = mv.py;
  const t0 = Math.floor((vx0 + g / 2) / tileW) - 1, t1 = Math.ceil((vx1 + g / 2) / tileW) + 1;
  const r0 = Math.floor((vy0 + g / 2) / tileH) - 1, r1 = Math.ceil((vy1 + g / 2) / tileH) + 1;
  // Overdraw by a device pixel so that no seam shows between tiles.
  const od = 1 / (mv.cam.s * (mv.dpr || 1));
  for (let t = t0; t <= t1; t++) {
    for (let r = r0; r <= r1; r++) {
      ctx.fillStyle = mod2(t + r) === 0 ? tw : tb;
      ctx.fillRect(t * tileW - g / 2 - od / 2, r * tileH - g / 2 - od / 2, tileW + od, tileH + od);
    }
  }
  return { tw, tb, tileW, tileH };
}

/** Whether board `b` is one the side to move plays now (it gets the thick frame). */
export function isPlayable(mv, b, tl) {
  const v = mv.view;
  return !!(tl && !v.noPresent && tl.end[0] === b.t && tl.end[1] === b.c && b.c === v.player
    && tl.status !== 'unplayable' && !['checkmate', 'stalemate'].includes(v.status));
}

/** The outer frame of a board: its border, and the thick one of a board to play. */
function boardFrame(mv, b, active, off) {
  const U = u(mv);
  const x0 = mv.boardX(b.v), y0 = off == null ? mv.boardTop(b.l, b.v) : mv.boardY(b.l) + off;
  const o = 2 * U + (active ? 7 * U : 0);
  return { x: x0 - o, y: y0 - o, w: mv.bw + 2 * o, h: mv.bh + 2 * o, r: active ? 10 * U : 2 * U, x0, y0, o };
}

/** A hard shadow, down and to the left. `high`: the smaller one drawn over the present. */
function shadow(mv, ctx, f, alpha, high) {
  const U = u(mv);
  const s = high ? 5 * U : 0;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = C.shadow;
  if (mv.view.onBoard) shapePath(mv, ctx, f.x0 - 13 * U + s / 2, f.y0 + 13 * U - s / 2, f.o - s / 2, f.r);
  else roundRect(ctx, f.x - 13 * U + s, f.y + 13 * U, f.w - s, f.h - s, f.r);
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** Line colours: purple while active, else the colour of the side whose timeline it is. */
function lineColors(tl) {
  if (!tl || tl.active || tl.l === 0) return { fill: C.purple, border: C.purpleDark };
  return tl.l > 0 ? { fill: C.dimW, border: C.lineInactiveW } : { fill: C.dimB, border: C.borderB };
}

/**
 * The timelines' arrows: the centre line of each, from its branch point (or fading in before
 * its first board) to an arrowhead just past its last board. Branched timelines come last, so
 * they lie over the timelines they leave.
 */
function linePaths(mv) {
  const v = mv.view, U = u(mv), g = classicGap(mv);
  const branchOf = new Map();
  (v.branches || []).forEach(([l, from, t, c], i) => branchOf.set(l, { from, v1: mv.n * t + c, order: i }));
  const out = [];
  const placed = [];
  const timelines = [...v.timelines].sort((a, b) => (branchOf.get(a.l)?.order ?? -1) - (branchOf.get(b.l)?.order ?? -1));
  for (const tl of timelines) {
    const vs = mv.n * tl.start[0] + tl.start[1], ve = mv.n * tl.end[0] + tl.end[1];
    const y = mv.boardY(tl.l) + mv.bh / 2;
    const hw = 20 * U, tip = 23 * U;
    const xTip = mv.boardX(ve + 1) + 20 * U, xEnd = xTip + hw + tip;
    const br = branchOf.get(tl.l);
    const pts = [];
    let fade = null;
    if (br && mv.timelines.has(br.from) && br.from !== tl.l) {
      const sy = mv.boardY(br.from) + mv.bh / 2;
      const baseX = mv.boardX(br.v1 - 1) + mv.bw + g / 2;
      const lo = Math.min(sy, y), hi = Math.max(sy, y);
      // Branches from the same gap whose spans overlap step left, so that each shows.
      const n = placed.filter((p) => p.baseX === baseX && p.lo < hi && lo < p.hi).length;
      placed.push({ baseX, lo, hi });
      const bx = baseX - n * (42 / 3) * U;
      const dir = y > sy ? 1 : -1;
      const r = Math.min(mv.px / 2, Math.abs(y - sy) / 2);
      const k = 0.5522847498307936;
      pts.push(['M', bx - r, sy]);
      pts.push(['C', bx - r + r * k, sy, bx, sy + dir * r * (1 - k), bx, sy + dir * r]);
      pts.push(['L', bx, y - dir * r]);
      pts.push(['C', bx, y - dir * r * (1 - k), bx + r - r * k, y, bx + r, y]);
      pts.push(['L', xTip, y]);
    } else {
      const x0 = mv.boardX(vs);
      fade = [x0 - mv.px, x0];
      pts.push(['M', x0 - mv.px, y]);
      pts.push(['L', xTip, y]);
    }
    out.push({ tl, y, hw, tip, xTip, xEnd, pts, fade });
  }
  return out;
}

function tracePath(ctx, pts, dx = 0, dy = 0) {
  ctx.beginPath();
  for (const p of pts) {
    if (p[0] === 'M') ctx.moveTo(p[1] + dx, p[2] + dy);
    else if (p[0] === 'L') ctx.lineTo(p[1] + dx, p[2] + dy);
    else ctx.bezierCurveTo(p[1] + dx, p[2] + dy, p[3] + dx, p[4] + dy, p[5] + dx, p[6] + dy);
  }
}

/** The arrowhead: closed for its fill, open (its two outer edges) for its border. */
function headPath(ctx, L, dx = 0, dy = 0, closed = true) {
  ctx.beginPath();
  ctx.moveTo(L.xTip + dx, L.y - L.hw + dy);
  ctx.lineTo(L.xTip + dx, L.y - L.hw - L.tip + dy);
  ctx.lineTo(L.xEnd + dx, L.y + dy);
  ctx.lineTo(L.xTip + dx, L.y + L.hw + L.tip + dy);
  ctx.lineTo(L.xTip + dx, L.y + L.hw + dy);
  if (closed) ctx.closePath();
}

/** `color`, or a left-to-right fade into it over `fade` ([x0, x1]). */
function faded(ctx, color, fade, y, dx = 0) {
  if (!fade) return color;
  const gr = ctx.createLinearGradient(fade[0] + dx, y, fade[1] + dx, y);
  gr.addColorStop(0, color.replace('rgb(', 'rgba(').replace(')', ', 0)'));
  gr.addColorStop(1, color);
  return gr;
}

function drawLines(mv, ctx, lines, alphaOf) {
  const U = u(mv);
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  // Every line's shadow first, under all the lines.
  const sdx = -6 * U, sdy = 5 * U;
  for (const L of lines) {
    ctx.globalAlpha = alphaOf(L.tl);
    ctx.strokeStyle = faded(ctx, C.shadow, L.fade, L.y, sdx);
    ctx.lineWidth = 2 * L.hw;
    tracePath(ctx, L.pts, sdx, sdy);
    ctx.stroke();
    ctx.fillStyle = C.shadow;
    headPath(ctx, L, sdx, sdy);
    ctx.fill();
  }
  for (const L of lines) {
    const col = lineColors(L.tl);
    ctx.globalAlpha = alphaOf(L.tl);
    ctx.strokeStyle = faded(ctx, col.border, L.fade, L.y);
    ctx.lineWidth = 2 * L.hw + 2 * U;
    tracePath(ctx, L.pts);
    ctx.stroke();
    ctx.fillStyle = col.fill;
    headPath(ctx, L);
    ctx.fill();
    ctx.strokeStyle = col.border;
    ctx.lineWidth = U;
    headPath(ctx, L, 0, 0, false);
    ctx.stroke();
    ctx.strokeStyle = faded(ctx, col.fill, L.fade, L.y);
    ctx.lineWidth = 2 * L.hw;
    tracePath(ctx, L.pts);
    // On into the head a little: the shaft and the head meeting at one edge leave a hairline seam.
    ctx.lineTo(L.xTip + 2 * U, L.y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Whether `player` (0 White, 1 Black) can still branch off a timeline that would be active. */
function canMakeActive(v, player) {
  const [lMin, lMax] = v.lines;
  const white = lMax, black = -lMin;
  return player === 0 ? white <= black : black <= white;
}

/** The present: a band down the screen through the present's boards, in the mover's colour. */
function drawPresent(mv, ctx, vy0, vy1, top, bottom) {
  const v = mv.view, U = u(mv);
  const pv = mv.presentV();
  const w = 104 * U, edge = 3 * U;
  const x = mv.boardX(pv) + (mv.bw - w) / 2;
  const margin = (vy1 - vy0) * 0.25 + mv.py;
  const y = vy0 - margin, h = vy1 - vy0 + 2 * margin;
  const white = pv % mv.n === 0;
  ctx.fillStyle = C.shadow;
  ctx.fillRect(x - 6 * U, y + 5 * U, w, h);
  ctx.fillStyle = white ? C.dimW : C.dimB;
  ctx.fillRect(x + edge, y, w - 2 * edge, h);
  ctx.fillStyle = white ? C.borderW : C.borderB;
  ctx.fillRect(x, y, edge, h);
  ctx.fillRect(x + w - edge, y, edge, h);
  if (top == null) return;
  // "Present", along the band above and below the boards, in the app's serif.
  ctx.save();
  ctx.fillStyle = white ? C.borderB : C.borderW;
  ctx.font = `italic ${64 * U}px ${C.serif}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const ly of [top - mv.py * 2.1, bottom + mv.py * 2.1]) {
    ctx.save();
    ctx.translate(x + w * 0.45, ly);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('Present', 0, 0);
    ctx.restore();
  }
  ctx.restore();
  // Each side's timeline icon, Black's above and White's below: an arrow while that side can
  // still branch off an active timeline.
  const cx = x + w / 2;
  presentIcon(ctx, U, cx, top - mv.py * 0.65, -1, canMakeActive(v, 1), C.borderB, C.dimB);
  presentIcon(ctx, U, cx, bottom + mv.py * 0.65, 1, canMakeActive(v, 0), C.borderW, C.dimW);
}

function presentIcon(ctx, U, cx, cy, dir, can, border, fill) {
  const r = (can ? 28 : 18) * U;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (can) {
    const xs = r * 0.3, yStart = -dir * (r - 0.5 * U), yTip = dir * r * 0.6, yBase = -dir * r * 0.08;
    const xb = Math.abs(yTip) + Math.abs(yBase);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(cx - xs, cy + yStart);
    ctx.lineTo(cx + xs, cy + yStart);
    ctx.lineTo(cx + xs, cy + yBase);
    ctx.lineTo(cx + xb, cy + yBase);
    ctx.lineTo(cx, cy + yTip);
    ctx.lineTo(cx - xb, cy + yBase);
    ctx.lineTo(cx - xs, cy + yBase);
    ctx.closePath();
    ctx.fillStyle = C.purple;
    ctx.fill();
    ctx.strokeStyle = C.purpleDark;
    ctx.lineWidth = 2.5 * U;
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = border;
  ctx.lineWidth = 3 * U;
  ctx.stroke();
}

/** Boards with a royal left in check by the action being built: they get a red frame. */
export function checkBoards(mv, checks = mv.view && mv.view.checks) {
  const v = mv.view, out = new Set();
  if (!v || !(v.draft && v.draft.length)) return out;
  for (const ch of checks || []) out.add(`${ch.to[0]},${mv.n * ch.to[1] + ch.c}`);
  return out;
}

/**
 * Everything under the boards: tiles, board shadows, timeline arrows, the present, and the
 * boards' upper shadows (over the present). `visible`: the boards drawn, as `draw` lists them.
 * Returns the tiles, for the labels.
 */
export function drawClassicBackground(mv, ctx, visible, [vx0, vy0, vx1, vy1]) {
  const v = mv.view;
  const tiles = drawTiles(mv, ctx, vx0, vy0, vx1, vy1);
  const checks = mv.classicChecks;
  const frames = visible.map(([b, alpha, tl, phantom, off]) => [boardFrame(mv, b, !phantom && (checks.has(`${b.l},${b.v}`) || isPlayable(mv, b, tl)), off), alpha]);
  for (const [f, a] of frames) shadow(mv, ctx, f, a, false);
  drawLines(mv, ctx, linePaths(mv), (tl) => (tl && !tl.active ? 0.8 : 1));
  if (!v.noPresent) {
    let top = Infinity, bottom = -Infinity;
    for (const b of mv.boards.values()) {
      const y = mv.boardY(b.l);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + mv.bh);
    }
    drawPresent(mv, ctx, vy0, vy1, top === Infinity ? null : top, bottom);
  }
  for (const [f, a] of frames) shadow(mv, ctx, f, a, true);
  return tiles;
}

/** A board: its border (thick and rounded on a board to play), then its squares. */
export function drawClassicBoard(mv, b, alpha, s, tl, phantom, off) {
  const { ctx, bw, bh } = mv;
  const U = u(mv);
  const check = !phantom && mv.classicChecks.has(`${b.l},${b.v}`);
  const active = !phantom && (check || isPlayable(mv, b, tl));
  const f = boardFrame(mv, b, active, off);
  // A passed board (Four players: its seat is out): drawn solid, then veiled (drawn translucent,
  // the 4-player board's overlapping squares would show seams), its border grey.
  const dim = b.dim ?? 1;
  ctx.globalAlpha = dim < 1 ? 1 : alpha;
  // More than two seats (the rule variants): the border in the seat's colour.
  const seatBorder = mv.n > 2 && mv.view.seatColors ? mv.view.seatColors[b.c] : null;
  ctx.fillStyle = dim < 1 ? '#8d8d8d' : check ? C.checkBorder : seatBorder || (b.c ? C.borderB : C.borderW);
  shapePath(mv, ctx, f.x0, f.y0, f.o, f.r);
  ctx.fill();
  if (active) {
    ctx.fillStyle = check ? C.checkFill : b.c ? C.dimB : C.dimW;
    shapePath(mv, ctx, f.x0, f.y0, 7 * U, 8 * U);
    ctx.fill();
  }
  const { x0, y0 } = f;
  const [light, dark] = squares(mv, C.light, C.dark);
  ctx.fillStyle = dark;
  if (mv.hex) {
    // Gliński's three shades: dark, the light colour over it at half, and light.
    for (const shade of [2, 1, 0]) {
      if (shade < 2 && s < 2) continue;
      ctx.fillStyle = shade === 2 ? dark : light;
      const a0 = ctx.globalAlpha;
      if (shade === 1) ctx.globalAlpha = a0 * 0.5;
      ctx.beginPath();
      mv.eachSquare((col, r, x, y) => { if (shade === 2 || hexShade(x, y) === shade) hexPath(mv, ctx, x0 + col, y0 + r, shade === 2 ? 0.01 : 0.005); });
      ctx.fill();
      ctx.globalAlpha = a0;
    }
  } else if (mv.view.onBoard) mv.eachSquare((col, r) => ctx.fillRect(x0 + col, y0 + r, 1, 1));
  else ctx.fillRect(x0, y0, bw, bh);
  if (s >= 2 && !mv.hex) {
    ctx.fillStyle = light;
    for (let r = 0; r < bh; r++) {
      for (let col = 0; col < bw; col++) {
        const [x, y] = mv.square(col, r);
        if ((x + y) % 2 === 1 && mv.onBoard(x, y)) ctx.fillRect(x0 + col, y0 + r, 1, 1);
      }
    }
  }
  // The rule variants' marks: the hill, named squares, a scorch, the promotion dot.
  mv.drawBoardMarks(b, x0, y0, s);
  if (dim < 1) {
    ctx.globalAlpha = 1 - alpha * dim;
    ctx.fillStyle = C.tileW;
    shapePath(mv, ctx, f.x0, f.y0, f.o + 1 / s, f.r);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/**
 * Board coordinates, in the other square colour, once squares are large (as lichess's):
 * `mode` 'inside' puts file letters along each board's bottom and rank numbers down its right
 * edge, 'all' names every square in its corner. On a turned board (4-player seats) the bottom
 * names whichever coordinate runs along it; on a board with cut corners the edge is each
 * column's lowest and each row's rightmost square. Drawn over highlights, under pieces.
 */
export function drawCoords(mv, b, alpha, s, off, mode, lightColor, darkColor, font) {
  if (mv.hex || mode === 'none') return; // a hexagonal board has no such rows
  const la = Math.max(0, Math.min(1, (s - 28.8) / 3.2));
  if (la <= 0) return;
  const { ctx, bw, bh } = mv;
  const x0 = mv.boardX(b.v), y0 = off == null ? mv.boardTop(b.l, b.v) : mv.boardY(b.l) + off;
  const [light, dark] = squares(mv, lightColor, darkColor);
  const file = (x) => String.fromCharCode(97 + x), rank = (y) => String(y + 1);
  const across = mv.rot % 2 === 1; // the bottom runs along ranks
  ctx.save();
  ctx.globalAlpha = alpha * la * la * (3 - 2 * la);
  if (mode === 'all') {
    ctx.font = `0.2px ${font}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    for (let r = 0; r < bh; r++) for (let col = 0; col < bw; col++) {
      const [x, y] = mv.square(col, r);
      if (!mv.onBoard(x, y)) continue;
      ctx.fillStyle = sq(x, y, dark, light);
      ctx.fillText(file(x) + rank(y), x0 + col + 0.04, y0 + r + 0.98);
    }
    ctx.restore();
    return;
  }
  ctx.font = `0.25px ${font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  for (let col = 0; col < bw; col++) {
    let r = bh - 1;
    while (r >= 0 && !mv.onBoard(...mv.square(col, r))) r--;
    if (r < 0) continue;
    const [x, y] = mv.square(col, r);
    ctx.fillStyle = sq(x, y, dark, light);
    ctx.fillText(across ? rank(y) : file(x), x0 + col + 0.03, y0 + r + 0.98);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  for (let r = 0; r < bh; r++) {
    let col = bw - 1;
    while (col >= 0 && !mv.onBoard(...mv.square(col, r))) col--;
    if (col < 0) continue;
    const [x, y] = mv.square(col, r);
    ctx.fillStyle = sq(x, y, dark, light);
    ctx.fillText(across ? file(x) : rank(y), x0 + col + 0.97, y0 + r + 0.03);
  }
  ctx.restore();
}

/**
 * An arrow as the app's: a band that fades in at its tail and ends in a pointed head, filled
 * `fill` and edged `stroke`. Arrows between boards curve, to the mover's side; on one board
 * they are straight. `scale` widens it (for arrows drawn far out).
 */
export function classicArrow(mv, x0, y0, x1, y1, sameBoard, fill, stroke, mover = 0, scale = 1) {
  const { ctx } = mv;
  const U = u(mv) * scale;
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return;
  let c1 = [x0, y0], c2 = [x1, y1];
  if (!sameBoard) {
    const horiz = Math.abs(dx) >= Math.abs(dy);
    const sgn = mover === 1 ? -1 : 1;
    const bend = (horiz ? [0, dx >= 0 ? -1 : 1] : [dy >= 0 ? 1 : -1, 0]).map((q) => q * 30 * u(mv) * sgn);
    c1 = [x0 + dx * 0.35 + bend[0], y0 + dy * 0.35 + bend[1]];
    c2 = [x0 + dx * 0.65 + bend[0], y0 + dy * 0.65 + bend[1]];
  }
  const head = 8 * U, headW = 6 * U, half = 2.5 * U;
  // The direction at the tip, and the head's base.
  let tx = x1 - c2[0], ty = y1 - c2[1];
  if (Math.hypot(tx, ty) < 1e-6) { tx = dx; ty = dy; }
  const tn = Math.hypot(tx, ty);
  tx /= tn; ty /= tn;
  const hb = [x1 - tx * head, y1 - ty * head];
  const nx = -ty, ny = tx;
  const left = [], right = [];
  const N = sameBoard ? 1 : 32;
  for (let i = 0; i <= N; i++) {
    const t = i / N, m = 1 - t;
    // The shaft follows the curve from the tail to the head's base.
    const px = m * m * m * x0 + 3 * m * m * t * c1[0] + 3 * m * t * t * c2[0] + t * t * t * hb[0];
    const py = m * m * m * y0 + 3 * m * m * t * c1[1] + 3 * m * t * t * c2[1] + t * t * t * hb[1];
    let gx = 3 * m * m * (c1[0] - x0) + 6 * m * t * (c2[0] - c1[0]) + 3 * t * t * (hb[0] - c2[0]);
    let gy = 3 * m * m * (c1[1] - y0) + 6 * m * t * (c2[1] - c1[1]) + 3 * t * t * (hb[1] - c2[1]);
    const gl = Math.hypot(gx, gy) || 1;
    gx /= gl; gy /= gl;
    left.push([px - gy * half, py + gx * half]);
    right.push([px + gy * half, py - gx * half]);
  }
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(left[0][0], left[0][1]);
  for (const p of left.slice(1)) ctx.lineTo(p[0], p[1]);
  ctx.lineTo(hb[0] + nx * headW, hb[1] + ny * headW);
  ctx.lineTo(x1, y1);
  ctx.lineTo(hb[0] - nx * headW, hb[1] - ny * headW);
  for (const p of right.reverse()) ctx.lineTo(p[0], p[1]);
  ctx.closePath();
  // The tail fades in over a quarter of a square.
  let ux = c1[0] - x0, uy = c1[1] - y0;
  const ul = Math.hypot(ux, uy);
  if (ul < 1e-6) { ux = dx / len; uy = dy / len; } else { ux /= ul; uy /= ul; }
  const fadeIn = (color) => {
    if (!color.startsWith('rgb(')) return color;
    const g = ctx.createLinearGradient(x0, y0, x0 + ux * 4 * U, y0 + uy * 4 * U);
    g.addColorStop(0, color.replace('rgb(', 'rgba(').replace(')', ', 0)'));
    g.addColorStop(1, color);
    return g;
  };
  ctx.fillStyle = fadeIn(fill);
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = fadeIn(stroke);
    ctx.lineWidth = U;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.restore();
}

/** "+1L"-style timeline names, as the app writes them. */
export function lineLabel(tl, l) {
  const s = String(tl ? tl.label : l);
  return (s.startsWith('-') || s.startsWith('+') ? s : '+' + s) + 'L';
}

/**
 * Turn numbers under the bottom timeline and timeline names right of the latest turn, set into
 * the tiles in the next tile's colour, as the app does. They fade out when zoomed far out.
 */
export function drawClassicLabels(mv, ctx, tiles) {
  const v = mv.view, U = u(mv), s = mv.cam.s;
  const a = Math.max(0, Math.min(1, (s - 7.2) / 3.2));
  if (a <= 0 || !mv.boards.size) return;
  const g = classicGap(mv);
  let rowMax = -Infinity, vMax = -Infinity;
  const rows = new Set(), turns = new Set();
  for (const b of mv.boards.values()) {
    const r = mv.row(b.l);
    rowMax = Math.max(rowMax, r);
    vMax = Math.max(vMax, b.v);
    rows.add(r);
    turns.add(Math.floor(b.v / mv.n));
  }
  const { tileW, tileH } = tiles;
  const tileColor = (t, r) => (mod2(t + r) === 0 ? tiles.tw : tiles.tb);
  ctx.save();
  ctx.globalAlpha = a * a * (3 - 2 * a);
  ctx.font = `bold ${36 * U}px ${C.font}`;
  const rLab = rowMax + 1;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (const t of turns) {
    ctx.fillStyle = tileColor(t + 1, rLab);
    ctx.fillText(`T${t}`, t * tileW - g / 2 + tileW / 2, rLab * tileH - g / 2 + tileH - 9 * U);
  }
  const tr = Math.floor((vMax + 1) / mv.n);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const tl of v.timelines) {
    const r = mv.row(tl.l);
    if (!rows.has(r)) continue;
    ctx.fillStyle = tileColor(tr + 1, r);
    ctx.fillText(lineLabel(tl, tl.l), tr * tileW - g / 2 + tileW - 9 * U, r * tileH - g / 2 + tileH / 2);
  }
  ctx.restore();
}
