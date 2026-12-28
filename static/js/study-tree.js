// A study chapter's tree as the server keeps it (supabase/migrations: studies), and what the page
// does with it: the ids of actions, the glyphs, what changed between two trees, building it in the
// rules core, and writing it as 5dpgn. No page code: the tests load it in node.
//
// The tree is flat: {r: {k: [ids]}, <id>: {p, l, k, f, c, g, s, h, d}} (p parent, l the action's
// moves, k continuations, f shown as a variation though first, c comments, g glyphs, s drawings,
// h a lesson's hint, d its answer to other moves).

/** Glyphs by group, as lichess's (PGN's NAG numbers): one on the move, one on the position, any observations. */
export const GLYPHS = {
  move: [[1, '!', 'Good move'], [2, '?', 'Mistake'], [3, '!!', 'Brilliant move'], [4, '??', 'Blunder'],
    [5, '!?', 'Interesting move'], [6, '?!', 'Dubious move'], [7, '□', 'Only move'], [22, '⨀', 'Zugzwang']],
  position: [[10, '=', 'Equal position'], [13, '∞', 'Unclear position'], [14, '⩲', 'White is slightly better'], [15, '⩱', 'Black is slightly better'],
    [16, '±', 'White is better'], [17, '∓', 'Black is better'], [18, '+−', 'White is winning'], [19, '−+', 'Black is winning']],
  observation: [[146, 'N', 'Novelty'], [32, '↑↑', 'Development'], [36, '↑', 'Initiative'], [40, '→', 'Attack'],
    [132, '⇆', 'Counterplay'], [138, '⊕', 'Time trouble'], [44, '=∞', 'With compensation'], [140, '∆', 'With the idea']],
};
const GROUP = new Map(), SYMBOL = new Map(), NAME = new Map(), ORDER = new Map();
for (const [group, list] of Object.entries(GLYPHS)) for (const [id, symbol, name] of list) { GROUP.set(id, group); SYMBOL.set(id, symbol); NAME.set(id, name); ORDER.set(id, ORDER.size); }

export const glyphSymbol = (id) => SYMBOL.get(id) || '';
export const glyphName = (id) => NAME.get(id) || '';
/** Glyphs in the order they are written: the move's, the position's, observations. */
export const sortGlyphs = (list) => (list || []).filter((g) => GROUP.has(g)).sort((a, b) => ORDER.get(a) - ORDER.get(b));

/** `list` with glyph `id` put on or taken off; a move or position glyph replaces the one there. */
export function toggleGlyph(list, id) {
  const cur = list || [];
  if (cur.includes(id)) return cur.filter((g) => g !== id);
  const group = GROUP.get(id);
  return sortGlyphs([...(group === 'observation' ? cur : cur.filter((g) => GROUP.get(g) !== group)), id]);
}

/**
 * The id of the action with moves `lan` after the action `parent`: the same wherever and by
 * whomever it is played, in whatever order its moves were made (53 bits: cyrb53).
 */
export function actionId(parent, lan) {
  const s = `${parent}|${(lan || '').trim().split(/\s+/).sort().join(' ')}`;
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0');
}

/** The ids from the start to `id` (without the start). */
export function pathOf(tree, id) {
  const out = [];
  for (let c = id; c && c !== 'r' && tree[c]; c = tree[c].p) out.unshift(c);
  return out;
}

/**
 * What the server must be told to go from `base` to `now` (both {id: {p, l, k, f}}): the actions
 * added (parents first), removed (the first of each line), put in another order, and forced.
 */
export function diffTrees(base, now) {
  const ops = [], added = [];
  const walk = (id) => {
    for (const k of now[id].k) {
      if (!base[k]) added.push({ i: k, p: id, l: now[k].l });
      walk(k);
    }
  };
  walk('r');
  for (const id of Object.keys(base)) if (id !== 'r' && !now[id] && now[base[id].p]) ops.push({ t: 'del', i: id });
  if (added.length) ops.push({ t: 'add', n: added });
  const extra = {};
  for (const a of added) (extra[a.p] ||= []).push(a.i);
  for (const id of Object.keys(now)) {
    const kept = base[id] ? base[id].k.filter((k) => now[k] && now[k].p === id) : [];
    const server = [...kept, ...(extra[id] || [])];
    if (server.join() !== now[id].k.join()) ops.push({ t: 'order', i: id, k: now[id].k });
    if (!!now[id].f !== !!(base[id] && base[id].f)) ops.push({ t: 'force', i: id, on: !!now[id].f });
  }
  return ops;
}

/**
 * Build `flat` from the root of the game in the rules core (`rules`, just started at the chapter's
 * position). Returns {tree, ids: core node -> id, dropped: how many actions could not be played}.
 */
