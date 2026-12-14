// Kairos on the variants page, for the rule variants it plays (Atomic 5D, Duck 5D, Hex 5D):
//  - "Play Kairos" from a variant's card: a game against the engine at a level (1 to 8), from
//    any start position, kept and saved like any game on this page;
//  - the analysis board's engine: its evaluation, best turn and line, and a button to play it.
// The engine's turn comes back as step records and is played with the variant core (findMove,
// place), so the core keeps the rules (variants/engine.js).

import * as R from './core/rules.js';
import { enginePlays, engineState, LEVELS } from './engine.js';
import { $, el, toast, store, fmtScore, fmtNodes } from '../util.js';
import { threadsSupported } from '../kairos.js';
import { edge, rpc, sb } from '../net.js';

/** Thinking time per level (ms): the engine's own level weakens it further (noise, depth). */
const LEVEL_MS = [0, 300, 400, 600, 800, 1200, 1800, 2500, 4000];
// Analysis, as the standard analysis board's engine (analysis.js): a fixed depth from the engine
// settings (shared with it), "+" for depth 64, Lines for MultiPV. A variant's depth counts the
// moves of each turn, so a search also stops after a while.
const MAX_DEPTH = 64;
const MAX_LINES = 5;
const ANALYSIS_MS = 30_000;
const DEEPER_MS = 300_000;
const SIDES = [['w', 'White'], ['b', 'Black'], ['r', 'Random']];
const SHOWN = [['public', 'Public'], ['private', 'Private']];

/** The "Play Kairos" button of a variant's card (null if Kairos does not play it). */
export function kairosButton(page, v, startsFor) {
  if (!enginePlays(v.id, v.ruleset)) return null;
  return el('button', { class: 'btn', type: 'button', text: 'Play Kairos', title: 'A game against the engine, at the level you choose',
    onclick: () => openVsKairos(page, v, startsFor) });
}

