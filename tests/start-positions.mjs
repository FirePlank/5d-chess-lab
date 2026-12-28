// The start positions the pages offer (static/js/start-positions.js) are the core's, and the home
// page's boards of live games (live-preview.js) are the ones the core's rules make, over games of
// ours from every start position there is.   node tests/start-positions.mjs [games=300] | --write
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadCore } from './core.mjs';
import { START_POSITIONS } from '../static/js/start-positions.js';

const k = await loadCore();
const { variants } = k.call({ cmd: 'variants' });
const file = new URL('../static/js/start-positions.js', import.meta.url);
if (process.argv[2] === '--write') {
  const head = readFileSync(file, 'utf8').split('export const')[0];
  writeFileSync(file, `${head}export const START_POSITIONS = [\n${variants.map((v) => `  ${JSON.stringify(v)},\n`).join('')}];\n`);
  process.exit(0);
}
assert.deepEqual(START_POSITIONS, variants.map(({ name, position }) => ({ name, position })), 'run: node tests/start-positions.mjs --write');

globalThis.matchMedia ||= () => ({ matches: false, addEventListener() {} });
const { viewAfter } = await import('../static/js/live-preview.js');
const { parseFen } = await import('../static/js/board.js');

/** What a card draws of a view: each timeline's last board, the squares of the last action, the labels. */
const drawn = (v) => {
  const latest = new Map();
  for (const b of v.boards) { const o = latest.get(b[0]); if (!o || b[1] * 2 + b[2] > o[1] * 2 + o[2]) latest.set(b[0], b); }
  return [...latest.values()].sort((a, b) => a[0] - b[0]).map(([l, t, c, sq]) => {
    const squares = typeof sq === 'string' ? parseFen(sq, ...v.size) : sq;
    const marked = new Set(v.last.flatMap((m) => [m.from, m.to]).filter((s) => s[0] === l).map((s) => `${s[2]},${s[3]}`));
    return [l, t, c, v.timelines.find((x) => x.l === l).label, Array.from({ length: v.size[0] * v.size[1] }, (_, i) => squares[i]?.p || '.').join(''), [...marked].sort().join(' ')];
  });
};

const want = Number(process.argv[2]) || 300;
const dir = new URL('../games/sprt/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
let other = 0, games = 0, checked = 0, worst = 0;
const kinds = new Set();
for (const f of files) {
  const rows = readFileSync(new URL(f, dir), 'utf8').split('\n').filter(Boolean);
  const each = Math.ceil(want / files.length), step = Math.max(1, Math.floor(rows.length / each));
  for (let i = 0; i < rows.length && games < want; i += step) {
    const g = JSON.parse(rows[i]);
    const lans = g.moves.split(/\s*submit\s*/).filter(Boolean);
    const upTo = [lans.length, Math.floor(lans.length / 2), 1];
    for (const n of upTo) {
      const line = lans.slice(0, n);
      k.call({ cmd: 'new', position: g.position });
      const r = k.call({ cmd: 'play_line', node: 0, line: line.map((m) => m + ' submit').join(' ') });
      const { view } = k.call({ cmd: 'view', node: r.node, draft: [] });
      const t = performance.now();
      let mine;
      // Fairy pieces this core lacks: the page asks Kairos's rules for those.
      try { mine = viewAfter(g.position, line); } catch (e) { assert.match(e.message, /not a position of the variants core/, `${f} game ${i}`); other++; continue; }
      worst = Math.max(worst, performance.now() - t);
      assert.deepEqual(drawn(mine), drawn(view), `${f} game ${i} after ${n} actions`);
      checked++;
    }
    kinds.add(g.position);
    games++;
  }
}
// And by name, as an online game's row has it.
for (const v of variants) {
  k.call({ cmd: 'new', position: v.name });
  let mine;
  try { mine = viewAfter(v.name, []); } catch (e) { console.log(`${v.name}: ${e.message} (the page uses the core)`); continue; }
  assert.deepEqual(drawn(mine), drawn(k.call({ cmd: 'view', node: 0, draft: [] }).view), v.name);
}
console.log(`start positions: ok; ${checked} boards of ${games} games (${kinds.size} positions) as the core's (${other} left to it), the slowest ${worst.toFixed(0)} ms`);
process.exit(0);
