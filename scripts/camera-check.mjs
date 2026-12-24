// Checks the board's camera with many timelines, on phone and desktop windows, in the flat and 3D
// views: Go to the present shows the boards on the present, and each move of an action being built
// brings the board it makes into view, whole and clear of the tools and the submit bar, and taking
// it back returns the camera, unless the user moved it. A development tool, not part of the checks:
//   (cd .tools/pw && npm i playwright)   the local server on :8090, then
//   node scripts/camera-check.mjs [size filter] [--shots dir]
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
const { chromium } = createRequire(new URL('../.tools/pw/', import.meta.url))('playwright');
const args = process.argv.slice(2), si = args.indexOf('--shots');
const shots = si >= 0 ? args.splice(si, 2)[1] : null;
const sf = args[0] ? new RegExp(args[0]) : null;
const ROOT = process.env.ROOT || 'http://localhost:8090/';
if (shots) mkdirSync(shots, { recursive: true });
const GAMES = JSON.parse(readFileSync(new URL('../tests/data/many-timelines.json', import.meta.url), 'utf8'));
const CASES = [['390x844', {}], ['360x640', {}], ['844x390', {}], ['768x1024', {}], ['1440x900', {}], ['1920x940', {}],
  ['390x844 parallel', { perspective: 'parallel' }], ['1440x900 parallel', { perspective: 'parallel' }], ['1440x900 history', { perspective: 'history' }], ['390x844 classic', { classic: true }]]
  .filter(([n]) => !sf || sf.test(n));

