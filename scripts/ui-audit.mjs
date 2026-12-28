// Looks for broken layout on every page at many window sizes: text and buttons cut off by a box
// that does not scroll, things outside the window, sideways scrolling, controls under another
// element, and scrolling boxes too short to use. A development tool, not part of the checks:
//   (cd .tools/pw && npm i playwright)   the local server on :8090, then
//   node scripts/ui-audit.mjs [page filter] [size filter] [--shots dir]
// It uses the installed Edge, and never tells the live site it is there (presence calls are blocked).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const { chromium } = createRequire(new URL('../.tools/pw/', import.meta.url))('playwright');
const args = process.argv.slice(2), si = args.indexOf('--shots');
const shots = si >= 0 ? args.splice(si, 2)[1] : null;
const [pf, sf] = args.map((x) => new RegExp(x));
const ROOT = process.env.ROOT || 'http://localhost:8090/';
if (shots) mkdirSync(shots, { recursive: true });

const DESKTOP = ['3840x2160', '3440x1440', '2560x1440', '1920x1080', '1920x940', '1536x730', '1440x900', '1366x650', '1280x720', '1280x600', '1280x540',
  '1100x700', '1024x768', '1024x600', '960x500', '981x640', '901x700', '801x640', '801x1000', '700x620', '600x560', '561x540'];
const TOUCH = ['1180x820', '1024x1366', '820x1180', '768x1024', '600x960', '430x932', '412x915', '390x844', '390x664', '375x667', '360x640', '344x882', '320x568',
  '932x430', '844x390', '740x360', '667x375', '568x320'];

// In-page helpers for states a visitor meets only in the middle of a game.
const game = (js) => `(async()=>{ const $=(i)=>document.getElementById(i), on=(i,v)=>$(i).classList.toggle('hidden',!v);
  for (const i of ['og-actions-live','og-actions-draw','og-actions-over','og-actions-spectate','og-result','og-opp','og-claims','og-self','og-chat','og-watchers']) on(i,false);
  document.querySelectorAll('#side-game .clock, #side-game .og-clock').forEach(c=>{c.classList.remove('hidden'); if(!c.textContent.trim()) c.textContent='12:34';});
  document.querySelector('#side-game .tl-line').innerHTML='<span><b>Present T9</b></span><span>Timelines W 0 · B 1 · <b>Black +1</b> · next White timeline active</span>'; ${js} })()`;
const STATES = {
  spectate: game(`on('og-actions-spectate',1);on('og-chat',1);on('og-watchers',1);$('og-watchers-n').textContent='3';`),
  live: game(`on('og-actions-live',1);on('og-chat',1);on('og-chat-presets',1);if(!$('og-chat-presets').children.length)$('og-chat-presets').innerHTML='<button>Hello</button><button>Good luck</button><button>Have fun!</button><button>You too!</button>';`),
  away: game(`on('og-actions-draw',1);on('og-chat',1);on('og-opp',1);on('og-claims',1);on('og-self',1);$('og-opp-text').textContent='Your opponent left the game. You can claim victory now.';$('og-self').textContent='Reconnecting…';`),
  over: game(`on('og-actions-over',1);on('og-chat',1);on('og-result',1);$('og-result-score').textContent='1-0';$('og-result-text').textContent='Checkmate, White is victorious';`),
};
const dialog = (id) => `document.querySelectorAll('dialog[open]').forEach(d=>d.close());document.getElementById('${id}').showModal()`;
const GAME = process.env.GAME || '';
const PAGES = [
  ['home', '#/'], ['analysis', '#/analysis'], ['analysis-settings', '#/analysis', `document.getElementById('engine-settings-btn').click()`], ['editor', '#/editor'], ['play', '#/play'], ['openings', '#/openings'],
  ['practice', '#/practice'], ['puzzles', '#/puzzles'], ['themes', '#/puzzles/themes'], ['tutorial', '#/tutorial'], ['lesson', '#/tutorial/jurassic'],
  ['variants', '#/variants'], ['studies', '#/study'], ['practice-live', '#/practice', `document.querySelector('#practice-groups .checkmate').click()`],
  ['player', '#/player/26866761-4757-4638-aee0-f3f7e637b8c2'], ['menu', '#/', `document.getElementById('nav-toggle').click()`, null, true],
  ...['guide/play', 'guide/tutorial', 'guide/variants', 'guide/rules', 'guide/analysis', 'privacy.html', 'terms.html', 'broadcast.html'].map((x) => ['static-' + x.replace('.html', ''), x.includes('.') ? x : x + '/index.html']), ['games', '#/games'], ['leaderboard', '#/leaderboard'], ['players', '#/players'], ['rules', '#/rules'],
  ...(GAME ? Object.entries(STATES).map(([k, js]) => ['game-' + k, '#/game/' + GAME, js]) : []),
  ...['duck', 'fog', 'atomic', 'crazyhouse', 'spell', 'hex', 'cube', 'four', 'drawback'].flatMap((v) => [['analysis-' + v, '#/analysis?rules=' + v], ['local-' + v, '#/variants/local', null, v]]),
  ...['dlg-engine', 'dlg-load', 'dlg-export', 'dlg-game-setup', 'dlg-account', 'dlg-profile', 'dlg-settings', 'dlg-help', 'dlg-edit', 'dlg-save', 'dlg-confirm', 'dlg-continue', 'dlg-study', 'dlg-chapter', 'dlg-study-pick'].map((d) => ['modal-' + d.slice(4), '#/analysis', dialog(d)]),
].filter(([n]) => !pf || pf.test(n));

