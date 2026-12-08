// Small static previews of a position: the latest board of every timeline (the openings page,
// game cards and the stream overlay's Live card).
import { el } from './util.js';
import { parseFen } from './board.js';

const pieces = { k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn',
  u: 'unicorn', d: 'dragon', w: 'brawn', s: 'princess', y: 'royalqueen', c: 'commonking' };

/** Latest board on every timeline; time-travel continuations keep their extra boards. */
export function preview(view) {
  const [w, h] = view.size;
  const latest = new Map();
  for (const board of view.boards) {
    const old = latest.get(board[0]);
    if (!old || board[1] * 2 + board[2] > old[1] * 2 + old[2]) latest.set(board[0], board);
  }
  const root = el('div', { class: 'opening-boards', 'aria-hidden': 'true' });
  for (const [l, t, c, fen] of [...latest.values()].sort((a, b) => a[0] - b[0])) {
    const board = el('div', { class: 'opening-mini', style: `--files:${w};aspect-ratio:${w}/${h}` });
    const squares = parseFen(fen, w, h);
    for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) {
      const highlighted = view.last.some(m => [m.from, m.to].some(s => s[0] === l && s[2] === x && s[3] === y));
      const square = el('span', { class: `mini-square ${(x + y) % 2 ? 'light' : 'dark'}${highlighted ? ' last' : ''}` });
      const p = squares[y * w + x]?.p;
      if (p && pieces[p.toLowerCase()]) square.append(el('img', { src: `pieces/${pieces[p.toLowerCase()]}-${p === p.toUpperCase() ? 'white' : 'black'}.svg`, alt: '', loading: 'lazy', draggable: 'false' }));
      board.append(square);
    }
    root.append(el('div', { class: 'opening-mini-wrap' }, board,
      el('span', { class: 'mini-coordinate', text: `L${view.timelines.find(tl => tl.l === l)?.label ?? l} · T${t}${c ? 'b' : 'w'}` })));
  }
  return root;
}
