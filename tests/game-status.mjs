// The status line under every standard board (static/js/game-status.js): each ending and the
// side to move, with and without the present, and which states end the game.
import assert from 'node:assert/strict';
import { statusText, isOver } from '../static/js/game-status.js';

const view = (o) => ({ status: 'playing', player: 0, present: 3, checks: [], ...o });

assert.deepEqual(statusText(view({})), { text: 'T3 · White to move', cls: '' });
assert.deepEqual(statusText(view({ player: 1, checks: [[0]] })), { text: 'T3 · Black to move · in check', cls: 'check' });
assert.deepEqual(statusText(view({ player: 1 }), { present: false }), { text: 'Black to move', cls: '' });
// The side to move is mated: the other one wins.
assert.deepEqual(statusText(view({ status: 'checkmate', player: 1 })), { text: 'Checkmate · White wins', cls: 'over' });
assert.deepEqual(statusText(view({ status: 'stalemate' })), { text: 'Stalemate · draw', cls: 'over' });
assert.deepEqual(statusText(view({ status: 'repetition' })), { text: 'Draw · the position has come round seven times', cls: 'over' });
assert.deepEqual(statusText(view({ status: 'exiled-white' })), { text: 'Stalemate · exiled kings · Black wins', cls: 'over' });
assert.deepEqual(statusText(view({ status: 'exiled-black' })), { text: 'Stalemate · exiled kings · White wins', cls: 'over' });

for (const s of ['checkmate', 'stalemate', 'exiled-white', 'exiled-black', 'repetition']) assert.ok(isOver(view({ status: s })), s);
for (const s of ['playing', 'unknown']) assert.ok(!isOver(view({ status: s })), s);
console.log('game-status: every ending and the side to move');
