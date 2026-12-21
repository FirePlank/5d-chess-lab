// Kairos for the rule variants it plays (Atomic 5D, Duck 5D, Hex 5D):
//  - "Play engine" on a variant's card: the site's game dialog (setup.js), against Kairos;
//  - its seat in a game against it (played from its creator's page);
//  - the analysis board's engine: its evaluation, best turn and line, and a button to play it.
// The engine's turn comes back as step records and is played with the variant core (findMove,
// place), so the core keeps the rules (variants/engine.js).

import { textOpts } from './notation.js';
import * as R from './core/rules.js';
import { enginePlays, engineState } from './engine.js';
import { $, el, toast, store, fmtScore, fmtNodes, winChance } from '../util.js';
import { threadsSupported } from '../kairos.js';

/** Thinking time per level (ms): the engine's own level weakens it further (noise, depth). */
const LEVEL_MS = [0, 300, 400, 600, 800, 1200, 1800, 2500, 4000];
// Analysis, as the standard analysis board's engine (analysis.js): a fixed depth from the engine
// settings (shared with it), "+" for depth 64, Lines for MultiPV. A variant's depth counts the
// moves of each turn, so a search also stops after a while.
const MAX_DEPTH = 64;
/** How much deeper a free-for-all's target depth is than the settings' (see targetDepth). */
const FFA_EXTRA_DEPTH = 2;
const MAX_LINES = 5;
const ANALYSIS_MS = 30_000;
const DEEPER_MS = 300_000;

/** The "Play engine" button of a variant's card (null if Kairos does not play it): the site's game dialog, against Kairos. */
export function kairosButton(page, v) {
  // (4-player 5D: Kairos takes seats in a room, by its creator.)
  if (!enginePlays(v.id, v.ruleset) || v.ruleset.seats.length !== 2) return null;
  return el('button', { class: 'btn', type: 'button', text: 'Play engine', title: 'A game against Kairos, the site\'s engine, at the level you choose',
    onclick: () => page.playOnline(v, 'computer') });
}

/**
 * The engine of one game table: plays Kairos's seat in a game against it, and on the analysis
 * board is the standard analysis board's engine card (the same markup and settings as
 * analysis.js's #engine-card), with the rule variants in the variant dropdown above it.
 */
export class TableEngine {
  constructor(table) {
    this.t = table;
    const app = table.page.app;
    // On the Analysis page: its engine (the browser's, or the desktop app's when it plays the
    // variant: external-engine.js); games against Kairos: the standard games' (app.playEngine: the
    // desktop app's when the game dialog's Desktop engine switch is on and it plays the variant).
    this.engine = app && (table.host && app.pages.analysis && app.pages.analysis.engine ? app.pages.analysis.engine
      : !table.analysis && table.rec.engine && app.playEngine ? app.playEngine : app.engine);
    this.plays = enginePlays(table.v.id, table.rs) && !!this.engine;
    // Kairos's seats and levels: one in a game against it, any of four with four players.
    const e = table.rec.engine;
    this.levels = e ? e.levels || { [e.seat]: e.level } : {};
    this.seat = e ? e.seat : null;
    this.level = e ? e.level : 8;
    this.key = null;
    this.info = null;
    this.reqId = null;
    if (table.analysis) this.buildAnalysis();
    else if (this.plays && this.seat != null) {
      // A game on this page only (no server): a line on who plays. Online, the status says it, as
      // the standard game's ("Kairos is thinking…").
      if (!table.online) {
        this.panel = el('div', { class: 'vr-engine' });
        table.dom.tools.after(this.panel);
      }
      // The desktop app coming or going: the next turn's search runs there, and the bar says so.
      this.off = this.engine.on((m) => { if ((m.type === 'switch' || m.type === 'status') && !this.stopped && !this.t.stopped) this.t.render(); });
    }
  }

  /** Whether the player may not move now (Kairos is to move in a game against it). */
  blocks() {
    return this.plays && this.seat != null && this.t.live && !this.t.over && this.levels[this.t.seat] != null;
  }

