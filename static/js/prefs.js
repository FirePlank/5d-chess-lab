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
  // The board's view: false (flat, from above), 'parallel' or 'history' (the 5D Chess app's 3D
  // views: board-persp.js). V or the board's view button cycles them. (null, not false: setPref
  // keeps a boolean default's values boolean.)
  perspective: null,
  // Board coordinates, as lichess's "Board coordinates": 'inside' (file letters along each
  // board's bottom, rank numbers down its right edge), 'all' (every square named) or 'none'.
  coords: 'inside',
};

const CHOICES = { coords: ['none', 'inside', 'all'] };

const RANGE = { dragThreshold: [0, 24] };

export const prefs = { ...DEFAULTS, ...(store('prefs') || {}) };
for (const [k, [lo, hi]] of Object.entries(RANGE)) {
  const v = Number(prefs[k]);
  prefs[k] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULTS[k];
}
for (const [k, ok] of Object.entries(CHOICES)) if (!ok.includes(prefs[k])) prefs[k] = DEFAULTS[k];

/** Change a preference, remember it, and tell the pages. */
export function setPref(key, value) {
  const range = RANGE[key];
  prefs[key] = typeof DEFAULTS[key] === 'boolean' ? !!value
    : range ? Math.min(range[1], Math.max(range[0], Number(value) || 0))
    : CHOICES[key] && !CHOICES[key].includes(value) ? DEFAULTS[key] : value;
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

/** The board views in the order V and the view button cycle them, and their names. */
export const BOARD_VIEWS = [[false, 'Flat'], ['parallel', 'Parallel'], ['history', 'History']];

/** The view shown now: [value, name]. */
export function boardView() {
  const p = prefs.perspective === true ? 'parallel' : prefs.perspective;
  return BOARD_VIEWS.find(([v]) => v === p) || BOARD_VIEWS[0];
}

/** The next view: flat, Parallel (timelines one behind another), History (turns one behind another). */
export function togglePerspective() {
  const i = BOARD_VIEWS.indexOf(boardView());
  setPref('perspective', BOARD_VIEWS[(i + 1) % BOARD_VIEWS.length][0]);
}

/** The view button's title: the view shown and the next. */
export function boardViewTitle() {
  const i = BOARD_VIEWS.indexOf(boardView());
  return `View: ${BOARD_VIEWS[i][1]} · V for ${BOARD_VIEWS[(i + 1) % BOARD_VIEWS.length][1]}`;
}
