// Game review's judgments and statistics, after lichess: each action is judged by how much of
// the mover's winning chances it gave away (lila's Advice: 0.1 / 0.2 / 0.3 of the [-1, 1]
// scale make an inaccuracy, a mistake and a blunder, and a forced mate created or lost is judged
// by the score on the other side of it), and each player gets lichess's accuracy (AccuracyPercent:
// the mean of a volatility-weighted mean and a harmonic mean of per-action accuracies) and an
// average centipawn loss. Pure functions over scores; the review controller is review.js.
//
// A score is {cp} or {mate} from White's point of view (as parseInfo returns).

/**
 * The slope of the expected score against the engine's score (per centipawn, reported scale):
 * with it +1.00 is a 67% expected score. The engine's own curve (+1.00 is 75%) is fitted to its
 * games against itself, and people turn an advantage into a win less surely; lichess judges on a
 * curve fitted to people's games for that reason. 0.0070 is the slope of the site's games
 * between people (only 18 so far: 90% interval 0.0036-0.0132), and it keeps lichess's steps
 * clear of search noise. Fit it again with more such games (docs/GAME_REVIEW.md).
 */
export const REVIEW_K = 0.007;

/** The kinds of lapse, worst last, with lichess's glyphs and the [-1, 1] drop that makes each. */
export const LAPSES = [
  { kind: 'inaccuracy', glyph: '?!', drop: 0.1, name: 'Inaccuracy', plural: 'Inaccuracies' },
  { kind: 'mistake', glyph: '?', drop: 0.2, name: 'Mistake', plural: 'Mistakes' },
  { kind: 'blunder', glyph: '??', drop: 0.3, name: 'Blunder', plural: 'Blunders' },
];
export const LAPSE = Object.fromEntries(LAPSES.map((l) => [l.kind, l]));

/** The centipawn cap of the average loss (lichess's Cp.CEILING). */
export const CP_CEILING = 1000;

/** White's winning chances in [-1, 1] (a mate is ±1). */
export function chances(s) {
  if (!s) return 0;
  if (s.mate != null) return s.mate > 0 ? 1 : s.mate < 0 ? -1 : 0;
  return 2 / (1 + Math.exp(-REVIEW_K * (s.cp || 0))) - 1;
}

/** The mover's winning chances ("pov"): `black` moved. */
function povChances(s, black) {
  const c = chances(s);
  return black ? -c : c;
}

/** The mover's mate: +n they mate in n, -n they are mated in n, null for no mate. */
function povMate(s, black) {
  if (!s || s.mate == null) return null;
  return black ? -s.mate : s.mate;
}

/**
 * The judgment of an action from the scores before and after it, for the mover (`black`):
 * null (no lapse) or {kind, sequence?} with `sequence` 'created' (a forced mate against the
 * mover now) or 'lost' (the mover's forced mate is gone). As lila's MateAdvice then CpAdvice;
 * a slower mate is never judged.
 */
export function judge(before, after, black) {
  if (!before || !after) return null;
  const pm = povMate(before, black), am = povMate(after, black);
  // The other side's chances in the position not being a mate: as lila's prevPovCpOrZero, on the
  // winning-chances scale (999 cp and 700 cp there are 0.95 and 0.86 of it).
  const created = pm == null && am != null && am < 0;
  const lost = pm != null && pm > 0 && (am == null || am < 0);
  if (created) {
    const c = povChances(before, black);
    return { kind: c < -0.95 ? 'inaccuracy' : c < -0.86 ? 'mistake' : 'blunder', sequence: 'created' };
  }
  if (lost) {
    const c = am == null ? povChances(after, black) : -1;
    return { kind: c > 0.95 ? 'inaccuracy' : c > 0.86 ? 'mistake' : 'blunder', sequence: 'lost' };
  }
  // Mates on both sides (a slower mate, or a mate against the mover either way): no judgment,
  // as lila's CpAdvice needs a centipawn score on both sides.
  if (pm != null || am != null) return null;
  const drop = povChances(before, black) - povChances(after, black);
  for (let i = LAPSES.length - 1; i >= 0; i--) if (drop >= LAPSES[i].drop - 1e-9) return { kind: LAPSES[i].kind };
  return null;
}

/** The judgment's sentence, as lichess's comments ("Mistake.", "Checkmate is now unavoidable."). */
export function judgmentText(j) {
  if (!j) return '';
  if (j.sequence === 'created') return 'Checkmate is now unavoidable.';
  if (j.sequence === 'lost') return 'Lost forced checkmate sequence.';
  return LAPSE[j.kind].name + '.';
}

