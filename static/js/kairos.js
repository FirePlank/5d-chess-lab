// The Kairos core in the browser: a synchronous rules/game-tree instance on the main thread
// and an engine controller around a worker. There is one build (kairos.wasm, from `cargo wasm`,
// wasm32-wasip1-threads, with wasm SIMD; kairos-nosimd.wasm without it for browsers that lack
// it): it always runs on shared memory, and the engine also runs its Lazy SMP
// helper threads in Web Workers when the page is cross-origin isolated (the kairos-web server
// sends COOP/COEP), which is what lets workers share that memory. Otherwise it uses one thread.
import { gameElsewhere, enginePaused } from './fairplay.js';
import { instantiate, importedMemory, makeClock, stopClock } from './wasi.js';

let modulePromise = null;

/**
 * Whether this browser runs wasm SIMD: a module whose one function uses i8x16.splat and
 * i8x16.popcnt validates (the wasm-feature-detect test).
 */
const simdSupported = (() => {
  try {
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch {
    return false;
  }
})();

/** Waits before each new try of a download that was cut off, in ms. */
const RETRY_MS = [300, 1500, 4000, 10_000];

/** The engine's file could not be downloaded (the connection, not a crash: nothing is reported). */
export class DownloadError extends Error {}

/**
 * A file's bytes. A phone that loses its connection or puts the browser to sleep cuts a download
 * off midway (Firefox: "The operation was aborted."), so it is tried again: after a moment, and
 * once the page is on screen and online.
 */
async function download(file) {
  for (let i = 0; ; i++) {
    let resp = null;
    try {
      resp = await fetch(file);
      if (resp.ok) return await resp.arrayBuffer();
    } catch (e) {
      if (i >= RETRY_MS.length) throw new DownloadError(`${file}: ${e.message || e}`);
      console.warn(`${file}: ${e.message || e}; trying again`);
      resp = null;
    }
    // An answer other than the file: only a server in trouble (5xx) may do better next time.
    if (resp && (resp.status < 500 || i >= RETRY_MS.length)) throw new Error(`${file}: HTTP ${resp.status} (build it with: cargo wasm)`);
    await new Promise((ok) => { setTimeout(ok, RETRY_MS[i]); });
    await reachable();
  }
}

/** Resolves once the page is on screen and the browser is online (or after 30 seconds: it may be wrong). */
function reachable() {
  const ok = () => !document.hidden && navigator.onLine !== false;
  if (ok()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check); removeEventListener('online', check); resolve(); };
    const check = () => { if (ok()) done(); };
    const timer = setTimeout(done, 30_000);
    document.addEventListener('visibilitychange', check);
    addEventListener('online', check);
  });
}

/**
 * Compile kairos.wasm once: {module, memory} (the limits of the shared memory it imports). It is
 * built with wasm SIMD; browsers without it (Safari before 16.4) get kairos-nosimd.wasm.
 */
export function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const file = simdSupported ? 'kairos.wasm' : 'kairos-nosimd.wasm';
      // A first visit reloads the page once (coi-serviceworker.js): the download waits for that.
      await globalThis.coiReload;
      const bytes = await download(file);
      return { module: await WebAssembly.compile(bytes), memory: importedMemory(bytes) };
    })();
    modulePromise.catch(() => { modulePromise = null; }); // a lost connection: the next page tries again
  }
  return modulePromise;
}

/**
 * The most memory a rules instance (Rules: move generation and the game tree, no hash) may grow
 * to, in 64 KB pages: 512 MB. Every page keeps its own instance (seven at startup), and a browser
 * reserves a shared memory's whole maximum up front, so the module's own 4 GB for each is more
 * address space than iOS gives a tab. Only the engine's search memory keeps the module's limit.
 */
const RULES_MAX_PAGES = 8192;

/**
 * A phone or tablet (iOS, iPadOS, Android). A browser there has a fraction of a desktop's address
 * space for a tab: on a 4 GB Pixel 7 the pages' cores and the engine's memory ran it out ("could
 * not allocate memory", then "unreachable" in a core left with a tiny maximum). So the cores
 * reserve less (128 MB each, 256 MB for the analysis board) and the search memory 1 GB.
 */
