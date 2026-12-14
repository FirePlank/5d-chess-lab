// Start positions for 2-player rule variants: the site's normal variants (Turn Zero, Two
// Timelines, the small boards...) as written by the Kairos rules, e.g.
//   size 8x8 odd fen [r*nbqk*bnr*/.../R*NBQK*BNR*:0:0:b] [...:0:1:w]
// Each [board:timeline:turn:colour] is one board, ranks from the top; '*' marks a piece that has
// not moved (castling, a pawn's double step). Timelines are -1, 0, +1 ('odd') or -0, +0 ('even').

import { KINDS } from './rules.js';

/** Parse a position: {width, height, even, boards: [{l, v, sq}]}, or null if the core can't play it. */
export function parsePosition(text) {
  const m = /^size (\d+)x(\d+) (odd|even) fen (.*)$/.exec(String(text || '').trim());
  if (!m) return null;
  const width = +m[1], height = +m[2], even = m[3] === 'even';
  const boards = [];
  for (const [, fen, line, turn, color] of m[4].matchAll(/\[([^:\]]+):([+-]?\d+):(-?\d+):([wb])\]/g)) {
    const sq = new Array(width * height).fill(null);
    const ranks = fen.split('/');
    if (ranks.length !== height) return null;
    for (let r = 0; r < height; r++) {
      const y = height - 1 - r;
      let x = 0;
      for (let i = 0; i < ranks[r].length; i++) {
        const c = ranks[r][i];
        if (/\d/.test(c)) {
          let n = c;
          while (/\d/.test(ranks[r][i + 1] || '')) n += ranks[r][++i];
          x += +n;
          continue;
        }
        const k = c.toLowerCase();
        if (!KINDS.includes(k)) return null;
        const star = ranks[r][i + 1] === '*';
        if (star) i++;
        if (x >= width) return null;
        sq[y * width + x] = { s: c === k ? 1 : 0, k, m: !star, pr: false };
        x++;
      }
      if (x !== width) return null;
    }
    // Stored timelines: with even ones -0 is -1, -1 is -2...; +0 is 0.
    let l = parseInt(line, 10);
    if (even && line.startsWith('-')) l = l - 1;
    boards.push({ l, v: 2 * (+turn - 1) + (color === 'b' ? 1 : 0), sq });
  }
  if (!boards.length) return null;
  // Each timeline's boards must follow one another.
  const byLine = new Map();
  for (const b of boards) byLine.set(b.l, (byLine.get(b.l) || []).concat(b.v));
  for (const vs of byLine.values()) {
    vs.sort((a, b) => a - b);
    for (let i = 1; i < vs.length; i++) if (vs[i] !== vs[i - 1] + 1) return null;
  }
  return { width, height, even, boards };
}

/** A 2-player ruleset played from start position `name` (written `text`), or null if it can't be. */
export function withPosition(rs, name, text) {
  const p = parsePosition(text);
  if (!p || rs.seats.length !== 2) return null;
  // Hex boards have their own shape and setup (Gliński's): no square position fits them.
  if (rs.hex) return null;
  if (rs.fitsPosition && !rs.fitsPosition(p)) return null;
  const { width, height } = p;
  return {
    ...rs,
    width,
    height,
    files: 'abcdefghijklmnopqrstuvwxyz'.slice(0, width),
    start: p.boards,
    even: p.even,
    position: name,
    positionText: text,
    promotes: (s, x, y) => (s === 0 ? y === height - 1 : y === 0),
  };
}
