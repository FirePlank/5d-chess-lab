// Game review (after lichess's computer analysis and infinitechess.org's game review): every
// position of the main line is searched to a node budget, and review-stats.js judges each action
// from the scores before and after it.
//
// The searches run on a pool of single-threaded engines, one position each at a time, rather than
// on one engine with helper threads: a node limit counts the main thread's nodes only, so helpers
// would not make a review faster, while separate engines scale with the cores. As lichess's fishnet
// does, the positions go out in fixed chunks of consecutive positions, each searched from its
// last position back to its first on a cleared hash, so a position's search finds its successor
// in the hash. A chunk's searches depend on nothing but its own positions (one thread, a node
// limit, the mate-in-one scan counted instead of timed: `MateVerify counted`), so a review comes
// out the same on any machine and with any number of engines; only the time it takes differs.
import { Engine, parseInfo } from './kairos.js';
import { store } from './util.js';

/**
 * The review levels: nodes per position, for about `seconds` on a game of 30 positions with 7
 * engines (an 8-core machine). Past 40 positions the budget shrinks (to `total` nodes in all,
 * never below `floor` a position), so a long game takes little longer. Measured on the site's
 * games against a 500k-node reference (docs/GAME_REVIEW.md).
 */
export const LEVELS = [
  { id: 'fast', label: 'Fast', nodes: 45_000, floor: 15_000, total: 1_800_000, seconds: 5, capMs: 8_000 },
  { id: 'normal', label: 'Normal', nodes: 125_000, floor: 45_000, total: 5_000_000, seconds: 15, capMs: 20_000 },
  { id: 'deep', label: 'Deep', nodes: 500_000, floor: 170_000, total: 20_000_000, seconds: 70, capMs: 75_000 },
  { id: 'max', label: 'Max', nodes: 2_000_000, floor: 650_000, total: 80_000_000, seconds: 300, capMs: 240_000 },
];
export const LEVEL = Object.fromEntries(LEVELS.map((l) => [l.id, l]));

/** Consecutive positions per chunk (2: about the quality of 4, and the engines finish closer together). */
export const CHUNK = 2;
/** Hash per engine (cleared at each chunk; a chunk's searches are small). */
const HASH_MB = 16;
/**
 * Past its level's `capMs` a search stops where it is (a position far heavier than its budget:
 * with many timelines a node can cost a hundred times more). Some work before the search proper
 * cannot be stopped (before engine 62f750d the mate-in-one scan could take minutes and 1.5 GB
 * there), so STALL_MS after the cap the engine's worker is ended and the position left out.
 */
const STALL_MS = 10_000;
/** Attempts per position before it is left out (a gap in the graph). */
const ATTEMPTS = 2;
/** Engines are kept this long after a review, for the next one. */
const IDLE_MS = 90_000;
/** Reviews kept in this browser (the oldest is dropped first). */
const CACHE_MAX = 40;
const CACHE_VERSION = 1;

/** Engines a review runs on: every logical core but one, at most 12 (each holds its own memory). */
export function reviewEngines() {
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
  return Math.max(1, Math.min(12, cores - 1));
}

/** Nodes per position for `level` with `positions` positions to search. */
export function nodesFor(level, positions) {
  return Math.round(Math.max(level.floor, Math.min(level.nodes, level.total / Math.max(1, positions))));
}

let pool = [];
let idle = 0;

function engines(n) {
  clearTimeout(idle);
  while (pool.length < n) pool.push(new Engine({ threads: 1, hashMb: HASH_MB, options: [['MateVerify', 'counted']] }));
  return pool.slice(0, n);
}

function release() {
  clearTimeout(idle);
  idle = setTimeout(() => {
    for (const e of pool) e.restart();
    pool = [];
  }, IDLE_MS);
}

/**
 * One search on `engine`: resolves {score, best, pv, depth, nodes} (score White's view, from the
 * last line with a score; best the action played, LAN) or rejects. `cancel` collects a function
 * that rejects it at once (a cancelled review drops its searches' output).
 */
function searchOnce(engine, req, blackToMove, cancel) {
  return new Promise((resolve, reject) => {
    let id = null, last = null;
    const watchdog = setTimeout(() => {
      engine.restart();
      const e = new Error('stalled');
      e.stalled = true;
      done(reject, e);
    }, req.movetime + STALL_MS);
    const done = (fn, v) => { clearTimeout(watchdog); off(); cancel.delete(abort); fn(v); };
    const abort = () => done(reject, new Error('cancelled'));
    cancel.add(abort);
    const off = engine.on((m) => {
      if (m.type === 'error' && m.id == null) return done(reject, new Error(m.message));
      if (id == null || m.id !== id) return;
      if (m.type === 'info') {
        const info = parseInfo(m.line, blackToMove);
        // (A bound is an unfinished depth's: the review keeps finished depths' scores.)
        if (info.depth != null && (info.cp != null || info.mate != null) && !info.bound) last = info;
      } else if (m.type === 'done') {
        if (!m.bestmove) return done(reject, new Error('no action'));
        const score = last ? (last.mate != null ? { mate: last.mate } : { cp: last.cp }) : null;
        if (score && last.wdl) score.wdl = last.wdl;
        if (!score) return done(reject, new Error('no score'));
        done(resolve, { score, best: m.bestmove, pv: last.pv || '', depth: last.depth || 0, nodes: last.nodes || 0 });
      } else if (m.type === 'error') {
        done(reject, new Error(m.message));
      }
    });
    engine.search(req).catch((e) => done(reject, e));
    id = engine.reqId;
  });
}

