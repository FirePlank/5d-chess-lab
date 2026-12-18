// Time controls for online games and games against Kairos: the choices offered (the server
// accepts only these), labels, and the speed a time control counts as.

/** Minutes per side and increments (s), as infinitechess.org offers them; the 5D per-timeline delay. */
export const MINUTES = [...Array(20).keys()].map((i) => i + 1).concat([25, 30, 35, 40, 45, 60]);
export const INCREMENTS = [...Array(21).keys()].concat([25, 30, 35, 40, 45, 60]);
export const TL_DELAYS = [...Array(11).keys()];

/** Presets: the 5D tournament formats first (5 minutes, 3 s of delay per active timeline; 20 minutes, 5 s). */
export const PRESETS = [
  { label: '5 | 3s/TL', title: 'The 5D tournament format: 5 minutes, and each turn a delay of 3 s per active timeline', m: 5, i: 0, tl: 3 },
  { label: '20 | 5s/TL', title: 'The 5D Pogchamps format: 20 minutes, and each turn a delay of 5 s per active timeline', m: 20, i: 0, tl: 5 },
  { m: 1, i: 2, tl: 0 }, { m: 2, i: 2, tl: 0 }, { m: 3, i: 2, tl: 0 },
  { m: 8, i: 3, tl: 0 }, { m: 15, i: 5, tl: 0 }, { m: 20, i: 6, tl: 0 },
];

/** "5+3", "5 | 3s/TL", "5+2 · 3s/TL" or "∞" for {base_ms, inc_ms, delay_ms, tl_delay_ms}. */
export function tcLabel(t) {
  if (!t || t.base_ms == null) return '∞';
  const m = +(t.base_ms / 60000).toFixed(2), i = (t.inc_ms || 0) / 1000, tl = (t.tl_delay_ms || 0) / 1000, d = (t.delay_ms || 0) / 1000;
  if (tl && !i && !d) return `${m} | ${tl}s/TL`;
  return [`${m}+${i}`, d ? `${d}s delay` : '', tl ? `${tl}s/TL` : ''].filter(Boolean).join(' · ');
}

/** The full wording, for a tooltip. */
export function tcText(t) {
  if (!t || t.base_ms == null) return 'Unlimited time';
  const parts = [`${+(t.base_ms / 60000).toFixed(2)} minutes`, `${(t.inc_ms || 0) / 1000} s increment`];
  if (t.delay_ms) parts.push(`${t.delay_ms / 1000} s delay each turn`);
  if (t.tl_delay_ms) parts.push(`${t.tl_delay_ms / 1000} s delay per active timeline each turn`);
  return parts.join(', ');
}

/** Bullet, Blitz, Rapid or Classical (lichess's estimate base + 40 × increment; delays count as increment). */
export function speed(t) {
  if (!t || t.base_ms == null) return 'Unlimited';
  const est = t.base_ms / 1000 + 40 * ((t.inc_ms || 0) + (t.delay_ms || 0) + 2 * (t.tl_delay_ms || 0)) / 1000;
  return est < 180 ? 'Bullet' : est < 480 ? 'Blitz' : est < 1500 ? 'Rapid' : 'Classical';
}

/**
 * A game's clock for `side` (1 White, 2 Black): a game row has White's in base_ms, inc_ms, delay_ms and tl_delay_ms,
 * and Black's in black_* when the sides play different clocks (black_base_ms null: the same).
 */
export function sideClock(row, side) {
  if (side === 2 && row.black_base_ms != null) {
    return { base_ms: row.black_base_ms, inc_ms: row.black_inc_ms || 0, delay_ms: row.black_delay_ms || 0, tl_delay_ms: row.black_tl_delay_ms || 0 };
  }
  return { base_ms: row.base_ms, inc_ms: row.inc_ms, delay_ms: row.delay_ms, tl_delay_ms: row.tl_delay_ms };
}

/** Whether the sides of the game row play different clocks. */
export const clocksDiffer = (row) => row.black_base_ms != null;

/** The game's time control for a label: one clock, or White's and Black's ("5+2 vs 20 | 5s/TL"). */
export function gameLabel(row) {
  return clocksDiffer(row) ? `${tcLabel(sideClock(row, 1))} vs ${tcLabel(sideClock(row, 2))}` : tcLabel(sideClock(row, 1));
}

/** The full wording, for a tooltip. */
export function gameText(row) {
  return clocksDiffer(row) ? `White: ${tcText(sideClock(row, 1))}. Black: ${tcText(sideClock(row, 2))}` : tcText(sideClock(row, 1));
}

/** Bullet, Blitz, Rapid or Classical, or Custom when the sides play different clocks. */
export const gameSpeed = (row) => (clocksDiffer(row) ? 'Custom' : speed(sideClock(row, 1)));

/** A clock's time left (util.js's fmtClock: every clock on the site reads the same). */
export { fmtClock as clockText } from './util.js';
