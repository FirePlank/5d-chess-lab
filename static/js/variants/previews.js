// Small pictures of each rule variant for the variants list (page.js): its start position on one
// board, with what makes the variant itself marked on it: the duck,
// the fog over what White cannot see, a frozen area (Spell), the two boards of Bughouse,
// Gliński's hexagons and the five levels of Actual 5D Chess's cube. Static DOM and SVG, no canvas board: ten of them on one page stay cheap.
import * as R from './core/rules.js';
import { viewOf } from './board.js';
import { drawPiece, piecesReady } from '../board.js';
import { el } from '../util.js';

const NAMES = { k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn', u: 'unicorn', d: 'dragon', s: 'princess', c: 'commonking' };
const SVGNS = 'http://www.w3.org/2000/svg';

/** A piece as the site draws it: the SVG set, or a canvas for a seat's colour or the duck. */
function pieceEl(pc) {
  if (pc.tint || pc.duck) {
    const c = el('canvas', { class: 'vp-pc', width: 64, height: 64 });
    const draw = () => drawPiece(c.getContext('2d'), pc, 0, 0, 64, 64);
    if (!draw()) piecesReady.then(draw);
    return c;
  }
  const name = NAMES[pc.p.toLowerCase()];
  return name ? el('img', { class: 'vp-pc', src: `pieces/${name}-${pc.p === pc.p.toUpperCase() ? 'white' : 'black'}.svg`, alt: '', draggable: 'false', loading: 'lazy' }) : null;
}

/** The first board of the start position: {w, h, sq (as the site's board takes them), onBoard, st}. */
function startBoard(v) {
  const st = R.initialState(v.ruleset, v.meta.modes ? v.meta.modes[0].id : 'ffa');
  const view = viewOf(st);
  const first = view.boards.find((b) => b[0] === 0) || view.boards[0];
  return { w: view.size[0], h: view.size[1], sq: first[3], onBoard: view.onBoard, st };
}

/**
 * The five levels of a cube board (Actual 5D Chess), A to E side by side: the core stores level z,
 * rank r as row z * 7 + r of one tall board (variants/cube/ruleset.js).
 */
function cubeLevels({ sq, w }) {
  return [0, 1, 2, 3, 4].map((z) => {
    const sub = [];
    for (let r = 0; r < 5; r++) for (let x = 0; x < 5; x++) sub.push(sq[(z * 7 + r) * w + x]);
    // A cell's colour in the cube: (file + rank + level) is even for a dark one.
    return el('div', { class: 'vp-level' }, squareBoard({ w: 5, h: 5, sq: sub }, { flip: false, shade: z % 2 }),
      el('span', { class: 'vp-level-name', text: 'ABCDE'[z] }));
  });
}

/** A square board as a grid of cells. `mark(x, y)`: extra classes of a cell; `put(x, y, pc)`: the piece shown. */
function squareBoard({ w, h, sq, onBoard }, { mark = () => '', put = (x, y, pc) => pc, flip = false, shade = 0 } = {}) {
  const board = el('div', { class: 'vp-board', style: `--files:${w};aspect-ratio:${w}/${h}` });
  for (let r = h - 1; r >= 0; r--) for (let c = 0; c < w; c++) {
    const x = flip ? w - 1 - c : c, y = flip ? h - 1 - r : r;
    if (onBoard && !onBoard(x, y)) { board.append(el('span', { class: 'vp-sq void' })); continue; }
    const cell = el('span', { class: `vp-sq ${(x + y + shade) % 2 ? 'light' : 'dark'} ${mark(x, y)}`.trim() });
    const pc = put(x, y, sq[y * w + x]);
    if (pc) { const p = pieceEl(pc); if (p) cell.append(p); }
    board.append(cell);
  }
  return board;
}

/** Gliński's board in SVG: flat-topped hexagons in three shades (as board-hex.js lays them out). */
function hexBoard({ w, h, sq, onBoard }) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('class', 'vp-hexboard');
  const cells = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (onBoard(x, y)) cells.push([x, y, 0.75 * x, -(y - x / 2) * Math.sqrt(3) / 2]);
  const xs = cells.map((c) => c[2]), ys = cells.map((c) => c[3]);
  const r = 0.5, hh = Math.sqrt(3) / 4;
  const minX = Math.min(...xs) - r, minY = Math.min(...ys) - hh;
  s.setAttribute('viewBox', `${minX} ${minY} ${Math.max(...xs) + r - minX} ${Math.max(...ys) + hh - minY}`);
  const shades = ['var(--sq-light)', 'color-mix(in srgb, var(--sq-light) 50%, var(--sq-dark))', 'var(--sq-dark)'];
  for (const [x, y, cx, cy] of cells) {
    const poly = document.createElementNS(SVGNS, 'polygon');
    const pts = [];
    for (let i = 0; i < 6; i++) pts.push(`${(cx + (r + 0.004) * Math.cos((i * Math.PI) / 3)).toFixed(3)},${(cy + (r + 0.004) * Math.sin((i * Math.PI) / 3)).toFixed(3)}`);
    poly.setAttribute('points', pts.join(' '));
    poly.setAttribute('style', `fill:${shades[(((x + y + 2) % 3) + 3) % 3]}`);
    s.append(poly);
    const pc = sq[y * w + x];
    const name = pc && NAMES[pc.p.toLowerCase()];
    if (name) {
      const img = document.createElementNS(SVGNS, 'image');
      img.setAttribute('href', `pieces/${name}-${pc.p === pc.p.toUpperCase() ? 'white' : 'black'}.svg`);
      img.setAttribute('x', cx - 0.4); img.setAttribute('y', cy - 0.4);
      img.setAttribute('width', 0.8); img.setAttribute('height', 0.8);
      s.append(img);
    }
  }
  return s;
}

