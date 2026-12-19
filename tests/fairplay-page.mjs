// Deterministic visibility/focus intervals and overlapping live tabs.
import assert from 'node:assert/strict';
let at = 0,
  channel;
const handlers = {};
globalThis.performance = { now: () => at };
globalThis.addEventListener = (name, cb) => {
  handlers[name] = cb;
};
globalThis.document = { addEventListener, hasFocus: () => true, visibilityState: 'visible' };
globalThis.BroadcastChannel = class {
  constructor() {
    channel = this;
  }
  postMessage() {}
};
const f = await import('../static/js/fairplay.js');
for (const name of ['Knight', 'Bishop', 'Rook', 'Queen', 'Pawns'])
  assert.equal(f.fairplayStart('Checkmate Practice - ' + name), false);
for (const name of ['Standard', 'Standard - Turn Zero', 'Simple - No Queens', 'Custom'])
  assert.equal(f.fairplayStart(name), true);
const receive = (data) => channel.onmessage({ data });
f.turnStarted();
at = 500;
handlers.blur();
at = 1000;
document.visibilityState = 'hidden';
handlers.visibilitychange();
at = 2000;
handlers.focus();
at = 3500;
document.visibilityState = 'visible';
handlers.visibilitychange();
at = 3600;
f.boardTouched();
at = 4200;
handlers.blur();
at = 4800;
handlers.focus();
at = 5200;
const t = f.takeSignals();
assert.equal(t.hidden_ms, 2500);
assert.equal(t.blurred_ms, 2100);
assert.equal(t.away_ms, 3600);
assert.equal(t.first_input_ms, 3600);
assert.equal(t.return_ms, 4800);
assert.equal(f.takeSignals().unmeasured, true);
f.turnStarted(true);
assert.equal(f.takeSignals().partial, true);
receive({ type: 'live', tab: 'a' });
receive({ type: 'live', tab: 'b' });
receive({ type: 'over', tab: 'a' });
assert.ok(f.gameElsewhere());
receive({ type: 'over', tab: 'b' });
assert.ok(!f.gameElsewhere());
const view = { boards: [[0, 2, 1, 'test']] };
f.gameLive('fixture', view, 9);
receive({ type: 'match', key: f.boardsKey(view) });
f.gameLive('fixture', view, 10);
assert.equal(f.takeSignals().match_ply, 9);
f.gameOver();
console.log('fairplay-page: union of focus loss, partial turns, attribution and tab guard passed');

globalThis.window = globalThis;
const { trackOutput } = await import('../static/js/steam-monitor.js');
const batches = [];
const send = async (fn, args) => {
  assert.equal(fn, 'steam_batch');
  batches.push(args.p_rows);
  return true;
};
const search = { started: at };
let owner = 'Alice';
for (const depth of [1, 2, 3, 3, 2, 4]) trackOutput(search, view, { depth, pv: 'a submit b' }, send, 'test');
trackOutput({ started: at }, view, { depth: 2, pv: 'b' }, send, 'test', () => owner);
owner = 'Bob';
await new Promise((r) => setTimeout(r, 50));
await handlers.pagehide();
assert.deepEqual(
  batches.flat().map((r) => r.depth),
  [1, 4]
);
assert.equal(batches[0][0].sid, batches[0][1].sid);
assert.equal(batches[0][0].pos, await f.positionKey(view));
