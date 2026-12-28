// Game review on a rule variant's analysis board, as the standard board's (analysis.js, after
// lichess's computer analysis): every position of the main line searched to one budget, each
// action judged by what it cost its player (review-stats.js), shown in the standard review card
// (levels, progress, the summary per player), as glyphs and comments in the move list, dots on
// the graph and the best action's arrows on a lapse. Two-player variants that Kairos plays.
//
// The variant engine is one worker (not the standard review's pool), so each position gets a
// time budget per level rather than a node budget. Reviews are kept in this browser as the
// standard ones are (review.js), keyed by the variant, start and main line.
import * as R from './core/rules.js';
import { engineState } from './engine.js';
import { LEVELS, LEVEL, reviewKey, loadReview, saveReview } from '../review.js';
import { summarize, judgmentText } from '../review-stats.js';
import { renderReviewSummary } from '../review-summary.js';
import { el, toast, fmtScore } from '../util.js';
import { goTo } from '../nav.js';

/** Search time per position for each level (one engine): about Fast 10 s, Normal 30 s, Deep 90 s on 30 positions. */
const LEVEL_MS = { fast: 300, normal: 1000, deep: 3000 };
const MAX_DEPTH = 64;

/** A turn's step records as a key: the same moves in any order are the same action. */
const turnKey = (turn) => (turn || []).map((x) => JSON.stringify(x)).sort().join('|');

export class VariantReview {
  constructor(t) {
    this.t = t;
    this.card = t.host && t.host.reviewCard;
    this.rv = null;
    this.lookup = null;
    this.again = false;
  }

  /** Whether this board can be reviewed: two players, and Kairos plays the variant. */
  get available() { return !!(this.card && this.t.n === 2 && this.t.engine && this.t.engine.plays); }
  get running() { return !!(this.rv && this.rv.running); }
  get level() { return LEVEL[this.t.host.reviewLevel()] ? this.t.host.reviewLevel() : 'normal'; }

  /** The card into the board's panel (the standard card, as the engine card is). */
  attach(slot) {
    if (!this.card) return;
    slot.replaceWith(this.card);
    const q = (id) => this.card.querySelector('#' + id);
    this.dom = { start: q('review-start'), go: q('review-go'), levels: q('review-levels'), running: q('review-running'), fill: q('review-bar-fill'), text: q('review-running-text'), summary: q('review-summary'), foot: q('review-foot') };
    this.render();
  }

  // ---- the main line and its key

  mainline() { return this.t.mainline(); }
  lineKey(ml) {
    const t = this.t, rec = t.rec;
    const start = `${t.v.id}|${rec.mode || ''}|${rec.start ? rec.start.text || rec.start.name || JSON.stringify(rec.start) : 'Standard'}`;
    return reviewKey(start, ml.slice(1).map((id) => turnKey(t.tree[id].turn.moves)));
  }

  /** With no review shown, a kept review of the main line (looked up once per main line). */
  find() {
    if (this.rv || !this.available) return;
    const ml = this.mainline();
    if (ml.length < 2) return;
    const key = this.lineKey(ml);
    if (this.lookup === key) return;
    this.lookup = key;
    const kept = loadReview(key, ml.length);
    if (!kept) return;
    this.rv = { key, level: kept.level, nodes: kept.nodes, at: kept.at, results: kept.results.map((r) => (r ? { ...r, best: r.best ? JSON.parse(r.best) : null } : null)), ml, movers: this.movers(ml) };
    this.summarize();
  }

  movers(ml) { return ml.map((id) => !!(id && this.t.tree[id].turn.seat === 1)); }

  summarize() {
    const rv = this.rv, T = this.t.tree;
    const scores = rv.results.map((r) => (r ? r.score : null));
    // An action that is the engine's own choice from the position before it is never judged.
    const best = rv.ml.map((id, i) => i > 0 && !!rv.results[i - 1]?.best && turnKey(rv.results[i - 1].best[0]) === turnKey(T[id].turn.moves));
    rv.summary = summarize(scores, rv.movers, [], best);
  }

  /** Node id -> index along the reviewed line, while the review still covers the tree. */
  indexOf(id) {
    const rv = this.rv;
    if (!rv) return null;
    const i = rv.ml.indexOf(id);
    return i >= 0 && this.t.tree[id] ? i : null;
  }

  judgmentAt(id) {
    const i = this.indexOf(id);
    return i == null || !this.rv.summary ? null : this.rv.summary.judgments[i];
  }

  scoreAt(id) {
    const i = this.indexOf(id);
    const r = i == null ? null : this.rv.results[i];
    return r ? r.score : null;
  }

  // ---- running it

