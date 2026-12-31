// Every method the site's scripts call on themselves (this.name(...), super.name(...)) exists in
// that script, or in one it imports or that imports it (a base class, a mixin). A rename that
// missed its callers left the variant games' move list and arrow buttons dead: such a call only
// fails once someone clicks. Run: node tests/methods.mjs
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../static/js/', import.meta.url);
const files = readdirSync(root, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => f.endsWith('.js'));
const scripts = new Map(files.map((f) => {
  const text = readFileSync(new URL(f, root), 'utf8').replaceAll('\r', '');
  const names = new Set(Object.getOwnPropertyNames(Object.prototype));
  // Methods, properties given a value, keys of objects, and what Object.assign puts on `this`.
  for (const m of text.matchAll(/^\s*(?:static |async |get |set |\*)*([\w$]+)\s*\([^;\n]*\)\s*\{/gm)) names.add(m[1]);
  for (const m of text.matchAll(/this\.([\w$]+)\s*(?:\|\||\?\?|&&)?=(?!=)/g)) names.add(m[1]);
  for (const m of text.matchAll(/([\w$]+)\s*:/g)) names.add(m[1]);
  for (const m of text.matchAll(/Object\.assign\(this, \{([^}]*)\}/g)) for (const k of m[1].split(',')) names.add(k.trim());
  const imports = [...text.matchAll(/(?:from|import\()\s*'(\.[^']+\.js)'/g)].map((m) => new URL(m[1], new URL(f, root)).href.slice(root.href.length));
  return [f, { text, names, near: new Set([f, ...imports]) }];
}));
for (const [f, s] of scripts) for (const o of [...s.near]) scripts.get(o)?.near.add(f);

// Hooks other scripts put on an object (board.onMarks = ...).
const hooks = new Set([...scripts.values()].flatMap((s) => [...s.text.matchAll(/\.(on[A-Z][\w$]*) = /g)].map((m) => m[1])));
// Classes made around another (variants/bughouse.js around online.js's, itself around table.js's).
for (const [f, base] of [['variants/bughouse.js', 'variants/table.js'], ['variants/handbrain.js', 'variants/table.js']]) scripts.get(f).near.add(base);

const missing = [];
for (const [f, s] of scripts) {
  s.text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/\b(?:this|super)\.([\w$]+)\(/g)) {
      if (!hooks.has(m[1]) && ![...s.near].some((o) => scripts.get(o)?.names.has(m[1]))) missing.push(`${f}:${i + 1} ${m[0]}…)`);
    }
  });
}
if (missing.length) {
  console.error(`calls to methods that do not exist:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}
console.log(`methods: ok (${files.length} files)`);
