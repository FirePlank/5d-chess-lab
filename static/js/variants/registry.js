// The rule variants: one entry each. Adding a variant is a ruleset file (variants/<id>/ruleset.js
// exporting the ruleset as `ruleset` or by its id, and `meta`) and one line here; the page, the
// board, the game table, the records and the viewer are shared. See docs/design/rule_variants.md.

export const VARIANTS = [
  { id: 'four', load: () => import('./four/ruleset.js'), tags: ['4 players', 'Teams', 'Engine', 'Online'] },
  { id: 'duck', load: () => import('./duck/ruleset.js'), tags: ['2 players', 'Engine', 'Online'] },
  { id: 'fog', load: () => import('./fog/ruleset.js'), tags: ['2 players', 'Hidden info', 'Online'] },
  { id: 'atomic', load: () => import('./atomic/ruleset.js'), tags: ['2 players', 'Engine', 'Online'] },
  { id: 'crazyhouse', load: () => import('./crazyhouse/ruleset.js'), tags: ['2 players', 'Drops', 'Online'] },
  { id: 'handbrain', load: () => import('./handbrain/ruleset.js'), tags: ['4 players', 'Teams', 'Engine', 'Online'] },
  { id: 'bughouse', load: () => import('./bughouse/ruleset.js'), tags: ['4 players', 'Teams', 'Drops', 'Online'] },
  { id: 'spell', load: () => import('./spell/ruleset.js'), tags: ['2 players', 'Spells', 'Online'] },
  { id: 'hex', load: () => import('./hex/ruleset.js'), tags: ['2 players', 'Hexagons', 'Engine', 'Online'] },
  { id: 'cube', load: () => import('./cube/ruleset.js'), tags: ['2 players', '3D boards', 'Online'] },
  { id: 'drawback', load: () => import('./drawback/ruleset.js'), tags: ['2 players', 'Hidden info', 'Online'] },
];

const loaded = new Map();

/** A variant's {ruleset, meta, tags}, loaded once (null if its module fails to load). */
export async function loadVariant(id) {
  const v = VARIANTS.find((x) => x.id === id);
  if (!v) return null;
  if (!loaded.has(id)) {
    loaded.set(id, v.load().then((m) => ({ id, ruleset: m.ruleset || m[id], meta: m.meta, tags: v.tags }))
      .catch((e) => { console.warn(`variant ${id}:`, e); loaded.delete(id); return null; }));
  }
  return loaded.get(id);
}

export async function loadAll() {
  return (await Promise.all(VARIANTS.map((v) => loadVariant(v.id)))).filter(Boolean);
}