  /** Review the main line at `levelId` (a review in progress is replaced). */
  async start(levelId = this.level) {
    const t = this.t;
    if (!this.available) return;
    const ml = this.mainline();
    if (ml.length < 2) return;
    this.cancel();
    const level = LEVEL[levelId] || LEVEL.normal;
    const ms = LEVEL_MS[level.id];
    const previous = this.rv && !this.rv.running ? this.rv : null;
    this.again = false;
    const positions = ml.map((id) => t.posOf(id));
    const rv = {
      key: this.lineKey(ml), level: level.id, ml, movers: this.movers(ml), ms,
      results: positions.map((st) => (st.over ? { score: overScore(st), best: null, known: true } : null)),
      running: true, progress: { done: 0, total: 0 }, started: performance.now(), previous,
    };
    rv.nodes = 0;
    this.rv = rv;
    this.lookup = rv.key;
    this.summarize();
    const todo = positions.map((st, i) => i).filter((i) => !rv.results[i]);
    rv.progress = { done: 0, total: todo.length };
    // Live analysis waits for the review (the engine is one worker).
    t.engine.pause(true);
    this.render();
    const eng = t.engine.engine;
    try {
      for (const i of todo) {
        if (this.rv !== rv || rv.cancelled) throw new Error('cancelled');
        const st = positions[i];
        const r = await eng.vsearch({ variant: t.v.id, state: engineState(st), depth: MAX_DEPTH, multiPV: 1, movetime: ms, hashMb: eng.hashMb }, () => {});
        if (this.rv !== rv || rv.cancelled) throw new Error('cancelled');
        const line = r && r.lines && r.lines[0];
        rv.results[i] = line ? { score: t.engine.score(line, r.seat), best: line.pv.slice(0, 6), depth: r.depth } : null;
        rv.nodes += (r && r.nodes) || 0;
        rv.progress.done++;
        this.summarize();
        this.changed();
      }
      rv.running = false;
      rv.ms = performance.now() - rv.started;
      rv.previous = null;
      saveReview(rv.key, rv.level, Math.round(rv.nodes / Math.max(1, todo.length)), rv.results.map((r) => (r ? { ...r, best: r.best ? JSON.stringify(r.best) : null, pv: '' } : null)));
      this.summarize();
    } catch (e) {
      if (this.rv === rv) this.rv = rv.previous || null;
      if (e.message !== 'cancelled') toast('Game review failed: ' + e.message, { error: true, ms: 6000 });
    }
    if (!t.stopped) { t.engine.pause(false); this.changed(true); }
  }

  /** Stop a review in progress (the review shown before it, if any, comes back). */
  cancel() {
    const rv = this.rv;
    if (!rv || !rv.running) return;
    rv.cancelled = true;
    const eng = this.t.engine && this.t.engine.engine;
    if (eng) (eng.vengine || eng).stop();
  }

  /** Redraw what a review result changes (the moves, the graph, the card, the arrows), at most every 150 ms. */
  changed(now = false) {
    clearTimeout(this.timer);
    const go = () => { if (!this.t.stopped) { this.t.render(); } };
    if (now) goTo(); else this.timer = setTimeout(go, 150);
  }

  // ---- what the board shows

  /**
   * The move list's comment under a lapse, as lichess's: "(+0.3 → -1.8) Mistake. X was best.",
   * the best action clickable (it is played as a variation, with the engine's line after it).
   */
  adviceEl(id) {
    const j = this.judgmentAt(id);
    if (!j) return null;
    const t = this.t, i = this.indexOf(id), rv = this.rv;
    const before = rv.results[i - 1], after = rv.results[i];
    const box = el('div', { class: `mv-comment review-comment ${j.kind}` });
    if (before && after) box.append(`(${fmtScore(before.score)} → ${fmtScore(after.score)}) `);
    box.append(el('span', { class: 'review-judgment', text: judgmentText(j) }));
    const parent = t.tree[id].parent;
    if (before && before.best && before.best[0] && parent != null) {
      let text = null;
      try {
        const st = t.posOf(parent), seat = R.toMove(st);
        let a = st;
        for (const x of before.best[0]) a = R.playStep(a, seat, x);
        text = R.turnText(st, { seat, moves: before.best[0] }, a.over ? a : R.submitTurn(a, seat));
      } catch { /* not playable here */ }
      if (text) {
        const best = el('span', { class: 'review-best', title: "Play it, with the engine's line after it" }, text);
        best.addEventListener('click', (e) => {
          e.stopPropagation();
          t.gotoNode(parent);
          t.engine.playLine(before.best, before.best.length);
        });
        box.append(' ', best, ' was best.');
      }
    }
    return box;
  }