/** The vs-Kairos dialog: level, side, start position; then the game. */
export async function openVsKairos(page, v, startsFor) {
  const starts = startsFor ? await startsFor(v) : [];
  let level = Number(localStorage.getItem('variantKairosLevel')) || 4;
  let side = localStorage.getItem('variantKairosSide') || 'w';
  // Public: played on the server, listed with the games being played and watchable (as standard
  // games against Kairos); private: on this page only.
  let shown = localStorage.getItem('variantKairosShown') || 'public';
  // Turn Zero by default, as standard 5D, where the variant can start from it.
  let start = starts.some((s) => s.name === 'Standard - Turn Zero') ? 'Standard - Turn Zero' : 'Standard';
  const seg = (items, cur, set) => {
    const box = el('div', { class: 'seg' });
    const draw = () => box.replaceChildren(...items.map(([val, text]) => el('button', { type: 'button', class: val === cur() ? 'on' : '', text, onclick: () => { set(val); draw(); } })));
    draw();
    return box;
  };
  const startSel = starts.length > 1 ? el('select', { class: 'vr-select', onchange: (e) => { start = e.target.value; } },
    starts.map((s) => el('option', { value: s.name, text: s.name, selected: s.name === start }))) : null;
  const dlg = el('dialog', { class: 'modal vr-kairos-modal' },
    el('form', { method: 'dialog', class: 'modal-body' },
      el('h2', { text: `Play Kairos · ${v.meta.name}` }),
      el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Level' }), seg(LEVELS.map((n) => [n, String(n)]), () => level, (x) => { level = x; })),
      el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'You play' }), seg(SIDES, () => side, (x) => { side = x; })),
      startSel ? el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Start position' }), startSel) : null,
      el('div', { class: 'vr-field', title: 'Public games are listed with the games being played, for anyone to watch' },
        el('span', { class: 'vr-label', text: 'Game' }), seg(SHOWN, () => shown, (x) => { shown = x; })),
      el('div', { class: 'modal-actions' },
        el('button', { class: 'btn', value: 'cancel', type: 'submit', text: 'Cancel' }),
        el('button', { class: 'btn primary', value: 'ok', type: 'submit', text: 'Play' }))));
  document.body.append(dlg);
  dlg.addEventListener('close', async () => {
    dlg.remove();
    if (dlg.returnValue !== 'ok') return;
    localStorage.setItem('variantKairosLevel', String(level));
    localStorage.setItem('variantKairosSide', side);
    localStorage.setItem('variantKairosShown', shown);
    const you = side === 'r' ? (Math.random() < 0.5 ? 0 : 1) : side === 'w' ? 0 : 1;
    const p = starts.find((s) => s.name === start);
    const startRec = p && p.name !== 'Standard' ? { name: p.name, text: p.position } : null;
    if (shown === 'public' && sb()) {
      // The game on the server (variants/online.js plays it, Kairos's seat from this page).
      try {
        const r = await edge('variant_create', { variant: v.id, seat: you, kairos: { level }, ...(startRec ? { start: startRec } : {}) });
        if (r && r.id && r.kairos) { location.hash = `#/variants/online/${r.id}`; return; }
        if (r && r.id) rpc('variant_leave', { p_id: r.id }).catch(() => {}); // a server without these games: an open room
      } catch (e) {
        toast(`${e.network ? 'Online play is not reachable' : e.message}: playing on this page only`, { error: !e.network });
      }
    }
    const names = v.ruleset.seats.map((s, i) => (i === you ? 'You' : `Kairos · Level ${level}`));
    const rec = { variant: v.id, mode: 'ffa', start: startRec,
      names, tc: null, turns: [], clocks: null, date: Date.now(), engine: { seat: 1 - you, level }, follow: false };
    page.mount(v, rec, { live: true });
  });
  dlg.showModal();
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
    // variant: external-engine.js); games against Kairos: the browser's.
    this.engine = app && (table.host && app.pages.analysis && app.pages.analysis.engine ? app.pages.analysis.engine : app.engine);
    this.plays = enginePlays(table.v.id, table.rs) && !!this.engine;
    this.seat = table.rec.engine ? table.rec.engine.seat : null;
    this.level = table.rec.engine ? table.rec.engine.level : 8;
    this.key = null;
    this.info = null;
    this.reqId = null;
    if (table.analysis) this.buildAnalysis();
    else if (this.plays && this.seat != null) {
      this.panel = el('div', { class: 'vr-engine' });
      table.dom.tools.after(this.panel);
    }
  }

  /** Whether the player may not move now (Kairos is to move in a game against it). */
  blocks() {
    return this.plays && this.seat != null && this.t.live && !this.t.over && this.t.seat === this.seat;
  }

  stop() {
    this.stopped = true;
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
    if (t.live && !t.over && t.seat === this.seat && t.viewAt == null && !t.draft.length) this.playTurn();
  }

  drawGame() {
    const t = this.t;
    const thinking = this.busy && t.seat === this.seat && !t.over;
    this.panel.replaceChildren(el('div', { class: 'vr-engine-line muted', text: thinking ? `Kairos (level ${this.level}) is thinking…` : `Kairos plays ${t.rs.seats[this.seat].name} at level ${this.level}.` }));
  }

  /** Kairos's turn in a game against it. */
  async playTurn() {
    const t = this.t;
    const key = `${t.positions.length}`;
    if (this.busy || this.played === key) return;
    this.busy = true;
    this.drawGame();
    const st = t.committed, seat = this.seat;
    const r = await this.engine.vsearch({ variant: t.v.id, state: engineState(st), movetime: LEVEL_MS[this.level] || 1000, skillLevel: this.level });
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

  buildAnalysis() {
    const t = this.t;
    const d = this.dom = {};
    const icon = (name) => el('svg', { html: `<use href="#${name}"/>` });
    d.progress = el('div');
    d.toggle = el('input', { type: 'checkbox', 'aria-label': 'Engine analysis' });
    d.eval = el('div', { class: 'ceval-eval', text: '-' });
    d.where = el('span');
    d.tech = el('i', { class: 'engine-tech hidden', text: 'Native' });
    d.stats = el('div', { class: 'ceval-stats', text: 'Off' });
    d.deeper = el('button', { class: 'icon-btn sm', type: 'button', title: `Go deeper: search this position to depth ${MAX_DEPTH}`, 'aria-label': 'Go deeper' });
    d.deeper.innerHTML = '<svg><use href="#i-plus"/></svg>';
    d.gear = el('button', { class: 'icon-btn sm', type: 'button', title: 'Engine settings', 'aria-label': 'Engine settings', 'aria-expanded': 'false' });
    d.gear.innerHTML = '<svg><use href="#i-gear"/></svg>';
    const range = (min, max) => el('input', { type: 'range', min: String(min), max: String(max), step: '1' });
    d.depth = range(1, MAX_DEPTH); d.depthV = el('output');
    d.lines = range(1, MAX_LINES); d.linesV = el('output');
    d.threads = range(1, 16); d.threadsV = el('output');
    d.hash = el('select');
    d.note = el('p', { class: 'setting-note' });
    d.settings = el('div', { class: 'ceval-settings hidden' },
      el('label', { class: 'setting' }, el('span', { text: 'Depth' }), d.depth, d.depthV),
      el('label', { class: 'setting' }, el('span', { text: 'Lines' }), d.lines, d.linesV),
      el('label', { class: 'setting' }, el('span', { text: 'Threads' }), d.threads, d.threadsV),
      el('label', { class: 'setting' }, el('span', { text: 'Memory' }), d.hash),
      d.note);
    d.linesBox = el('div', { class: 'ceval-lines' });
    d.card = el('div', { class: 'panel ceval vr-ceval' },
      el('div', { class: 'ceval-progress' }, d.progress),
      el('div', { class: 'ceval-head' },
        el('label', { class: 'switch', title: 'Engine analysis (E)' }, d.toggle, el('span')),
        d.eval,
        el('div', { class: 'ceval-info' }, el('div', { class: 'ceval-name' }, el('b', { text: 'Kairos' }), ' ', d.tech, ' ', d.where), d.stats),
        d.deeper, d.gear),
      d.settings, d.linesBox);
    void icon;
    if (t.dom.engineSlot) t.dom.engineSlot.replaceWith(d.card);
    else t.dom.title.closest('aside').prepend(d.card);
    this.expanded = new Set(store('expandedLines') || []);
    // Settings: the standard analysis board's (store 'engineSettings', 'engine').
    const s = store('engineSettings') || {};
    this.depth = Math.max(1, Math.min(MAX_DEPTH, +s.depth || 15));
    this.lines = Math.max(1, Math.min(MAX_LINES, +s.lines || 1));
    this.on = this.plays && !!store('engine');
    d.toggle.checked = this.on;
    d.toggle.disabled = !this.plays;
    d.depth.value = String(this.depth);
    d.lines.value = String(this.lines);
    const cores = navigator.hardwareConcurrency || 2;
    d.threads.max = String(threadsSupported ? Math.max(1, Math.min(16, cores)) : 1);
    d.threads.value = String(this.engine ? this.engine.threads : 1);
    const sizes = [16, 32, 64, 128, 256, 512];
    d.hash.replaceChildren(...sizes.map((mb) => el('option', { value: String(mb), text: `${mb} MB` })));
    d.hash.value = String(this.engine && sizes.includes(this.engine.hashMb) ? this.engine.hashMb : 64);
    const show = () => {
      d.depthV.textContent = d.depth.value;
      d.linesV.textContent = d.lines.value;
      d.threadsV.textContent = d.threads.value;
      d.note.textContent = threadsSupported ? '' : 'This page is not cross-origin isolated, so the engine runs on one thread.';
    };
    show();
    const apply = () => {
      const v = { threads: +d.threads.value, hashMb: +d.hash.value, depth: +d.depth.value, lines: +d.lines.value };
      store('engineSettings', v);
      this.depth = v.depth;
      this.lines = v.lines;
      if (this.engine) this.engine.configure({ threads: v.threads, hashMb: v.hashMb });
      this.restart();
    };
    for (const x of [d.depth, d.lines, d.threads]) { x.oninput = show; x.onchange = apply; }
    d.hash.onchange = apply;
    d.gear.onclick = () => d.gear.setAttribute('aria-expanded', String(d.settings.classList.toggle('hidden') === false));
    d.toggle.onchange = () => { this.on = d.toggle.checked; store('engine', this.on); this.restart(); };
    d.deeper.onclick = () => { this.deeperKey = this.posKey(); this.restart(); };
    if (this.engine) {
      // A desktop engine coming or going changes where the next search runs.
      this.off = this.engine.on((m) => { if (m.type === 'switch' || m.type === 'status') { this.renderEngine(); if (this.on) this.restart(); } });
    }
    this.renderEngine();
  }

  /** The position analysed: the one shown (stepping back), or the last. */
  shownPos() { const t = this.t; return t.viewAt != null ? t.positions[t.viewAt] : t.committed; }
  posKey() { const t = this.t; return t.viewAt != null ? `v${t.viewAt}|${t.positions.length}` : `c${t.positions.length}`; }
  targetDepth() { return this.deeperKey === this.posKey() ? MAX_DEPTH : this.depth; }

  restart() { this.key = null; this.analyse(); }

  analyse() {
    const st = this.shownPos();
    const key = `${this.posKey()}|${this.lines}|${this.targetDepth()}`;
    if (!this.on || !this.plays) {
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
    this.renderEngine();
    if (st.over) return;
    this.run(st, key);
  }

  async run(st, key) {
    this.busy = true;
    const deep = this.targetDepth() >= MAX_DEPTH;
    const p = this.engine.vsearch({ variant: this.t.v.id, state: engineState(st), depth: this.targetDepth(), multiPV: this.lines, movetime: deep ? DEEPER_MS : ANALYSIS_MS, hashMb: this.engine.hashMb },
      (line) => {
        if (this.key !== key) return;
        try { this.info = JSON.parse(line.slice(6)); } catch { return; }
        this.renderEngine();
      });
    this.runSt = st;
    const r = await p;
    if (this.key !== key) return;
    this.busy = false;
    if (this.stopped || !r) { this.renderEngine(); return; }
    this.info = { depth: r.depth, nodes: r.nodes, nps: r.time ? Math.round((r.nodes * 1000) / r.time) : 0, seat: r.seat, lines: r.lines, done: true };
    this.renderEngine();
  }

  /** A line's score for White, as the standard board writes it. */
  score(line, seat) {
    const sign = seat === 0 ? 1 : -1;
    return line.mate != null ? { mate: line.mate * sign } : { cp: line.score * sign };
  }

  renderEngine() {
    const d = this.dom;
    if (!d) return;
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
    d.eval.textContent = this.on && lines.length ? fmtScore(this.score(lines[0], info.seat)) : '-';
    let stats = null;
    if (!this.plays) stats = 'Kairos does not play this variant yet';
    else if (!this.on) stats = 'Off · press E';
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
    d.gear.classList.toggle('hidden', !this.plays);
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
          const span = el('span', { class: 'line-move' }, (i === 0 || seat === 0) ? el('span', { class: 'num', text: seat === 1 ? `${num}…` : `${num}.` }) : null, R.turnText(s, { seat, moves: turn }, after));
          span.addEventListener('pointerdown', (e) => { e.preventDefault(); this.playLine(line.pv, i + 1); });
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
      out.push({ st: s1, step, text: step.place ? `@${R.squareName(s1, x[2], x[3])}` : R.moveText(s, step) });
      s = s1;
      if (s.over) return out;
    }
  } catch { return null; }
  return R.submitStatus(s, seat).ok ? out : null;
}

void $;
