// Study chapters' trees (static/js/study-tree.js) against the rules core: ids, changes, building a
// saved tree again, illegal actions dropped, and 5dpgn out and back with every note.
// Needs the browser core: cargo wasm --release, then node tests/studies.mjs
import assert from 'node:assert/strict';
import { loadCore } from './core.mjs';
import { actionId, applyOps, buildTree, diffTrees, flatten, readNote, toggleGlyph, writePgn } from '../static/js/study-tree.js';

const core = await loadCore();
const rules = { call(req) { const r = core.call(req); if (!r.ok) throw new Error(r.error); return r; } };

assert.equal(actionId('r', '(0T1)e2e4 (1T1)d2d4'), actionId('r', '(1T1)d2d4  (0T1)e2e4'), 'the moves in another order: the same action');
assert.notEqual(actionId('r', '(0T1)e2e4'), actionId('a', '(0T1)e2e4'));
assert.match(actionId('r', 'x'), /^[0-9a-z]{6,16}$/);
assert.deepEqual(toggleGlyph([1, 32], 3), [3, 32]);
assert.deepEqual(toggleGlyph([3, 32], 3), [32]);
assert.deepEqual(toggleGlyph([3, 14], 146), [3, 14, 146]);

/** Play `lans` one after another from `node`; the last answer. */
const play = (node, ...lans) => { let r; for (const lan of lans) { r = rules.call({ cmd: 'play', node, lan }); node = r.node; } return r; };
rules.call({ cmd: 'new', position: 'Standard - Turn Zero' });
const view = rules.call({ cmd: 'view', node: 0, draft: [] }).view;
let r = play(0, '(0T1)e2e4');
const n1 = r.node;
const n2 = play(n1, '(0T1)e7e5').node;
play(n2, '(0T2)g1f3');
play(n1, '(0T1)d7d5');
r = play(0, '(0T1)d2d4');
r = rules.call({ cmd: 'comment', node: n1, text: '[%nags 1,14] Best {by} test' });
const flat = flatten(r.tree.nodes);
assert.equal(Object.keys(flat).length, 6);
assert.equal(flat.r.k.length, 2);
const id1 = flat.r.k[0];
assert.deepEqual(flat[id1].g, [1, 14]);

// The same tree built again, from its start position's text.
rules.call({ cmd: 'new', position: view.position });
let built = buildTree(rules, flat);
assert.equal(built.dropped, 0);
const plain = (f) => Object.fromEntries(Object.entries(f).map(([k, { p, l, k: kids, f: force }]) => [k, { p, l, k: kids, f: force }]));
assert.deepEqual(plain(flatten(built.tree.nodes)), plain(flat));
assert.deepEqual([...built.ids.values()].sort(), Object.keys(flat).sort());

// An action that cannot be played goes with all after it; the rest stays.
const broken = structuredClone(flat);
broken[broken[id1].k[0]].l = '(0T1)a1a8';
rules.call({ cmd: 'new', position: view.position });
built = buildTree(rules, broken);
assert.equal(built.dropped, 2);
assert.equal(built.ids.size, 4);

// Changes: only what differs, and applying them gives the tree.
assert.deepEqual(diffTrees(flat, flat), []);
const now = structuredClone(flat);
const gone = now[id1].k.shift();
for (const k of [gone, ...now[gone].k]) delete now[k];
now.r.k.reverse();
now.newone = { p: 'r', l: 'x', k: ['newtwo'] };
now.newtwo = { p: 'newone', l: 'y', k: [], f: 1 };
now.r.k.push('newone');
const ops = diffTrees(flat, now);
assert.deepEqual(ops.map((o) => o.t), ['del', 'add', 'order', 'force']);
assert.equal(ops[0].i, gone);
assert.deepEqual(ops[1].n.map((x) => x.i), ['newone', 'newtwo']);

const done = applyOps(flat, ops);
assert.deepEqual(plain(done), plain(now));
assert.equal(Object.keys(flat).length, 6, 'the tree given is left as it was');
let noted = applyOps(flat, [{ t: 'comment', i: 'r', text: ' a ' }, { t: 'glyphs', i: id1, g: [] }], { id: 'me', name: 'Me' });
noted = applyOps(noted, [{ t: 'comment', i: 'r', text: 'b' }], { id: 'me', name: 'Me' });
assert.deepEqual(noted.r.c, [{ u: 'me', n: 'Me', t: 'b' }]);
assert.equal(noted[id1].g, undefined);
const cleared = applyOps(noted, [{ t: 'clear', what: 'lines' }, { t: 'clear', what: 'notes' }]);
assert.equal(Object.keys(cleared).length, 4);
assert.equal(cleared.r.c, undefined);

// 5dpgn: out with every variation, comment, glyph and drawing, and read back the same.
rules.call({ cmd: 'new', position: view.position });
built = buildTree(rules, flat);
const s = { squares: [{ l: 0, v: 2, x: 4, y: 3 }], arrows: [{ from: { l: 0, v: 2, x: 4, y: 3 }, to: { l: -1, v: 3, x: 4, y: 4 } }] };
const notes = { r: { c: [{ t: 'The start' }] }, [id1]: { g: [1, 14], c: [{ t: 'Best {by} test', n: 'A' }], s }, [flat.r.k[1]]: { g: [6], c: [{ t: 'x', n: 'A' }, { t: 'y', n: 'B' }] } };
const head = rules.call({ cmd: 'export', headers: [] }).pgn.split('\n').filter((l) => l.startsWith('[')).join('\n');
const pgn = writePgn({ nodes: built.tree.nodes, noteOf: (n) => notes[built.ids.get(n)], tags: [['White', 'A "B"'], ['Black', '']], head });
r = rules.call({ cmd: 'load', text: pgn });
assert.deepEqual(r.meta.warnings || [], []);
const back = flatten(r.tree.nodes);
assert.deepEqual(plain(back), plain(flat), pgn);
assert.deepEqual(back[id1].s, s);
assert.deepEqual(back[id1].g, [1, 14]);
assert.equal(back[id1].c[0].t, 'Best (by) test');
assert.equal(back[flat.r.k[1]].c[0].t, 'A: x / B: y');
assert.equal(back.r.c[0].t, 'The start');
const bare = writePgn({ nodes: built.tree.nodes, noteOf: (n) => notes[built.ids.get(n)], head, notes: false });
assert.ok(!/[{(][^)]*[%]/.test(bare) && !bare.includes('Best'));
assert.equal(rules.call({ cmd: 'load', text: bare }).meta.actions, 3);
assert.deepEqual(readNote('plain'), { t: 'plain' });

// A position where Black moves first.
rules.call({ cmd: 'new', position: 'Standard' });
r = play(0, '(0T1)e2e4');
const black = rules.call({ cmd: 'view', node: r.node, draft: [] }).view;
const { positionFromView } = await import('../static/js/position.js');
r = rules.call({ cmd: 'new', position: positionFromView(black) });
play(0, '(0T1)e7e5');
r = play(0, '(0T1)d7d5');
const flatB = flatten(r.tree.nodes);
const headB = rules.call({ cmd: 'export', headers: [] }).pgn.split('\n').filter((l) => l.startsWith('[')).join('\n');
const pgnB = writePgn({ nodes: r.tree.nodes, head: headB });
assert.deepEqual(plain(flatten(rules.call({ cmd: 'load', text: pgnB }).tree.nodes)), plain(flatB), pgnB);
console.log('study trees: ok');
process.exit(0);