// In the page: which boards of `list` ([l, v]) are whole on the canvas and under nothing.
function helpers() {
  const frames = (n = 3) => new Promise((f) => { const g = () => (n-- ? requestAnimationFrame(g) : f()); g(); });
  const box = (b, l, v) => {
    const x0 = b.boardX(v), y0 = b.boardY(l), at = [[x0, y0], [x0 + b.bw, y0], [x0, y0 + b.bh], [x0 + b.bw, y0 + b.bh]];
    let pts;
    if (b.perspOn) {
      const pb = (b.perspBoards || []).find((p) => p.l === l && p.v === v);
      if (!pb) return null;
      const [a, bb, c, d, e, f] = pb.m;
      pts = at.map(([x, y]) => [a * x + c * y + e, bb * x + d * y + f]);
    } else pts = at.map(([x, y]) => b.toScreen(x, y));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const whole = (b, l, v) => {
    const r = box(b, l, v), cr = b.canvas.getBoundingClientRect();
    if (!r || r[0] < -1 || r[1] < 15 || r[2] > b.w + 1 || r[3] > b.h + 1) return false;
    return ![...b.canvas.parentElement.querySelectorAll('.draft-bar, .board-tools')].some((e) => {
      const q = e.getBoundingClientRect();
      return q.width && r[0] < q.right - cr.left - 1 && r[2] > q.left - cr.left + 1 && r[1] < q.bottom - cr.top - 1 && r[3] > q.top - cr.top + 1;
    });
  };
  // The boards on the present, and how many must be whole: all that fit at a readable size.
  const present = (b) => {
    const pv = b.presentV();
    const on = b.view.timelines.filter((t) => t.active && b.boards.has(`${t.l},${pv}`) && b.n * t.end[0] + t.end[1] === pv).map((t) => t.l);
    return { on: on.length, seen: on.filter((l) => whole(b, l, pv)).length, px: +b.cam.s.toFixed(1) };
  };
  const cam = (b) => ({ ...(b.target || b.cam) });
  const near = (a, c) => Math.abs(a.x - c.x) * c.s < 1 && Math.abs(a.y - c.y) * c.s < 1 && Math.abs(a.s / c.s - 1) < 0.01;
  Object.assign(window, { camCheck: { frames, box, whole, present, cam, near } });
}

async function standard(p, out) {
  for (const [gi, game] of GAMES.entries()) {
    const res = await p.evaluate(async ({ game, gi }) => {
      const { frames, whole, present, cam, near } = window.camCheck, an = kairosApp.pages.analysis, b = kairosApp.board, input = kairosApp.input; input.autoSubmitBy = {}; // the draft stays to be looked at
      an.load(game); await frames();
      const rows = [], line = an.mainline(); let seed = 7 + gi;
      const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
      for (let i = 6; i < line.length - 1; i += 3) {
        an.goto(line[i]); await frames(2);
        document.querySelector('#tool-present').click(); await frames();
        rows.push({ kind: 'present', ply: i, ...present(b) });
        // An action built from here, each move after the user has zoomed in on the piece's board.
        for (const zoom of [0, 1]) {
          const start = cam(b);
          for (let k = 0; k < 4; k++) {
            const v = b.view, moves = [];
            for (const t of v.timelines.filter((x) => x.status === 'mandatory')) {
              const bd = b.boards.get(`${t.l},${b.n * v.present + v.player}`);
              if (!bd) continue;
              for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
                const sq = { l: t.l, t: bd.t, c: bd.c, v: bd.v, x, y };
                if (!b.isInteresting(sq) || rnd(4)) continue;
                for (const to of an.rules.call({ cmd: 'targets', node: an.cur, draft: input.draft, from: [sq.l, sq.t, x, y] }).targets) moves.push([sq, to]);
              }
            }
            const travel = moves.filter(([a, t]) => a.l !== t[0] || a.t !== t[1]);
            const pick = travel.length && rnd(2) ? travel : moves;
            if (!pick.length) break;
            const [sq, to] = pick[rnd(pick.length)];
            if (zoom) { b.lookAt(sq.l, sq.v, Math.min(b.w, b.h) / 14, false); await frames(1); }
            const had = new Set(b.boards.keys()), was = cam(b);
            const n = input.draft.length; input.play(sq, to, input.promotionOptions(sq, to)[0]); await frames(4);
            if (input.draft.length !== n + 1) continue;
            const made = [...b.boards.values()].filter((x) => !had.has(`${x.l},${x.v}`));
            const arrival = made.filter((x) => made.length < 2 || x.l !== sq.l);
            rows.push({ kind: zoom ? 'move zoomed' : 'move', ply: i, on: arrival.length, seen: arrival.filter((x) => whole(b, x.l, x.v)).length, px: +b.cam.s.toFixed(1), made: made.map((x) => [x.l, x.v]) });
            const mv = input.draft[input.draft.length - 1], again = async () => { input.draft.push(mv); input.refresh(); await frames(4); };
            input.undo(); await frames(4);
            rows.push({ kind: 'undo', ply: i, on: 1, seen: +near(cam(b), was) });
            await again();
            if (k === 1) { // the user looks elsewhere, then takes it back: the camera is theirs
              const c = cam(b), mine = { x: c.x + 30, y: c.y, s: c.s }; b.moveTo(mine, false); await frames(1);
              input.undo(); await frames(4);
              rows.push({ kind: 'undo after a pan', ply: i, on: 1, seen: +near(cam(b), mine) });
              b.moveTo(was, false); await frames(1); await again();
            }
          }
          input.clear(); await frames();
          if (!zoom) rows.push({ kind: 'clear', ply: i, on: 1, seen: +near(cam(b), start) });
        }
      }
      return rows;
    }, { game, gi });
    out.push(...res.map((r) => ({ game: gi, ...r })));
  }
}

