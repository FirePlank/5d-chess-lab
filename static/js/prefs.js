// Display and input preferences (the Settings dialog), remembered in the browser. The move
// notation options are in notation.js.
import { store } from './util.js';

const DEFAULTS = {
  // Boards slide in and out as an action adds or removes them, and the camera glides to follow.
  animations: true,
  // How far (px) the pointer must move with a button down before it pans (or draws an arrow):
  // below that it is a click.
  dragThreshold: 5,
  // On the analysis board, turn the board to the side to move whenever the position changes.
  autoFlip: false,
  // Drawn arrows and highlights stay through clicks, selections and moves (as infinitechess.org's
  // "Lingering annotations"); a click on empty space clears them. Off: any click clears them.
  lingeringMarks: false,
  // The multiverse in perspective (as the 5D Chess app's): boards standing on a floor, moves
  // through time arcing between them (board-persp.js). V or the board's 3D button.
  perspective: false,
};

const RANGE = { dragThreshold: [0, 24] };

export const prefs = { ...DEFAULTS, ...(store('prefs') || {}) };
for (const [k, [lo, hi]] of Object.entries(RANGE)) {
  const v = Number(prefs[k]);
  prefs[k] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULTS[k];
}

/** Change a preference, remember it, and tell the pages. */
export function setPref(key, value) {
  const range = RANGE[key];
  prefs[key] = typeof DEFAULTS[key] === 'boolean' ? !!value
    : range ? Math.min(range[1], Math.max(range[0], Number(value) || 0)) : value;
  store('prefs', prefs);
  window.dispatchEvent(new Event('prefs-change'));
}

/**
 * A game's display mode, chosen in its game options ({mode: 'blindfold', peeks}), kept in this
 * browser by game id (the server knows nothing of it: Kairos plays normal 5D chess). The last
 * 50 games are kept.
 */
export function gameView(id) {
  const all = store('gameViews') || {};
  return (id && all[id]) || null;
}

/** Remember game `id`'s display mode (null forgets it). */
export function setGameView(id, entry) {
  if (!id) return;
  const all = store('gameViews') || {};
  delete all[id];
  if (entry) all[id] = entry;
  const ids = Object.keys(all);
  for (const k of ids.slice(0, Math.max(0, ids.length - 50))) delete all[k];
  store('gameViews', all);
}

/** Switch the perspective view on or off (every board page: the V key and the board's 3D button). */
export function togglePerspective() {
  setPref('perspective', !prefs.perspective);
}
