// Run against the assembled Pages site after installing Playwright and its browsers.
// node tests/thread-workers.mjs _site webkit 3
// node tests/thread-workers.mjs _site msedge 16
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const [site = '_site', browser = 'webkit', count = '3'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)('playwright');
const engine = browser === 'msedge' ? playwright.chromium : playwright[browser];
const threads = Number(count);
const files = new Map(['coi-serviceworker.js', 'js/kairos.js', 'js/fairplay.js', 'js/wasi.js',
  'js/engine-worker.js', 'js/thread-worker.js', 'kairos.wasm'].map(file => ['/' + file, readFileSync(site + '/' + file)]));

let mode, requests;
const server = createServer(({ url }, res) => {
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' })
    .end('<!doctype html><script src="/coi-serviceworker.js"></script>');
  if (!files.has(url)) return res.writeHead(404).end();
  if (url === '/js/thread-worker.js') {
    requests++;
    if (mode !== 'standalone') return res.writeHead(503).end();
  }
  res.writeHead(200, { 'Content-Type': url.endsWith('.js') ? 'text/javascript' : 'application/wasm' }).end(files.get(url));
});

const b = await engine.launch(browser === 'msedge' ? { channel: browser } : {});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  for (mode of ['bundled', 'standalone', 'partial', 'single']) {
    requests = 0;
    const page = await b.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForFunction(() => crossOriginIsolated && !!navigator.serviceWorker.controller);
    const result = await page.evaluate(async ({ mode, threads }) => {
      let helpers = 0, searches = 0, slots;
      if (mode !== 'bundled') {
        window.Worker = class extends Worker {
          constructor(url, options) {
            if (String(url).startsWith('blob:') && (mode !== 'partial' || helpers++ === 0)) {
              throw new Error('Blob worker blocked');
            }
            super(url, options);
          }
          postMessage(msg, transfer) {
            if (msg.ports) slots = new Int32Array(msg.slots);
            super.postMessage(msg, transfer);
          }
        };
      }
      const { Engine, Rules } = await import('/js/kairos.js');
      const rules = await Rules.create();
      rules.call({ cmd: 'new', position: 'Standard' });
      const position = rules.call({ cmd: 'view', node: 0, draft: [] }).view.position;
      const engine = new Engine({ threads, hashMb: 32 });
      return new Promise((resolve, reject) => {
        setTimeout(() => reject(Error('Search timed out')), 30000);
        engine.on(m => {
          if (m.type === 'error' || m.type === 'crash') reject(Error(m.message));
          if (m.type === 'done') setTimeout(() => {
            if (slots && slots.filter(Boolean).length !== engine.threadsActive - 1) reject(Error('Unexpected active helper count ' + slots));
            if (++searches === 1) return engine.search({ position, movetime: 300 }).catch(reject);
            resolve({ threads: engine.threadsActive, move: m.bestmove });
          }, 100);
        });
        engine.search({ position, movetime: 500 }).catch(reject);
      });
    }, { mode, threads });
    assert.equal(result.threads, mode === 'single' ? 1 : mode === 'partial' ? threads - 1 : threads);
    assert.ok(result.move);
    assert.equal(requests === 0, mode === 'bundled');
    console.log(browser, mode, result);
    await page.close();
  }
} finally {
  server.close();
  await b.close();
}
