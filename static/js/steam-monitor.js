import { positionKey } from './fairplay.js';

export const actionKey = async (action) => {
  const data = action.split('submit')[0].trim().split(/\s+/).sort().join(' ');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(hash, 0, 16), (v) => v.toString(16).padStart(2, '0')).join('');
};

// One request per group of completed searches. A single search keeps its first
// and latest recommendation in each batch, with at most eight reports in all.
let guest,
  timer,
  pausedUntil = 0;
const pending = new Map();
async function flush() {
  clearTimeout(timer);
  timer = null;
  const batch = [...pending.values()];
  pending.clear();
  if (!batch.length || Date.now() < pausedUntil) return;
  try {
    const rows = [];
    for (const { state, first, last } of batch) {
      if (state.owner !== state.identity()) continue;
      for (const r of first === last ? [first] : [first, last]) {
        if (state.count >= 8) break;
        state.count++;
        rows.push(r);
      }
    }
    if (rows.length && !(await batch[0].state.query('steam_batch', { p_rows: rows }))) pausedUntil = Date.now() + 60000;
  } catch {
    /* Offline searches must not interrupt analysis. */
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void flush();
  });
}
export function trackOutput(search, view, info, query, version, identity = () => null) {
  if (!view || !info?.pv || !(info.depth > 0) || info.bound || !crypto.randomUUID || Date.now() < pausedUntil) return;
  const state = (search.monitor ??= {
    id: crypto.randomUUID(),
    count: 0,
    depth: 0,
    query,
    identity,
    owner: identity(),
    pos: positionKey(view),
  });
  if (info.depth <= state.depth || state.count >= 8 || state.owner !== identity()) return;
  state.depth = info.depth;
  guest ??= crypto.randomUUID();
  const ms = Math.min(86400000, Math.max(0, Math.round(performance.now() - search.started)));
  Promise.all([state.pos, actionKey(info.pv)])
    .then(([pos, choice]) => {
      const row = { sid: state.id, guest, pos, choice, depth: info.depth, ms, version: version || 'unknown' };
      const item = pending.get(state.id);
      if (!item) pending.set(state.id, { state, first: row, last: row });
      else if (row.depth > item.last.depth) item.last = row;
      else if (row.depth < item.first.depth) item.first = row;
      if (pending.size >= 12) void flush();
      else timer ??= setTimeout(flush, 5000);
    })
    .catch(() => {});
}
