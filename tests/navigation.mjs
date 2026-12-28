import assert from 'node:assert/strict';
import { bindCameraKeys } from '../static/js/camera-keys.js';
import { positionFromView } from '../static/js/position.js';
import { loadCore } from './core.mjs';

const listeners = {};
const listen = (name, fn) => (listeners[name] ||= []).push(fn);
const emit = (name, event = {}) => { for (const fn of listeners[name] || []) fn(event); };
let scheduled, dialog = false;
globalThis.document = { addEventListener: listen, querySelector: () => dialog, activeElement: null };
globalThis.window = { addEventListener: listen };
globalThis.requestAnimationFrame = (fn) => { scheduled = fn; return 1; };
globalThis.cancelAnimationFrame = () => { scheduled = null; };
const board = { cam: { x: 0, y: 0, s: 20 }, moveTo(cam) { this.cam = cam; } };
let cameraActive = true;
bindCameraKeys(board, () => cameraActive);
const key = (k, extras = {}) => ({ key: k, preventDefault() {}, ...extras });
emit('keydown', key('d'));
scheduled(performance.now() + 16);
assert.ok(board.cam.x > 0, 'D pans right');
assert.equal(board.cam.y, 0);
let time = performance.now() + 60;
scheduled(time);
const before = board.cam.x;
scheduled(time += 16);
const normal = board.cam.x - before;
emit('keydown', key('Shift', { shiftKey: true }));
const boostStart = board.cam.x;
scheduled(time += 16);
assert.ok(Math.abs(board.cam.x - boostStart - normal * 3) < 1e-8, 'Shift speeds up an already-held direction threefold');
emit('keyup', key('Shift'));
const releaseStart = board.cam.x;
scheduled(time += 16);
assert.ok(Math.abs(board.cam.x - releaseStart - normal) < 1e-8, 'releasing Shift restores normal speed while moving');
emit('keydown', key('w'));
scheduled(time += 16);
assert.ok(board.cam.y < 0, 'W pans up while D is held');
emit('keyup', key('d'));
emit('keyup', key('w'));
assert.equal(scheduled, null, 'releasing keys stops movement');
emit('keydown', key('a', { ctrlKey: true }));
assert.equal(scheduled, null, 'Ctrl+A is not intercepted');
emit('keydown', key('s', { target: { closest: () => true } }));
assert.equal(scheduled, null, 'typing does not move the camera');
emit('keydown', key('a'));
emit('blur');
assert.equal(scheduled, null, 'losing focus stops movement');
cameraActive = false;
let consumed = false;
emit('keydown', key('W', { shiftKey: true, preventDefault() { consumed = true; } }));
assert.equal(scheduled, null, 'editor tools other than Move do not pan');
assert.equal(consumed, false, 'Shift+piece shortcuts remain available to the editor');
cameraActive = true;
emit('keydown', key('d'));
cameraActive = false;
scheduled(time += 16);
assert.equal(scheduled, null, 'switching away from Move stops held-key panning');
cameraActive = true;
dialog = true;
emit('keydown', key('d'));
assert.equal(scheduled, null, 'dialogs do not pan the board');

const core = await loadCore();
core.call({ cmd: 'new', position: 'Standard - Turn Zero' });
const move = core.call({ cmd: 'play', node: 0, lan: '(0T1)e2e4' });
const view = core.call({ cmd: 'view', node: move.node, draft: [] }).view;
for (const original of [view, { ...view, even: true, boards: [
  ...view.boards, ...view.boards.map(([l, ...rest]) => [-1, ...rest]),
] }]) {
  const result = core.call({ cmd: 'new', position: positionFromView(original) });
  assert.equal(result.ok, true, JSON.stringify(result));
  const restored = core.call({ cmd: 'view', node: 0, draft: [] }).view;
  assert.deepEqual(restored.boards, original.boards);
  assert.equal(restored.player, original.player);
  assert.equal(restored.even, original.even);
}
console.log('Held-key panning, input guards, and odd/even analysis position transfer passed.');

// A pasted game link keeps working with stray characters after the id.
const { readFileSync } = await import('node:fs');
const { runInNewContext } = await import('node:vm');
const kairosPage = runInNewContext(`${readFileSync(new URL('../static/js/page.js', import.meta.url), 'utf8')};kairosPage`, { URLSearchParams });
for (const tail of ['', '\\', '%5C', '"', ')', '.', '%20', '**', '/']) {
  const { name, params } = kairosPage(`#/game/s5xgeY${tail}`);
  assert.equal(name, 'game');
  assert.equal(params.get('id'), 's5xgeY', `a link ending in "${tail}"`);
}
assert.equal(kairosPage('#/game/s5xgeY?ply=3').params.get('ply'), '3');

// The forms an address is read in (nav.js): clean, the old one with #/, a shared link, data after #.
const page = readFileSync(new URL('../static/js/page.js', import.meta.url), 'utf8');
const read = (url) => {
  const u = new URL(url, 'https://x.io/5d-chess-lab/');
  return runInNewContext(`${page};kairosAt()`, { URL, URLSearchParams, document: { baseURI: 'https://x.io/5d-chess-lab/' }, location: u, decodeURIComponent });
};
for (const [url, want] of [['', './'], ['index.html', './'], ['analysis', './analysis'], ['analysis/', './analysis'], ['analysis.html', './analysis'], ['analysis?rules=hex', './analysis?rules=hex'],
  ['game/s5xgeY', './game/s5xgeY'], ['#/game/s5xgeY', './game/s5xgeY'], ['game?/s5xgeY', './game/s5xgeY'], ['game/?/s5xgeY', './game/s5xgeY'], ['game?%2Fs5xgeY=', './game/s5xgeY'],
  ['study?/a1/b2&fbclid=x', './study/a1/b2?fbclid=x'], ['analysis#uci=a%20b', './analysis#uci=a%20b'], ['#/analysis?uci=a', './analysis?uci=a']]) assert.equal(read(url), want, url);
assert.equal(kairosPage('./analysis?rules=hex#record=a%20b').params.get('record'), 'a b');
assert.equal(kairosPage('./analysis#uci=a%20b').params.get('uci'), 'a b');
// The pages go through nav.js: an old-style address (#/...) set by the app reloads the whole page.
const { readdirSync, readFileSync } = await import('node:fs');
const js = new URL('../static/js/', import.meta.url);
for (const f of readdirSync(js, { recursive: true }).filter((x) => x.endsWith('.js'))) {
  const code = readFileSync(new URL(f.replaceAll('\\', '/'), js), 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, '');
  assert.ok(!/location\.(replace|assign)\(\s*['"`]|location\.hash\s*=[^=]|href[:=]\s*['"`]#\//.test(code), `${f}: use goTo and ./ addresses (nav.js)`);
}
