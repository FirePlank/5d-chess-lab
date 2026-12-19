import { positionKey } from './fairplay.js';

export const actionKey = async (action) => {
  const data = action.split('submit')[0].trim().split(/\s+/).sort().join(' ');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(hash, 0, 16), (v) => v.toString(16).padStart(2, '0')).join('');
};

// The tab has a fresh random identifier. Only a per-window pseudonym reaches storage.
let guest,
  activeUntil = 0,
  inactiveUntil = 0,
  pending;
async function active(query) {
  if (Date.now() < inactiveUntil) return false;
  if (Date.now() < activeUntil) return true;
  pending ??= query('steam_active', {})
    .then((on) => {
      const notice = document.querySelector('#steam-notice');
      if (notice) notice.hidden = !on;
      if (on) activeUntil = Date.now() + 15000;
      else inactiveUntil = Date.now() + 15000;
      return on;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
export function trackOutput(search, view, info, query, version) {
  if (!view || !info?.pv || !(info.depth > 0) || info.bound || !crypto.randomUUID) return;
  const state = (search.monitor ??= { id: crypto.randomUUID(), count: 0, last: 0, depth: 0 });
  if (info.depth <= state.depth || state.count >= 8) return;
  state.depth = info.depth;
  const ms = Math.min(86400000, Math.max(0, Math.round(performance.now() - search.started)));
  clearTimeout(state.timer);
  const flush = async () => {
    try {
      if (!(await active(query)) || state.count >= 8) return;
      guest ??= crypto.randomUUID();
      state.count++;
      state.last = Date.now();
      const [pos, choice] = await Promise.all([positionKey(view), actionKey(info.pv)]);
      await query('steam_search', {
        p_sid: state.id,
        p_guest: guest,
        p_pos: pos,
        p_choice: choice,
        p_depth: info.depth,
        p_ms: ms,
        p_version: version || 'unknown',
      });
    } catch {
      /* Measurement must never interrupt analysis. */
    }
  };
  if (!state.last || Date.now() - state.last >= 5000) {
    state.last = Date.now();
    void flush();
  } else state.timer = setTimeout(flush, 1200);
}