function audit() {
  const out = [], seen = new Set(), W = innerWidth, H = innerHeight;
  const modal = [...document.querySelectorAll('dialog[open]')].pop(), root = modal || document.body;
  const name = (e) => { const p = []; for (let x = e; x && x !== document.body && p.length < 3; x = x.parentElement) { p.unshift(x.id ? '#' + x.id : x.tagName.toLowerCase() + (x.classList[0] ? '.' + x.classList[0] : '')); if (x.id) break; } return p.join('>'); };
  const add = (kind, e, info) => { const k = kind + name(e) + info.replace(/\d+/g, ''); if (seen.has(k)) return; seen.add(k); out.push(`${kind.padEnd(8)} ${name(e)}  ${info}`); };
  const vis = (e) => !(e.closest('svg') && e.tagName !== 'svg') && !(document.querySelector('.vr-curtain:not(.hidden)') && e.closest('.board-tools')) && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !e.closest('.sr-only,.visually-hidden,[aria-hidden=true]:not(svg)');
  const cs = new Map(), st = (e) => cs.get(e) || (cs.set(e, getComputedStyle(e)), cs.get(e));
  const items = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const t = w.currentNode, e = t.parentElement; if (!t.data.trim() || !e || /^(SCRIPT|STYLE|OPTION|TEXTAREA|NOSCRIPT|TEMPLATE)$/.test(e.tagName) || !vis(e)) continue; const g = document.createRange(); g.selectNodeContents(t); for (const r of g.getClientRects()) if (r.width > 1 && r.height > 1) items.push([e, r, t.data.trim().slice(0, 26)]); }
  for (const e of root.querySelectorAll('button,input,select,textarea,a.btn,img,.clock')) if (vis(e)) { const r = e.getBoundingClientRect(); if (r.width > 1 && r.height > 1) items.push([e, r, '<' + (e.title || e.id || e.alt || e.className || e.tagName).toString().slice(0, 24) + '>']); }
  for (const [e, r0, txt] of items) {
    let r = { l: r0.left, r: r0.right, t: r0.top, b: r0.bottom }, fixed = false, sx = false, sy = false;
    for (let a = e; a && a !== document.documentElement; a = a.parentElement) {
      const s = st(a); if (a === e && r0.width && e.tagName !== 'SPAN' && /^</.test(txt)) { if (s.position === 'fixed') { fixed = true; break; } continue; }
      const b = a.getBoundingClientRect(), scX = /auto|scroll/.test(s.overflowX), scY = /auto|scroll/.test(s.overflowY), hX = /hidden|clip/.test(s.overflowX), hY = /hidden|clip/.test(s.overflowY);
      if (s.display !== 'inline') {
        const cx = Math.max(b.left - r.l, r.r - b.right), cy = Math.max(b.top - r.t, r.b - b.bottom);
        if (hX && !sx && cx > 2 && s.textOverflow !== 'ellipsis' && !(s.webkitLineClamp !== 'none')) add('CUT-X', e, `"${txt}" ${Math.round(cx)}px by ${name(a)}`);
        if (hY && !sy && cy > 2 && s.webkitLineClamp === 'none') add('CUT-Y', e, `"${txt}" ${Math.round(cy)}px by ${name(a)}`);
        if (scX || hX) { r.l = Math.max(r.l, b.left); r.r = Math.min(r.r, b.right); if (scX) sx = true; }
        if (scY || hY) { r.t = Math.max(r.t, b.top); r.b = Math.min(r.b, b.bottom); if (scY) sy = true; }
      }
      if (s.position === 'fixed') { fixed = true; break; }
    }
    const de = document.scrollingElement, pageY = !fixed && de.scrollHeight > de.clientHeight;
    if (!sx && (r.l < -2 || r.r > W + 2)) add('OFF-X', e, `"${txt}" ${Math.round(Math.max(-r.l, r.r - W))}px`);
    if (!sy && !pageY && (r.t < -2 || r.b > H + 2)) add('OFF-Y', e, `"${txt}" ${Math.round(Math.max(-r.t, r.b - H))}px`);
    if (r.r - r.l > 3 && r.b - r.t > 3) {
      const x = (r.l + r.r) / 2, y = (r.t + r.b) / 2;
      if (x > 0 && y > 0 && x < W && y < H) { const h = document.elementFromPoint(x, y); if (h && h !== e && !e.contains(h) && !h.contains(e) && st(e).pointerEvents !== 'none' && !(h.closest('.practice-select,.pz-empty') && !e.closest('.practice-select,.pz-empty')) && !(h.closest('label') && h.closest('label').contains(e))) { const f = [...(function* () { for (let q = h; q; q = q.parentElement) yield q; })()].some((q) => st(q).position === 'fixed' || st(q).position === 'sticky'); if (!f || !sy) add('COVERED', e, `"${txt}" by ${name(h)}`); } }
    }
  }
  for (const e of [document.scrollingElement, ...root.querySelectorAll('*')]) {
    if (e !== document.scrollingElement && !vis(e)) continue; const s = st(e);
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth && (e === document.scrollingElement || /auto|scroll/.test(s.overflowX))) add('SIDEWAYS', e, `${e.scrollWidth - e.clientWidth}px`);
    if (/auto|scroll/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 2 && e.clientHeight < 70 && e.tagName !== 'TEXTAREA') add('SHORT', e, `scrolls in ${e.clientHeight}px of ${e.scrollHeight}px`);
  }
  for (const b of root.querySelectorAll('button,.btn,.ctrl-text')) if (vis(b)) { const l = new Set(); for (const n of b.querySelectorAll('*')) if (n.children.length) continue; const t = document.createTreeWalker(b, 4); let k = 0; while (t.nextNode()) { if (!t.currentNode.data.trim()) continue; const g = document.createRange(); g.selectNodeContents(t.currentNode); k = Math.max(k, new Set([...g.getClientRects()].map((q) => Math.round(q.top))).size); } if (k > 1 && b.textContent.trim().length < 24) add('WRAPS', b, `"${b.textContent.trim()}" ${k} lines`); }
  return out;
}