  stop() {
    this.stopped = true;
    // The score is the standard card's element: its free-for-all colour and title go with us.
    if (this.dom && this.dom.eval) { this.dom.eval.style.color = ''; this.dom.eval.title = ''; }
    if (this.off) this.off();
    if (this.busy && this.engine) (this.engine.vengine || this.engine).stop();
  }

  /** After every render: start Kairos's turn, or the analysis of the position shown. */
  update() {
    if (this.stopped) return;
    const t = this.t;
    if (t.analysis) { this.analyse(); return; }
    if (!this.plays || this.seat == null) return;
    this.drawGame();
    // An online game waits for the server to have the record so far (online.js).
    if (t.engineMayPlay && !t.engineMayPlay()) return;
    if (t.live && !t.over && this.levels[t.seat] != null && t.viewAt == null && !t.draft.length) this.playTurn();
  }

  /** The desktop app, when it plays this game's Kairos (the Native tag by its name), else null. */
  get native() {
    const ext = this.seat != null && this.engine && this.engine.external;
    return ext && ext.playsVariant && ext.playsVariant(this.t.v.id) ? ext : null;
  }

  drawGame() {
    if (!this.panel) return;
    const t = this.t;
    const thinking = this.busy && this.levels[t.seat] != null && !t.over;
    this.panel.replaceChildren(el('div', { class: 'vr-engine-line muted', text: thinking ? `Kairos (level ${this.level}) is thinking…` : `Kairos plays ${t.rs.seats[this.seat].name} at level ${this.level}.` }));
  }

  /**
   * The time for Kairos's turn (ms). With clocks: a 30th of what its clock has left, most of the
   * increment and the delay (free time), never more than a quarter of the clock (every level: the
   * levels weaken the search itself). Without clocks: the level's time.
   */
  turnTime(seat, level) {
    const t = this.t, fixed = LEVEL_MS[level] || 1000;
    const left = typeof t.clockOf === 'function' ? t.clockOf(seat) : null, tc = t.rec && t.rec.tc;
    if (left == null || !tc) return fixed;
    const inc = tc.inc || 0, delay = tc.delay || 0;
    let ms = Math.min(left / 30 + inc * 0.8 + delay, left / 4 + delay * 0.8);
    return Math.round(Math.max(50, Math.min(ms, 60000)));
  }

  /** Kairos's turn in a game against it. */
  async playTurn() {
    const t = this.t;
    const key = `${t.positions.length}`;
    if (this.busy || this.played === key) return;
    this.busy = true;
    this.drawGame();
    const st = t.committed, seat = t.seat, level = this.levels[seat] ?? this.level;
    const r = await this.engine.vsearch({ variant: t.v.id, state: engineState(st), movetime: this.turnTime(seat, level), skillLevel: level });
    this.busy = false;
    if (this.stopped || t.positions.length !== Number(key) || t.over) return;
    this.played = key;
    let steps = turnSteps(st, seat, r && r.turn);
    if (!steps) {
      // The engine's answer was refused: a legal turn of the core's instead (never stuck).
      console.warn('Kairos (variant): turn refused', r);
      const turn = R.findLegalTurn(st, seat);
      if (!Array.isArray(turn)) { t.leave(seat, 'resign'); return; }
      steps = turnSteps(st, seat, turn.map((x) => (x.place ? x.place.slice() : R.stepRecord(x))));
      if (!steps) { t.leave(seat, 'resign'); return; }
    }
    for (const d of steps) t.draft.push(d);
    t.finishTurn();
  }

  // ---- analysis: the standard engine card

