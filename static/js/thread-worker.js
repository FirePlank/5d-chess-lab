// One search thread of the multi-threaded engine (wasi-threads). The page (kairos.js) starts a
// pool of these before the engine worker: a worker busy in a synchronous search cannot wait for
// new workers to load, and iOS WebKit fails to load workers started from inside a worker. Each
// `start`, from the engine worker over this worker's MessagePort, runs one Rust thread
// (`wasi_thread_start`) on the engine's shared memory, then frees this worker's pool slot.
import { instantiateThread } from './wasi.js';

let ctx = null;

function onMessage(e) {
  const m = e.data;
  if (m.type === 'init') {
    ctx = { module: m.module, memory: m.memory, clock: m.clock, slots: new Int32Array(m.slots), slot: m.slot };
    if (m.port) m.port.onmessage = onMessage;
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'start') {
    try {
      instantiateThread(ctx.module, ctx).wasi_thread_start(m.tid, m.arg);
    } catch (err) {
      console.error('kairos search thread', m.tid, err);
    } finally {
      // The engine compacts the ports after startup failures. Release its assigned slot.
      Atomics.store(ctx.slots, m.slot ?? ctx.slot, 0);
    }
  }
}

self.onmessage = onMessage;
