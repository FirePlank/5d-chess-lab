// Blindfold display (board.js `setVisibility` / `sees`) and the per-game view record (prefs.js),
// without a DOM: the renderer's drawing and picking methods run on a bare MultiverseView over a
// real position from the rules core, with a canvas context that counts what is drawn.
import assert from 'node:assert/strict';
import { loadCore } from './core.mjs';

// What board.js and prefs.js touch when they load: piece images and localStorage.
const storage = new Map();
globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) };
globalThis.Image = class { set src(v) { this._src = v; } };
globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
const { MultiverseView, parseFen } = await import('../static/js/board.js');
const { gameView, setGameView } = await import('../static/js/prefs.js');

// A position with a check: 1. e4 f5 2. Qh5+ (Turn Zero: White moves first on T1).
const core = await loadCore();
core.call({ cmd: 'new', position: 'Standard' });
let node = 0;
for (const lan of ['(0T1)e2e4', '(0T1)f7f5', '(0T2)d1h5']) node = core.call({ cmd: 'play', node, lan }).node;
const view = core.call({ cmd: 'view', node, draft: [] }).view;
assert.ok(view.checks.length > 0, 'the test position has a check');

/** A MultiverseView without a canvas, showing `view`. */
function board(v) {
  const mv = Object.create(MultiverseView.prototype);
  Object.assign(mv, {
    view: v, flipped: false, classic: false, anims: new Map(), leaving: [], phantom: [], dpr: 1,
    overlay: { selected: null, targets: [], pv: [], hint: [], hover: null, readonly: false },
    visibility: { mode: 'normal', reveal: false }, revealed: new Set(), marks: { squares: new Map(), arrows: new Map() },
    colors: { last: 'last', select: 'sel', target: 'tgt', check: 'red', arMove: 'a', arPv: 'pv', arCheck: 'c', arDraft: 'd' },
    redraw() {},
  });
  mv.boards = new Map(v.boards.map(([l, t, c, fen]) => [`${l},${2 * t + c}`, { l, t, c, v: 2 * t + c, squares: parseFen(fen, ...v.size) }]));
  mv.timelines = new Map(v.timelines.map((tl) => [tl.l, tl]));
  return mv;
}

/** A canvas context that counts filled squares and drawn arrows. */
function counter() {
  const n = { fill: 0, stroke: 0 };
  const ctx = new Proxy({}, {
    get: (_, k) => (k === 'fillRect' ? () => n.fill++ : k === 'stroke' || k === 'fill' ? () => n.stroke++ : k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
    set: () => true,
  });
  return { n, ctx };
}

const mv = board(view);
const latest = [...mv.boards.values()].reduce((a, b) => (b.v > a.v ? b : a));
// Black's king's square on the latest board (Black to move, in check).
assert.equal(view.player, 1);
const kingIdx = latest.squares.findIndex((p) => p && p.p === 'k');
const king = { l: latest.l, v: latest.v, t: latest.t, c: latest.c, x: kingIdx % 8, y: Math.floor(kingIdx / 8) };

// Normal: everything is shown.
assert.equal(mv.sees(king.l, king.v, king.x, king.y), true);
assert.equal(mv.visibleChecks().length, view.checks.length);
assert.equal(mv.isPeekable(king), true, 'a piece on its own board can be inspected');
const piecesDrawn = (m) => { const { n, ctx } = counter(); m.ctx = ctx; m.drawPieces(latest, 1, 2); return n.fill; };
const pieceCount = latest.squares.filter(Boolean).length;
assert.equal(piecesDrawn(mv), pieceCount, 'normal view draws every piece');
const marks = (m) => {
  const { n, ctx } = counter();
  m.ctx = ctx;
  m.overlay.selected = { ...king };
  m.overlay.targets = [[king.l, king.t, king.x, king.y]];
  m.overlay.pv = [{ from: view.last[0].from, to: view.last[0].to, c: view.last[0].c }];
  m.revealed = new Set(view.checks.map((ch) => `${ch.from.join(',')}>${ch.to.join(',')}`));
  m.drawHighlights();
  m.drawTargets();
  m.drawArrows(40);
  return n;
};
const normalMarks = marks(mv);
assert.ok(normalMarks.fill > 0 && normalMarks.stroke > 0, 'normal view draws the last move, selection, targets and arrows');

// Blindfold: no pieces, no marks, no checks; the input still knows the pieces.
mv.setVisibility({ mode: 'blindfold' });
assert.equal(mv.sees(king.l, king.v, king.x, king.y), false);
assert.equal(piecesDrawn(mv), 0, 'blindfold draws no piece');
const blindMarks = marks(mv);
assert.equal(blindMarks.fill, 0, 'blindfold draws no last move, selection, target or check glow');
assert.equal(blindMarks.stroke, 0, 'blindfold draws no arrow (last move, engine line, check)');
assert.deepEqual(mv.visibleChecks(), []);
assert.deepEqual(mv.shownChecks(), [], 'no check is drawn, even revealed');
assert.deepEqual(mv.badgeChecks(king.l), [], 'no check badge');
assert.equal(mv.isPeekable(king), false, "a hidden piece's moves cannot be inspected");
assert.equal(mv.isInteresting(king), true, 'your pieces can still be moved by their squares');
assert.equal(mv.pieceAt(king).p, 'k', 'the position itself is unchanged');
// The user's own markers stay.
mv.marks.squares.set('k', { l: king.l, v: king.v, x: 0, y: 0 });
{ const { n, ctx } = counter(); mv.ctx = ctx; mv.overlay.targets = []; mv.overlay.selected = null; mv.drawHighlights(); assert.equal(n.fill, 1, 'markers are drawn in blindfold'); }
mv.marks.squares.clear();

// Peek: everything shows while held.
mv.setVisibility({ mode: 'blindfold', reveal: true });
assert.equal(piecesDrawn(mv), pieceCount, 'a peek shows the pieces');
assert.equal(mv.visibleChecks().length, view.checks.length);
mv.setVisibility({ mode: 'normal' });
assert.equal(piecesDrawn(mv), pieceCount, 'back to normal at the end');

// The per-game record: kept by id, peeks counted, at most 50 games.
assert.equal(gameView('abc123'), null);
setGameView('abc123', { mode: 'blindfold', peeks: 0 });
setGameView('abc123', { ...gameView('abc123'), peeks: gameView('abc123').peeks + 1 });
assert.deepEqual(gameView('abc123'), { mode: 'blindfold', peeks: 1 });
for (let i = 0; i < 60; i++) setGameView(`g${i}`, { mode: 'blindfold', peeks: 0 });
assert.equal(gameView('abc123'), null, 'the oldest games are forgotten');
assert.ok(gameView('g59') && gameView('g10'));
assert.equal(gameView('g9'), null);
setGameView('g59', null);
assert.equal(gameView('g59'), null);

console.log('Blindfold visibility and game view records passed.');