export const PHONE = (() => {
  const ua = navigator.userAgent.toLowerCase();
  return /iphone|ipod|ipad|android/.test(ua) || (ua.includes('macintosh') && navigator.maxTouchPoints > 1);
})();
const RULES_PHONE_PAGES = 2048;
const RULES_PHONE_BIG_PAGES = 4096;
const ENGINE_PHONE_PAGES = 16384;

/**
 * A shared memory with the module's limits, its maximum at most `cap` pages. A browser that
 * refuses that maximum gets the next smaller one that still holds the module's initial memory:
 * iOS WebKit (Safari and every other iOS browser) refuses a 4 GB one ("Out of memory"), which
 * left the whole site dead there.
 */
export function newMemory(desc, cap = Infinity) {
  let error = null;
  for (const maximum of memoryMaximums(desc, cap)) {
    try {
      return new WebAssembly.Memory({ initial: desc.initial, maximum, shared: true });
    } catch (e) {
      error = e;
    }
  }
  throw new Error('This browser cannot give the Kairos core shared WebAssembly memory here: ' + error.message);
}

/** The maximums to try, in 64 KB pages: the module's own (at most `cap`), then halves of it. */
function memoryMaximums(desc, cap) {
  const top = Math.min(desc.maximum ?? 65536, cap);
  const out = [top];
  for (let m = top >> 1; m >= desc.initial && out.length < 6; m >>= 1) out.push(m);
  return out;
}

/** Threads the browser can use: workers can share memory only when cross-origin isolated. */
export const threadsSupported = typeof SharedArrayBuffer !== 'undefined' && !!self.crossOriginIsolated;

/**
 * The most hash the engine takes in this browser, in MB (lichess's limits): 32 on an iPhone,
 * 64 on an iPad (which says it is a Mac) or Android (budget phones crash at 128), else 512.
 */
export const MAX_HASH_MB = (() => {
  const ua = navigator.userAgent.toLowerCase();
  const iPad = ua.includes('ipad') || (ua.includes('macintosh') && navigator.maxTouchPoints > 1);
  if (/iphone|ipod/.test(ua)) return 32;
  if (iPad || ua.includes('android')) return 64;
  return 512;
})();

/**
 * Default engine settings: all logical cores but one, at most 8 threads (past about that many,
 * most CPUs' extra threads share a core and slow the search down), 64 MB of hash (less where
 * MAX_HASH_MB is), depth 20.
 */
export function defaultEngineSettings() {
  const cores = navigator.hardwareConcurrency || 2;
  return { threads: threadsSupported ? Math.max(1, Math.min(8, cores - 1)) : 1, hashMb: Math.min(64, MAX_HASH_MB), depth: 20, lines: 1 };
}

/** How long a search thread worker may take to load before the engine gives up on the helpers. */
const THREAD_START_MS = 15_000;

// Pages inlines the complete helper module here (scripts/bundle_threads.py). Otherwise the
// isolation service worker revalidates both scripts over the network for every pool slot.
// The development server serves the original files directly.
const THREAD_SOURCE = null;
const threadURL = new URL('./thread-worker.js', import.meta.url);

