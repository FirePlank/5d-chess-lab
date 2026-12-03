// Game review: the judgments and statistics (static/js/review-stats.js, after lichess's Advice and
// AccuracyPercent), and the core's node-limited search the review runs being reproducible.
// Run: node tests/review.mjs (after cargo wasm)
import assert from 'node:assert/strict';
import { judge, summarize, gameAccuracy, averageLoss, moveAccuracy, chances } from '../static/js/review-stats.js';
import { loadCore } from './core.mjs';

// review.js imports the engine controller, which looks at the page (`self`).
globalThis.self = globalThis;
const { nodesFor, LEVELS, reviewKey } = await import('../static/js/review.js');

// Scores for White; `chances` is White's [-1, 1]. A cp score with this drop of winning chances:
const cpFor = (c) => {
  let lo = -5000, hi = 5000;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (chances({ cp: m }) < c) lo = m; else hi = m; }
  return { cp: (lo + hi) / 2 };
};

// White's drops: 0.09 none, 0.1 inaccuracy, 0.2 mistake, 0.3 blunder (lichess's steps).
assert.equal(judge(cpFor(0.2), cpFor(0.11), false), null);
assert.equal(judge(cpFor(0.2), cpFor(0.1), false).kind, 'inaccuracy');
assert.equal(judge(cpFor(0.2), cpFor(0), false).kind, 'mistake');
assert.equal(judge(cpFor(0.2), cpFor(-0.1), false).kind, 'blunder');
// Black's view is the other way round: White's chances going up is Black's loss.
assert.equal(judge(cpFor(-0.2), cpFor(0.1), true).kind, 'blunder');
assert.equal(judge(cpFor(0.2), cpFor(-0.1), true), null, 'an improvement is never a lapse');
// Forced mates (lila's MateAdvice): created against the mover, judged by the score before.
assert.deepEqual(judge(cpFor(0), { mate: -3 }, false), { kind: 'blunder', sequence: 'created' });
assert.deepEqual(judge(cpFor(-0.9), { mate: -3 }, false), { kind: 'mistake', sequence: 'created' });
assert.deepEqual(judge(cpFor(-0.97), { mate: -3 }, false), { kind: 'inaccuracy', sequence: 'created' });
// The mover's own mate lost: judged by the score after.
assert.deepEqual(judge({ mate: 2 }, cpFor(0.5), false), { kind: 'blunder', sequence: 'lost' });
assert.deepEqual(judge({ mate: 2 }, cpFor(0.97), false), { kind: 'inaccuracy', sequence: 'lost' });
assert.deepEqual(judge({ mate: -2 }, cpFor(-0.5), true), { kind: 'blunder', sequence: 'lost' }, "Black's mate");
assert.deepEqual(judge({ mate: 2 }, { mate: -4 }, false), { kind: 'blunder', sequence: 'lost' });
// A slower mate, or mating at once, is never judged.
assert.equal(judge({ mate: 2 }, { mate: 5 }, false), null);
assert.equal(judge({ mate: 1 }, { mate: 1, recorded: true }, false), null);
assert.equal(judge(cpFor(0.5), { mate: 1, recorded: true }, false), null);

// Accuracy: no loss is 100, lichess's curve otherwise (a 10-point drop is about 65%).
assert.equal(moveAccuracy(60, 70), 100);
assert.ok(Math.abs(moveAccuracy(60, 50) - 64.6) < 0.1, String(moveAccuracy(60, 50)));
// A game of best actions is 100% for both, whatever the scores do; losses count only for the mover.
const scores = [cpFor(0), cpFor(0.05), cpFor(-0.3), cpFor(-0.3), cpFor(0.2), cpFor(0.2)];
const movers = [false, false, true, false, true, false];
assert.deepEqual(gameAccuracy(scores, movers, [false, true, true, true, true, true]), [100, 100]);
// White never loses anything here; Black throws away half a point of chances at action 4.
const [wAcc, bAcc] = gameAccuracy(scores, movers);
assert.ok(wAcc === 100 && bAcc < 60, `${wAcc} ${bAcc}`);
const acpl = averageLoss(scores, movers);
assert.ok(acpl[0] === 0 && acpl[1] > 0, String(acpl));
const s = summarize(scores, movers, [false, true]);
assert.equal(s.judgments[1], null, 'a book action is not judged');
assert.equal(s.judgments[4].kind, 'blunder', "White's -0.3 -> +0.2 is Black's blunder at action 4");
assert.deepEqual([s.players[0].blunder, s.players[1].blunder], [0, 1]);
assert.equal(s.judgments.filter(Boolean).length, 1);
// A missing evaluation leaves the actions around it unjudged.
assert.equal(summarize([cpFor(0), null, cpFor(-0.5)], [false, false, true]).judgments.filter(Boolean).length, 0);

// Levels: the per-position budget shrinks for long games, never below the floor.
for (const l of LEVELS) {
  assert.equal(nodesFor(l, 10), l.nodes);
  assert.equal(nodesFor(l, 10_000), l.floor);
  assert.ok(l.floor <= l.nodes && l.nodes * 20 <= l.total);
}
assert.notEqual(reviewKey('a', ['b', 'c']), reviewKey('a', ['bc']));

// The core's review search: `MateVerify counted`, one thread, a node limit, a new game: the
// same lines every time (a review comes out the same on every machine).
const lines = [];
const k = await loadCore({ onInfo: (l) => lines.push(l.split(' nps ')[0]) });
const ok = (r) => { assert.equal(r.ok, true, r.error); return r; };
ok(k.call({ cmd: 'set_hash', mb: 8 }));
ok(k.call({ cmd: 'set_option', name: 'MateVerify', value: 'counted' }));
const req = { cmd: 'search', position: 'startpos moves (0T1)e2e4 submit (0T1)e7e5 submit', nodes: 5000, newGame: true, movetime: 30000 };
const a = ok(k.call(req)).bestmove, la = lines.splice(0);
const b = ok(k.call(req)).bestmove, lb = lines.splice(0);
assert.ok(a && la.some((l) => l.startsWith('depth ')), JSON.stringify(la));
assert.deepEqual([b, lb], [a, la]);
console.log('review: judgments, accuracy, levels and reproducible node-limited searches pass');