export function buildTree(rules, flat) {
  let tree = rules.call({ cmd: 'tree' }).tree;
  const ids = new Map([[0, 'r']]);
  let dropped = 0;
  // Each line in one call, down its first continuations; then its variations the same way.
  const todo = [[0, 'r']];
  const below = (id) => 1 + ((flat[id] && flat[id].k) || []).reduce((n, k) => n + below(k), 0);
  const line = (node, id) => {
    const chain = [];
    for (let c = id; c && flat[c]; c = flat[c].k[0]) chain.push(c);
    let last = node;
    const take = (n, sid) => { last = n; ids.set(n, sid); };
    try {
      const r = rules.call({ cmd: 'play_line', node, line: chain.map((c) => flat[c].l).join(' submit ') + ' submit' });
      tree = r.tree;
      const path = [];
      for (let c = r.node; c !== node; c = tree.nodes[c].parent) path.unshift(c);
      path.forEach((n, i) => take(n, chain[i]));
    } catch (e) {
      // One of them is not legal here: up to it, one by one.
      for (const c of chain) {
        try {
          const r = rules.call({ cmd: 'play', node: last, lan: flat[c].l });
          tree = r.tree;
          take(r.node, c);
        } catch (err) { dropped += below(c); break; }
      }
      tree = rules.call({ cmd: 'tree' }).tree;
    }
    for (let n = last; n !== node; n = tree.nodes[n].parent) todo.push([n, ids.get(n)]);
  };
  const seen = new Set();
  if (flat.r.k.length) line(0, flat.r.k[0]);
  while (todo.length) {
    const [node, id] = todo.shift();
    if (seen.has(node)) continue;
    seen.add(node);
    for (const k of flat[id].k.slice(1)) line(node, k);
  }
  return { tree, ids, dropped };
}

// ---------------------------------------------------------------- 5dpgn
const tag = (name, value) => `[${name} "${String(value).replace(/["\\\]\n]/g, ' ')}"]`;
/** Comment text that a 5dpgn reader takes back whole: braces must pair up, so none are kept. */
const plain = (t) => t.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\[%/g, '[ %');

/**
 * 5dpgn of a chapter: `nodes` the core's tree (with `san`), `noteOf(node id)` its {c, g, s},
 * `tags` [[name, value]], `head` the core's own header lines (board, mode, start boards).
 * Every comment, glyph, drawing and variation is in it; a bare one (`notes` false) has the main
 * line alone. Glyphs and drawings are also written in the comments ([%nags], [%marks]), which is
 * where reading it back finds them.
 */
export function writePgn({ nodes, noteOf = () => null, tags = [], head = '', result = '', notes = true }) {
  // Counted from the start position, whoever moves first there (as the core's own export).
  const label = (n) => (n.ply % 2 ? `${(n.ply + 1) / 2}. ` : '/ ');
  const noteText = (id) => {
    const o = notes && noteOf(id);
    if (!o) return '';
    const meta = [];
    if (o.g && o.g.length) meta.push(`[%nags ${o.g.join(',')}]`);
    if (o.s) {
      const sq = (q) => `${q.l}.${q.v}.${q.x}.${q.y}`;
      const list = [...(o.s.squares || []).map(sq), ...(o.s.arrows || []).map((a) => `${sq(a.from)}-${sq(a.to)}`)];
      if (list.length) meta.push(`[%marks ${list.join(',')}]`);
    }
    const parts = (o.c || []).map((c) => plain(o.c.length > 1 && c.n ? `${c.n}: ${c.t}` : c.t));
    if (!meta.length && !parts.length) return '';
    return ` {${[...meta, parts.join(' / ')].filter(Boolean).join(' ')}}`;
  };
  const move = (id) => {
    const n = nodes[id], o = notes && noteOf(id);
    const mark = ((o && o.g) || []).filter((g) => g <= 6).map(glyphSymbol)[0] || '';
    return `${label(n)}${n.san || n.lan}${mark}${noteText(id)}`;
  };
  // In 5dpgn a variation comes before the move it replaces.
  const line = (from) => {
    const out = [];
    for (let id = from; nodes[id].children.length; id = nodes[id].children[0]) {
      const [main, ...rest] = nodes[id].children;
      if (notes) for (const v of rest) out.push(`(${[move(v), ...line(v)].join(' ')})`);
      out.push(move(main));
    }
    return out;
  };
  const top = [...tags.filter(([, v]) => v).map(([k, v]) => tag(k, v)), head.trim()].filter(Boolean).join('\n');
  return `${top}\n\n${[noteText(0).trim(), ...line(0), result].filter(Boolean).join(' ')}\n`;
}

/** What a comment read from a 5dpgn holds: {t: its text, g: glyphs, s: drawings}. */
export function readNote(text) {
  const out = {};
  let t = text;
  t = t.replace(/\[%nags ([\d,]+)\]/g, (_, l) => { out.g = sortGlyphs(l.split(',').map(Number)); return ''; });
  t = t.replace(/\[%marks ([-\d.,]+)\]/g, (_, l) => {
    const squares = [], arrows = [];
    for (const m of l.split(',')) {
      const n = /^(-?\d+)\.(-?\d+)\.(\d+)\.(\d+)(?:-(-?\d+)\.(-?\d+)\.(\d+)\.(\d+))?$/.exec(m);
      if (!n) continue;
      const a = { l: +n[1], v: +n[2], x: +n[3], y: +n[4] };
      if (n[5] == null) squares.push(a);
      else arrows.push({ from: a, to: { l: +n[5], v: +n[6], x: +n[7], y: +n[8] } });
    }
    if (squares.length || arrows.length) out.s = { squares, arrows };
    return '';
  });
  t = t.trim();
  if (t) out.t = t;
  return out;
}

