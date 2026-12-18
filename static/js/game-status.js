// A standard 5D position's state (the rules' view `v`): whether the game is over, and the
// status line under the board that every page shows (analysis, play, online, practice, puzzles).
import { $ } from './util.js';

/** The view states that end the game. */
const OVER = new Set(['checkmate', 'stalemate', 'exiled-white', 'exiled-black', 'repetition']);

/** Whether view `v` is a finished game. */
export const isOver = (v) => OVER.has(v.status);

/** The status line's text and class ('over', 'check' or '') for view `v`. */
export function statusText(v, { present = true } = {}) {
  if (v.status === 'checkmate') return { text: `Checkmate · ${v.player ? 'White' : 'Black'} wins`, cls: 'over' };
  if (v.status === 'stalemate') return { text: 'Stalemate · draw', cls: 'over' };
  if (v.status === 'repetition') return { text: 'Draw · the position has come round seven times', cls: 'over' };
  if (v.status === 'exiled-white' || v.status === 'exiled-black') {
    return { text: `Stalemate · exiled kings · ${v.status === 'exiled-white' ? 'Black' : 'White'} wins`, cls: 'over' };
  }
  const check = v.checks.length > 0;
  return { text: `${present ? `T${v.present} · ` : ''}${v.player ? 'Black' : 'White'} to move${check ? ' · in check' : ''}`, cls: check ? 'check' : '' };
}

/** Show view `v` in the status line (#status-chip); null clears it. */
export function showStatus(v, opts) {
  const chip = $('#status-chip');
  chip.className = 'status-line';
  if (!v) { chip.textContent = ''; return; }
  const { text, cls } = statusText(v, opts);
  chip.textContent = text;
  if (cls) chip.classList.add(cls);
}
