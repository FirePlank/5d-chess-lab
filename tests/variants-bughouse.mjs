// Bughouse 5D (static/js/variants/bughouse/ruleset.js): captures go to the partner, records replay
// with the other board's, the other board's end ends this one.
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { bughouse, meta, giveOf, receive, replayBoard, teamOf, partnerSeat, ROOM } from '../static/js/variants/bughouse/ruleset.js';

const sq = (name) => [bughouse.files.indexOf(name[0]), Number(name.slice(1)) - 1];
const at = (l, v, name) => [l, v, ...sq(name)];
const rec = (st, seat, from, to) => {
  const m = R.findMove(st, seat, from, to);
  assert.ok(m, `move ${from} -> ${to}`);
  return R.stepRecord(m);
};
const handStr = (st, seat) => bughouse.hooks.hand(st, seat).map(({ k, n }) => k + n).join(' ');

// --- the room and the teams
assert.equal(meta.room.length, 4);
assert.deepEqual(ROOM.map((s) => s.team), [0, 1, 1, 0]);
for (const s of ROOM) assert.equal(teamOf(s.board, s.colour), s.team);
assert.equal(partnerSeat(0), 3);
assert.equal(partnerSeat(1), 2);
assert.equal(ROOM[partnerSeat(0)].team, ROOM[0].team);

// --- a game on one board: 1. e4 d5 2. exd5 (White takes a pawn: it goes to the partner, not the hand)
const s0 = R.replay(bughouse, { turns: [] })[0];
const t1 = { seat: 0, moves: [rec(s0, 0, at(0, 0, 'e2'), at(0, 0, 'e4'))] };
const s1 = R.playTurn(s0, t1);
const t2 = { seat: 1, moves: [rec(s1, 1, at(0, 1, 'd7'), at(0, 1, 'd5'))] };
const s2 = R.playTurn(s1, t2);
const t3 = { seat: 0, moves: [rec(s2, 0, at(0, 2, 'e4'), at(0, 2, 'd5'))] };
const s3 = R.playTurn(s2, t3);
assert.equal(handStr(s3, 0), '', 'a capture does not fill the capturer\'s hand');
assert.equal(giveOf(s2, s3, 0), 'p', 'it is sent to the partner');
assert.equal(giveOf(s1, s2, 1), '');

// --- the gift lands in the partner's hand: White's capture on board 1 goes to Black on board 2
const b0 = R.replay(bughouse, { turns: [] })[0];
const got = receive(b0, 0, 'pn');
assert.equal(handStr(got, 1), 'p1 n1');
assert.equal(handStr(got, 0), '');
assert.equal(handStr(b0, 1), '', 'the position before is unchanged');

// --- replay with the other board's record: a gift arrives after `sync` of its turns
{
  const other = [{ seat: 0, moves: [] }, { seat: 1, moves: [] }, { seat: 0, moves: [], give: 'n' }];
  // Board 2: White moves before the gift (sync 2), Black drops the knight after it (sync 3).
  const u1 = { seat: 0, moves: [rec(b0, 0, at(0, 0, 'g1'), at(0, 0, 'f3'))], sync: 2 };
  const p1 = R.playTurn(b0, u1);
  assert.equal(handStr(p1, 1), '');
  const withN = receive(p1, 0, 'n');
  const drop = R.extraMovesOn(withN, 1, 0, 1).find((m) => m.drop === 'n' && m.to[2] === 4 && m.to[3] === 4);
  assert.ok(drop, 'Black can drop the knight it received');
  const u2 = { seat: 1, moves: [R.stepRecord(drop)], sync: 3 };
  const ps = replayBoard(bughouse, [u1, u2], other);
  assert.equal(ps.length, 3);
  assert.equal(handStr(ps[1], 1), '', 'before its sync the gift has not arrived');
  assert.equal(handStr(ps[2], 1), '', 'the knight was dropped');
  assert.equal(R.pieceAt(ps[2], 0, 2, 4, 4).k, 'n');
  // A drop of a piece not yet received is illegal.
  assert.throws(() => replayBoard(bughouse, [u1, { ...u2, sync: 2 }], other));
  // The last position has every gift so far.
  const live = replayBoard(bughouse, [u1], other);
  assert.equal(handStr(live[1], 1), 'n1');
}

// --- the other board ends the match
{
  const lost = R.playTurn(s1, { seat: 1, event: 'partner', why: 'checkmate' });
  assert.deepEqual(lost.over.winners, [0]);
  assert.equal(lost.over.reason, 'partner');
  assert.equal(lost.over.why, 'checkmate');
  const drawn = R.playTurn(s1, { seat: 0, event: 'partner', draw: true, why: 'stalemate' });
  assert.ok(drawn.over.draw);
  assert.throws(() => R.playTurn(lost, t2), /over/);
}

console.log('bughouse: ok');
