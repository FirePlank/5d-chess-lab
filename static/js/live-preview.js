// The boards of a standard 5D game as they are now, for the home page's cards of live games: by
// the rule variants' small rules core, so that page does not load the engine's file for them.
import { START_POSITIONS } from './start-positions.js';
import * as R from './variants/core/rules.js';
import { withPosition } from './variants/core/positions.js';
import { classic } from './variants/classic/ruleset.js';
import { viewOf } from './variants/board.js';

// A move as the site's games keep it: (0T2)g1f3, or with the board it goes to, (0T9)b6(-1T4)f2.
// Timelines are counted from 0 as the core does (-1 is the one shown as -0 where there are two).
const MOVE = /^\((-?\d+)T(\d+)\)([a-h])([1-8])(?:\((-?\d+)T(\d+)\))?([a-h])([1-8])/;

/** The board view after `lans` (each an action's moves) from `position` (a start position's name or text). Throws if this core can't play it. */
export function viewAfter(position, lans) {
  const text = START_POSITIONS.find((p) => p.name === position)?.position || position;
  const rs = withPosition(classic, 'Live', text);
  if (!rs) throw new Error('not a position of the variants core');
  let st = R.initialState(rs), last = null;
  for (const lan of lans) {
    const seat = R.toMove(st);
    const moves = [];
    // The moves alone: a turn's end (check, mate) does not show on the card.
    for (const w of lan.split(/\s+/)) {
      if (!w || w === 'submit') continue;
      const m = MOVE.exec(w);
      if (!m) throw new Error(`not a move: ${w}`);
      const at = (l, t, x, y) => [+l, 2 * (t - 1) + seat, x.charCodeAt(0) - 97, y - 1];
      const r = [...at(m[1], m[2], m[3], m[4]), ...at(m[5] ?? m[1], m[6] ?? m[2], m[7], m[8])];
      moves.push(r);
      st = R.playStep(st, seat, r);
    }
    last = { seat, moves };
  }
  return viewOf(st, { last });
}