  /**
   * The Analysis page's own engine card (#engine-card: analysis.js binds its toggle, settings and
   * "+", and hands them to this board while it is shown), moved into this board's panel.
   */
  buildAnalysis() {
    const t = this.t;
    const card = t.host && t.host.engineCard;
    if (!card) { this.plays = false; return; }
    // Found in the card: it is out of the document while the board is rebuilt.
    const q = (id) => card.querySelector('#' + id);
    // The standard board's opening book hint: variants have no book.
    const bookHint = q('book-hint');
    if (bookHint) bookHint.classList.add('hidden');
    const d = this.dom = {
      card, toggle: q('engine-toggle'), eval: q('engine-eval'), where: q('engine-where'), tech: q('engine-tech'),
      stats: q('engine-stats'), deeper: q('engine-deeper'), linesBox: q('engine-lines'), progress: q('engine-progress'),
    };
    t.dom.engineSlot.replaceWith(card);
    // A variant Kairos does not play shows no engine card at all (analysis.js leaveRules clears this).
    document.getElementById('workspace')?.classList.toggle('ruled-no-engine', !this.plays);
    q('engine-name').textContent = 'Kairos';
    q('engine-name').parentElement.title = '';
    d.toggle.disabled = !this.plays;
    this.expanded = new Set(store('expandedLines') || []);
    this.readSettings();
    this.on = this.plays && !!store('engine');
    if (this.engine) {
      // A desktop engine coming or going changes where the next search runs.
      this.off = this.engine.on((m) => { if (m.type === 'switch' || m.type === 'status') { this.renderEngine(); if (this.on) this.restart(); } });
    }
    this.renderEngine();
  }

  /** The depth and lines of the engine settings (the standard board's, store 'engineSettings'). */
  readSettings() {
    const s = store('engineSettings') || {};
    this.depth = Math.max(1, Math.min(MAX_DEPTH, +s.depth || 15));
    this.lines = Math.max(1, Math.min(MAX_LINES, +s.lines || 1));
  }

  /** The card's controls, from analysis.js: the settings changed, the switch (E), "+". */
  settingsChanged() { this.readSettings(); this.restart(); }
  setOn(on) { this.on = on && this.plays; store('engine', on); this.restart(); }
  goDeeper() { this.deeperKey = this.posKey(); this.restart(); }

  /** The position analysed: the one shown (stepping back), or the last. */
  shownPos() { const t = this.t; return t.viewAt != null ? t.positions[t.viewAt] : t.committed; }
  // In analysis the node (a sibling variation at the same ply is another position).
  posKey() { const t = this.t; return t.analysis && t.tree ? `n${t.node}` : t.viewAt != null ? `v${t.viewAt}|${t.positions.length}` : `c${t.positions.length}`; }
  // A free-for-all is searched by Monte Carlo tree search, whose depth (the playouts' average) runs
  // ahead of alpha-beta's: 15 in about a second, then slowly. Its target is two deeper.
  targetDepth() {
    if (this.deeperKey === this.posKey()) return MAX_DEPTH;
    return this.t.n === 4 && !this.fixedSide() ? Math.min(MAX_DEPTH, this.depth + FFA_EXTRA_DEPTH) : this.depth;
  }

  restart() { this.key = null; this.analyse(); }

  // Per position (posKey): the best score known {score, depth} (the move list, the graph, the eval
  // bar), and the finished search (shown again without searching, as the standard board's cache).
  get scores() { return (this._scores ||= new Map()); }
  get finished() { return (this._finished ||= new Map()); }

  /** The analysis board's node `id`: its best known score for White, or null. */
  scoreAt(id) { if (!this.fixedSide()) return null; const s = this.scores.get(`n${id}`); return s ? s.score : null; }

  /**
   * Whether scores have a fixed "+" side: two players (the first seat), or Teams (Red and Yellow's
   * team). In a free-for-all a score is the side to move's standing against the other three, so
   * the move list, the graph and the eval bar (one side's chances) show none.
   */
  fixedSide() {
    const st = this.shownPos();
    return this.t.n === 2 || !!(st && st.teams);
  }

