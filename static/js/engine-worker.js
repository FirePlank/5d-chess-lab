// Engine worker: runs Kairos searches off the main thread.
//
// in:  {type:'init', module, clock?, hashMb, threads, memory, options?}  (memory: the limits of
//        the shared memory the module imports; with threads > 1 a pool of threads - 1 thread
//        workers is started on it; options: [name, value] engine options)
//      {type:'search', id, position, movetime, depth?, nodes?, newGame?, resume?, timeLeft?, increment?, delay?, delayPerTimeline?, book?, draft?, require?}
//      {type:'vsearch', id, req}  (a rule variant's search: req is the core's vsearch request)
// out: {type:'ready', threads} | {type:'degraded', message, threads} (helpers failed: one thread) | {type:'info', id, line} | {type:'done', id, bestmove}
//      {type:'vdone', id, result}
//      {type:'error', id?, message}
import { instantiate, startClock, clockStopped } from './wasi.js';

let kairos = null;
let current = 0;
let clock = null;

/** How long a thread worker may take to load before the engine gives up on the helpers. */
const THREAD_START_MS = 15_000;

/**
 * Start `n` thread workers on `memory`; returns the wasi-threads `thread-spawn` import. Throws
 * (after terminating the ones that did start) if any worker fails to load or doesn't answer in
 * time: the caller then searches on one thread.
 */
async function threadPool(n, module, memory, clock) {
  const slots = new Int32Array(new SharedArrayBuffer(4 * Math.max(1, n)));
  const workers = [];
  let pool;
  try {
    pool = await Promise.all(Array.from({ length: n }, (_, slot) => new Promise((resolve, reject) => {
      const w = new Worker(new URL('./thread-worker.js', import.meta.url), { type: 'module' });
      workers.push(w);
      const timer = setTimeout(() => reject(new Error(`search thread worker did not start in ${THREAD_START_MS / 1000} s`)), THREAD_START_MS);
      w.onmessage = (e) => { clearTimeout(timer); e.data.type === 'ready' ? resolve(w) : reject(new Error(e.data.message)); };
      w.onerror = (e) => {
        // Handled here: unhandled, a helper's error goes on up to the page as an engine crash.
        e.preventDefault();
        clearTimeout(timer);
        reject(new Error(e.message || 'search thread worker failed to start'));
      };
      w.postMessage({ type: 'init', module, memory, clock, slots: slots.buffer, slot });
    })));
  } catch (err) {
    for (const w of workers) w.terminate();
    throw err;
  }
  let nextTid = 1;
  return (arg) => {
    for (let i = 0; i < pool.length; i++) {
      if (Atomics.compareExchange(slots, i, 0, 1) === 0) {
        const tid = nextTid++;
        pool[i].postMessage({ type: 'start', tid, arg });
        return tid;
      }
    }
    return -6; // EAGAIN: the search goes on without that helper.
  };
}

/**
 * The search's shared memory: the module's limits, or a smaller maximum if the browser won't
 * reserve that much (iOS WebKit refuses 4 GB; see kairos.js's newMemory).
 */
function sharedMemory(desc) {
  const own = desc.maximum ?? 65536;
  const maximums = [own];
  for (let m = own >> 1; m >= desc.initial && maximums.length < 6; m >>= 1) maximums.push(m);
  for (let i = 0; ; i++) {
    try {
      return new WebAssembly.Memory({ initial: desc.initial, maximum: maximums[i], shared: true });
    } catch (e) {
      if (i + 1 >= maximums.length) throw e;
    }
  }
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      const memory = sharedMemory(msg.memory);
      let threads = Math.max(1, msg.threads | 0);
      let threadSpawn = () => -6;
      if (threads > 1) {
        // Helpers that can't start (seen on iOS: "search thread worker failed to start") cost
        // the engine its helpers, not the engine: it searches on one thread and says why.
        try {
          threadSpawn = await threadPool(threads - 1, msg.module, memory, msg.clock);
        } catch (err) {
          self.postMessage({ type: 'degraded', message: (err && err.message) || String(err), threads });
          threads = 1;
        }
      }
      clock = msg.clock;
      kairos = await instantiate(msg.module, {
        clock: msg.clock,
        memory,
        threadSpawn,
        onInfo: (line) => self.postMessage({ type: 'info', id: current, line }),
      });
      kairos.call({ cmd: 'set_hash', mb: msg.hashMb || 64 });
      kairos.call({ cmd: 'set_option', name: 'Threads', value: threads });
      for (const [name, value] of msg.options || []) kairos.call({ cmd: 'set_option', name, value });
      self.postMessage({ type: 'ready', threads });
    } else if (msg.type === 'search') {
      current = msg.id;
      // Stopped before it began (the page moved on while an earlier search ran): skip it.
      if (clockStopped(clock, msg.id)) {
        self.postMessage({ type: 'done', id: msg.id, bestmove: null });
        return;
      }
      startClock(clock, msg.id);
      const r = kairos.call({
        cmd: 'search',
        position: msg.position,
        movetime: msg.movetime,
        depth: msg.depth,
        nodes: msg.nodes,
        newGame: msg.newGame,
        resume: msg.resume,
        timeLeft: msg.timeLeft,
        increment: msg.increment,
        delay: msg.delay,
        delayPerTimeline: msg.delayPerTimeline,
        multiPV: msg.multiPV,
        skillLevel: msg.skillLevel,
        book: !!msg.book,
        draft: msg.draft,
        require: msg.require,
      });
      if (r.ok) self.postMessage({ type: 'done', id: msg.id, bestmove: r.bestmove });
      else self.postMessage({ type: 'error', id: msg.id, message: r.error });
    } else if (msg.type === 'vsearch') {
      current = msg.id;
      if (clockStopped(clock, msg.id)) {
        self.postMessage({ type: 'vdone', id: msg.id, result: null });
        return;
      }
      startClock(clock, msg.id);
      const r = kairos.call({ ...msg.req, cmd: 'vsearch' });
      if (r.ok) self.postMessage({ type: 'vdone', id: msg.id, result: r });
      else self.postMessage({ type: 'error', id: msg.id, message: r.error });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String((err && err.message) || err), fatal: true });
  }
};
