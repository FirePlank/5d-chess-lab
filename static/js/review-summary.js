// A game review's summary per player (lichess's advice summary): accuracy, the lapses (each a link
// to that player's next one) and the average loss. The standard analysis board and the rule
// variants' boards show it in #review-summary.
import { LAPSES } from './review-stats.js';
import { el } from './util.js';

/** Fill `box` from summary `sum` (review-stats.js summarize) for players `names`; `jump(side, kind)` goes to a lapse. */
export function renderReviewSummary(box, sum, names, jump) {
  if (!sum) { box.replaceChildren(); return; }
  box.replaceChildren(...[0, 1].map((side) => {
    const p = sum.players[side];
    const acc = p.accuracy == null ? '–' : `${Math.round(p.accuracy)}%`;
    const rows = LAPSES.map((l) => {
      const n = p[l.kind];
      return el('button', {
        type: 'button', class: `advice-summary__error ${l.kind}${n ? '' : ' none'}`, disabled: !n,
        title: n ? `Go to ${names[side]}'s next ${l.name.toLowerCase()}` : null,
        onclick: () => jump(side, l.kind),
      }, el('strong', { text: String(n) }), el('span', { class: 'symbol', text: l.glyph }), n === 1 ? l.name : l.plural);
    });
    return el('div', { class: 'advice-summary__side' },
      el('div', { class: 'advice-summary__player' }, el('i', { class: `side-dot ${side ? 'black' : 'white'}` }), el('span', { text: names[side] })),
      el('div', { class: 'advice-summary__accuracy', title: "Accuracy (lichess's formula: how much of the winning chances each action kept)" }, el('strong', { text: acc }), 'accuracy'),
      ...rows,
      el('div', { class: 'advice-summary__acpl', title: 'Average centipawn loss' }, el('strong', { text: p.acpl == null ? '–' : String(p.acpl) }), 'Avg. centipawn loss'));
  }));
}