  /** Keep what search `info` of position `pk` says, and redraw the scores shown (at most every 250 ms). */
  remember(pk, info) {
    const best = info.lines && info.lines[0];
    if (!best || info.seat == null) return;
    const old = this.scores.get(pk);
    if (old && old.depth > info.depth) return;
    this.scores.set(pk, { score: this.score(best, info.seat), depth: info.depth });
    if (info.done) this.finished.set(pk, info);
    clearTimeout(this.evalTimer);
    this.evalTimer = setTimeout(() => { if (!this.stopped && this.t.renderEvals) this.t.renderEvals(); }, 250);
  }

  /** A game review runs (variants/review.js): live analysis waits for it (the engine is one worker). */
  pause(on) {
    this.paused = on;
    if (on && this.busy && this.engine) (this.engine.vengine || this.engine).stop();
    this.busy = false;
    this.restart();
  }

  analyse() {
    const st = this.shownPos();
    const key = `${this.posKey()}|${this.lines}|${this.targetDepth()}`;
    if (!this.on || !this.plays || this.paused) {
      if (this.busy && this.engine) (this.engine.vengine || this.engine).stop();
      this.busy = false;
      this.key = null;
      this.info = null;
      this.renderEngine();
      return;
    }
    if (this.key === key) return;
    this.key = key;
    this.info = null;
    // Searched to this depth with enough lines already: shown again without searching.
    const done = this.finished.get(this.posKey());
    if (done && done.depth >= this.targetDepth() && (done.lines || []).length >= this.lines) {
      if (this.busy && this.engine) (this.engine.vengine || this.engine).stop();
      this.busy = false;
      this.info = done;
      this.runSt = st;
      this.renderEngine();
      return;
    }
    this.renderEngine();
    if (st.over) return;
    this.run(st, key);
  }

  async run(st, key) {
    this.busy = true;
    const deep = this.targetDepth() >= MAX_DEPTH;
    const pk = this.posKey();
    const p = this.engine.vsearch({ variant: this.t.v.id, state: engineState(st), depth: this.targetDepth(), multiPV: this.lines, movetime: deep ? DEEPER_MS : ANALYSIS_MS, hashMb: this.engine.hashMb },
      (line) => {
        if (this.key !== key) return;
        try { this.info = JSON.parse(line.slice(6)); } catch { return; }
        this.remember(pk, this.info);
        this.renderEngine();
      });
    this.runSt = st;
    const r = await p;
    if (this.key !== key) return;
    this.busy = false;
    if (this.stopped || !r) { this.renderEngine(); return; }
    this.info = { depth: r.depth, nodes: r.nodes, nps: r.time ? Math.round((r.nodes * 1000) / r.time) : 0, seat: r.seat, lines: r.lines, done: true };
    this.remember(pk, this.info);
    this.renderEngine();
  }

  /** A line's score for White, as the standard board writes it. */
  score(line, seat) {
    // Two players: the first seat's view; Teams: the first seat's team's; free-for-all: the side to
    // move's (its standing against the field, shown in its colour).
    const st = this.shownPos();
    const sign = this.t.n === 2 ? (seat === 0 ? 1 : -1) : st && st.teams ? (st.teams[seat] === st.teams[0] ? 1 : -1) : 1;
    return line.mate != null ? { mate: line.mate * sign } : { cp: line.score * sign };
  }

