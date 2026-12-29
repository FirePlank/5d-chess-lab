// Engine worker: runs Kairos searches off the main thread.
//
// in:  {type:'init', module, clock?, hashMb, memory, shared?, slots?, ports?, options?}  (memory:
//        the limits of the shared memory the module imports; shared: that memory, made by the
//        page when it started thread workers on it, one MessagePort each in `ports` and a pool
//        slot each in `slots`; options: [name, value] engine options)
//      {type:'search', id, position, movetime, depth?, nodes?, newGame?, resume?, timeLeft?, otherTime?, increment?, delay?, delayPerTimeline?, book?, draft?, require?}
//      {type:'vsearch', id, req}  (a rule variant's search: req is the core's vsearch request)
// out: {type:'ready', threads} | {type:'info', id, line} | {type:'done', id, bestmove}
//      {type:'vdone', id, result}
//      {type:'error', id?, message}
import { instantiate, startClock, clockStopped } from './wasi.js';

let kairos = null;
let current = 0;
let clock = null;

/**
 * The wasi-threads `thread-spawn` import over the page's pool of thread workers (kairos.js
 * starts them: iOS WebKit fails to load workers started from inside a worker). `ports[i]`
 * reaches pool slot i; `slots[i]` is 1 while that worker runs a thread.
 */
function threadPool(ports, slots) {
  let nextTid = 1;
  return (arg) => {
    for (let i = 0; i < ports.length; i++) {
      if (Atomics.compareExchange(slots, i, 0, 1) === 0) {
        const tid = nextTid++;
        ports[i].postMessage({ type: 'start', tid, arg, slot: i });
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
function sharedMemory(desc, cap = 65536) {
  const own = Math.min(desc.maximum ?? 65536, cap);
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
      // The page made the memory when it started thread workers on it.
      const memory = msg.shared || sharedMemory(msg.memory, msg.memoryCap);
      const ports = msg.ports || [];
      const threads = ports.length + 1;
      const threadSpawn = ports.length ? threadPool(ports, new Int32Array(msg.slots)) : () => -6;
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
        otherTime: msg.otherTime,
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
