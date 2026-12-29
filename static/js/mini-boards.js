// Small static previews of a position: the latest board of every timeline (the openings page,
// game cards and the stream overlay's Live card).
import { el } from './util.js';
import { parseFen, drawPiece, piecesReady } from './board.js';

const pieces = { k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn',
  u: 'unicorn', d: 'dragon', w: 'brawn', s: 'princess', y: 'royalqueen', c: 'commonking' };

/** A piece drawn on a small canvas: one in a seat's colour, or the duck (the rule variants). */
function pieceCanvas(pc) {
  const c = el('canvas', { class: 'mini-piece', width: 64, height: 64 });
  const draw = () => drawPiece(c.getContext('2d'), pc, 0, 0, 64, 64);
  if (!draw()) piecesReady.then(draw);
  return c;
}

/**
 * Latest board on every timeline; time-travel continuations keep their extra boards. `view` is
 * the board's (board.js): standard 5D's from the rules engine, or a rule variant's (variants/board.js).
 * `eager`: the pieces are there at once (a board that takes the place of another).
 */
export function preview(view, { eager = false } = {}) {
  const [w, h] = view.size;
  const n = view.seats || 2;
  const latest = new Map();
  for (const board of view.boards) {
    const old = latest.get(board[0]);
    if (!old || board[1] * n + board[2] > old[1] * n + old[2]) latest.set(board[0], board);
  }
  const root = el('div', { class: 'opening-boards', 'aria-hidden': 'true' });
  for (const [l, t, c, fen] of [...latest.values()].sort((a, b) => a[0] - b[0])) {
    const board = el('div', { class: 'opening-mini', style: `--files:${w};aspect-ratio:${w}/${h}` });
    const squares = typeof fen === 'string' ? parseFen(fen, w, h) : fen;
    for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) {
      if (view.onBoard && !view.onBoard(x, y)) { board.append(el('span', { class: 'mini-square void' })); continue; }
      const highlighted = view.last.some(m => [m.from, m.to].some(s => s[0] === l && s[2] === x && s[3] === y));
      const square = el('span', { class: `mini-square ${(x + y) % 2 ? 'light' : 'dark'}${highlighted ? ' last' : ''}` });
      const pc = squares[y * w + x];
      const p = pc?.p;
      if (pc && (pc.tint || pc.duck)) square.append(pieceCanvas(pc));
      else if (p && pieces[p.toLowerCase()]) square.append(el('img', { src: `pieces/${pieces[p.toLowerCase()]}-${p === p.toUpperCase() ? 'white' : 'black'}.svg`, alt: '', ...(eager ? { decoding: 'sync' } : { loading: 'lazy' }), draggable: 'false' }));
      board.append(square);
    }
    const seat = view.seatNames ? view.seatNames[c] : c ? 'b' : 'w';
    root.append(el('div', { class: 'opening-mini-wrap' }, board,
      el('span', { class: 'mini-coordinate', text: `L${view.timelines.find(tl => tl.l === l)?.label ?? l} · T${t}${view.seatNames ? ' ' + seat : seat}` })));
  }
  return root;
}