  renderEngine() {
    const d = this.dom;
    if (!d || this.stopped) return;
    const t = this.t, st = this.shownPos(), info = this.info;
    // As the standard card: "Kairos [NATIVE]" when the desktop app searches this variant.
    const ext = this.engine && this.engine.external && this.engine.external.playsVariant && this.engine.external.playsVariant(t.v.id) ? this.engine.external : null;
    const n = ext ? 1 : this.engine ? (this.engine.ready ? this.engine.threadsActive : threadsSupported ? this.engine.threads : 1) : 1;
    d.tech.classList.toggle('hidden', !ext);
    d.tech.title = ext ? 'Running natively on your computer (5D Chess Lab Engine)' : '';
    d.where.textContent = ext ? '' : `· ${n} thread${n > 1 ? 's' : ''}`;
    d.toggle.checked = this.on && this.plays;
    const running = this.on && this.busy && !(info && info.done);
    d.card.classList.toggle('computing', !!running);
    const lines = info && info.lines ? info.lines.slice(0, this.lines) : [];
    // The search's score, else the best known for this position (as the standard card).
    const known = this.scores.get(this.posKey());
    const score = this.on && lines.length ? this.score(lines[0], info.seat) : known ? known.score : null;
    d.eval.textContent = score ? fmtScore(score) : '-';
    // Free-for-all: the score is the side to move's, in its colour.
    const own = !this.fixedSide() && info && info.seat != null && t.rs.seats[info.seat];
    d.eval.style.color = own && score ? own.color : '';
    d.eval.title = own ? `${own.name}'s standing against the other players (points and material)` : '';
    // The eval bar beside the board (two players: White's chances), as the standard board's.
    const bar = document.getElementById('eval-bar');
    if (bar && t.analysis) {
      const show = !!score && this.fixedSide() && this.plays;
      bar.classList.toggle('hidden', !show);
      if (show) {
        document.getElementById('eval-bar-black').style.height = `${50 - winChance(score) * 50}%`;
        bar.classList.toggle('flipped', !!(t.board && t.board.rot === 2));
      }
    }
    let stats = null;
    if (!this.plays) stats = 'Kairos does not play this variant yet';
    else if (!this.on) stats = matchMedia('(hover: none)').matches ? 'Off' : 'Off · press E'; // touch screens have no E key
    else if (this.paused) stats = 'Paused during the game review';
    else if (st.over) stats = 'Game over';
    else if (!info) stats = running || this.busy ? 'Starting…' : 'Waiting';
    if (stats != null) { d.stats.textContent = stats; d.stats.title = stats; }
    else {
      d.stats.replaceChildren(`Depth ${info.depth}/${this.targetDepth()}`, ...(info.nps
        ? [el('span', { class: 'st-nps' }, ` · ${fmtNodes(info.nps)} `, el('span', { class: 'u-long', text: 'nodes/s' }), el('span', { class: 'u-short', text: 'n/s' }))] : []));
      d.stats.title = info.nps ? `${fmtNodes(info.nps)} nodes/s` : '';
    }
    d.progress.style.width = this.on && info ? `${Math.min(100, (info.depth / this.targetDepth()) * 100)}%` : '0%';
    d.deeper.classList.toggle('hidden', !this.on || !this.plays || this.targetDepth() >= MAX_DEPTH);
    // Lines (MultiPV): each with its score and its turns, clickable.
    const base = this.runSt || st;
    if (this.on && lines.length) {
      d.linesBox.replaceChildren(...lines.map((line, rank) => {
        const moves = el('div', { class: 'line-moves' });
        let s = base;
        line.pv.forEach((turn, i) => {
          if (s.over) return;
          const seat = R.toMove(s);
          let after;
          try {
            let a = s;
            for (const x of turn) a = R.playStep(a, seat, x);
            after = a.over ? a : R.submitTurn(a, seat);
          } catch { after = null; }
          if (!after) return;
          const num = R.turnOf(s, R.presentV(s));
          const span = el('span', { class: 'line-move' }, (i === 0 || seat === 0) ? el('span', { class: 'num', text: seat === 1 ? `${num}…` : `${num}.` }) : null, R.turnText(s, { seat, moves: turn }, after, textOpts(s)));
          // Its long form as the tooltip (the standard lines' LAN).
          try { span.title = R.turnText(s, { seat, moves: turn }, after, { full: true, lone: false }); } catch { /* none */ }
          // Played on a tap, by the analysis card's own handler (analysis.js bindUi: onTap), so a finger can scroll.
          span.tap = () => this.playLine(line.pv, i + 1);
          moves.append(span);
          s = after;
        });
        const open = this.expanded.has(rank);
        const toggle = el('button', { type: 'button', class: 'line-toggle', 'aria-expanded': String(open), title: open ? 'Show less of this line' : 'Show the whole line', 'aria-label': 'Show the whole line' });
        const row = el('div', { class: 'engine-line' + (open ? '' : ' collapsed') }, el('span', { class: 'line-eval', text: fmtScore(this.score(line, info.seat)) }), moves, toggle);
        toggle.addEventListener('click', () => {
          const now = row.classList.toggle('collapsed') === false;
          if (now) this.expanded.add(rank); else this.expanded.delete(rank);
          store('expandedLines', [...this.expanded]);
          toggle.setAttribute('aria-expanded', String(now));
          toggle.title = now ? 'Show less of this line' : 'Show the whole line';
        });
        return row;
      }), ...Array.from({ length: Math.max(0, this.lines - lines.length) }, () => el('div', { class: 'engine-line placeholder', 'aria-hidden': 'true' }, el('span', { class: 'line-eval', text: ' ' }))));
      // A collapsed line that fits on its row needs no toggle (as the standard board).
      requestAnimationFrame(() => {
        for (const row of d.linesBox.querySelectorAll('.engine-line.collapsed')) {
          const mv = row.querySelector('.line-moves');
          row.classList.toggle('fits', mv.scrollWidth <= mv.clientWidth + 1);
        }
      });
    } else {
      const reserve = this.on && this.plays && !st.over ? this.lines : 0;
      d.linesBox.replaceChildren(...Array.from({ length: reserve }, () => el('div', { class: 'engine-line placeholder', 'aria-hidden': 'true' }, el('span', { class: 'line-eval', text: ' ' }))));
    }
    // The board's arrows (the page draws them with its overlay).
    if (this.arrowKey !== JSON.stringify(lines.map((l) => l.pv[0]))) {
      this.arrowKey = JSON.stringify(lines.map((l) => l.pv[0]));
      t.board && t.render && requestAnimationFrame(() => { if (!this.stopped) t.render(); });
    }
  }

