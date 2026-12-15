// The rule variants: one entry each. Adding a variant is a ruleset file (variants/<id>/ruleset.js
// exporting the ruleset as `ruleset` or by its id, and `meta`) and one line here; the page, the
// board, the game table, the records and the viewer are shared. See docs/design/rule_variants.md.

export const VARIANTS = [
  { id: 'four', path: './four/ruleset.js', tags: ['4 players', 'Teams', 'Kairos', 'Online'] },
  { id: 'duck', path: './duck/ruleset.js', tags: ['2 players', 'Kairos', 'Online'] },
  { id: 'fog', path: './fog/ruleset.js', tags: ['2 players', 'Hidden info', 'Online'] },
  { id: 'koth', path: './koth/ruleset.js', tags: ['2 players', 'Online'] },
  { id: 'atomic', path: './atomic/ruleset.js', tags: ['2 players', 'Kairos', 'Online'] },
  { id: 'crazyhouse', path: './crazyhouse/ruleset.js', tags: ['2 players', 'Drops', 'Online'] },
  { id: 'handbrain', path: './handbrain/ruleset.js', tags: ['4 players', 'Teams', 'Kairos', 'Online'] },
  { id: 'bughouse', path: './bughouse/ruleset.js', tags: ['4 players', 'Teams', 'Drops', 'Online'] },
  { id: 'spell', path: './spell/ruleset.js', tags: ['2 players', 'Spells', 'Online'] },
  { id: 'hex', path: './hex/ruleset.js', tags: ['2 players', 'Hexagons', 'Kairos', 'Online'] },
  { id: 'drawback', path: './drawback/ruleset.js', tags: ['2 players', 'Hidden info', 'Online'] },
];

const loaded = new Map();

/** A variant's {ruleset, meta, tags}, loaded once (null if its module fails to load). */
export async function loadVariant(id) {
  const v = VARIANTS.find((x) => x.id === id);
  if (!v) return null;
  if (!loaded.has(id)) {
    loaded.set(id, import(v.path).then((m) => ({ id, ruleset: m.ruleset || m[id], meta: m.meta, tags: v.tags }))
      .catch((e) => { console.warn(`variant ${id}:`, e); return null; }));
  }
  return loaded.get(id);
}

export async function loadAll() {
  return (await Promise.all(VARIANTS.map((v) => loadVariant(v.id)))).filter(Boolean);
}