/** Start helpers together. Each worker that answers keeps its port, even if a sibling fails. */
async function startThreadWorkers(n, module, memory, clock) {
  const slots = new SharedArrayBuffer(4 * n);
  const workers = [], ports = [];
  let url, failure = null;
  // WebKit can reject simultaneous worker imports of wasi.js under the Pages COEP
  // service worker. Only the standalone fallback needs to serialize network loads.
  let standalone = Promise.resolve();
  try {
    if (THREAD_SOURCE) url = URL.createObjectURL(new Blob([THREAD_SOURCE], { type: 'text/javascript' }));
    const results = await Promise.allSettled(Array.from({ length: n }, async (_, slot) => {
      const init = { type: 'init', module, memory, clock, slots, slot };
      if (url) {
        try {
          return await startHelper(url, init);
        } catch (err) {
          // A policy may block blob workers. Avoid doubling the wait for a hung worker.
          if (err.name === 'TimeoutError') throw err;
        }
      }
      // Stop queuing network retries after the first failure or timeout.
      standalone = standalone.then(() => startHelper(threadURL, init));
      return standalone;
    }));
    for (const [slot, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        workers.push(result.value.worker);
        ports.push(result.value.port);
      } else {
        failure ??= `helper ${slot + 1} of ${n}: ${result.reason?.message || result.reason}`;
      }
    }
    return { workers, ports, slots, failure };
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

async function startHelper(url, init) {
  const worker = new Worker(url, { type: 'module' });
  let timer;
  try {
    const channel = new MessageChannel();
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new DOMException(`did not start in ${THREAD_START_MS / 1000} s`, 'TimeoutError')), THREAD_START_MS);
      worker.onmessage = ({ data }) => data.type === 'ready' ? resolve() : reject(new Error(data.message));
      worker.onerror = (e) => {
        e.preventDefault();
        reject(new Error(e.message || `failed to load${e.filename ? ' ' + e.filename.split('/').pop() : ''}${e.lineno ? ':' + e.lineno : ''}`));
      };
      worker.onmessageerror = () => reject(new Error('could not receive the shared memory'));
      worker.postMessage({ ...init, port: channel.port1 }, [channel.port1]);
    });
    return { worker, port: channel.port2 };
  } catch (err) {
    worker.terminate();
    throw err;
  } finally {
    clearTimeout(timer);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  }
}

/** Rules and game tree (one game at a time). Calls throw on `ok: false`. */
export class Rules {
  /** `big`: the analysis board's core, which keeps the most memory on a phone. */
  static async create({ big = false } = {}) {
    const r = new Rules();
    r.core = await loadModule();
    r.pages = !PHONE ? RULES_MAX_PAGES : big ? RULES_PHONE_BIG_PAGES : RULES_PHONE_PAGES;
    r.inst = await instantiate(r.core.module, { memory: newMemory(r.core.memory, r.pages) });
    return r;
  }
  raw(req) {
    try {
      return this.inst.call(req);
    } catch (e) {
      // A trap leaves the instance unusable: start a fresh one (the caller reloads its game).
      console.error('kairos trapped on', req, e);
      this.broken = true;
      throw new Error('The rules engine crashed on this request: ' + (e.message || e));
    }
  }
  call(req) {
    const r = this.raw(req);
    if (!r.ok) throw new Error(r.error);
    return r;
  }
  async reset() {
    this.inst = await instantiate(this.core.module, { memory: newMemory(this.core.memory, this.pages) });
    this.broken = false;
  }
}

/**
 * Score (cp/mate on the reported scale, and wdl when sent) from a 5DUCI info line, for White.
 * `bound` ('lower' / 'upper', White's view) marks a line sent before its depth finished: a new
 * best action whose score the rest of the depth may still raise (the engine's "lowerbound").
 */
export function parseInfo(line, blackToMove) {
  const t = line.trim().split(/\s+/);
  const info = {};
  for (let i = 0; i < t.length; i++) {
    const k = t[i];
    if (['depth', 'nodes', 'nps', 'time', 'roots', 'seldepth', 'multipv'].includes(k)) { info[k] = Number(t[++i]); }
    else if (k === 'score') {
      const kind = t[++i], v = Number(t[++i]);
      if (kind === 'mate') info.mate = blackToMove ? -v : v;
      else info.cp = blackToMove ? -v : v;
    } else if (k === 'wdl') {
      const w = [Number(t[i + 1]), Number(t[i + 2]), Number(t[i + 3])];
      i += 3;
      if (w.every(Number.isFinite)) info.wdl = blackToMove ? [w[2], w[1], w[0]] : w;
    } else if (k === 'lowerbound' || k === 'upperbound') {
      info.bound = (k === 'lowerbound') !== blackToMove ? 'lower' : 'upper';
    } else if (k === 'pv') { info.pv = t.slice(i + 1).join(' '); break; }
  }
  return info;
}

/**
 * Engine controller: one persistent worker, a request id on every search, a shared stop flag
 * when the page is cross-origin isolated (otherwise the worker is replaced to stop it).
 */
