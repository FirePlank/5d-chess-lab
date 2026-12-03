// Calibration of game review (docs/GAME_REVIEW.md): the browser core in Node worker threads,
// scheduled as static/js/review.js schedules a review (chunks of consecutive positions, each from
// its last position back to its first on a cleared hash, one thread per engine, a node limit,
// `MateVerify counted`), so its timings and judgments are the site's. Node runs the same V8 and
// WebAssembly as Chrome, without a hidden page's throttling.
//
//   node scripts/review-calibrate.mjs fetch [count] > target/review-corpus.jsonl
//       the latest finished games of the site (public records), one JSON line each
//   node scripts/review-calibrate.mjs run <corpus> <out.json> --nodes N [--engines 7] [--chunk 2]
//       [--sample 30] [--batch] [--cap 20000]
//       review a sample of the corpus's games (10+ actions, spread over their lengths), one game
//       after another as a player would (--batch: all positions as one review, for a reference;
//       --cap: each search's time cap, the stall watchdog 10 s after it)
//   node scripts/review-calibrate.mjs compare <corpus> <ref.json> <run.json>...
//       judgment agreement with the reference, time per game, the reference's noise and rates
//   node scripts/review-calibrate.mjs fit <corpus> <run.json>
//       the win curve's slope fitted to the games' results (a --batch run of every game)
// Needs `cargo wasm` first.
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const WASM = new URL('../target/wasm32-wasip1-threads/release/kairos_wasm.wasm', import.meta.url);
const CHUNK = 2;