/**
 * A review of `positions` ([{position, blackToMove, score?}]: a 5DUCI position, or a score
 * already known, as at checkmate) at `level`. `onResult(i, result)` as each position is done,
 * `onProgress({done, total})`. `run()` resolves when every position was tried (failed ones are
 * null), or rejects when cancelled or when no engine could start.
 */
export class Review {
  constructor(positions, level, { onResult = () => {}, onProgress = () => {} } = {}) {
    this.positions = positions;
    this.level = level;
    this.onResult = onResult;
    this.onProgress = onProgress;
    this.results = positions.map((p) => (p.score ? { score: p.score, best: null, pv: '', depth: 0, nodes: 0, known: true } : null));
    this.cancelled = false;
    this.cancels = new Set();
    const todo = positions.map((p, i) => i).filter((i) => !positions[i].score);
    this.nodes = nodesFor(level, todo.length);
    this.chunks = [];
    for (let k = 0; k < todo.length; k += CHUNK) this.chunks.push(todo.slice(k, k + CHUNK));
    this.total = todo.length;
    this.done = 0;
  }

  async run() {
    const started = performance.now();
    const queue = this.chunks.slice();
    const engs = engines(Math.min(reviewEngines(), Math.max(1, queue.length)));
    this.engines = engs;
    this.onProgress({ done: 0, total: this.total });
    const failures = [];
    await Promise.all(engs.map(async (eng) => {
      while (!this.cancelled && queue.length) {
        const chunk = queue.shift();
        let fresh = true;
        for (let k = chunk.length - 1; k >= 0 && !this.cancelled; k--) {
          const i = chunk[k], p = this.positions[i];
          let result = null;
          for (let a = 0; a < ATTEMPTS && !this.cancelled && !result; a++) {
            try {
              result = await searchOnce(eng, { position: p.position, nodes: this.nodes, movetime: this.level.capMs, newGame: fresh || a > 0 }, p.blackToMove, this.cancels);
            } catch (e) {
              if (this.cancelled) break;
              failures.push(e.message);
              // A stalled position would stall again: left out (its engine was replaced).
              if (e.stalled) break;
              // A refusal (an online game in another tab) is final; other errors get one more try.
              if (/online game/.test(e.message)) { this.cancel(); this.refused = e.message; }
            }
            fresh = false;
          }
          if (this.cancelled) break;
          this.results[i] = result;
          this.done++;
          this.onResult(i, result);
          this.onProgress({ done: this.done, total: this.total });
        }
      }
    }));
    release();
    if (this.refused) throw new Error(this.refused);
    if (this.cancelled) throw new Error('cancelled');
    if (this.total && this.results.every((r) => !r || r.known)) throw new Error(failures[0] || 'the engine failed');
    this.ms = performance.now() - started;
    return this.results;
  }

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    for (const c of [...this.cancels]) c();
    for (const e of this.engines || []) e.stop();
    release();
  }
}

// ---------------------------------------------------------------- the reviews kept

/** A short key for a game: its start position and main line. */
export function reviewKey(start, lans) {
  // FNV-1a, 2 × 32 bits.
  const text = start + '|' + lans.join('|');
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

/** The kept review of game `key` (results along its main line), or null. */
export function loadReview(key, length) {
  const r = store('review.' + key);
  if (!r || r.v !== CACHE_VERSION || !Array.isArray(r.results) || r.results.length !== length || !LEVEL[r.level]) return null;
  return {
    level: r.level,
    nodes: r.nodes,
    at: r.at,
    results: r.results.map((x) => {
      if (!x) return null;
      const score = x.m != null ? { mate: x.m } : { cp: x.c };
      if (x.w) score.wdl = x.w;
      // A game-over mate has no distance (shown as +# / -#).
      if (x.k && x.m != null) score.recorded = true;
      return { score, best: x.b || null, pv: x.p || '', depth: x.d || 0, known: !!x.k };
    }),
  };
}

/** Keep a review (a better one of the same game replaces it; the oldest go past CACHE_MAX). */
export function saveReview(key, level, nodes, results) {
  const old = store('review.' + key);
  if (old && old.v === CACHE_VERSION && LEVELS.findIndex((l) => l.id === old.level) > LEVELS.findIndex((l) => l.id === level)) return;
  const pack = (r) => {
    if (!r) return null;
    const x = r.score.mate != null ? { m: r.score.mate } : { c: r.score.cp };
    if (r.score.wdl) x.w = r.score.wdl;
    if (r.best) x.b = r.best;
    if (r.pv) x.p = r.pv.split(' submit').slice(0, 6).join(' submit');
    if (r.depth) x.d = r.depth;
    if (r.known) x.k = 1;
    return x;
  };
  store('review.' + key, { v: CACHE_VERSION, level, nodes, at: Date.now(), results: results.map(pack) });
  const index = (store('reviews') || []).filter((k) => k !== key);
  index.push(key);
  while (index.length > CACHE_MAX) {
    const k = index.shift();
    try { localStorage.removeItem('kairos.review.' + k); } catch (e) { /* storage unavailable */ }
  }
  store('reviews', index);
}