const found = new Map(); let shotsN = 0;
const browser = await chromium.launch({ channel: 'msedge' });
async function run([name, hash, js, local], touch) {
  const sizes = (touch ? TOUCH : DESKTOP).filter((s) => !sf || sf.test(s)); if (!sizes.length) return;
  const ctx = await browser.newContext({ hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, reducedMotion: 'reduce', viewport: { width: 1000, height: 800 } });
  await ctx.route(/rpc\/(ping|leave)|\/functions\//, (r) => r.abort());
  // A rule variant's game against Kairos on this page, on its first turn.
  if (local) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), ['kairos.variantCurrent', JSON.stringify({ variant: local, mode: 'ffa', start: null, names: local === 'four' ? ['You', 'Red', 'Blue', 'Green'] : ['You', 'Kairos · Level 8'], tc: null, turns: [], clocks: null, date: Date.now(), engine: { seat: 1, level: 1 }, follow: false })]);
  const p = await ctx.newPage(); p.on('pageerror', (e) => note(name, 'any', 'ERROR ' + e.message.slice(0, 120)));
  try {
    const [w0, h0] = sizes[0].split('x').map(Number); await p.setViewportSize({ width: w0, height: h0 });
    await p.goto(ROOT + hash, { waitUntil: 'load' }); await p.waitForFunction(() => !document.documentElement.hasAttribute('data-boot'), null, { timeout: 20000 }); await p.waitForTimeout(3000);
    if (js) await p.evaluate(js);
    for (const s of sizes) {
      const [width, height] = s.split('x').map(Number); await p.setViewportSize({ width, height }); await p.waitForTimeout(180);
      if (js && !/click\(\)/.test(js)) await p.evaluate(js);
      for (const l of await p.evaluate(audit)) note(name, s + (touch ? 't' : ''), l);
      if (shots) { await p.screenshot({ path: `${shots}/${name}_${s}${touch ? 't' : ''}.png` }); shotsN++; }
    }
  } catch (e) { note(name, 'any', 'FAILED ' + e.message.split('\n')[0]); }
  await ctx.close();
}
function note(p, s, l) { const k = p + ' | ' + l.replace(/\d+px/g, 'px'); if (!found.has(k)) found.set(k, { l, p, s: [] }); found.get(k).s.push(s); }
const jobs = PAGES.flatMap((x) => [[x, false], [x, true]]);
await Promise.all(Array.from({ length: 10 }, async () => { while (jobs.length) await run(...jobs.shift()); }));
await browser.close();
let last = ''; for (const f of [...found.values()].sort((a, b) => a.p < b.p ? -1 : a.p > b.p ? 1 : a.l < b.l ? -1 : 1)) { if (f.p !== last) console.log('\n== ' + (last = f.p)); console.log('  ' + f.l + '   [' + f.s.length + '] ' + f.s.slice(0, 5).join(' ')); }
console.log(`\n${found.size} findings on ${PAGES.length} pages${shotsN ? `, ${shotsN} screenshots` : ''}`);