/** Variant `v`'s picture: an element sized by its container (the card's preview area). */
export function variantPreview(v) {
  let b;
  try { b = startBoard(v); } catch (e) { console.warn(`preview ${v.id}:`, e); return el('div', { class: 'vp vp-none' }); }
  const wrap = (...kids) => el('div', { class: `vp vp-${v.id}`, 'aria-hidden': 'true' }, ...kids);
  const rs = v.ruleset;
  switch (v.id) {
    case 'hex': return wrap(hexBoard(b));
    case 'cube': return wrap(...cubeLevels(b));
    // A hand of captured pieces, ready to drop back in.
    case 'crazyhouse': return wrap(squareBoard(b), el('div', { class: 'vp-hand' }, ['N', 'B', 'P'].map((p) => el('span', { class: 'vp-hand-pc' }, pieceEl({ p })))));
    case 'bughouse': return wrap(squareBoard(b), squareBoard(b, { flip: true }));
    case 'duck': return wrap(squareBoard(b, { put: (x, y, pc) => (x === 4 && y === 4 ? { duck: true, p: 'd', seat: -1 } : pc) }));
    // What White sees at the start: its own half (its pawns and knights reach no further).
    case 'fog': return wrap(squareBoard(b, { mark: (x, y) => (y >= b.h / 2 ? 'fog' : ''), put: (x, y, pc) => (y >= b.h / 2 ? null : pc) }));
    // Frost over the centre: the spell that freezes a 3x3 area.
    case 'spell': return wrap(squareBoard(b, { mark: (x, y) => (Math.abs(x - 4) <= 1 && Math.abs(y - 4) <= 1 ? 'frost' : '') }));
    // The plus an explosion clears, around the centre.
    case 'atomic': return wrap(squareBoard(b, { mark: (x, y) => (Math.abs(x - 3) + Math.abs(y - 4) <= 1 ? 'blast' : '') }));
    default: return wrap(squareBoard(b));
  }
}