export class Engine {
  /** `options`: [name, value] engine options set once the engine starts (game review's `MateVerify`). */
  constructor({ hashMb = 64, threads = 1, options = [] } = {}) {
    this.hashMb = Math.min(hashMb, MAX_HASH_MB);
    this.threads = threads;
    this.options = options;
    this.threadsActive = 1;
    this.reqId = 0;
    this.listeners = new Set();
    this.ready = null;
    this.busy = false;
    this.shared = typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of this.listeners) fn(ev); }

  /** The engine failed (not a refusal): a 'crash' event for the crash report (main.js). */
  crashed(message, stage) {
    this.emit({ type: 'crash', message: String(message || 'unknown'), stage, position: this.lastPosition || null,
      threads: this.threadsActive, hashMb: this.hashMb, shared: this.shared });
  }

  /** New thread count and hash size; the worker restarts on the next search. */
  configure({ threads, hashMb }) {
    hashMb = Math.min(hashMb, MAX_HASH_MB);
    if (threads === this.threads && hashMb === this.hashMb) return;
    this.threads = threads;
    this.hashMb = hashMb;
    this.restart();
  }

  async start() {
    if (this.ready) return this.ready;
    this.threadNote = '';
    const startup = this.ready = (async () => {
      const core = await loadModule();
      if (startup !== this.ready) return;
      // Reserve the engine worker first, even on browsers with a low worker limit. Keep
      // load errors that arrive while we await the helpers or start() could hang forever.
      const worker = this.worker = new Worker(new URL('./engine-worker.js', import.meta.url), { type: 'module' });
      let loadError;
      worker.onerror = (e) => { loadError = new Error(e.message || 'engine worker failed to start'); };
      this.clock = this.shared ? makeClock() : null;
      // Helper threads: started here, on a memory made here, then handed to the engine worker.
      const memoryCap = PHONE ? ENGINE_PHONE_PAGES : undefined;
      const init = { type: 'init', module: core.module, clock: this.clock, hashMb: this.hashMb, memory: core.memory, memoryCap, options: this.options };
      const transfer = [];
      if (threadsSupported && this.threads > 1) {
        const memory = newMemory(core.memory, memoryCap);
        try {
          const pool = await startThreadWorkers(this.threads - 1, core.module, memory, this.clock);
          if (worker !== this.worker) {
            for (const helper of pool.workers) helper.terminate();
            return;
          }
          this.helpers = pool.workers;
          // The helpers that loaded; fewer threads is not a crash, so nothing is reported.
          this.threadNote = pool.failure ? `${pool.workers.length + 1} of ${this.threads} threads: ${pool.failure}` : '';
          if (pool.failure) console.warn('kairos: ' + this.threadNote);
          Object.assign(init, { shared: memory, slots: pool.slots, ports: pool.ports });
          transfer.push(...pool.ports);
        } catch (err) {
          this.threadNote = `1 of ${this.threads} threads: ${(err && err.message) || err}`;
          console.warn('kairos: ' + this.threadNote);
        }
      }
      if (loadError) throw loadError;
      let timer;
      const threads = await new Promise((resolve, reject) => {
        this.cancelInit = resolve;
        timer = setTimeout(() => reject(new Error('engine worker startup timed out')), THREAD_START_MS);
        worker.onmessage = (e) => {
          if (e.data.type === 'ready') resolve(e.data.threads);
          else if (e.data.type === 'error') reject(new Error(e.data.message));
        };
        worker.onerror = (e) => reject(new Error(e.message || 'engine worker failed to start'));
        worker.onmessageerror = () => reject(new Error('could not receive engine startup response'));
        worker.postMessage(init, transfer);
      }).finally(() => {
        clearTimeout(timer);
        worker.onmessageerror = null;
      });
      if (startup !== this.ready) return;
      this.cancelInit = null;
      this.threadsActive = threads;
      this.worker.onmessage = (e) => this.onMessage(e.data);
      this.worker.onerror = (e) => {
        this.crashed(e.message || 'engine worker error', 'worker');
        this.emit({ type: 'error', message: e.message || 'engine worker error', fatal: true });
      };
      this.emit({ type: 'ready', threads });
    })();
    try {
      await startup;
    } catch (e) {
      if (startup !== this.ready) return;
      this.restart();
      if (!(e instanceof DownloadError)) this.crashed(e && e.message, 'start');
      throw e;
    }
  }

  onMessage(m) {
    if (m.id !== undefined && m.id !== this.reqId) return; // a stale search
    if (m.type === 'done' || m.type === 'vdone' || m.type === 'error') this.busy = false;
    if (m.type === 'error' && m.fatal) this.restart();
    if (m.type === 'error' && m.fatal) this.crashed(m.message, 'search');
    this.emit(m);
  }

  /**
   * Start a search; a running one is stopped first. Returns the request id, which is `reqId`
   * from the moment of the call (a caller that needs it at once reads it there): ids are taken
   * in the order of calls, before the engine is ready, and a search that another search or a
   * `stop` came after while it waited never runs. (An id taken only once the engine was ready
   * let the output of the earlier search, say of the start position of a page still loading, be
   * taken for the later one's.) On a clock, pass `timeLeft`/`increment` (ms) and
   * `movetime: null`. `book`: answer a book position from the opening book at once (the
   * engine's `OwnBook`; Play only). `nodes`: stop after that many nodes (of the main thread).
   * `draft` and `require` restrict the root (Hand and Brain): the moves of the turn already
   * played (move objects), and {board: [l, t], kind} for its next move.
   */
  async search({ position, movetime = 86_400_000, depth, nodes, newGame = false, resume = false, timeLeft, otherTime, increment, delay, delayPerTimeline, book = false, multiPV, skillLevel = 8, draft, require }) {
    const id = ++this.reqId;
    await this.start();
    if (id !== this.reqId || !this.worker) return id; // superseded while the engine started
    // An online game against a person is live in another tab of this browser: no engine here
    // (as lichess turns its analysis off), and that game's tab hears of the attempt.
    if (gameElsewhere()) {
      enginePaused();
      this.emit({ type: 'error', id, message: 'The engine is off while you play an online game in another tab.' });
      return id;
    }
    if (this.busy) {
      this.interruptRunning();
      // Without shared memory the worker was replaced.
      await this.start();
      if (id !== this.reqId) return id;
    }
    this.busy = true;
    this.runningId = id;
    this.lastPosition = position;
    this.worker.postMessage({ type: 'search', id, position, movetime, depth, nodes, newGame, resume, timeLeft, otherTime, increment, delay, delayPerTimeline, book, multiPV, skillLevel, draft, require });
    return id;
  }

  /**
   * A rule variant's search (Atomic, Duck, Hex: variants/engine.js): `req` is the core's vsearch
   * request ({variant, state, movetime, nodes?, skillLevel?}). Resolves to its result
   * ({turn, score, mate, depth, pv, seat...}), or null if it failed or another search took the
   * engine. Progress: `onInfo(line)` for each "vinfo {...}" line (also 'info' events with this search's id).
   */
  async vsearch(req, onInfo = null) {
    const id = ++this.reqId;
    await this.start();
    if (id !== this.reqId || !this.worker) return null;
    if (gameElsewhere()) {
      enginePaused();
      return null;
    }
    if (this.busy) {
      this.interruptRunning();
      await this.start();
      if (id !== this.reqId) return null;
    }
    this.busy = true;
    this.runningId = id;
    return new Promise((resolve) => {
      let off = null, watch = null;
      const finish = (r) => { if (off) off(); clearInterval(watch); resolve(r); };
      off = this.on((m) => {
        if (m.id !== id) return;
        if (m.type === 'vdone') finish(m.result);
        else if (m.type === 'error') finish(null);
        else if (m.type === 'info' && onInfo && m.line && m.line.startsWith('vinfo ')) onInfo(m.line);
      });
      // Another search came after this one: its answer will never be heard.
      watch = setInterval(() => { if (this.reqId !== id) finish(null); }, 250);
      this.worker.postMessage({ type: 'vsearch', id, req });
    });
  }

  /** Stop the running search (its output is dropped from now on) and any waiting to start. */
  stop() {
    if (this.busy) this.interruptRunning();
    this.reqId++;
  }

  interruptRunning() {
    if (this.clock) {
      stopClock(this.clock, this.runningId);
    } else {
      // No shared memory: a search cannot be interrupted, so replace the worker.
      this.restart();
    }
    this.busy = false;
  }

  restart() {
    this.cancelInit?.();
    this.cancelInit = null;
    if (this.worker) this.worker.terminate();
    for (const w of this.helpers || []) w.terminate();
    this.helpers = null;
    this.worker = null;
    this.ready = null;
    this.busy = false;
  }
}
