// Rule variant records: every variant's game exported (5dpgn, 5DUCI, JSON) and read back gives
// the same variant, mode, names, drawbacks and turns (record-io.js, notation.js).
import assert from 'node:assert/strict';
import * as R from '../static/js/variants/core/rules.js';
import { VARIANTS, loadVariant } from '../static/js/variants/registry.js';
import { rulesetOf, analysisRecord, readRecord } from '../static/js/variants/record-io.js';
import { toPgn, toUci } from '../static/js/variants/notation.js';

let seed = 12345;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const turnsOf = (turns) => JSON.stringify(turns.map((t) => ({ seat: t.seat, moves: t.moves })));
let games = 0, turnsRead = 0;
const failures = [];

async function check(v, rec, what) {
  const rs = rulesetOf(v, rec);
  const texts = {
    pgn: toPgn(v, rs, rec),
    uci: toUci(v, rec, rs),
    json: JSON.stringify({ rules: v.id, record: rec }),
  };
  for (const [kind, text] of Object.entries(texts)) {
    try {
      const { v: v2, rec: r2 } = await readRecord(text);
      assert.equal(v2.id, v.id, 'variant');
      assert.equal(r2.mode, rec.mode, 'mode');
      if (kind !== 'uci') assert.deepEqual(r2.names, rec.names, 'names');
      assert.deepEqual(r2.drawbacks || null, rec.drawbacks || null, 'drawbacks');
      assert.equal(turnsOf(r2.turns), turnsOf(rec.turns), 'turns');
      // And it replays by its rules.
      R.replay(rulesetOf(v2, r2), r2);
      turnsRead += r2.turns.length;
    } catch (e) {
      failures.push(`${v.id} ${what} ${kind}: ${e.message.split('\n')[0]}`);
    }
  }
}

for (const { id } of VARIANTS) {
  const v = await loadVariant(id);
  if (v.meta.format) continue;
  const modes = v.meta.modes ? v.meta.modes.map((m) => m.id) : [null];
  for (const mode of modes) {
    for (let g = 0; g < 2; g++) {
      const rec = analysisRecord(v, { mode });
      if (v.ruleset.drawbackList) {
        const { deal, seeded } = await import('../static/js/variants/drawback/catalog.js');
        rec.drawbacks = [deal(1 + g % 5, seeded(g + 1)), g % 2 ? null : deal(1 + (g + 2) % 5, seeded(g + 9))];
      }
      rec.names = rec.names.map((n, i) => (g % 2 ? `Player ${i + 1}` : n));
      const rs = rulesetOf(v, rec);
      let st = R.replay(rs, rec)[0];
      for (let t = 0; t < 16 && !st.over; t++) {
        const seat = R.toMove(st);
        const steps = R.findLegalTurn(st, seat, { random, budget: 3000 });
        if (!Array.isArray(steps)) break;
        const turn = { seat, moves: steps.map(R.stepRecord) };
        try { st = R.playTurn(st, turn); } catch { break; }
        rec.turns.push(turn);
      }
      games++;
      await check(v, rec, `${mode || ''} game ${g}`);
    }
  }
}
// A text without a date: a 4-player game under the check rule (Blue is checkmated after Red's
// turn, so Yellow moves next; under king capture Blue would still be to move) reads by the rules
// of its time.
{
  const v = await loadVariant('four');
  const data = JSON.parse((await import('node:fs')).readFileSync(new URL('./data/four-check-mate.json', import.meta.url), 'utf8'));
  const rec = { ...analysisRecord(v, { mode: data.mode }), date: Date.parse(data.date), turns: data.turns };
  const rs = rulesetOf(v, rec);
  assert.equal(rs.check, 'all', 'that game played by the check rule');
  const end = R.replay(rs, rec).at(-1);
  assert.equal(end.alive[1], false, 'Blue was checkmated');
  const undated = toPgn(v, rs, rec).replace(/^\[UTC(Date|Time) .*\]\n/gm, '');
  const { rec: r2 } = await readRecord(undated);
  assert.equal(turnsOf(r2.turns), turnsOf(rec.turns), 'read by the rules of its time');
  assert.equal(rulesetOf(v, r2).check, 'all');
  const uci = toUci(v, rec, rs).replace(/ date \d+/, '');
  const { rec: r3 } = await readRecord(uci);
  assert.equal(turnsOf(r3.turns), turnsOf(rec.turns), 'and as 5DUCI');
}

if (failures.length) {
  console.log(failures.slice(0, 30).join('\n'));
  console.log(`${failures.length} failures`);
  process.exit(1);
}
console.log(`variants-records: ok (${games} games, ${turnsRead} turns read back from 5dpgn, 5DUCI and JSON)`);