/** White's win percentage in [0, 100] (lichess's WinPercent). */
export function winPercent(s) {
  return 50 + 50 * chances(s);
}

/** Accuracy of one action from the mover's win percentages before and after (lichess). */
export function moveAccuracy(before, after) {
  if (after >= before) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * (before - after)) - 3.166924740191411;
  return Math.max(0, Math.min(100, raw + 1));
}

function stdDev(xs) {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

/**
 * Lichess's game accuracy per player. `scores[i]` is the score of position i (0 the start,
 * i after action i; null when not evaluated), `movers[i]` whether action i (i ≥ 1) was
 * Black's, and `best[i]` whether it was the engine's own choice (100%, whatever the scores say:
 * two searches of a node budget can disagree by a little). Returns [white, black], each a
 * percentage or null without an evaluated action.
 */
export function gameAccuracy(scores, movers, best = []) {
  const wp = scores.map((s) => (s ? winPercent(s) : null));
  const n = wp.length;
  const size = Math.max(2, Math.min(8, Math.floor((n - 1) / 10)));
  // Each action's weight: the volatility (standard deviation) of the win percentages around it.
  const windows = [];
  for (let k = 0; k < Math.min(size, n) - 2; k++) windows.push(wp.slice(0, size));
  for (let k = 0; k + size <= n; k++) windows.push(wp.slice(k, k + size));
  const sides = [[], []];
  for (let i = 1; i < n; i++) {
    const p = wp[i - 1], q = wp[i], w = windows[i - 1];
    if (p == null || q == null || !w || w.some((x) => x == null)) continue;
    const black = !!movers[i];
    const acc = best[i] ? 100 : black ? moveAccuracy(100 - p, 100 - q) : moveAccuracy(p, q);
    sides[black ? 1 : 0].push([acc, Math.max(0.5, Math.min(12, stdDev(w)))]);
  }
  return sides.map((xs) => {
    if (!xs.length) return null;
    const wsum = xs.reduce((a, [, w]) => a + w, 0);
    const weighted = xs.reduce((a, [acc, w]) => a + acc * w, 0) / wsum;
    // An accuracy of 0 would make the harmonic mean 0: lichess's Maths floors it.
    const harmonic = xs.length / xs.reduce((a, [acc]) => a + 1 / Math.max(acc, 1e-3), 0);
    return (weighted + harmonic) / 2;
  });
}

/** A score in centipawns for the average loss: mates as the cap, everything within ±CP_CEILING. */
function ceiledCp(s) {
  if (s.mate != null) return s.mate > 0 ? CP_CEILING : -CP_CEILING;
  return Math.max(-CP_CEILING, Math.min(CP_CEILING, s.cp || 0));
}

/** Average centipawn loss per player ([white, black], null without an evaluated action). */
export function averageLoss(scores, movers, best = []) {
  const sum = [0, 0], count = [0, 0];
  for (let i = 1; i < scores.length; i++) {
    const a = scores[i - 1], b = scores[i];
    if (!a || !b) continue;
    const side = movers[i] ? 1 : 0;
    const d = (ceiledCp(a) - ceiledCp(b)) * (side ? -1 : 1);
    if (!best[i]) sum[side] += Math.max(0, d);
    count[side]++;
  }
  return sum.map((s, k) => (count[k] ? Math.round(s / count[k]) : null));
}

/**
 * Everything a review shows, from the scores along the main line: per action (index i ≥ 1)
 * its judgment (null for none), and per player the lapse counts, accuracy and average loss.
 * `book[i]`: action i is opening theory, and `best[i]`: it is the engine's choice; neither is
 * ever judged.
 */
export function summarize(scores, movers, book = [], best = []) {
  const judgments = scores.map((s, i) => (i && !book[i] && !best[i] ? judge(scores[i - 1], s, !!movers[i]) : null));
  const accuracy = gameAccuracy(scores, movers, best);
  const acpl = averageLoss(scores, movers, best);
  const players = [0, 1].map((side) => {
    const counts = { inaccuracy: 0, mistake: 0, blunder: 0 };
    judgments.forEach((j, i) => { if (j && !!movers[i] === !!side) counts[j.kind]++; });
    return { ...counts, accuracy: accuracy[side], acpl: acpl[side] };
  });
  return { judgments, players };
}
