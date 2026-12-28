// Written studies (data/studies/*.txt, format described there) as study chapters.
//   node scripts/studies.mjs <file> [out.json]    build every chapter, checking each line with the rules core
// The JSON is a list of {name, topics, description, chapters}: the chapters are as study_create takes them.
import { readFileSync, writeFileSync } from 'node:fs';
import { loadCore } from '../tests/core.mjs';
import { actionId, buildTree, flatten } from '../static/js/study-tree.js';

const NAGS = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6, '=': 10, '~': 13, '+=': 14, '=+': 15, '+/-': 16, '-/+': 17, '+-': 18, '-+': 19 };
const HEAD = '[Board "Standard - Turn Zero"]\n[Mode "5D"]\n\n';
const AUTHOR = { i: 'guide000', u: null, n: 'Theory Gang' };
const core = await loadCore();
const call = (req) => { const r = core.call(req); if (!r.ok) throw new Error(r.error); return r; };

/** A line's movetext as its actions' moves (LAN), from the start position. */
function lansOf(moves) {
  const nodes = call({ cmd: 'load', text: HEAD + moves }).tree.nodes, out = [];
  for (let n = 0; nodes[n].children.length;) { n = nodes[n].children[0]; out.push(nodes[n]); }
  const want = (moves.match(/(?<![\w)])\d+\.|\//g) || []).length;
  if (out.length !== want) throw new Error(`${out.length} of ${want} actions read: ${moves}`);
  return out;
}

/** Every board of a view as a 5DFEN position (one timeline, no moves). */
const fenOf = (view) => `size 8x8 odd fen ${view.boards.map(([l, t, c, fen]) => `[${fen}:${l}:${t}:${c ? 'b' : 'w'}]`).join(' ')}`;

/** A note in braces; `v` is the board just made (2 a turn, +1 for Black). */
function note(text, v) {
  const o = { g: [], squares: [], arrows: [] }, words = text.trim().split(/\s+/);
  while (words.length) {
    const w = words[0], sq = /^@([a-h])(\d)(?:>([a-h])(\d))?$/.exec(w);
    const at = (f, r) => ({ l: 0, v, x: f.charCodeAt(0) - 97, y: +r - 1 });
    if (NAGS[w]) o.g.push(NAGS[w]);
    else if (sq) { if (sq[3]) o.arrows.push({ from: at(sq[1], sq[2]), to: at(sq[3], sq[4]) }); else o.squares.push(at(sq[1], sq[2])); } else break;
    words.shift();
  }
  let rest = words.join(' ');
  for (const k of ['d', 'h']) { const m = rest.split(`|${k} `); if (m.length > 1) { o[k] = m[1].trim(); rest = m[0].trim(); } }
  o.t = rest;
  return o;
}

function annotate(n, text, v) {
  const o = note(text, v);
  if (o.t) n.c = [{ ...AUTHOR, t: o.t }];
  if (o.g.length) n.g = o.g;
  if (o.squares.length || o.arrows.length) n.s = { squares: o.squares, arrows: o.arrows };
  if (o.h) n.h = o.h;
  if (o.d) n.d = o.d;
}

function chapter(head, body) {
  const [name, mode, side] = head.split('|').map((x) => x.trim());
  const c = { name, mode, black: side === 'b', description: '', variant: 'Standard - Turn Zero', tags: {}, tree: { r: { k: [] } } };
  let skip = 0;
  for (const line of body) {
    if (line.startsWith('> ')) { c.description = line.slice(2); continue; }
    if (line.startsWith('start: ')) {
      const moves = line.slice(7), l = lansOf(moves);
      skip = l.length;
      c.start = fenOf(call({ cmd: 'view', node: l[l.length - 1].id, draft: [] }).view);
      continue;
    }
    // Notes, with the number of actions before each.
    const notes = [], moves = [];
    let done = 0;
    for (const part of line.split(/(\{[^}]*\})/)) {
      if (part[0] === '{') notes.push([done, part.slice(1, -1)]);
      else { moves.push(part); done += (part.match(/(?<![\w)])\d+\.|\//g) || []).length; }
    }
    if (!done) { annotate(c.tree.r, notes[0][1], 2 * (skip / 2 | 0) + 2 + skip % 2); continue; }
    const l = lansOf(moves.join('').trim()), ids = [];
    let p = 'r';
    l.forEach((n, i) => {
      if (i < skip) { ids.push('r'); return; }
      const id = actionId(p, n.lan), node = c.tree[id] ||= { p, l: n.lan, k: [] };
      if (!c.tree[p].k.includes(id)) c.tree[p].k.push(id);
      ids.push(id);
      p = id;
      node.san = n.san;
    });
    for (const [i, text] of notes) if (i > skip) {
      const n = c.tree[ids[i - 1]];
      if (n.c || n.g) throw new Error(`Noted twice in "${name}": ${text}`);
      annotate(n, text, i + 2);
    } else throw new Error(`A note on the start: ${text}`);
  }
  if (!c.start) { c.start = 'Standard - Turn Zero'; }
  for (const n of Object.values(c.tree)) delete n.san;
  return c;
}

const [file, out] = process.argv.slice(2), studies = [];
let chap = null;
const close = () => { if (chap) studies.at(-1).chapters.push(chapter(chap.head, chap.body)); chap = null; };
for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
  if (!line.trim() || line[0] === '#' && line[1] !== '#') continue;
  if (line.startsWith('=== ')) { close(); const [name, topics] = line.slice(4).split('|'); studies.push({ name: name.trim(), topics: topics.split(',').map((x) => x.trim()), description: '', chapters: [] }); }
  else if (line.startsWith('## ')) { close(); chap = { head: line.slice(3), body: [] }; }
  else if (chap) chap.body.push(line);
  else if (line.startsWith('> ')) studies.at(-1).description = line.slice(2);
}
close();
// Every chapter built again from what is saved: no action may be lost.
const rules = { call };
const leaves = [];
for (const s of studies) for (const c of s.chapters) {
  call({ cmd: 'new', position: c.start });
  const built = buildTree(rules, c.tree), n = Object.keys(c.tree).length;
  if (built.ids.size !== n) throw new Error(`"${c.name}": ${built.ids.size} of ${n} actions can be played`);
  for (const [node, id] of built.ids) leaves.push([s.name.slice(0, 25) + ' | ' + c.name.slice(0, 40), id, c.tree[id].p, c.tree[id].g || [], built.tree.nodes[node].san || 'start', call({ cmd: 'view', node, draft: [] }).view]);
}
for (const s of studies) console.log(`${s.name}: ${s.chapters.map((c) => Object.keys(c.tree).length - 1).join(' ')} actions`);
if (out) writeFileSync(out, JSON.stringify(studies));
if (process.env.LEAVES) writeFileSync(process.env.LEAVES, JSON.stringify(leaves));