  /** Arrows for each line's first turn (its moves), weaker lines fainter: the board's `pv`. */
  pvArrows() {
    if (!this.on || !this.info || !this.info.lines || this.t.draft.length) return [];
    return this.info.lines.slice(0, this.lines).flatMap((line, r) => (line.pv[0] || []).filter((x) => x.length === 8)
      .map((x) => ({ from: x.slice(0, 4), to: x.slice(4, 8), alpha: r === 0 ? 1 : Math.max(0.25, 0.7 - 0.15 * (r - 1)) })));
  }

  /** Play the first `count` turns of a line on the analysis board. */
  playLine(pv, count) {
    const t = this.t;
    if (t.viewAt != null) t.branchHere();
    for (const turn of pv.slice(0, count)) {
      if (t.over) break;
      const steps = turnSteps(t.committed, R.toMove(t.committed), turn);
      if (!steps) { toast('That line could not be played', { error: true }); break; }
      t.draft = [];
      for (const d of steps) t.draft.push(d);
      t.finishTurn();
    }
  }
}

/** A turn's step records played with the core, as draft entries ({st, step, text}), or null. */
function turnSteps(st, seat, turn) {
  if (!turn || !turn.length) return null;
  const out = [];
  let s = st;
  try {
    for (const x of turn) {
      const step = x.length === 4 ? { place: x } : R.findMove(s, seat, x.slice(0, 4), x.slice(4, 8));
      if (!step) return null;
      const s1 = step.place ? R.place(s, x) : R.applyMove(s, step);
      if (!s1) return null;
      out.push({ st: s1, step, text: step.place ? `@${R.squareName(s1, x[2], x[3])}` : R.moveText(s, step, textOpts(s)) });
      s = s1;
      if (s.over) return out;
    }
  } catch { return null; }
  return R.submitStatus(s, seat).ok ? out : null;
}

void $;