  /** On a lapse, the best action from the position before it, as arrows (lichess's green arrow). */
  lapseArrows() {
    const t = this.t, j = this.judgmentAt(t.node);
    if (!j || t.draft.length) return [];
    const r = this.rv.results[this.indexOf(t.node) - 1];
    if (!r || !r.best || !r.best[0]) return [];
    return r.best[0].filter((x) => x.length === 8).map((x) => ({ from: x.slice(0, 4), to: x.slice(4, 8) }));
  }

  /** Go to `side`'s next lapse of `kind` after the position shown (round to the first). */
  jump(side, kind) {
    const rv = this.rv;
    if (!rv || !rv.summary) return;
    const hits = rv.ml.map((id, i) => [id, i]).filter(([id, i]) => this.t.tree[id] && !!rv.movers[i] === !!side && rv.summary.judgments[i]?.kind === kind);
    if (!hits.length) return;
    const cur = this.indexOf(this.t.node) ?? -1;
    const next = hits.find(([, i]) => i > cur) || hits[0];
    this.t.gotoNode(next[0]);
  }

  // ---- the card

  render() {
    const d = this.dom, card = this.card;
    if (!d) return;
    if (!this.available) { card.classList.add('hidden'); return; }
    this.find();
    const rv = this.rv;
    const ml = this.mainline();
    card.classList.toggle('hidden', !rv && ml.length < 2);
    if (card.classList.contains('hidden')) return;
    const running = !!(rv && rv.running);
    const stale = !!rv && !running && (ml.length !== rv.ml.length || ml.some((id, k) => id !== rv.ml[k]));
    const again = !!rv && !running && (stale || this.again);
    d.start.classList.toggle('hidden', !!rv && !again);
    d.running.classList.toggle('hidden', !running);
    d.summary.classList.toggle('hidden', !rv || !rv.summary);
    d.foot.classList.toggle('hidden', !rv || running);
    d.go.lastChild.textContent = again ? 'Review again' : 'Game review';
    this.renderLevels(ml.length);
    if (running) {
      const { done, total } = rv.progress;
      d.fill.style.width = `${total ? (100 * done) / total : 0}%`;
      const elapsed = (performance.now() - rv.started) / 1000;
      const left = done >= 2 ? Math.max(0, Math.round((elapsed / done) * (total - done))) : null;
      d.text.textContent = `${LEVEL[rv.level].label} review · ${done} / ${total} positions` + (left != null && done < total ? ` · about ${left} s left` : '');
    }
    if (!rv) return;
    renderReviewSummary(d.summary, rv.summary, this.t.rec.names, (side, kind) => this.jump(side, kind));
    const parts = [`${LEVEL[rv.level].label} review`, `${((LEVEL_MS[rv.level] || 1000) / 1000).toFixed(1)} s per position`];
    if (rv.ms) parts.push(`${(rv.ms / 1000).toFixed(1)} s`);
    else if (rv.at) parts.push(new Date(rv.at).toLocaleDateString(undefined, { dateStyle: 'medium' }));
    const foot = [el('span', { class: 'review-foot-text', text: parts.join(' · ') })];
    if (stale) foot.unshift(el('span', { class: 'review-stale', text: 'The main line changed since this review.' }));
    if (!again) {
      foot.push(el('button', {
        type: 'button', class: 'link-btn review-deeper', title: 'Review this game again, at any level',
        onclick: () => {
          this.again = true;
          const deeper = LEVELS[LEVELS.findIndex((l) => l.id === rv.level) + 1];
          if (deeper && LEVELS.findIndex((l) => l.id === this.level) <= LEVELS.findIndex((l) => l.id === rv.level)) this.t.host.setReviewLevel(deeper.id);
          this.render();
        },
      }, 'Review again'));
    }
    d.foot.replaceChildren(...foot);
  }

  /** The level picker beside the Game review button, each level with its time for this game. */
  renderLevels(positions) {
    const cur = this.level;
    this.dom.levels.replaceChildren(...LEVELS.map((l) => {
      const s = ((LEVEL_MS[l.id] || 1000) * Math.max(1, positions)) / 1000;
      return el('button', {
        type: 'button', role: 'radio', 'aria-checked': String(l.id === cur), class: l.id === cur ? 'on' : '',
        title: `${l.label}: ${(LEVEL_MS[l.id] / 1000).toFixed(1)} s per position, about ${s < 10 ? Math.max(1, Math.round(s)) : Math.round(s / 5) * 5} s for this game`,
        onclick: () => this.t.host.setReviewLevel(l.id),
      }, l.label);
    }));
  }
}

/** The score of a position the game ended in: a mate for the winner, or a draw. */
function overScore(st) {
  const o = st.over;
  if (o.draw || !o.winners || !o.winners.length) return { cp: 0 };
  return { mate: o.winners.includes(0) ? 1 : -1, recorded: true };
}