if (!isMainThread) {
  // An engine: one core instance, searching what it is sent.
  globalThis.self = globalThis;
  const { instantiate } = await import('../static/js/wasi.js');
  const lines = [];
  const desc = workerData.memory;
  let k = null;
  const start = async () => {
    const memory = new WebAssembly.Memory({ initial: desc.initial, maximum: desc.maximum, shared: true });
    k = await instantiate(workerData.module, { memory, onInfo: (l) => lines.push(l) });
    k.call({ cmd: 'set_hash', mb: 16 });
    k.call({ cmd: 'set_option', name: 'MateVerify', value: 'counted' });
  };
  await start();
  parentPort.on('message', async (m) => {
    lines.length = 0;
    const t = performance.now();
    try {
      const r = k.call({ cmd: 'search', position: m.position, nodes: m.nodes, newGame: m.newGame, movetime: m.capMs });
      parentPort.postMessage({ id: m.id, ok: r.ok, error: r.error, bestmove: r.bestmove, ms: performance.now() - t, lines: lines.filter((l) => / depth /.test(' ' + l)).slice(-1) });
    } catch (e) {
      // A trap leaves the instance unusable: a new one for the next search.
      parentPort.postMessage({ id: m.id, ok: false, error: String(e && e.message), lines: [] });
      await start();
    }
  });
} else {
  globalThis.self = globalThis;
  const { parseInfo } = await import('../static/js/kairos.js');
  const { instantiate, importedMemory } = await import('../static/js/wasi.js');
  const { summarize, chances } = await import('../static/js/review-stats.js');
  const [cmd, ...args] = process.argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf('--' + name); return i < 0 ? def : args[i + 1] === undefined || args[i + 1].startsWith('--') ? true : args[i + 1]; };

  /** A rules instance (main thread) for positions. */
  async function rulesCore() {
    const bytes = readFileSync(WASM);
    const module = await WebAssembly.compile(bytes);
    const desc = importedMemory(bytes);
    const memory = new WebAssembly.Memory({ initial: desc.initial, maximum: desc.maximum, shared: true });
    return { k: await instantiate(module, { memory }), module, desc };
  }

  function positionsOf(k, text) {
    const r = k.call({ cmd: 'load', text });
    if (!r.ok) throw new Error(r.error);
    const nodes = r.tree.nodes;
    const positions = r.mainline.map((id) => {
      const v = k.call({ cmd: 'view', node: id, draft: [] }).view;
      const over = v.status === 'checkmate' ? { mate: v.player ? 1 : -1, recorded: true }
        : v.status === 'exiled-white' ? { mate: -1, recorded: true }
        : v.status === 'exiled-black' ? { mate: 1, recorded: true }
        : v.status === 'stalemate' ? { cp: 0 } : null;
      return { position: v.position, blackToMove: v.player === 1, score: over };
    });
    return {
      positions, movers: r.mainline.map((id) => !!nodes[id].player), book: r.mainline.map((id) => !!nodes[id].book),
      lans: r.mainline.slice(1).map((id) => nodes[id].lan), result: r.meta.result, reason: r.meta.reason || '',
    };
  }

  /** The sample: games of 10+ actions spread evenly over their lengths. */
  function sample(k, corpus, count) {
    const games = readFileSync(corpus, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const ok = [];
    for (const g of games) {
      try { const p = positionsOf(k, g.record); if (p.positions.length > 10) ok.push({ id: g.id, p }); } catch (e) { /* unreadable */ }
    }
    ok.sort((a, b) => a.p.positions.length - b.p.positions.length || (a.id < b.id ? -1 : 1));
    if (count >= ok.length) return ok;
    return Array.from({ length: Math.min(count, ok.length) }, (_, i) => ok[Math.floor((i * (ok.length - 1)) / Math.max(1, count - 1))]);
  }

  /** Review `positions` on `pool` (as review.js's Review.run). */
  async function review(pool, positions, nodes, chunk, progress = null) {
    const results = positions.map((p) => (p.score ? { score: p.score, known: true } : null));
    const todo = positions.map((p, i) => i).filter((i) => !positions[i].score);
    const queue = [];
    for (let c = 0; c < todo.length; c += chunk) queue.push(todo.slice(c, c + chunk));
    await Promise.all(pool.slice(0, Math.max(1, Math.min(pool.length, queue.length))).map(async (eng) => {
      while (queue.length) {
        const ch = queue.shift();
        for (let j = ch.length - 1; j >= 0; j--) {
          const i = ch[j], p = positions[i];
          const r = await eng.search({ position: p.position, nodes, newGame: j === ch.length - 1 });
          if (progress) progress();
          if (r.ms > 3000) console.error(`slow search: ${Math.round(r.ms)} ms (${nodes} nodes) at ${p.position.slice(0, 60)}… (${p.position.length} chars)`);
          if (!r.ok || !r.lines.length) { if (!r.ok) console.error('search failed:', r.error); results[i] = null; continue; }
          const info = parseInfo(r.lines[0], p.blackToMove);
          const score = info.mate != null ? { mate: info.mate } : { cp: info.cp };
          if (info.wdl) score.wdl = info.wdl;
          results[i] = { score, best: r.bestmove, depth: info.depth, nodes: info.nodes };
        }
      }
    }));
    return results;
  }

  /** Engines; a search still running 10 s past its cap is a stall (as review.js's watchdog): the engine is replaced. */
  function enginePool(module, desc, n, capMs) {
    return Array.from({ length: n }, () => {
      const eng = { w: null, waiting: new Map(), next: 0 };
      const spawn = () => {
        eng.w = new Worker(fileURLToPath(import.meta.url), { workerData: { module, memory: desc } });
        eng.w.on('message', (m) => { const f = eng.waiting.get(m.id); eng.waiting.delete(m.id); if (f) f(m); });
      };
      spawn();
      eng.search = (req) => new Promise((res) => {
        const id = ++eng.next;
        const timer = setTimeout(() => {
          eng.waiting.delete(id);
          eng.w.terminate();
          spawn();
          res({ id, ok: false, error: 'stalled', lines: [], ms: capMs + 10_000 });
        }, capMs + 10_000);
        eng.waiting.set(id, (m) => { clearTimeout(timer); res(m); });
        eng.w.postMessage({ ...req, capMs, id });
      });
      return eng;
    });
  }

  if (cmd === 'fetch') {
    const net = readFileSync(new URL('../static/js/net.js', import.meta.url), 'utf8');
    const url = /SUPABASE_URL = '([^']+)'/.exec(net)[1], key = /SUPABASE_KEY = '([^']+)'/.exec(net)[1];
    const count = +(args[0] || 1000);
    const r = await fetch(`${url}/rest/v1/games?select=id,record,variant&order=created_at.desc&limit=${count}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    for (const g of await r.json()) process.stdout.write(JSON.stringify({ id: g.id, variant: g.variant, record: g.record.replace(/ ?\{\[%clk [^\]]*\]\}/g, '') }) + '\n');
  } else if (cmd === 'run') {
    const [corpus, out] = args;
    const nodes = +opt('nodes'), engines = +opt('engines', 7), chunk = +opt('chunk', CHUNK), count = +opt('sample', 30);
    const { k, module, desc } = await rulesCore();
    const games = sample(k, corpus, count);
    const pool = enginePool(module, desc, engines, +opt('cap', 20_000));
    const rec = { nodes, engines, chunk, batch: !!opt('batch', false), games: [] };
    const t0 = performance.now();
    if (rec.batch) {
      const all = games.flatMap((g) => g.p.positions);
      let done = 0;
      const res = await review(pool, all, nodes, chunk, () => { if (++done % 100 === 0) process.stderr.write(`
${done}/${all.length}`); });
      let at = 0;
      for (const g of games) { rec.games.push({ id: g.id, results: res.slice(at, at + g.p.positions.length) }); at += g.p.positions.length; }
    } else {
      for (const g of games) {
        const t = performance.now();
        const results = await review(pool, g.p.positions, nodes, chunk);
        rec.games.push({ id: g.id, n: g.p.positions.length, ms: performance.now() - t, results });
        process.stderr.write(`\r${rec.games.length}/${games.length}`);
      }
    }
    rec.ms = performance.now() - t0;
    writeFileSync(out, JSON.stringify(rec));
    console.error(`\n${out}: ${games.length} games, ${(rec.ms / 1000).toFixed(1)} s`);
    for (const e of pool) e.w.terminate();
  } else if (cmd === 'compare') {
    const [corpus, refFile, ...runs] = args;
    const { k } = await rulesCore();
    const ref = JSON.parse(readFileSync(refFile, 'utf8'));
    const byId = new Map(sample(k, corpus, ref.games.length).map((g) => [g.id, g]));
    const sameAction = (a, b) => !!a && !!b && a.trim().split(/\s+/).sort().join(' ') === b.trim().split(/\s+/).sort().join(' ');
    const steps = (opt('steps', '0.1,0.2,0.3') + '').split(',').map(Number);
    const judged = (p, results) => {
      const scores = results.map((r) => r && r.score);
      const best = results.map((r, i) => i > 0 && sameAction(results[i - 1]?.best, p.lans[i - 1]));
      const drops = scores.map((x, i) => {
        if (!i || !x || !scores[i - 1] || x.mate != null || scores[i - 1].mate != null) return null;
        const d = chances(scores[i - 1]) - chances(x);
        return p.movers[i] ? -d : d;
      });
      return { ...summarize(scores, p.movers, p.book, best), best, drops };
    };
    // The reference: the drops of the engine's own choices (search noise) and of the other actions.
    const noise = [], others = [];
    let sides = 0;
    for (const g of ref.games) {
      const p = byId.get(g.id).p, j = judged(p, g.results);
      sides += 2;
      for (let i = 1; i < p.positions.length; i++) if (!p.book[i] && j.drops[i] != null) (j.best[i] ? noise : others).push(j.drops[i]);
    }
    const q = (xs, f) => { const s = [...xs].sort((a, b) => a - b); return s.length ? +s[Math.floor(f * (s.length - 1))].toFixed(3) : null; };
    console.log(`reference ${refFile}: ${ref.nodes} nodes, ${ref.games.length} games`);
    console.log(`  drops of the engine's own choices (noise): n=${noise.length} p50 ${q(noise, 0.5)} p90 ${q(noise, 0.9)} p95 ${q(noise, 0.95)} p99 ${q(noise, 0.99)}`);
    console.log(`  other actions: n=${others.length} p50 ${q(others, 0.5)} p75 ${q(others, 0.75)} p90 ${q(others, 0.9)}`);
    console.log(`  per player and game, drops of at least ${steps.join(' / ')}: ${steps.map((s) => (others.filter((d) => d >= s).length / sides).toFixed(2)).join(' / ')}`);
    console.log('run                      agree  missed  extra  off2   dropErr  ms@30pos  ms/pos  median');
    for (const f of runs) {
      const run = JSON.parse(readFileSync(f, 'utf8'));
      const rank = { inaccuracy: 1, mistake: 2, blunder: 3 };
      let n = 0, agree = 0, missed = 0, extra = 0, refL = 0, runL = 0, err = 0, errN = 0, off2 = 0, nodes = 0, ms = 0;
      const times = [];
      run.games.forEach((g, gi) => {
        const p = byId.get(g.id).p, a = judged(p, ref.games.find((x) => x.id === g.id).results), b = judged(p, g.results);
        for (let i = 1; i < p.positions.length; i++) {
          if (p.book[i]) continue;
          const x = a.judgments[i] ? rank[a.judgments[i].kind] : 0, y = b.judgments[i] ? rank[b.judgments[i].kind] : 0;
          n++; agree += x === y; missed += x && !y; extra += !x && y; off2 += Math.abs(x - y) >= 2; refL += !!x; runL += !!y;
          if (a.drops[i] != null && b.drops[i] != null) { err += Math.abs(a.drops[i] - b.drops[i]); errN++; }
        }
        if (g.ms != null) { times.push([p.positions.length, g.ms]); ms += g.ms; nodes += g.results.reduce((s, r) => s + (r && !r.known ? r.nodes || 0 : 0), 0); }
      });
      const N = times.length, sx = times.reduce((s, t) => s + t[0], 0), sy = times.reduce((s, t) => s + t[1], 0);
      const sxx = times.reduce((s, t) => s + t[0] * t[0], 0), sxy = times.reduce((s, t) => s + t[0] * t[1], 0);
      const slope = N > 1 ? (N * sxy - sx * sy) / (N * sxx - sx * sx) : 0, icpt = N ? (sy - slope * sx) / N : 0;
      const med = times.map((t) => t[1]).sort((x, y) => x - y)[Math.floor(N / 2)];
      const pad = (v, w) => String(v).padEnd(w);
      console.log(pad(f.replace(/^.*[\\/]/, ''), 25) + pad((agree / n).toFixed(3), 7) + pad((missed / Math.max(1, refL)).toFixed(3), 8) + pad((extra / Math.max(1, runL)).toFixed(3), 7)
        + pad((off2 / n).toFixed(3), 7) + pad((err / errN).toFixed(4), 9) + pad(Math.round(icpt + slope * 30), 10) + pad(Math.round(slope), 8) + pad(Math.round(med || 0), 8));
    }
  } else if (cmd === 'fit') {
    // The win curve's slope: White's result against the reviewed score of each position
    // (centipawns, White's view), by maximum likelihood of a logistic, with a 90% interval from
    // resampling games (a game's positions are not independent). Games ended by abandonment say
    // nothing about the position and are left out. Split by who played: in games against Kairos
    // the curve mixes Kairos turning its advantages into wins (very steep) with people failing to
    // (flat), so only games between people say how people convert.
    const [corpus, file] = args;
    const { k } = await rulesCore();
    const records = new Map(readFileSync(corpus, 'utf8').split('\n').filter(Boolean).map((l) => { const g = JSON.parse(l); return [g.id, g.record]; }));
    const run = JSON.parse(readFileSync(file, 'utf8'));
    const games = [];
    for (const g of run.games) {
      const rec = records.get(g.id), r = k.call({ cmd: 'load', text: rec });
      const y = { '1-0': 1, '0-1': 0, '1/2-1/2': 0.5 }[r.meta.result];
      if (!r.ok || y == null || /abandon/i.test(r.meta.reason || '')) continue;
      const head = rec.slice(0, 800);
      const level = /Kairos/.test(head) ? +((/Kairos \(Level (\d)\)/.exec(head) || [0, 8])[1]) : 0;
      const kairosWhite = /\[White "Kairos/.test(head);
      const pts = [];
      g.results.forEach((res, i) => {
        if (res && !res.known && res.score.mate == null && !r.tree.nodes[r.mainline[i]].book) pts.push({ x: Math.max(-1000, Math.min(1000, res.score.cp)), y, i });
      });
      games.push({ level, kairosWhite, pts });
    }
    const fitK = (pts) => {
      let kk = 0.005;
      for (let it = 0; it < 60; it++) {
        let g1 = 0, g2 = 0;
        for (const { x, y } of pts) { const p = 1 / (1 + Math.exp(-kk * x)); g1 += (y - p) * x; g2 -= p * (1 - p) * x * x; }
        if (!g2) break;
        kk = Math.max(1e-5, Math.min(0.1, kk - g1 / g2));
      }
      return kk;
    };
    const report = (name, gs, keep = () => true) => {
      const pick = (g) => g.pts.filter((p) => keep(p, g));
      const all = gs.flatMap(pick);
      if (all.length < 30) return console.log(`${name.padEnd(36)} ${all.length} positions (too few)`);
      const ks = [];
      for (let b = 0; b < 300; b++) ks.push(fitK(Array.from({ length: gs.length }, () => pick(gs[Math.floor(Math.random() * gs.length)])).flat()));
      ks.sort((a, b) => a - b);
      console.log(`${name.padEnd(36)} ${String(gs.length).padStart(4)} games ${String(all.length).padStart(6)} positions  k ${fitK(all).toFixed(4)}  (90%: ${ks[15].toFixed(4)}-${ks[284].toFixed(4)})`);
    };
    const people = games.filter((g) => !g.level), kairos = games.filter((g) => g.level);
    const humanAhead = (p, g) => (g.kairosWhite ? p.x < 0 : p.x > 0);
    console.log(`k per cp of the engine's scale (the engine's own: ${(48 / 4350).toFixed(4)}; lichess's for chess: 0.0037)`);
    report('all games', games);
    report('people against people', people);
    report('people against people, positions 10+', people, (p) => p.i >= 10);
    report('against Kairos levels 1-3', kairos.filter((g) => g.level <= 3));
    report('against Kairos levels 4-8', kairos.filter((g) => g.level >= 4));
    report('against Kairos, the person ahead', kairos, humanAhead);
    report('against Kairos, Kairos ahead', kairos, (p, g) => !humanAhead(p, g));
  } else {
    console.error('usage: review-calibrate.mjs fetch | run | compare (see the top of the file)');
    process.exit(2);
  }
}