/** The flat tree of a game in the rules core (its `nodes`), with the comments written in its record. */
export function flatten(nodes, forced = new Set()) {
  const flat = {};
  const walk = (id, sid) => {
    const n = nodes[id];
    const kids = n.children.map((c) => [c, actionId(sid, nodes[c].lan)]);
    const o = flat[sid] = { k: [...new Set(kids.map(([, k]) => k))] };
    if (n.comments && n.comments.length) {
      const note = readNote(n.comments.join(' '));
      if (note.g && note.g.length) o.g = note.g;
      if (note.s) o.s = note.s;
      if (note.t) o.c = [{ t: note.t }];
    }
    for (const [c, k] of kids) {
      if (flat[k]) continue;
      walk(c, k);
      flat[k].p = sid;
      flat[k].l = nodes[c].lan;
      if (forced.has(c)) flat[k].f = 1;
    }
  };
  walk(0, 'r');
  return flat;
}

const NOTE_KEYS = ['c', 'g', 's', 'h', 'd'];
/** Only the notes of a node: {c, g, s, h, d}. */
export const notesOf = (o) => Object.fromEntries(NOTE_KEYS.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
/** Node `o` with its notes replaced by `notes`. */
export function withNotes(o, notes) {
  const out = { ...o };
  for (const k of NOTE_KEYS) { if (notes && notes[k] != null) out[k] = notes[k]; else delete out[k]; }
  return out;
}

/** Every id from `id` on, `id` included. */
export function below(tree, id) {
  const out = [];
  const todo = [id];
  while (todo.length) { const x = todo.pop(); if (!tree[x]) continue; out.push(x); todo.push(...tree[x].k); }
  return out;
}

/**
 * `tree` after `ops`, as the server's study_op makes it (the database's study_change); a change
 * to an action that is gone does nothing. `me` ({id, name}) writes the comments. `tree` stays.
 */
export function applyOps(tree, ops, me = null) {
  const t = { ...tree };
  for (const op of ops) {
    const id = op.i, n = t[id];
    if (op.t === 'add') {
      for (const a of op.n) {
        if (t[a.i] || !t[a.p]) continue;
        t[a.p] = { ...t[a.p], k: [...t[a.p].k, a.i] };
        t[a.i] = { p: a.p, l: a.l, k: [] };
      }
    } else if (op.t === 'clear') {
      if (op.what === 'notes') for (const k of Object.keys(t)) { const { c, g, s, ...rest } = t[k]; t[k] = rest; }
      else {
        for (const k of Object.keys(t)) { const { f, ...rest } = t[k]; t[k] = { ...rest, k: rest.k.slice(0, 1) }; }
        const kept = new Set(below(t, 'r'));
        for (const k of Object.keys(t)) if (!kept.has(k)) delete t[k];
      }
    } else if (!n) continue;
    else if (op.t === 'del') {
      if (id === 'r') continue;
      for (const k of below(t, id)) delete t[k];
      if (t[n.p]) t[n.p] = { ...t[n.p], k: t[n.p].k.filter((k) => k !== id) };
    } else if (op.t === 'order') {
      const first = op.k.filter((k) => n.k.includes(k));
      t[id] = { ...n, k: [...first, ...n.k.filter((k) => !first.includes(k))] };
    } else if (op.t === 'force') {
      const { f, ...rest } = n;
      t[id] = op.on ? { ...rest, f: 1 } : rest;
    } else if (op.t === 'comment') {
      const text = (op.text || '').trim(), old = n.c || [];
      const c = !text ? old.filter((x) => x.u !== me.id)
        : old.some((x) => x.u === me.id) ? old.map((x) => (x.u === me.id ? { ...x, t: text } : x)) : [...old, { u: me.id, n: me.name, t: text }];
      t[id] = withNotes(n, { ...notesOf(n), c: c.length ? c : null });
    } else if (op.t === 'uncomment') {
      const c = (n.c || []).filter((x) => x.i !== op.c);
      t[id] = withNotes(n, { ...notesOf(n), c: c.length ? c : null });
    } else if (op.t === 'glyphs') t[id] = withNotes(n, { ...notesOf(n), g: op.g.length ? op.g : null });
    else if (op.t === 'marks') t[id] = withNotes(n, { ...notesOf(n), s: op.s });
    else if (op.t === 'lesson') t[id] = withNotes(n, { ...notesOf(n), h: op.h || null, d: op.d || null });
  }
  return t;
}