// A rule variant's board: turns of random moves (travels when there are any), then the same two checks.
async function variant(p, id, out) {
  await p.evaluate((x) => { location.hash = '#/analysis?rules=' + x; }, id);
  await p.waitForFunction((x) => kairosApp.pages.variants.game?.v.id === x, id);
  out.push(...await p.evaluate(async (id) => {
    const R = await import(new URL('js/variants/core/rules.js', location.href).href), { frames, whole, present, cam, near } = window.camCheck;
    const t = () => kairosApp.pages.variants.game, rows = []; let seed = 11;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    await frames(5);
    for (let turn = 0; turn < 14 && !t().over; turn++) {
      const b = t().board; t().autoSubmitIfDone = () => {}; // the draft stays to be looked at
      b.goPresent(); await frames();
      rows.push({ kind: 'present', ply: turn, ...present(b) });
      for (let k = 0; k < 6 && !R.submitStatus(t().cur, t().seat).ok; k++) {
        const must = new Set(R.playable(t().cur, t().seat).must);
        const all = R.seatMoves(t().cur, t().seat).filter((m) => must.has(m.from[0]));
        const travel = all.filter((m) => m.to && (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]));
        const list = travel.length && turn > 2 ? travel : all;
        if (!list.length) break;
        const m = list[rnd(list.length)], had = new Set(b.boards.keys()), n = t().draft.length;
        b.lookAt(m.from[0], m.from[1] + b.n, Math.min(b.w, b.h) / (1.7 * b.bh), false); await frames(1);
        const was = cam(b), play = async () => { b.cbSquare(m.from); b.cbSquare(m.to); await frames(4); document.querySelector('.promo-choice')?.click(); await frames(3); };
        await play();
        if (t().draft.length !== n + 1) continue;
        const made = [...b.boards.values()].filter((x) => !had.has(`${x.l},${x.v}`) && !x.passed);
        const arrival = made.filter((x) => made.length < 2 || x.l !== m.from[0]);
        rows.push({ kind: 'move zoomed', ply: turn, on: arrival.length, seen: arrival.filter((x) => whole(b, x.l, x.v)).length, px: +b.cam.s.toFixed(1), made: made.map((x) => [x.l, x.v]) });
        t().dom.undo.click(); await frames(4);
        rows.push({ kind: 'undo', ply: turn, on: 1, seen: +near(cam(b), was) });
        await play();
      }
      if (!R.submitStatus(t().cur, t().seat).ok) break;
      t().submit(); await frames(4);
    }
    return rows.map((r) => ({ game: id, ...r }));
  }, id));
}

const b = await chromium.launch({ channel: 'msedge' }); let bad = 0;
const run = async ([name, opt]) => {
  const [w, h] = name.split(' ')[0].split('x').map(Number), touch = Math.min(w, h) < 800;
  const c = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch });
  await c.addInitScript((o) => {
    localStorage.setItem('kairos.prefs', JSON.stringify({ animations: false, perspective: o.perspective || null }));
    if (o.classic) localStorage.setItem('kairos.boardTheme', '"classic"');
  }, opt);
  await c.route(/rpc\/(ping|leave)/, (r) => r.abort());
  const p = await c.newPage(), errs = [], out = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(ROOT + '#/analysis'); await p.waitForFunction(() => window.kairosApp?.route === 'analysis' && kairosApp.board.view);
  await p.waitForTimeout(500); await p.evaluate(helpers);
  await standard(p, out);
  if (shots) {
    const worst = out.find((r) => r.kind === 'present' && !r.seen) || out.filter((r) => r.kind === 'present').at(-1);
    await p.evaluate(async ({ g, ply }) => { const an = kairosApp.pages.analysis; an.load(g); await window.camCheck.frames(); an.goto(an.mainline()[ply]); document.querySelector('#tool-present').click(); await window.camCheck.frames(); }, { g: GAMES[worst.game], ply: worst.ply });
    await p.screenshot({ path: `${shots}/${name.replace(/ /g, '-')}.png` });
  }
  for (const id of ['four', 'atomic']) await variant(p, id, out);
  // Present: one board whole at the least, and all of them unless they are already drawn small.
  const line = {};
  for (const r of out) {
    const k = `${typeof r.game === 'number' ? 'standard' : r.game} ${r.kind}`, s = line[k] ||= { n: 0, none: 0, part: 0, eg: null };
    s.n++;
    if (r.on && !r.seen) { s.none++; s.eg ||= r; } else if (r.seen < r.on) s.part++;
  }
  const fails = Object.values(line).reduce((a, s) => a + s.none, 0); bad += fails + errs.length;
  console.log(`${fails || errs.length ? 'BAD' : 'ok '} ${name}` + Object.entries(line).map(([k, s]) => `\n      ${k.padEnd(24)} ${s.n} checked, ${s.none} not whole, ${s.part} some whole${s.eg ? '  e.g. ' + JSON.stringify(s.eg) : ''}`).join('') + (errs.length ? '\n      ' + errs[0] : ''));
  await c.close();
};
for (let i = 0; i < CASES.length; i += 4) await Promise.all(CASES.slice(i, i + 4).map((x) => run(x).catch((e) => { bad++; console.log('BAD', x[0], e.message.split('\n')[0]); })));
await b.close(); process.exit(bad ? 1 : 0);
