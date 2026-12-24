// The game table every rule variant game is played on: a game on the variants page
// (#/variants/local), an online one (online.js, bughouse.js, handbrain.js), and the variant's board
// on the Analysis page, with the standard pages' panels and controls (page.js mounts it).
import * as R from './core/rules.js';
import { VariantBoard } from './board.js';
import { openMoveMenu } from '../move-menu.js';
import { toPgn, toUci, textOpts } from './notation.js';
import { TableEngine } from './kairos-play.js';
import { gameRecord } from './records.js';
import { getGame, saveGame, putGame } from '../history.js';
import { enginePlays } from './engine.js';
import { rulesetOf, analysisRecord, analysisFrom, readRecord } from './record-io.js';
import { Rules } from '../kairos.js';
import { sounds } from '../sound.js';
import { prefs, togglePerspective, boardViewTitle } from '../prefs.js';
import { $, el, toast, store, confirmDialog, fmtClock, fmtScore, svg } from '../util.js';
import { drawEvalGraph, graphIndexAt } from '../eval-graph.js';
import { VariantReview } from './review.js';
import { pieceImg } from './room-ui.js';
import { LAPSE } from '../review-stats.js';

export const CURRENT = 'variantCurrent'; // the game played on this page (#/variants/local)
export const RULES_SEEN = 'variantRulesSeen';

export const seatRot = (n, s) => Math.round((s * 4) / n) % 4;
const GLYPH = { p: '\u265F', n: '\u265E', b: '\u265D', r: '\u265C', q: '\u265B' };

/** The rules of a variant in a modal; `then` (optional) runs after it closes. */
export function showRules(v, { then = null, action = 'Got it' } = {}) {
  const m = v.meta;
  const seen = store(RULES_SEEN) || {};
  store(RULES_SEEN, { ...seen, [v.id]: true });
  const dlg = el('dialog', { class: 'modal vr-rules-modal' },
    el('form', { method: 'dialog', class: 'modal-body' },
      el('div', { class: 'vr-rules-head' },
        el('h2', { text: m.name }),
        el('div', { class: 'vr-tags' }, (v.tags || []).filter((t) => t !== 'Online').map((t) => el('span', { class: 'vr-tag', text: t })))),
      el('p', { class: 'vr-tagline', text: m.tagline }),
      el('dl', { class: 'vr-rules-list' }, m.rules.flatMap(([t, x]) => [el('dt', { text: t }), el('dd', { text: x })])),
      // (Not for a board of its own shape, Hex's or the cube's: those have one start.)
      v.ruleset.seats.length === 2 && !v.ruleset.hex && !v.ruleset.fitsPosition ? el('p', { class: 'muted vr-rules-note', text: 'Plays from any of the usual start positions (Turn Zero, Two Timelines, the small boards...): pick one when you start a game.' }) : null,
      el('div', { class: 'modal-actions' }, el('button', { class: 'btn primary', value: 'ok', type: 'submit', text: action }))));
  document.body.append(dlg);
  dlg.addEventListener('close', () => { dlg.remove(); if (then && dlg.returnValue === 'ok') then(); });
  dlg.showModal();
}
const samePoint = (a, b) => a && b && a.every((c, i) => c === b[i]);

// Spell 5D: each spell's icon (24x24 strokes, drawn in the spell's colour) and how to aim it.
const SPELL_ICON = {
  frost: 'M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M12 2l-2.5 2.5M12 2l2.5 2.5M12 22l-2.5-2.5M12 22l2.5-2.5M3.3 7l3.4.9M3.3 7l.9 3.4M20.7 17l-3.4-.9M20.7 17l-.9-3.4M3.3 17l.9-3.4M3.3 17l3.4-.9M20.7 7l-.9 3.4M20.7 7l-3.4.9',
  rift: 'M12 3a9 9 0 1 1-8.5 6M12 7a5 5 0 1 1-4.7 3.3M12 11a1 1 0 1 1-1 1',
  blink: 'M13 2L5 13.5h6L10 22l9-12h-6.5z',
  fireball: 'M12 22c-4.4 0-7-3-7-6.6 0-3.6 2.8-5.6 3.6-9.4 1.7 1.3 2.4 3 2.4 4.7 1.5-1 2.4-3.4 2-6.7 3.8 2.6 6 6.6 6 11.4 0 3.6-2.6 6.6-7 6.6zM12 22c-1.8 0-3-1.3-3-3 0-2 1.6-3 2-4.6 1.6 1.2 4 2.6 4 4.6 0 1.7-1.2 3-3 3z',
  echo: 'M15 4a3 3 0 1 1 0 6 3 3 0 1 1 0-6zM11 20c0-4.5 1.8-8 4-8s4 3.5 4 8zM8.5 6.2a3 3 0 0 0-1.6 5.4M6.2 13.2C4.7 14.6 4 17 4 20h3.5',
};
const SPELL_AIM = {
  frost: 'Frost: click the centre of the 3×3 area to freeze, on any timeline',
  rift: 'Rift: click a board of the timeline to seal',
  blink: 'Blink: click one of your pieces, then where it lands',
  blink2: 'Blink: click the empty square it lands on (up to 2 squares away)',
  fireball: 'Fireball: click the enemy piece to burn',
  echo: 'Echo: click the square where your piece comes back',
};
function spellIcon(id, color) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'vr-spell-ic');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', SPELL_ICON[id]);
  path.setAttribute('fill', id === 'blink' || id === 'fireball' ? color : 'none');
  path.setAttribute('fill-opacity', id === 'fireball' ? '.35' : '1');
  path.setAttribute('stroke', color);
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  s.appendChild(path);
  return s;
}

/** The words for a finished game. */
/** Why a game ended, in words (the result line and the analysis game card). */
const WHY_TEXT = { explosion: 'king blown up', last: 'last player standing', claim: 'claimed win', royal: 'king captured', checkmate: 'checkmate', stalemate: 'stalemate', exiled: 'stalemate, the other side exiled', resign: 'resignation', flag: 'time out', agreement: 'agreement', abandoned: 'abandoned', disconnect: 'abandonment' };

export function resultText(st, names) {
  const o = st.over;
  if (!o) return '';
  const nm = (s) => names[s] || st.rs.seats[s].name;
  const WHY = WHY_TEXT;
  const why = (st.rs && st.rs.reasonText && st.rs.reasonText[o.reason]) || WHY[o.reason] || o.reason;
  if (o.reason === 'aborted') return 'Aborted';
  if (o.reason === 'partner') {
    const on = `${WHY[o.why] || o.why || 'the end'} on the other board`;
    return o.draw ? `Draw (${on})` : `${o.winners.map(nm).join(' & ')} wins (${on})`;
  }
  if (o.draw) return `Draw (${why})`;
  if (o.ranking && st.scoring) return `${nm(o.winners[0])} wins on points (${why})`;
  return `${o.winners.map(nm).join(' & ')} ${o.winners.length > 1 ? 'win' : 'wins'} (${why})`;
}

/** One game on the page: the analysis board, a saved game, or (online.js) an online game. */
export class Table {
  constructor(page, v, rec, { live, online = null, host = null }) {
    this.page = page;
    this.host = host; // the Analysis page's containers, for its rule variant board
    this.online = online;
    this.v = v;
    this.rs = rulesetOf(v, rec);
    this.n = this.rs.seats.length;
    this.dropKind = null;
    this.spellArm = null; // Spell 5D: the spell being aimed
    this.spellFrom = null; // Blink: the piece picked, before where it lands
    this.rec = rec;
    this.live = live;
    this.analysis = !!rec.analysis;
    this.viewAs = null; // analysis of hidden information: whose view to show (null: everything)
    // Analysis: every line played, as the standard board's tree. Node 0 is the start and each
    // other node a turn; rec.turns is the line to node `this.node`, the position on the board.
    this.tree = null;
    this.node = 0;
    this.forced = new Set(); // variations shown as variations though first among their siblings
    this.posCache = new Map(); // node -> the position after its turn
    if (this.analysis) this.loadTree(rec);
    this.hidden = !this.analysis && !!(this.rs.hooks && this.rs.hooks.visibility);
    this.build();
    this.board = new VariantBoard(this.dom.canvas);
    // The 3D button shows whether the perspective view is on (a preference of every board page).
    const showPersp = () => {
      const b = this.dom.persp;
      if (!b) return;
      b.classList.toggle('on', !!prefs.perspective);
      b.title = boardViewTitle();
      b.setAttribute('aria-label', boardViewTitle());
    };
    showPersp();
    this.showAutoSubmit();
    this.offPersp = () => window.removeEventListener('prefs-change', showPersp);
    window.addEventListener('prefs-change', showPersp);
    this.board.onSquare = (p) => this.click(p);
    // As the standard board: a right-click with a piece selected only deselects it.
    this.board.onRightPress = () => {
      if (!this.selected && !this.peekSel) return false;
      this.select(null);
      return true;
    };
    // The Settings dialog's notation: the move list, the turn's chips and the engine's lines again.
    this.onNotation = () => { if (this.dom) this.render(); };
    window.addEventListener('notation-change', this.onNotation);
    this.board.onDragStart = (p) => this.canDrag(p);
    this.board.onDrop = (a, b) => this.drop(a, b);
    this.positions = this.loadPositions(rec);
    if (this.analysis && this.lineTo(this.node).length !== rec.turns.length) this.loadTree(rec); // not replayed
    this.viewAt = null; // an index into positions while stepping through the game
    this.startTurn(false);
    this.timer = setInterval(() => this.tick(), 100);
    // Leaving or reloading the page keeps the time used so far in this turn.
    this.onHide = () => { if (this.live && !this.over && this.clockBase && !this.curtain) { this.chargeClock(this.seat, false); this.clockBase = this.rec.clocks.slice(); this.turnStarted = performance.now(); } this.saveCurrent(); };
    window.addEventListener('pagehide', this.onHide);
    this.board.setState(this.cur);
    // Kairos: its seat in a game against it, the analysis board's engine (kairos-play.js).
    this.engine = new TableEngine(this);
    // The analysis board's game review (the standard review card).
    if (this.analysis && this.host && this.host.reviewCard) {
      this.reviewer = new VariantReview(this);
      this.reviewer.attach(this.dom.reviewSlot);
      // Opened by a game's Review: reviewed at once (unless a review of it is kept here).
      if (rec.review) { delete rec.review; this.reviewer.find(); if (!this.reviewer.rv) setTimeout(() => { if (!this.stopped) this.reviewer.start(); }, 0); }
    }
    this.render();

  }

  /**
   * Analysis: the tree of record `rec` (its saved tree, else its turns as one line), with
   * rec.turns made the line to the saved node.
   */
  loadTree(rec) {
    const all = rec.turns, end = rec.redoFrom != null ? rec.redoFrom : all.length;
    delete rec.redoFrom;
    const tree = (this.tree = [{ parent: null, children: [], turn: null }]);
    const add = (p, turn) => { tree.push({ parent: p, children: [], turn }); tree[p].children.push(tree.length - 1); return tree.length - 1; };
    this.forced = new Set();
    this.posCache = new Map();
    const saved = Array.isArray(rec.tree) && rec.tree.length > 1 && rec.tree.slice(1).every(([p], i) => Number.isInteger(p) && p >= 0 && p <= i);
    if (saved && Number.isInteger(rec.at) && rec.at < rec.tree.length) {
      for (const [p, t] of rec.tree.slice(1)) add(p, t);
      this.node = rec.at;
      for (const f of rec.forced || []) if (tree[f]) this.forced.add(f);
    } else {
      let c = 0;
      this.node = 0;
      all.forEach((t, i) => { c = add(c, t); if (i < end) this.node = c; });
    }
    delete rec.tree; delete rec.at; delete rec.forced;
    rec.turns = this.lineTo(this.node).map((c) => tree[c].turn);
  }

  /** Analysis: the nodes from the start to `id` (without the start). */
  lineTo(id) {
    const path = [];
    for (let c = id; c; c = this.tree[c].parent) path.unshift(c);
    return path;
  }

  /** Analysis: the position after node `id`'s turn. */
  posOf(id) {
    if (!id) return this.positions[0];
    let p = this.posCache.get(id);
    if (!p) {
      p = R.playTurn(this.posOf(this.tree[id].parent), this.tree[id].turn);
      this.posCache.set(id, p);
    }
    return p;
  }

  /** Analysis: the tree as saved (the nodes still in it, renumbered). */
  treeRecord() {
    const ids = new Map([[0, 0]]), out = [[null, null]], order = [0];
    for (let k = 0; k < order.length; k++) {
      for (const c of this.tree[order[k]].children) {
        ids.set(c, out.length);
        out.push([ids.get(order[k]), this.tree[c].turn]);
        order.push(c);
      }
    }
    return { tree: out, at: ids.get(this.node) || 0, forced: [...this.forced].filter((f) => ids.has(f)).map((f) => ids.get(f)) };
  }

  /** Analysis: the main line, first continuations from the start up to a forced variation. */
  mainline() {
    const ml = [0];
    for (let c = 0; this.tree[c].children.length && !this.forced.has(this.tree[c].children[0]);) ml.push((c = this.tree[c].children[0]));
    return ml;
  }

  isMainLine(id) {
    for (let c = id; c; c = this.tree[c].parent) if (this.tree[this.tree[c].parent].children[0] !== c || this.forced.has(c)) return false;
    return true;
  }

  /** Analysis: show node `id` (its line becomes the record's turns) and play on from it. */
  gotoNode(id) {
    const path = this.lineTo(id);
    const forward = path.length > this.rec.turns.length;
    let pos;
    try { pos = path.map((c) => this.posOf(c)); } catch (e) {
      console.error(e);
      toast('This line could not be replayed: ' + e.message, { error: true });
      return;
    }
    this.rec.turns = path.map((c) => this.tree[c].turn);
    this.positions = [this.positions[0], ...pos];
    this.node = id;
    this.viewAt = null;
    this.startTurn(false);
    this.selected = null;
    this.board.setState(this.cur);
    this.saveCurrent();
    this.render();
    if (forward) this.stepSound(this.tree[id].turn, this.posOf(this.tree[id].parent), this.posOf(id));
  }

  /**
   * Stepping forward to a turn sounds as the standard boards' (a move, a capture, castling), for
   * replays and online games too; a resignation or a hidden turn makes none.
   */
  stepSound(t, before, after) {
    if (!t || t.event || (this.hidden && !this.over && !this.revealed)) return;
    let text = '';
    try { text = R.turnText(before, t, after); } catch { /* the move's sound */ }
    sounds.action(text, { check: false });
  }

  /** Analysis: the turn just committed, as a child of the node it was played from (or that child). */
  addTurn(turn, pos) {
    const key = JSON.stringify(turn), kids = this.tree[this.node].children;
    let c = kids.find((k) => JSON.stringify(this.tree[k].turn) === key);
    if (c == null) {
      this.tree.push({ parent: this.node, children: [], turn });
      c = this.tree.length - 1;
      kids.push(c);
    }
    this.posCache.set(c, pos);
    this.node = c;
  }

  /** The positions of record `rec`: the start and one after each turn. */
  loadPositions(rec) {
    try {
      return R.replay(this.rs, rec);
    } catch (e) {
      console.error(e);
      toast('This game\'s record could not be replayed: ' + e.message, { error: true, ms: 8000 });
      rec.turns = [];
      return [R.beginTurn(R.initialState(this.rs, rec.mode))];
    }
  }

  stop() {
    if (this.stopped) return; // once: a second stop would save the record again over a new one
    this.stopped = true;
    this.stopAutoplay();
    if (this.engine) this.engine.stop();
    clearInterval(this.timer);
    if (this.offPersp) this.offPersp();
    window.removeEventListener('notation-change', this.onNotation);
    window.removeEventListener('pagehide', this.onHide);
    this.onHide();
  }

  get committed() { return this.positions[this.positions.length - 1]; }
  get cur() { return this.draft.length ? this.draft[this.draft.length - 1].st : this.committed; }
  get over() { return !!this.committed.over; }
  /** The position on the board: the draft, or a past position while stepping. */
  get shown() { return this.viewAt != null ? this.positions[this.viewAt] : this.cur; }

  startTurn(sound = true) {
    this.draft = [];
    this.selected = null;
    this.peekSel = null;
    this.seat = this.over ? null : R.toMove(this.committed);
    this.curtain = this.live && this.hidden && !this.over;
    this.turnStarted = performance.now();
    this.clockBase = this.rec.clocks ? this.rec.clocks.slice() : null;
    if (this.rec.follow && this.seat != null) this.board && this.board.setRotation(seatRot(this.n, this.seat));
    else if (this.board && !this.rotTouched) {
      // Analysis: the side the game's owner played, or (the auto-flip preference) the side to move.
      const side = this.analysis && prefs.autoFlip && this.seat != null ? this.seat : this.analysis ? this.rec.viewSeat : null;
      this.board.setRotation(side != null ? seatRot(this.n, side) : 0);
    }
    if (sound) sounds.play(this.over ? 'end' : this.lastTurnCaptured() ? 'capture' : 'move');
  }

  /** Whether the turn just committed captured (its sound, as the standard game's: Kairos's and online turns too). */
  lastTurnCaptured() {
    const t = this.rec.turns[this.rec.turns.length - 1], before = this.positions[this.positions.length - 2];
    if (!t || !t.moves || !before) return false;
    try {
      let st = before;
      for (const r of t.moves) {
        if (r.length === 4) { st = R.place(st, r) || st; continue; } // a placement (the duck)
        const m = R.findMove(st, t.seat, r.slice(0, 4), r.slice(4, 8));
        if (!m) continue; // a drop or a spell: no capture to hear
        if (m.cap) return true;
        st = R.applyMove(st, m);
      }
    } catch { /* no sound to choose */ }
    return false;
  }

  // ---- the page
  build() {
    const r = this.page.root;
    const d = this.dom = {};
    d.canvas = el('canvas', { class: 'vr-canvas', tabindex: 0, 'aria-label': 'Multiverse board' });
    const tool = (icon, title, fn) => el('button', { class: 'tool', type: 'button', title, 'aria-label': title, onclick: fn }, svg(icon));
    d.peek = el('button', { class: 'btn sm hidden', type: 'button', text: 'Peek', title: 'Hold to see the pieces' });
    d.peek.addEventListener('pointerdown', () => { this.peeking = true; this.rec.peeks = (this.rec.peeks || 0) + 1; this.render(); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) d.peek.addEventListener(ev, () => { if (this.peeking) { this.peeking = false; this.render(); } });
    d.chips = el('div', { class: 'draft-moves' });
    d.undo = el('button', { class: 'btn sm', type: 'button', text: 'Undo', title: 'Take back the last move of this action (Backspace)', onclick: () => this.undo() });
    d.clear = el('button', { class: 'btn sm', type: 'button', text: 'Clear', title: 'Clear this action (Esc)', onclick: () => this.clear() });
    d.submit = el('button', { class: 'btn sm primary', type: 'button', text: 'Submit', title: 'Submit the action (F or Enter)', onclick: () => this.submit() });
    d.hint = el('div', { class: 'draft-hint' });
    d.draft = el('div', { class: 'draft-bar vr-draft' }, d.chips, el('div', { class: 'draft-actions' }, d.peek, d.undo, d.clear, d.submit), d.hint);
    d.curtainText = el('p');
    d.curtain = el('div', { class: 'vr-curtain hidden' }, el('div', { class: 'vr-curtain-card panel' }, d.curtainText,
      el('button', { class: 'btn primary', type: 'button', text: 'Show my boards', onclick: () => { this.curtain = false; this.render(); } })));
    d.coord = el('div', { class: 'coord-chip' });
    const area = el('div', { class: 'board-area vr-area' }, d.canvas,
      el('div', { class: 'board-tools', role: 'toolbar', 'aria-label': 'View' },
        tool('i-fit', 'Fit all boards (0)', () => this.board.fit()),
        tool('i-target', 'Go to the present (P)', () => this.board.goPresent()),
        tool('i-plus', 'Zoom in (+)', () => this.board.zoomAt(1.25)),
        tool('i-minus', 'Zoom out (−)', () => this.board.zoomAt(0.8)),
        tool('i-flip', 'Turn the boards (U)', () => this.rotate()),
        d.persp = tool('i-cube', 'View (V)', () => togglePerspective()),
        d.auto = tool('i-send', 'Auto-submit', () => this.toggleAutoSubmit())),
      d.draft, d.coord, d.curtain, el('div', { class: 'toast-host', id: 'vr-toasts' }));
    d.canvas.addEventListener('pointermove', (e) => {
      const p = this.board && this.board.hit(e.clientX, e.clientY);
      // As the standard board's chip: L0 T3w · e4 (four players: the seat's name for w/b).
      if (!p) { d.coord.textContent = ''; return; }
      const st = this.shown, seat = R.seatOf(st, p[1]);
      const side = this.n === 2 ? (seat ? 'b' : 'w') : ` ${this.rs.seats[seat].name}`;
      d.coord.textContent = `L${p[0]} T${R.turnOf(st, p[1])}${side} · ${R.squareName(st, p[2], p[3])}`;
    });
    // The side panel.
    d.title = el('div', { class: 'vr-title' });
    d.bars = el('div', { class: 'vr-bars' });
    d.status = el('div', { class: 'play-status' });
    d.tl = el('div', { class: 'tl-line vr-tl' });
    d.db = el('div', { class: 'vr-db hidden' }); // Drawback 5D: each side's drawback
    d.note = el('div', { class: 'vr-note hidden' });
    d.moves = el('div', { class: 'moves play-moves vr-moves' });
    const ctrl = (icon, title, fn) => el('button', { class: 'ctrl', type: 'button', title, 'aria-label': title, onclick: fn }, svg(icon));
    // The analysis board's has auto-play between them, as the standard analysis board's.
    d.play = this.analysis ? el('button', { class: 'ctrl', type: 'button', title: 'Auto-play (Space)', 'aria-label': 'Auto-play', onclick: () => this.toggleAutoplay() },
      svg('i-play', 'when-paused'), svg('i-pause', 'when-playing')) : null;
    d.nav = el('div', { class: 'controls og-nav', role: 'toolbar', 'aria-label': 'Navigate' },
      d.first = ctrl('i-first', 'First (Home)', () => this.go(0)), d.prev = ctrl('i-prev', 'Previous (←)', () => this.step(-1)), d.play,
      d.next = ctrl('i-next', 'Next (→)', () => this.step(1)), d.last = ctrl('i-last', 'Last (End)', () => this.go(null)));
    d.result = el('div', { class: 'game-result hidden' });
    const act = (icon, text, fn) => el('button', { class: 'ctrl-text', type: 'button', onclick: fn }, svg(icon), el('span', { text }));
    d.resign = act('i-flag', 'Resign', () => this.resign());
    d.claim = act('i-trophy', 'Claim win', () => this.claim());
    d.drawBtn = act('i-half', 'Draw', () => this.draw());
    // The standard game's actions (index.html #side-game): Resign and Draw while it is played;
    // Analysis and New game at the end; Spectating for those watching.
    d.newGame = act('i-search', 'Analysis', () => this.analyse());
    d.newGame.title = 'Open in the analysis board';
    // Game review (the standard game's): the game on the analysis board, reviewed at once.
    d.review = act('i-sparkle', 'Review', () => this.analyse({ review: true }));
    d.review.title = 'Game review: Kairos judges every action';
    d.newLink = el('a', { class: 'ctrl-text', href: '#/', title: 'Back to the lobby' }, svg('i-plus'), el('span', { text: 'New game' }));
    d.spectating = el('span', { class: 'og-spectating hidden' }, svg('i-eye'), 'Spectating');
    d.tools = el('div', { class: 'vr-tools' });
    d.actions = el('div', { class: 'og-actions vr-actions' }, d.resign, d.claim, d.drawBtn, d.newGame, d.review, d.newLink, d.spectating);
    d.live = el('div', { class: 'panel play-live vr-live' }, d.title, d.tools, d.bars, d.status, d.tl, d.db, d.note, d.moves, d.nav, d.result, d.actions);
    const side = this.analysis ? this.buildAnalysisSide() : el('aside', { class: 'vr-side' }, d.live);
    if (this.analysis) this.buildTools();
    if (this.host) {
      this.host.area.append(area);
      this.host.side.append(...side);
    } else this.page.root.append(el('div', { class: 'vr-game' }, area, side));
    void r;
  }

  /**
   * The analysis board's side panel: the standard analysis board's (index.html #side-analysis),
   * the same panels and classes: the players and status, the engine card (kairos-play.js), the
   * moves and their controls. The pickers above and the links under them (Continue from here,
   * Save, More) are the Analysis page's own, acting on this board (analysis.js).
   */
  buildAnalysisSide() {
    const d = this.dom;
    d.plWhite = el('span');
    d.plBlack = el('span');
    d.gmResult = el('span', { class: 'result', text: '*' });
    d.players = el('div', { class: 'players' },
      el('span', { class: 'player' }, el('i', { class: 'side-dot white' }), d.plWhite), d.gmResult,
      el('span', { class: 'player right' }, d.plBlack, el('i', { class: 'side-dot black' })));
    d.meta = el('div', { class: 'game-meta' });
    d.status.className = 'status-line';
    d.tl.className = 'tl-line';
    d.title.classList.add('hidden');
    d.result.classList.add('hidden');
    d.engineSlot = el('div', { class: 'hidden' });
    d.reviewSlot = el('div', { class: 'hidden' });
    d.moves.className = 'moves';
    d.moves.setAttribute('tabindex', '0');
    d.moves.setAttribute('aria-label', 'Actions');
    d.nav.className = 'controls';
    // The evaluation graph (the standard board's, under the moves): a click goes there, hovering names it.
    d.graph = el('canvas', { class: 'vr-graph', 'aria-label': 'Evaluation graph' });
    d.graphTip = el('div', { class: 'graph-tip hidden', role: 'tooltip' });
    d.graphWrap = el('div', { class: 'graph-wrap hidden' }, d.graph, d.graphTip);
    const at = (e) => (this.graphGeom ? graphIndexAt(d.graph, this.graphGeom.n, e.clientX) : null);
    d.graph.addEventListener('click', (e) => { const i = at(e); if (i != null) this.gotoNode(this.graphGeom.line[i]); });
    d.graph.addEventListener('mousemove', (e) => {
      const i = at(e);
      if (i == null) return;
      const id = this.graphGeom.line[i], s = this.engine && this.engine.scoreAt(id);
      d.graphTip.textContent = [id ? this.nodeLabel(id) : 'Start', s ? fmtScore(s) : null].filter(Boolean).join(' · ');
      d.graphTip.classList.remove('hidden');
      const x = this.graphGeom.X(i);
      d.graphTip.style.left = `${Math.max(0, Math.min(d.graph.clientWidth - d.graphTip.offsetWidth, x - d.graphTip.offsetWidth / 2))}px`;
    });
    d.graph.addEventListener('mouseleave', () => d.graphTip.classList.add('hidden'));
    return [
      el('div', { class: 'panel game-info' }, d.players, d.meta, d.bars, d.status, d.tl, d.db, d.note, d.tools),
      d.engineSlot,
      el('div', { class: 'panel moves-panel' }, d.moves, d.graphWrap, d.nav),
      d.reviewSlot,
    ];
  }

  /** Analysis: the mode (4 players), whose view (hidden information); the start position is the page's picker. */
  buildTools() {
    const d = this.dom, v = this.v, rec = this.rec;
    const rows = [];
    if (v.meta.modes) {
      rows.push(el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Mode' }),
        el('div', { class: 'seg' }, v.meta.modes.map((m) => el('button', { type: 'button', class: m.id === rec.mode ? 'on' : '', text: m.name, onclick: () => { if (m.id !== rec.mode) this.resetAnalysis({ mode: m.id }); } })))));
    }
    if (this.rs.hooks && this.rs.hooks.visibility) {
      const seg = el('div', { class: 'seg' });
      const draw = () => seg.replaceChildren(...[null, ...this.rs.seats.map((_, i) => i)].map((i) => el('button', {
        type: 'button', class: this.viewAs === i ? 'on' : '', text: i == null ? 'Everything' : this.rs.seats[i].name,
        onclick: () => { this.viewAs = i; draw(); this.render(); },
      })));
      draw();
      rows.push(el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Show' }), seg));
    }
    d.tools.replaceChildren(...rows);
  }

  // ---- input
  canDrag(p) {
    if (!this.live || this.over || this.viewAt != null || this.curtain || !p) return false;
    if (this.engine && this.engine.blocks()) return false;
    const pc = R.pieceAt(this.cur, ...p);
    return !!(pc && pc.s === this.seat && R.movesFrom(this.cur, this.seat, ...p).length);
  }

  click(p) {
    if (!this.live || this.over || this.curtain) return;
    if (this.viewAt != null) { this.go(null); return; }
    if (this.engine && this.engine.blocks()) return; // Kairos is to move
    if (!p) { this.select(null); return; }
    const st = this.cur;
    if (st.pending.length) {
      const s1 = R.place(st, p);
      if (s1) { this.push(s1, { place: p }); this.autoSubmitIfDone(); }
      return;
    }
    if (this.spellArm) { this.aimSpell(p); return; }
    if (this.dropKind) {
      const m = R.extraMovesOn(st, this.seat, p[0], p[1]).find((x) => x.drop === this.dropKind && x.to[2] === p[2] && x.to[3] === p[3]);
      this.dropKind = null;
      if (m) { this.play(m); return; }
    }
    if (this.selected) {
      const m = R.findMove(st, this.seat, this.selected, p);
      if (m) { this.play(m); return; }
    }
    const pc = R.pieceAt(st, ...p);
    // Clicking the selected piece again deselects it (as the standard board).
    if (this.selected && samePoint(this.selected, p)) { this.select(null); return; }
    if (pc && pc.s === this.seat && R.movesFrom(st, this.seat, ...p).length) { this.select(p); return; }
    // As the standard board: another seat's piece on a board of its own turn (one this turn's
    // moves made, say) shows where it could go; clicking it again, or anywhere, hides it.
    const peek = pc && pc.s >= 0 && pc.s !== this.seat && !this.hidden && !(this.peekSel && samePoint(this.peekSel, p)) && R.movesFrom(st, pc.s, ...p).length;
    this.select(null);
    if (peek) { this.peekSel = p; this.render(); }
  }

  drop(from, to) {
    if (!to || !from || samePoint(from, to)) { this.select(from); return; }
    const m = R.findMove(this.cur, this.seat, from, to);
    if (m) this.play(m); else this.select(null);
  }

  select(p) {
    this.selected = p;
    this.peekSel = null;
    this.dropKind = null;
    this.spellArm = null;
    this.spellFrom = null;
    this.render();
  }

  /**
   * Drawback 5D: each side's drawback, as this page may know it (online: its player's own, the
   * revealed ones, both at the end; this.drawbackInfo has the levels), today's random draw for
   * your own, Reveal (online.js), and on the analysis board a picker per side.
   */
  renderDrawbacks(names) {
    const d = this.dom, h = this.rs.hooks;
    if (!h || !h.drawback || !d.db) { if (d.db) d.db.classList.add('hidden'); return; }
    const st = this.cur, info = this.drawbackInfo || null;
    const broke = this.committed.vars.broke || null;
    const LV = ['None', 'Light', 'Mild', 'Medium', 'Heavy', 'Brutal'];
    const items = [0, 1].map((i) => {
      const x = h.drawback(st, i);
      const level = x ? x.def.level : info ? info.levels[i] : null;
      const mine = this.online ? this.online.seat === i : false;
      const head = el('div', { class: 'vr-db-head' },
        el('span', { class: 'side-dot', style: `background:${this.rs.seats[i].color}` }),
        el('span', { text: x && (this.analysis || !mine || this.over) ? x.def.name : mine ? `Your drawback${x ? `: ${x.def.name}` : ''}` : names[i] }),
        x && x.def.five ? el('span', { class: 'vr-db-five', title: 'A drawback of 5D only', text: '5D' }) : null,
        level != null ? el('span', { class: `vr-db-lv l${level}`, title: `Level ${level} of 5`, text: LV[level] }) : null);
      const parts = [head];
      if (this.analysis) {
        const pick = el('select', { 'aria-label': `${names[i]}'s drawback`, onchange: (e) => this.setDrawback(i, e.target.value) },
          el('option', { value: '', text: 'No drawback' }),
          ...this.drawbackGroups().map(([lv, list]) => el('optgroup', { label: `${lv} · ${LV[lv]}` },
            ...list.map((def) => el('option', { value: def.id, text: def.name, selected: !!x && x.id === def.id })))));
        parts.push(pick);
      }
      if (x) {
        parts.push(el('div', { class: 'vr-db-text', text: this.drawbackWords(x) }));
        if (x.today && !this.over && (this.analysis || mine) && R.toMove(st) === i) parts.push(el('div', { class: 'vr-db-today', text: x.today }));
        if (mine && this.online && !this.over && info && !info.revealed[i]) {
          parts.push(el('button', { class: 'ctrl-text vr-db-reveal', type: 'button', title: 'Show your drawback to your opponent (it stays hidden from spectators until the end)', onclick: () => this.revealDrawback() }, 'Reveal to opponent'));
        } else if (mine && info && info.revealed[i] && !this.over) parts.push(el('div', { class: 'vr-db-hidden', text: 'Revealed to your opponent' }));
      } else if (!this.analysis) {
        parts.push(el('div', { class: 'vr-db-hidden', text: level === 0 ? 'No drawback' : info && info.revealed[i] ? 'Revealed: loading…' : 'Hidden until the end of the game' }));
      }
      return el('div', { class: 'vr-db-item' + (broke && broke.seat === i ? ' broke' : '') }, ...parts);
    });
    d.db.replaceChildren(...items);
    d.db.classList.toggle('broke', !!broke);
    d.db.classList.remove('hidden');
  }

  /** A drawback's words with its random details (catalog's drawbackText), loaded with the ruleset. */
  drawbackWords(x) {
    return this.rs.drawbackText ? this.rs.drawbackText(x) : x.def.text;
  }

  drawbackGroups() {
    const all = this.rs.drawbackList || [];
    return [1, 2, 3, 4, 5].map((lv) => [lv, all.filter((def) => def.level === lv)]);
  }

  /** The analysis board: give side i drawback `id` ('' for none); the line is replayed with it. */
  setDrawback(i, id) {
    const was = this.rec.drawbacks || null;
    const arr = (was || [null, null]).slice();
    const def = id ? (this.rs.drawbackList || []).find((x) => x.id === id) : null;
    arr[i] = def ? { id: def.id, p: def.params ? def.params(this.rs.drawbackSeeded((Date.now() ^ (i * 7919)) >>> 0)) : {} } : null;
    this.rec.drawbacks = arr;
    const rs = rulesetOf(this.v, this.rec);
    let pos;
    try { pos = R.replay(rs, this.rec); } catch (e) {
      this.rec.drawbacks = was;
      toast(`The line on the board breaks that drawback: ${e.message}`, { error: true });
      this.render();
      return;
    }
    this.rs = rs;
    this.posCache = new Map();
    this.positions = pos;
    this.startTurn(false);
    this.board.setState(this.cur);
    this.saveCurrent();
    this.render();
  }

  /** Spell 5D: pick a spell from the spellbook (again: put it away). */
  pickSpell(id) {
    if (!this.live || this.over || this.viewAt != null || this.curtain) return;
    this.selected = null;
    this.dropKind = null;
    this.spellFrom = null;
    this.spellArm = this.spellArm === id ? null : id;
    this.render();
  }

  /** The casts of the spell being aimed. */
  spellCasts() {
    return this.spellArm ? R.castOptions(this.cur, this.seat, (c) => c.spell === this.spellArm) : [];
  }

  /** A click while a spell is aimed: cast it there, or (Blink) pick the piece first. */
  aimSpell(p) {
    const casts = this.spellCasts();
    const id = this.spellArm;
    let c = null;
    if (id === 'rift') c = casts.find((o) => o.at[0] === p[0]);
    else if (id === 'blink') {
      if (this.spellFrom) c = casts.find((o) => samePoint(o.at, this.spellFrom) && samePoint(o.dest, p));
      if (!c) {
        const from = casts.some((o) => samePoint(o.at, p)) ? p : null;
        this.spellFrom = from;
        if (!from && !this.spellFrom) this.spellArm = null;
        this.render();
        return;
      }
    } else c = casts.find((o) => samePoint(o.at, p));
    if (!c) { this.spellArm = null; this.spellFrom = null; this.render(); return; }
    this.cast(c);
  }

  /** Cast `c` (from R.castOptions) as a step of the turn. */
  cast(c) {
    const before = this.cur;
    const s1 = R.applyMove(before, c);
    const text = this.rs.hooks.castText ? this.rs.hooks.castText(before, c) : c.spell;
    this.spellArm = null;
    this.spellFrom = null;
    this.push(s1, c, text);
    sounds.play(c.spell === 'fireball' ? 'capture' : 'move');
    if (s1.over) this.finishTurn();
  }

  /** Analysis: play on from the position stepped back to. */
  branchHere() {
    const path = this.lineTo(this.node);
    this.gotoNode(this.viewAt > 0 ? path[this.viewAt - 1] : 0);
  }

  /**
   * The move list's menu for node `id` (the standard move list's, analysis.js openMoveMenu):
   * Promote variation, Make main line, Force variation and Delete from here.
   */
  openMoveMenu(id, title, x, y) {
    const parent = this.tree[this.tree[id].parent];
    openMoveMenu(title, {
      promote: parent.children[0] !== id ? () => this.promoteNode(id, true) : null,
      mainLine: !this.isMainLine(id) ? () => this.promoteNode(id, false) : null,
      force: parent.children[0] === id && !this.forced.has(id) ? () => { this.forced.add(id); this.gotoNode(id); } : null,
      remove: () => this.deleteNode(id),
    }, x, y);
  }

  /** Analysis: promote `id` among its siblings (`fork`) or to the main line, and show it. */
  promoteNode(id, fork) {
    for (let c = id; c; c = this.tree[c].parent) {
      const kids = this.tree[this.tree[c].parent].children;
      kids.splice(kids.indexOf(c), 1);
      kids.unshift(c);
      this.forced.delete(c); // promoting undoes a forced variation on the way
      if (fork) break;
    }
    this.gotoNode(id);
  }

  /** Analysis: delete node `id` and everything after it (the board goes back before it if inside). */
  deleteNode(id) {
    const p = this.tree[id].parent, kids = this.tree[p].children;
    kids.splice(kids.indexOf(id), 1);
    if (this.lineTo(this.node).includes(id)) { this.gotoNode(p); return; }
    this.saveCurrent();
    this.render();
  }

  /** Analysis: start again, from `start` in `mode` (the record's own when not given). */
  resetAnalysis({ start = this.rec.start, mode = this.rec.mode } = {}) {
    const go = () => {
      if (this.stopped) return; // left while the question was open
      this.stop();
      const rec = analysisRecord(this.v, { start, mode });
      this.page.keepAnalysis(this.v.id, rec);
      if (this.host) this.page.hostAnalysis(this.v.id, this.host);
      else this.page.mount(this.v, rec, { live: true });
    };
    if (!this.rec.turns.length && !(this.tree && this.tree[0].children.length)) return go();
    confirmDialog('Clear the board?', { text: 'The moves on the board are cleared.', ok: 'Clear' }).then((ok) => { if (ok) go(); });
  }

  /** The camera on the boards of turn `t`: where its moves were played and the boards they made. */
  focusTurn(t) {
    const list = [];
    for (const r of t.moves || []) {
      list.push([r[0], r[1]], [r[0], r[1] + 1]);
      if (r.length === 8 || (r.length === 9 && R.isCastRecord(r))) list.push([r[4], r[5]], [r[4], r[5] + 1]);
    }
    this.board.focus(list);
  }

  /** This game on the analysis board: step back to any turn and play on from there. */
  async analyse({ review = false } = {}) {
    // Hand and Brain is standard 5D chess played another way: its games go to the standard
    // analysis board (the engine there analyses them), as a 5D PGN.
    if (this.v.meta.format === true) {
      try {
        const kr = await Rules.create();
        let node = kr.call({ cmd: 'new', position: this.rec.start ? this.rec.start.text : 'Standard' }).node || 0;
        const kairos = (r) => ({ from: [r[0], (r[1] >> 1) + 1, r[2], r[3]], to: [r[4], (r[5] >> 1) + 1, r[6], r[7]] });
        for (const t of this.rec.turns) if (t.moves) node = kr.call({ cmd: 'play', node, moves: t.moves.map(kairos) }).node;
        const r = kr.call({ cmd: 'export', node, headers: [] });
        location.hash = '#/analysis?uci=' + encodeURIComponent(r.pgn);
      } catch (e) { toast('This game could not be opened on the analysis board', { error: true }); console.warn(e); }
      return;
    }
    // The board turned to the side this player had (Black's game opens from Black's side).
    const viewSeat = this.online ? (this.online.seat >= 0 ? this.online.seat : null) : this.rec.engine ? 1 - this.rec.engine.seat : null;
    this.page.keepAnalysis(this.v.id, { ...analysisFrom(this.v, this.rec), viewSeat, review });
    location.hash = `#/analysis?rules=${encodeURIComponent(this.v.id)}`;
  }

  /**
   * Whether this page may use seat i's hand now (it is that seat's turn): online, only the
   * player's own seat on their turn; never Kairos's seat.
   */
  handIsMine(i) {
    if (this.rec.engine && this.rec.engine.seat === i) return false;
    return !this.online || this.myTurn;
  }

  /** Pick a piece from the hand (Crazyhouse): its drops show on every board it can go to. */
  pickDrop(k) {
    if (!this.live || this.over || this.viewAt != null || this.curtain || !this.handIsMine(this.seat)) return;
    this.selected = null;
    this.dropKind = this.dropKind === k ? null : k;
    this.render();
  }

  play(m) {
    const before = this.cur;
    const s1 = R.applyMove(before, m);
    this.push(s1, m, R.moveText(before, m, textOpts(before)));
    // As the standard board's: a capture, a move, or castling's two taps.
    if (m.castle && !m.cap) sounds.action('O-O', { check: false }); else sounds.play(m.cap ? 'capture' : 'move');
    this.dropKind = null;
    // Playing a move clears the user's marks (as lichess and the standard board), unless they linger.
    if (!prefs.lingeringMarks && this.board.clearMarks) this.board.clearMarks();
    if (s1.over) { this.finishTurn(); return; }
    this.autoSubmitIfDone();
  }

  push(st, step, text) {
    this.draft.push({ st, step, text: text || R.moveText(this.cur, step, textOpts(this.cur)) });
    this.selected = null;
    this.render();
    // A placement to make (the duck): bring its board into view.
    if (st.pending.length && !st.over) {
      const p = st.pending[0];
      const line = st.lines.get(p.l);
      if (line) this.board.show(p.l, p.v != null ? p.v : R.lineEnd(line));
    }
  }

  undo() {
    if (!this.draft.length) return;
    this.draft.pop();
    this.selected = null;
    this.render();
  }

  clear() {
    this.draft = [];
    this.selected = null;
    this.render();
  }

  submit() {
    if (!this.live || this.over || this.viewAt != null) return;
    const st = this.cur;
    const status = R.submitStatus(st, this.seat);
    if (!status.ok) { toast(status.reason); return; }
    this.finishTurn();
  }

  /** Commit the turn: the record, the clocks, the next player's turn (or the end). */
  finishTurn() {
    const seat = this.seat;
    const st = this.cur;
    this.chargeClock(seat, true);
    this.rec.turns.push({ seat, moves: this.draft.map((d) => R.stepRecord(d.step)) });
    const next = st.over ? st : R.submitTurn(st, seat);
    this.positions.push(next);
    this.afterCommit();
  }

  afterCommit() {
    if (this.analysis) this.addTurn(this.rec.turns[this.rec.turns.length - 1], this.committed);
    const before = this.positions[this.positions.length - 2];
    this.startTurn();
    this.announce(before, this.committed);
    if (this.over) this.finish();
    this.saveCurrent();
    this.board.setState(this.cur);
    this.render();
  }

  /** Toasts for what happened between two positions (eliminations, points). */
  announce(a, b) {
    const names = this.rec.names;
    for (const e of b.events.slice(a.events.length)) {
      if (e.type === 'out') {
        const how = { checkmate: 'is checkmated', stalemate: 'is stalemated', royal: 'lost a king', explosion: 'lost a king in an explosion', resign: 'resigned', flag: 'ran out of time' }[e.how] || 'is out';
        toast(`${names[e.seat]} ${how}${e.by != null ? ` (${names[e.by]})` : ''}`);
      } else if (e.type === 'kingpoints') toast(`${names[e.seat]} gets the king's 20 points`);
      else if (e.type === 'multicheck') toast(`${names[e.seat]} attacks ${e.n} kings: +${e.n === 2 ? 5 : 20}`);
    }
  }

  /** A game played on this page ended: it joins Your games, with the standard games. */
  finish() {
    if (this.analysis) return;
    const st = this.committed;
    this.rec.over = true;
    this.rec.result = resultText(st, this.rec.names);
    const human = this.rec.engine ? 1 - this.rec.engine.seat : null;
    saveGame(gameRecord(this.v, { ...this.rec, clocks: undefined, date: this.rec.date || Date.now() }, { result: { over: st.over, text: this.rec.result }, human }))
      .catch((e) => toast('Could not keep this game in Your games: ' + e.message, { error: true }));
  }

  /** Analysis: the record with every line: its turns are the line shown and its first continuation. */
  snapshot() {
    let c = this.node;
    const turns = this.rec.turns.slice();
    while (this.tree[c].children.length) turns.push(this.tree[(c = this.tree[c].children[0])].turn);
    return { ...this.rec, turns, redoFrom: this.rec.turns.length, ...this.treeRecord() };
  }

  saveCurrent() {
    if (!this.live) return;
    if (this.analysis) {
      this.page.keepAnalysis(this.v.id, this.snapshot());
      return;
    }
    if (this.over) { store(CURRENT, null); return; }
    store(CURRENT, this.rec);
  }

  resign() {
    if (!this.live || this.over) return;
    const seat = this.seat;
    confirmDialog(`Resign for ${this.rec.names[seat]}?`, { ok: 'Resign', danger: true }).then((ok) => {
      if (!ok || this.over || this.seat !== seat) return;
      this.leave(seat, 'resign');
    });
  }

  leave(seat, how) {
    this.chargeClock(seat, false);
    this.rec.turns.push({ seat, event: how });
    this.positions.push(R.beginTurn(R.leave(this.committed, seat, how)));
    this.afterCommit();
  }

  claim() {
    if (!R.canClaim(this.committed, this.seat)) return;
    this.rec.turns.push({ seat: this.seat, event: 'claim' });
    this.positions.push(R.claim(this.committed, this.seat));
    this.afterCommit();
  }

  draw() {
    if (!this.live || this.over) return;
    confirmDialog('Agree a draw?', { text: 'Every player at the table agrees to end the game as a draw.', ok: 'Draw' }).then((ok) => {
      if (!ok || this.over) return;
      this.rec.turns.push({ seat: this.seat, event: 'draw' });
      this.positions.push(R.agreeDraw(this.committed));
      this.afterCommit();
    });
  }

  rotate() {
    this.rotTouched = true;
    this.board.setRotation(this.board.rot + (this.n === 2 ? 2 : 1));
  }

  // ---- the clocks
  elapsed() { return performance.now() - this.turnStarted; }
  /** The seat's clock now (ms), or null without clocks. */
  clockOf(s) {
    if (!this.clockBase) return null;
    return s === this.seat && this.live && !this.over ? this.clockBase[s] - this.elapsed() : this.rec.clocks[s];
  }
  chargeClock(seat, increment) {
    if (!this.rec.clocks || !this.live) return;
    this.rec.clocks[seat] = Math.max(0, this.clockBase[seat] - this.elapsed()) + (increment ? this.rec.tc.inc : 0);
  }
  tick() {
    if (!this.live || this.over || !this.clockBase || this.curtain) {
      // The clock waits while the curtain is down (the device is being passed).
      if (this.curtain) this.turnStarted = performance.now();
      return;
    }
    const left = this.clockOf(this.seat);
    if (left <= 0) {
      toast(`${this.rec.names[this.seat]}'s time is up`);
      this.leave(this.seat, 'flag');
      return;
    }
    const bar = this.dom.bars.children[this.seat];
    // Low time as the standard game's: under an eighth of the start, and one warning sound a game
    // (on a player's clock, not Kairos's).
    const low = left < this.rec.tc.base / 8;
    if (bar) {
      bar.querySelector('.clock').textContent = fmtClock(left);
      bar.classList.toggle('lowtime', low);
    }
    if (low && !this.lowtimePlayed && this.rec.tc.base >= 60000 && !(this.rec.engine && this.rec.engine.seat === this.seat)) {
      this.lowtimePlayed = true;
      sounds.play('end', { volume: 0.7 });
    }
  }

  // ---- stepping through the game
  go(i) {
    if (this.analysis) {
      // The analysis board shows a node: the first, a turn of its line, or its line's end.
      let c = this.node;
      if (i == null) while (this.tree[c].children.length) c = this.tree[c].children[0];
      else { const path = this.lineTo(this.node); c = i <= 0 ? 0 : path[Math.min(i, path.length) - 1]; }
      if (c !== this.node) { this.gotoNode(c); return; }
    }
    const last = this.positions.length - 1;
    const was = this.viewAt == null ? last : this.viewAt;
    this.viewAt = i == null || i >= last ? null : Math.max(0, i);
    const now = this.viewAt == null ? last : this.viewAt;
    this.selected = null;
    this.board.setState(this.shown);
    this.render();
    if (now > was) this.stepSound(this.rec.turns[now - 1], this.positions[now - 1], this.positions[now]);
  }
  step(d) {
    const last = this.positions.length - 1;
    const at = this.viewAt == null ? last : this.viewAt;
    if (this.analysis) {
      const c = d < 0 ? this.tree[this.node].parent : this.tree[this.node].children[0];
      if (c != null) this.gotoNode(c);
      return;
    }
    this.go(at + d);
  }

  // ---- auto-submit (the standard board's toolbar button, remembered per page as its own)
  get autoMode() { return this.analysis ? 'analysis' : 'play'; }
  get autoSubmit() { return !!{ analysis: true, play: false, ...(store('autoSubmitBy') || {}) }[this.autoMode]; }

  toggleAutoSubmit() {
    const by = { analysis: true, play: false, ...(store('autoSubmitBy') || {}) };
    by[this.autoMode] = !by[this.autoMode];
    store('autoSubmitBy', by);
    // The standard board keeps its own copy: the same setting there.
    const input = window.kairosApp && window.kairosApp.input;
    if (input && input.autoSubmitBy) { input.autoSubmitBy[this.autoMode] = by[this.autoMode]; input.showAutoSubmit(); }
    this.showAutoSubmit();
    toast(this.autoSubmit ? 'Auto-submit on' : 'Auto-submit off: press Submit (F or Enter) after each action');
  }

  showAutoSubmit() {
    const b = this.dom && this.dom.auto;
    if (!b) return;
    const where = this.analysis ? 'on the analysis board' : 'in play';
    b.classList.toggle('on', this.autoSubmit);
    b.title = this.autoSubmit
      ? `Auto-submit is on ${where}: an action is sent once nothing else can be played (click to turn off)`
      : `Auto-submit is off ${where}: press Submit, F or Enter after every action, like the Steam game (click to turn on)`;
    b.setAttribute('aria-label', 'Auto-submit actions');
  }

  /** A lone action (nothing else left to play) submits itself, with auto-submit on. */
  autoSubmitIfDone() {
    if (!this.autoSubmit || !this.draft.length || this.cur.pending.length || this.spellArm) return;
    if (!R.submitStatus(this.cur, this.seat).ok) return;
    const p = R.playable(this.cur, this.seat);
    if (!p.must.length && !p.may.length) this.submit();
  }

  // ---- the engine's scores on the analysis board: the move list's and the graph (the standard board's)

  /** The move list and the graph again, as new scores come in. */
  renderEvals() {
    if (!this.analysis || !this.dom || this.stopped) return;
    this.renderMoves();
    this.renderGraph();
  }

  /** The graph of the line shown (its main line to the end), once two or more scores are known. */
  renderGraph() {
    const d = this.dom;
    if (!d.graphWrap) return;
    const line = [0];
    for (const id of this.lineTo(this.node)) line.push(id);
    for (let c = this.node; this.tree[c].children.length;) { c = this.tree[c].children[0]; line.push(c); }
    // A reviewed position's score is the review's (one budget for every position), else the best known.
    const rv = this.reviewer;
    const scores = line.map((id) => (rv && rv.scoreAt(id)) || (this.engine && this.engine.scoreAt(id)) || null);
    const show = line.length >= 3 && scores.some(Boolean);
    d.graphWrap.classList.toggle('hidden', !show);
    d.graphWrap.classList.toggle('reviewed', !!(rv && rv.rv));
    if (!show) { this.graphGeom = null; return; }
    const marks = line.map((id) => { const j = rv && rv.judgmentAt(id); return j ? j.kind : null; });
    const { X, n } = drawEvalGraph(d.graph, { scores, marks, cur: line.indexOf(this.node) });
    this.graphGeom = { X, n, line };
  }

  /** "12… (0T12)Nf3": node `id`'s number and action, as the graph's tooltip names it. */
  nodeLabel(id) {
    const T = this.tree, first = R.toMove(this.positions[0] || this.committed);
    let round = 0, black = false;
    for (const c of [...this.lineTo(id)]) {
      const { parent, turn } = T[c];
      const starts = !parent || turn.seat <= T[parent].turn.seat || (this.n === 2 && turn.seat === first);
      if (starts) round++;
      black = this.n === 2 && turn.seat !== first;
    }
    let text = '?';
    try { const b = this.posOf(T[id].parent); text = R.turnText(b, T[id].turn, this.posOf(id), textOpts(b)); } catch { /* ? */ }
    return `${round}${black ? '…' : '.'} ${text}`;
  }

  /** Analysis: the sibling variation `d` (-1 above, 1 below) of the node shown. */
  sibling(d) {
    const p = this.tree[this.node].parent;
    if (p == null) return;
    const sib = this.tree[p].children;
    const j = sib.indexOf(this.node) + d;
    if (j >= 0 && j < sib.length) this.gotoNode(sib[j]);
  }

  /** The line to the position shown as 5DUCI (Export's text, which Load reads), for Ctrl+C as on the standard board. */
  positionText() {
    const n = this.viewAt != null ? this.viewAt : this.rec.turns.length;
    return toUci(this.v, { ...this.rec, turns: this.rec.turns.slice(0, n) }, this.rs);
  }

  key(e) {
    const k = e.key;
    if (k === 'ArrowLeft') this.step(-1);
    else if (k === 'ArrowRight') this.step(1);
    // As the standard boards: Up and Down pick a sibling variation in analysis, else first and last.
    else if (k === 'ArrowUp' || k === 'ArrowDown') { if (this.analysis) this.sibling(k === 'ArrowUp' ? -1 : 1); else this.go(k === 'ArrowUp' ? 0 : null); }
    else if (k === 'Home') this.go(0);
    else if (k === 'End') this.go(null);
    else if ((k === 'e' || k === 'E') && this.analysis && this.engine && this.engine.plays) this.engine.setOn(!this.engine.on);
    else if (k === '?') $('#dlg-help').showModal();
    else if (k === 'Backspace') this.undo();
    else if (k === 'Escape') { if (this.selected || this.spellArm || this.dropKind) this.select(null); else this.clear(); }
    else if (k === 'Enter' || k === 'f' || k === 'F') this.submit();
    else if (k === 'p' || k === 'P') this.board.goPresent();
    else if (k === '0') this.board.fit();
    else if (k === '+' || k === '=') this.board.zoomAt(1.25);
    else if (k === '-' || k === '_') this.board.zoomAt(0.8);
    else if (k === 'u' || k === 'U') this.rotate();
    else if (k === 'v' || k === 'V') togglePerspective();
    else if (k === ' ' && this.analysis) this.toggleAutoplay();
    else if ((k === 'l' || k === 'L') && this.host && this.host.load) this.host.load();
    else return false;
    return true;
  }

  // ---- the analysis board's controls (the Analysis page's nav, Continue from here, Save, More)
  toggleAutoplay() {
    if (this.autoplay) { this.stopAutoplay(); return; }
    if (!this.tree[this.node].children.length) this.go(0);
    this.autoplay = setInterval(() => {
      if (this.tree[this.node].children.length) this.step(1);
      else this.stopAutoplay();
    }, 1000);
    if (this.dom.play) this.dom.play.classList.add('playing');
  }

  stopAutoplay() {
    clearInterval(this.autoplay);
    this.autoplay = null;
    if (this.dom && this.dom.play) this.dom.play.classList.remove('playing');
  }

  /** Whether "Continue from here" can play on from the position shown (and why not). */
  continueState() {
    if (this.committed.over) return { ok: false, why: 'The game is already over here' };
    if (this.rec.turns.length && !this.kairosPlays() && !this.onlineFromHere()) return { ok: false, why: `${this.v.meta.name} games start at the start position` };
    return { ok: true, why: 'Play on from the position shown: against the computer, a friend or online' };
  }

  /** Whether a game against people can start from this position (the server replays the turns so far). */
  onlineFromHere() { return (this.v.tags || []).includes('Online') && !this.v.meta.roles && !this.v.meta.room; }

  kairosPlays() { return this.n === 2 && !this.v.meta.format && enginePlays(this.v.id, this.rs); }

  /**
   * "Continue from here", as the standard board's dialog: against Kairos from the position
   * shown (on this page, the line so far as its record); from the start, the game dialog.
   */
  continueHere() {
    this.stopAutoplay();
    if (!this.continueState().ok) return;
    const dlg = $('#dlg-continue');
    const atStart = !this.rec.turns.length;
    for (const a of dlg.querySelectorAll('a[data-mode]')) {
      const mode = a.dataset.mode;
      a.classList.toggle('hidden', mode === 'computer' ? !this.kairosPlays() : !atStart && !this.onlineFromHere());
      a.href = location.hash;
      a.onclick = (e) => { e.preventDefault(); dlg.close(); this.continueWith(mode); };
    }
    dlg.showModal();
  }

  continueWith(mode) {
    if (mode !== 'computer') {
      // From a position: the game dialog sends the turns so far, the start and the mode.
      const turns = this.rec.turns.filter((t) => t.moves).map((t) => ({ seat: t.seat, moves: t.moves }));
      this.page.playOnline(this.v, mode, turns.length ? { rules: this.v.id, start: this.rec.start, mode: this.rec.mode, turns } : null);
      return;
    }
    if (!this.rec.turns.length) { this.page.playOnline(this.v, 'computer'); return; }
    const seat = R.toMove(this.committed);
    const level = (store('gameSetup') || {}).level || 4; // the game dialog's level against Kairos
    const names = this.rs.seats.map((s, i) => (i === seat ? 'You' : `Kairos · Level ${level}`));
    store(CURRENT, { variant: this.v.id, mode: this.rec.mode, start: this.rec.start, names, tc: null,
      turns: this.rec.turns.slice(), clocks: null, date: this.rec.date || Date.now(), engine: { seat: 1 - seat, level }, follow: false });
    location.hash = '#/variants/local';
  }

  /** The Save dialog (the standard one): a name and, two players, their names. */
  async openSave() {
    const existing = this.rec.saved != null ? await getGame(this.rec.saved).catch(() => null) : null;
    this.saveTarget = existing;
    const date = new Date().toLocaleDateString(undefined, { dateStyle: 'medium' });
    const names = this.rec.names, seats = this.rs.seats, two = this.n === 2;
    const named = (i) => (names[i] && names[i] !== seats[i].name ? names[i] : '');
    $('#save-name').value = (existing && existing.name) || (two && named(0) && named(1) ? `${names[0]} vs ${names[1]}` : this.v.meta.name) + ` · ${date}`;
    $('#save-white').value = two ? named(0) : '';
    $('#save-black').value = two ? named(1) : '';
    $('#dlg-save .field-row').classList.toggle('hidden', !two);
    $('#save-copy').classList.toggle('hidden', !existing);
    $('#save-go').textContent = existing ? 'Update' : 'Save';
    $('#dlg-save').showModal();
    $('#save-name').select();
  }

  /** Save this board, every line of it, to Your games (`copy`: as a new game). */
  async saveToGames(copy) {
    const name = $('#save-name').value.trim();
    if (!name) { $('#save-name').focus(); return; }
    if (this.n === 2) {
      this.rec.names = this.rec.names.slice();
      this.rec.names[0] = $('#save-white').value.trim() || this.rs.seats[0].name;
      this.rec.names[1] = $('#save-black').value.trim() || this.rs.seats[1].name;
    }
    const existing = copy ? null : this.saveTarget;
    const snap = this.snapshot();
    const over = this.committed.over;
    const g = gameRecord(this.v, { ...snap, saved: undefined, fromGame: undefined }, { kind: 'analysis', name, saved: Date.now(),
      result: over ? { over, text: resultText(this.committed, this.rec.names) } : null });
    try {
      let id;
      if (existing) {
        id = existing.id;
        // A game played keeps its record of how it ended; the analysis goes on top.
        const keep = existing.kind === 'played' ? { kind: 'played', result: existing.result, reason: existing.reason, human: existing.human, actions: existing.actions } : {};
        await putGame({ ...existing, ...g, ...keep, started: existing.started, ended: existing.ended, id });
      } else id = await saveGame({ ...g, started: Date.now(), ended: Date.now() });
      this.rec.saved = id;
      this.saveCurrent();
      history.replaceState(null, '', `#/analysis?rules=${encodeURIComponent(this.v.id)}&game=${id}`);
      $('#dlg-save').close();
      this.render();
      toast(existing ? 'Updated in Your games' : 'Saved to Your games');
    } catch (e) {
      toast('Could not save: ' + e.message, { error: true });
    }
  }

  /**
   * Export, as the standard board's (notation.js): 5dpgn (every line), 5DUCI (the line to the
   * position shown), or a link that opens that line.
   */
  exportText(kind) {
    try {
      if (kind === 'pgn') return toPgn(this.v, this.rs, this.snapshot());
      const uci = toUci(this.v, this.rec, this.rs);
      if (kind === 'uci') return uci;
      return `${location.origin}${location.pathname}#/analysis?rules=${encodeURIComponent(this.v.id)}&record=${encodeURIComponent(uci)}`;
    } catch (e) { return e.message; }
  }

  /** Load a game (5dpgn, 5DUCI, a JSON record; a standard 5D game plays by this variant's rules) on its variant's board. */
  async loadText(text) {
    const { v, rec } = await readRecord(text, this.v.id);
    if (this.stopped) return; // the page went on to another board meanwhile
    // This board stops first: stopping keeps its own record as the board to show, which would
    // replace the one read.
    this.stop();
    this.page.keepAnalysis(v.id, rec);
    if (v.id !== this.v.id) { location.hash = `#/analysis?rules=${encodeURIComponent(v.id)}`; return; }
    history.replaceState(null, '', `#/analysis?rules=${encodeURIComponent(v.id)}`);
    this.page.hostAnalysis(v.id, this.host);
  }

  // ---- drawing the panel and the overlay
  render() {
    const d = this.dom, st = this.shown, seats = this.rs.seats, names = this.rec.names;
    const viewing = this.viewAt != null;
    const playing = this.live && !this.over && !viewing;
    d.title.replaceChildren(...[this.analysis ? el('span', { class: 'muted', text: 'Analysis · ' }) : null, el('b', { text: this.v.meta.name }), el('span', { class: 'muted', text: this.v.meta.modes ? ' · ' + this.v.meta.modes.find((m) => m.id === this.rec.mode).name : '' }),
      this.rec.start ? el('span', { class: 'muted', text: ' · ' + this.rec.start.name }) : null,
      this.rec.tc ? el('span', { class: 'muted', text: ` · ${this.rec.tc.base / 60000}+${this.rec.tc.inc / 1000}${this.rec.tc.delay ? ` d${this.rec.tc.delay / 1000}` : ''}${this.rec.tc.delayPerTimeline ? ` · ${this.rec.tc.delayPerTimeline / 1000}s/TL` : ''}` }) : null,
      this.rec.blind ? el('span', { class: 'muted', text: ` · Blindfold${this.rec.peeks ? ` (${this.rec.peeks} peeks)` : ''}` }) : null,
      el('button', { class: 'vr-help', type: 'button', title: 'Rules', 'aria-label': 'Rules', text: '?', onclick: () => showRules(this.v) })].filter(Boolean));
    // Player bars, in turn order.
    const tlc = R.timelineCounts(st);
    d.bars.replaceChildren(...seats.map((s, i) => {
      // Out (greyed, struck through) only with four players: with two the game is over, and the bars
      // stay as the standard game's.
      const live = st.alive[i] || this.n === 2;
      // Free-for-all: each player's own timelines made, by the score.
      const mineTl = tlc.bySeat ? tlc.bySeat[i] : null;
      // The seat to move: the standard bars' mark; its clock runs (a game with clocks).
      const bar = el('div', { class: 'player-bar vr-bar' + (playing && i === this.seat ? ` tempo${this.rec.clocks ? ' running' : ''}` : '') + (live ? '' : ' out') },
        el('span', { class: 'side-dot', style: `background:${live ? s.color : '#8d8d8d'}` }),
        el('span', { class: 'pname', text: names[i] }),
        st.teams ? el('span', { class: 'vr-team muted', text: st.teams[i] === 0 ? 'A' : 'B' }) : null,
        mineTl && (mineTl.made || tlc.bySeat.some((x) => x.made)) ? el('span', {
          class: 'vr-tlc' + (live && !mineTl.nextActive ? ' full' : ''),
          title: `Timelines ${names[i]} has made: ${mineTl.made}. ${live ? `Their next one would be ${mineTl.nextActive ? 'active' : 'inactive'} (a player may make one more than whoever has made fewest).` : ''}`,
          text: `${mineTl.made} TL`,
        }) : null,
        st.scoring ? el('span', { class: 'vr-points', title: 'Points', text: String(st.points[i]) }) : null,
        !live ? el('span', { class: 'vr-out', text: 'out' }) : null,
        this.rec.clocks ? el('span', { class: 'clock', text: fmtClock(this.clockOf(i)) }) : null);
      const book = this.rs.hooks && this.rs.hooks.spellbook ? this.rs.hooks.spellbook(viewing ? st : this.cur, i) : null;
      if (book) {
        const mine = playing && i === this.seat && !this.cur.pending.length;
        const orbs = el('div', { class: 'vr-mana', style: `--m:${Math.round((book.mana / book.max) * 100)}%`, title: `Mana ${book.mana} of ${book.max}`, 'aria-label': `Mana ${book.mana} of ${book.max}` },
          el('span', { class: 'vr-mana-n', text: String(book.mana) }));
        const cards = book.spells.map((sp) => {
          const why = !mine ? '' : book.cast ? 'One spell a turn' : sp.wait ? `Ready in ${sp.wait} turn${sp.wait > 1 ? 's' : ''}` : book.mana < sp.cost ? `Needs ${sp.cost} mana` : '';
          return el('button', {
            class: 'vr-spell' + (this.spellArm === sp.id && mine ? ' on' : '') + (sp.ready ? ' ready' : ''), type: 'button',
            disabled: !mine || !sp.ready, style: `--sp:${sp.color}`,
            title: `${sp.name} (${sp.cost} mana, cooldown ${sp.cooldown}): ${sp.text}${why ? `\n${why}` : ''}`,
            'aria-label': `${sp.name}, ${sp.cost} mana${why ? `, ${why}` : ''}`,
            onclick: () => this.pickSpell(sp.id),
          }, spellIcon(sp.id, sp.color), el('span', { class: 'vr-spell-cost', text: String(sp.cost) }),
          sp.wait ? el('span', { class: 'vr-spell-cd', text: String(sp.wait) }) : null);
        });
        return el('div', { class: 'vr-seat' }, bar, el('div', { class: 'vr-spells' + (mine ? ' mine' : '') }, orbs, el('div', { class: 'vr-spellrow' }, ...cards)));
      }
      const hand = this.rs.hooks && this.rs.hooks.hand ? this.rs.hooks.hand(viewing ? st : this.cur, i) : null;
      if (hand) {
        const mine = playing && i === this.seat && !this.cur.pending.length && this.handIsMine(i);
        return el('div', { class: 'vr-seat' }, bar, el('div', { class: 'vr-hand' + (mine ? ' mine' : '') },
          hand.length ? hand.map(({ k, n }) => el('button', {
            class: 'vr-hand-pc' + (this.dropKind === k && mine ? ' on' : ''), type: 'button', disabled: !mine,
            title: mine ? `Drop a ${{ p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' }[k]}` : '',
            onclick: () => this.pickDrop(k),
          }, pieceImg(k, this.rs.seats[i].letter !== 'b'), n > 1 ? el('span', { class: 'n', text: String(n) }) : null))
            : null)); // an empty hand takes no room (.vr-hand:empty)
      }
      return bar;
    }));
    this.placeBars();
    if (this.analysis) {
      // As the standard analysis board: White · Black, the variant and start position, who moves.
      const two = this.n === 2 && !(this.rs.hooks && (this.rs.hooks.hand || this.rs.hooks.spellbook));
      d.players.classList.toggle('hidden', !two);
      d.bars.classList.toggle('hidden', two);
      d.plWhite.textContent = names[0];
      d.plBlack.textContent = names[1] || '';
      // The game's result (a game opened from its record keeps it, resignations and flags too), or the board's.
      const o = this.rec.gameOver || this.committed.over;
      d.gmResult.textContent = o ? (o.draw ? '½-½' : o.winners && o.winners.includes(0) ? '1-0' : '0-1') : '*';
      const parts = [this.v.meta.name, this.rec.start ? this.rec.start.name : 'Standard', this.v.meta.modes ? this.v.meta.modes.find((m) => m.id === this.rec.mode).name : null,
        this.rec.gameOver ? WHY_TEXT[this.rec.gameOver.reason] || this.rec.gameOver.reason : null].filter(Boolean);
      // A saved game's name on a line of its own above the rest, as the standard card.
      d.meta.replaceChildren(...(this.rec.name ? [el('span', { class: 'game-name', text: this.rec.name })] : []), ...parts.map((t, i) => el('span', { class: i ? 'sep' : '', text: t })));
    }
    // Status.
    let status = '';
    if (this.over) status = '';
    else if (viewing) status = `Turn ${this.viewAt} of ${this.positions.length - 1}`;
    else if (this.seat != null) status = `${names[this.seat]} to move`;
    if (this.analysis && this.over) status = resultText(this.committed, names);
    d.status.textContent = status;
    d.tl.replaceChildren(...this.timelineLine(st, tlc, names, seats));
    this.renderDrawbacks(names);
    d.status.style.color = !this.over && !viewing && this.seat != null && this.n > 2 ? seats[this.seat].color : '';
    const note = !this.over && !viewing && this.rs.hooks && this.rs.hooks.note ? this.rs.hooks.note(this.committed, this.seat, names) : '';
    d.note.textContent = note;
    d.note.classList.toggle('hidden', !note);
    this.renderMoves();
    if (this.analysis) this.renderGraph();
    if (this.reviewer) this.reviewer.render();
    // As the standard nav: First and Previous off at the start, Next and Last at the end.
    const atStart = this.analysis ? this.tree[this.node].parent == null : (this.viewAt ?? this.positions.length - 1) === 0;
    const atEnd = this.analysis ? !this.tree[this.node].children.length : this.viewAt == null;
    d.first.disabled = d.prev.disabled = atStart;
    d.next.disabled = d.last.disabled = atEnd;
    this.showResult(this.over ? resultText(this.committed, names) : '', this.committed.over);
    d.resign.classList.toggle('hidden', !playing || this.analysis);
    d.drawBtn.classList.toggle('hidden', !playing || this.analysis || !!this.rec.engine); // no draw offers to Kairos
    d.claim.classList.toggle('hidden', !(playing && !this.analysis && R.canClaim(this.committed, this.seat)));
    // Variants without an analysis board (Bughouse) have nowhere to open a game.
    d.newGame.classList.toggle('hidden', (!this.analysis && this.live && !this.over) || (!this.analysis && !!this.v.meta.format && this.v.meta.format !== true));
    d.newLink.classList.toggle('hidden', this.analysis || !this.over);
    d.review.classList.toggle('hidden', this.analysis || !this.over || !this.rec.turns.length || !this.kairosPlays());
    d.tools.classList.toggle('hidden', !this.analysis);
    // The action bar.
    // As the standard game's: only once the turn has a move (or, blindfolded, for the peek).
    // A spell being aimed shows the bar too: its hint says how to aim.
    d.draft.classList.toggle('hidden', !playing || (!this.draft.length && !this.rec.blind && !this.spellArm));
    d.chips.replaceChildren(...this.draft.map((x) => el('span', { class: 'chip', text: x.text })));
    d.chips.scrollLeft = d.chips.scrollWidth;
    d.undo.disabled = !this.draft.length;
    d.clear.disabled = !this.draft.length;
    d.peek.classList.toggle('hidden', !this.rec.blind);
    // phantom: the passed boards checks start or end on, drawn faded (the standard board's phantom boards).
    const overlay = { must: new Set(), may: new Set(), checks: [], targets: [], draft: [], last: null, phantom: [] };
    if (playing) {
      const ss = R.submitStatus(this.cur, this.seat);
      d.submit.disabled = !ss.ok;
      // The standard board's hints.
      let hint = ss.ok ? 'Ready: Submit (F or Enter), or keep playing other boards. Click any piece to see its moves.'
        : /^Move on/.test(ss.reason || '') ? 'Play a move on every highlighted board on the present, then submit.' : ss.reason;
      d.hint.classList.toggle('bad', !!ss.check);
      // As the standard board: every check the turn being built leaves (else the first, from the status).
      if (this.draft.length) for (const c of R.draftChecks(this.cur, this.seat, { phantoms: overlay.phantom })) overlay.checks.push({ from: c.from, to: c.to });
      else if (ss.check) for (const c of R.onDrawnBoards(this.cur, [ss.check], overlay.phantom)) overlay.checks.push({ from: c.from, to: c.to });
      const p = R.playable(this.cur, this.seat);
      overlay.must = new Set(p.must);
      overlay.may = new Set(p.may);
      // As the standard board: a "!" beside each timeline that must move where not moving leaves
      // a king in check; a click shows the check. Four players add threats (attacks by the
      // players after the next one, legal to leave), in orange, behind the same badges.
      overlay.badgeChecks = [];
      const own = (c) => [...new Set([c.from[0], c.to[0]])].filter((l) => overlay.must.has(l) || overlay.may.has(l));
      if (!this.draft.length && this.rs.check !== 'none') {
        for (const c of R.passChecks(this.committed, this.seat, { phantoms: overlay.phantom })) {
          const lines = [...new Set([c.from[0], c.to[0]])].filter((l) => overlay.must.has(l));
          if (lines.length) overlay.badgeChecks.push({ from: c.from, to: c.to, lines });
        }
      }
      // (King capture, as 4-player now: every opponent's attack on a king is a threat; there is no check.)
      if (this.n > 2) {
        const kc = this.rs.check === 'none';
        const th = R.threats(this.cur, this.seat);
        for (const t of th) {
          const lines = own(t).length ? own(t) : [t.to[0]];
          // Under king capture an attack on your king is the check (red, as the standard board's);
          // under the check rule the later players' attacks are threats, in orange.
          overlay.badgeChecks.push(kc ? { from: t.from, to: t.to, lines, drawn: true } : { from: t.from, to: t.to, lines, color: 'rgba(240,150,30,.9)', arrow: 'rgba(240,150,30,.75)' });
        }
        if (th.length && ss.ok) hint = `Ready. ${kc ? 'Check' : 'Threat'}: ${[...new Set(th.map((t) => names[t.by]))].join(', ')} attacks your king (${this.draft.length ? `the ${kc ? 'red' : 'orange'} arrow` : 'the ! shows it'})`;
      }
      d.hint.textContent = hint;
      if (this.cur.pending.length) overlay.targets = R.placeOptions(this.cur);
      else if (this.spellArm) {
        // A spell aimed: where it can go (Frost and Rift show their area under the pointer).
        const casts = this.spellCasts();
        const sp = this.rs.hooks.spellbook(this.cur, this.seat).spells.find((x) => x.id === this.spellArm);
        overlay.aim = { spell: this.spellArm, color: sp.color, from: this.spellFrom };
        if (this.spellArm === 'blink') {
          overlay.targets = this.spellFrom ? casts.filter((c) => samePoint(c.at, this.spellFrom)).map((c) => c.dest)
            : [...new Map(casts.map((c) => [c.at.join(), c.at])).values()];
          if (this.spellFrom) overlay.selected = this.spellFrom;
        } else if (this.spellArm === 'rift') overlay.aimBoards = casts.map((c) => [c.at[0], c.at[1]]);
        else if (this.spellArm !== 'frost') overlay.targets = casts.map((c) => c.at);
        hint = SPELL_AIM[this.spellArm === 'blink' && this.spellFrom ? 'blink2' : this.spellArm];
        d.hint.textContent = hint;
      } else if (this.dropKind) overlay.targets = R.seatMoves(this.cur, this.seat, (m) => m.drop === this.dropKind).map((m) => m.to);
      else if (this.selected) {
        overlay.selected = this.selected;
        overlay.targets = R.movesFrom(this.cur, this.seat, ...this.selected).map((m) => m.to);
      } else if (this.peekSel) {
        const pc = R.pieceAt(this.cur, ...this.peekSel);
        const ts = pc ? R.movesFrom(this.cur, pc.s, ...this.peekSel).map((m) => m.to) : [];
        if (ts.length) { overlay.selected = this.peekSel; overlay.targets = ts; overlay.peek = true; } else this.peekSel = null;
      }
      // The turn so far: arrows and highlights, as the standard board draws an action being built.
      overlay.draft = this.draft.map((x) => x.step);
    }
    // Checkmate (the game's end, or a viewed position at it): every check that made it, drawn as
    // the standard board draws them then (the board shows them all when the status is checkmate).
    if (!playing && st.over && st.over.reason === 'checkmate') overlay.checks = R.mateChecks(st, { phantoms: overlay.phantom });
    // A past position (stepping back, or a game that is over): its "!" badges, as the standard board's.
    else if (!playing && !st.over && !(this.hidden && !this.over) && this.rs.check !== 'none') {
      const seat = R.toMove(st), must = new Set(R.playable(st, seat).must);
      overlay.badgeChecks = [];
      for (const c of R.passChecks(st, seat, { phantoms: overlay.phantom })) {
        const lines = [...new Set([c.from[0], c.to[0]])].filter((l) => must.has(l));
        if (lines.length) overlay.badgeChecks.push({ from: c.from, to: c.to, lines });
      }
    }
    // The last turn (the standard board's last action): its moves' squares and arrows.
    const ti = viewing ? this.viewAt - 1 : this.rec.turns.length - 1;
    const lastTurn = this.rec.turns[ti];
    if (lastTurn && lastTurn.moves && !(playing && this.draft.length)) overlay.last = lastTurn;
    // Hidden information: the seat to move sees its own view; everything once the game is over.
    if (this.hidden && !this.over && this.rs.hooks.visibility) {
      // The last turn's squares show where this seat sees them (the board hides the rest).
      overlay.visible = this.fog(st, playing, viewing);
    }
    if (this.analysis && this.viewAs != null) overlay.visible = this.seen(st, playing, this.viewAs);
    overlay.blind = !!this.rec.blind && !this.over && !this.peeking;
    if (this.rs.hooks && this.rs.hooks.marks) overlay.marks = this.rs.hooks.marks(st);
    d.curtain.classList.toggle('hidden', !(this.curtain && playing));
    if (this.curtain && playing) d.curtainText.textContent = `${names[this.seat]} to move. Pass the device, then show the boards.`;
    // A turn being built shows the boards the eliminated seats after it will pass on (4 players).
    this.board.setState(playing && this.draft.length ? R.withPasses(st) : st);
    if (this.engine && this.engine.pvArrows) overlay.pv = this.engine.pvArrows();
    overlay.best = this.reviewer ? this.reviewer.lapseArrows() : [];
    this.board.setOverlay(overlay);
    if (this.engine) this.engine.update();
    if (this.host && this.host.sync) this.host.sync(this);
  }

  /** The result under the moves, as the standard game's: the score (two players) and the words. */
  showResult(text, over = null) {
    const d = this.dom;
    d.result.classList.toggle('hidden', !text);
    const score = text && over && this.n === 2 && over.reason !== 'aborted'
      ? (over.draw || !(over.winners || []).length ? '½-½' : over.winners.includes(0) ? '1-0' : '0-1') : '';
    d.result.replaceChildren(...(score ? [el('span', { class: 'result-score', text: score })] : []), el('span', { class: 'result-text', text }));
  }

  /**
   * The players' bars as the standard game's (two players): the opponent's above the moves, yours
   * under them (White's when it is no one's), the panel's order (CSS) and not their seats'.
   */
  placeBars() {
    const d = this.dom;
    const split = this.n === 2 && !this.analysis && !this.v.meta.format;
    d.bars.classList.toggle('vr-split', split);
    d.live.classList.toggle('vr-split', split);
    if (!split) return;
    const mine = this.online ? this.online.seat : this.rec.engine ? 1 - this.rec.engine.seat : -1;
    const bottom = mine >= 0 ? mine : 0;
    [...d.bars.children].forEach((b, i) => { b.classList.toggle('vr-bar-top', i !== bottom); b.classList.toggle('vr-bar-bottom', i === bottom); });
  }

  /**
   * The present and timeline advantage, as the standard game's side panel: the present turn,
   * the timelines each side has made, who leads and how many are inactive (free-for-all: each
   * player's count is on their bar).
   */
  timelineLine(st, tlc, names, seats) {
    const out = [el('span', { title: 'The present: the earliest turn among the active timelines. Every active board on it must be played.' }, el('b', { text: `Present T${tlc.present}` }))];
    if (tlc.bySeat) {
      if (tlc.inactive) out.push(el('span', { text: `${tlc.inactive} inactive` }));
      return out;
    }
    if (!tlc.plus && !tlc.minus && !tlc.inactive) return out;
    // The sides: White and Black, or the teams (each the seats on one side of L).
    const sideName = (sign) => {
      const i = seats.findIndex((x) => x.side === sign);
      if (this.n === 2) return names[i];
      return `Team ${st.teams && st.teams[i] === 1 ? 'B' : 'A'}`;
    };
    const P = sideName(1), M = sideName(-1);
    const lead = tlc.plus - tlc.minus;
    const turn = this.seat != null && !this.over ? seats[this.seat].side : null;
    const mine = turn === 1 ? tlc.plus : tlc.minus, theirs = turn === 1 ? tlc.minus : tlc.plus;
    const who = turn === 1 ? P : M;
    out.push(el('span', { title: `Timelines made: ${P} ${tlc.plus}, ${M} ${tlc.minus}. A side may lead by one active timeline.` },
      `Timelines ${P[0]} ${tlc.plus} · ${M[0]} ${tlc.minus} · `, el('b', { text: lead > 0 ? `${P} +${lead}` : lead < 0 ? `${M} +${-lead}` : 'even' }),
      tlc.inactive ? ` · ${tlc.inactive} inactive` : turn != null ? ` · next ${who} timeline ${mine <= theirs ? 'active' : 'inactive'}` : ''));
    return out;
  }

  /** What the board shows through the fog (hidden information): the seat to move's view. */
  fog(st, playing, viewing) {
    const who = playing ? this.seat : (viewing ? null : this.seat);
    if (who == null || this.curtain) return () => false;
    return this.seen(st, playing, who);
  }

  /**
   * What seat `who` sees of `st`: during a turn being built, the fog of the turn's start.
   * `atStart` (optional) is what the seat sees of the committed position (online: the server's view).
   */
  seen(st, playing, who, atStart = null) {
    if (!playing || !this.draft.length) return atStart || this.rs.hooks.visibility(st, who);
    // A turn being built: the fog stays as it was at the turn's start (the committed position),
    // so a move tried and not yet submitted reveals nothing. The boards the draft made show what
    // the board they come from showed (the one before on their timeline, or the board a new
    // timeline branched from), plus the seat's own pieces on them.
    const base = this.committed, see = atStart || this.rs.hooks.visibility(base, who);
    return (l, v, x, y) => {
      const pc = R.pieceAt(st, l, v, x, y);
      if (pc && pc.s === who) return true;
      while (!R.boardAt(base, l, v)) {
        const line = st.lines.get(l);
        if (!line) return false;
        if (v - 1 >= line.start && line.boards[v - 1 - line.start]) v -= 1;
        else if (line.parent != null) { v = line.branchV; l = line.parent; } else return false;
      }
      return see(l, v, x, y);
    };
  }

  renderMoves() {
    if (this.analysis) { this.renderTree(); return; }
    // As the standard game's list: a numbered row per round, a column per side (two players), or
    // the round's turns one under another, each with its seat's dot (four players).
    const d = this.dom, seats = this.rs.seats, n = seats.length;
    const rows = [];
    let row = null, round = -1;
    if (!this.rec.turns.length) rows.push(el('div', { class: 'moves-empty', text: 'No actions yet.' }));
    // Each action's tooltip: its long form (the standard list's LAN), with the player's name for four.
    const tip = (t, before, after) => { let lan = ''; try { lan = R.turnText(before, t, after, { full: true, lone: false }); } catch { /* none */ } return n > 2 ? `${this.rec.names[t.seat]}: ${lan}` : lan; };
    const first = this.positions[0] ? R.toMove(this.positions[0]) : 0;
    this.rec.turns.forEach((t, i) => {
      const before = this.positions[i], after = this.positions[i + 1];
      let text;
      if (this.hidden && !this.over && !t.event) {
        const k = t.n != null ? t.n : t.moves.filter((r) => r.length === 8).length;
        text = `${k} move${k === 1 ? '' : 's'}`;
      } else {
        try { text = R.turnText(before, t, after, textOpts(before)); } catch (e) { text = '?'; }
      }
      // The round: by the first seat's turns (a seat that is out has none).
      if (!row || t.seat <= this.rec.turns[i - 1].seat || (n === 2 && t.seat === first)) {
        round++;
        row = el('div', { class: 'mv-row' + (n > 2 ? ' vr-row4' : '') }, el('div', { class: 'mv-num', text: `${round + 1}.` }));
        rows.push(row);
        if (n === 2 && t.seat !== first) row.append(el('div', { class: 'mv empty', text: '…' }));
        if (n > 2) row.append(el('div', { class: 'vr-cell' }));
      }
      const cur = this.viewAt === i + 1 || (this.viewAt == null && i === this.rec.turns.length - 1);
      const mv = el('div', { class: 'mv' + (cur ? ' cur' : '') + (this.hidden && !this.over ? ' vr-hidden' : ''), title: this.hidden && !this.over ? this.rec.names[t.seat] : tip(t, before, after), onclick: () => (cur ? this.focusTurn(t) : this.go(i + 1)) },
        n > 2 ? el('i', { class: 'vr-dot', style: `background:${seats[t.seat].color}` }) : null, text);
      (n > 2 ? row.lastChild : row).append(mv);
    });
    d.moves.replaceChildren(...rows);
    const cur = d.moves.querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  /**
   * The analysis board's list, as the standard analysis list (analysis.js renderMoves): the main
   * line in rows, each action's other continuations as variations under it, a right-click menu.
   */
  renderTree() {
    const d = this.dom, seats = this.rs.seats, n = seats.length, T = this.tree;
    const first = R.toMove(this.positions[0]);
    // Per node: its round and whether it starts one (a numbered row) or is Black's (two players).
    const info = new Map();
    const infoOf = (id) => {
      let r = info.get(id);
      if (r) return r;
      const { parent, turn } = T[id];
      const starts = !parent || turn.seat <= T[parent].turn.seat || (n === 2 && turn.seat === first);
      r = { round: (parent ? infoOf(parent).round : 0) + (starts ? 1 : 0), starts, black: n === 2 && turn.seat !== first };
      info.set(id, r);
      return r;
    };
    const textOf = (id, opts) => { try { const b = this.posOf(T[id].parent); return R.turnText(b, T[id].turn, this.posOf(id), opts || textOpts(b)); } catch (e) { return '?'; } };
    const tip = (id) => (n > 2 ? `${this.rec.names[T[id].turn.seat]}: ` : '') + textOf(id, { full: true, lone: false });
    const dot = (id) => (n > 2 ? el('i', { class: 'vr-dot', style: `background:${seats[T[id].turn.seat].color}` }) : null);
    const title = (id) => { const { round, black } = infoOf(id); return `${round}${black ? '…' : '.'} ${textOf(id)}`; };
    const hook = (node, id) => {
      node.addEventListener('click', () => (id === this.node ? this.focusTurn(T[id].turn) : this.gotoNode(id)));
      node.addEventListener('contextmenu', (e) => { e.preventDefault(); this.openMoveMenu(id, title(id), e.clientX, e.clientY); });
      return node;
    };
    const variation = (start) => {
      const wrap = el('div', { class: 'variation', style: n > 2 ? 'grid-column: 1 / -1' : '' });
      let firstOne = true;
      const walk = (id) => {
        for (let c = id; c != null;) {
          const { round, starts, black } = infoOf(c);
          const label = n === 2 ? (!black ? `${round}. ` : firstOne ? `${round}… ` : '') : (starts || firstOne ? `${round}. ` : '');
          firstOne = false;
          wrap.append(hook(el('span', { class: 'vmv' + (c === this.node ? ' cur' : ''), title: tip(c) }, dot(c), label + textOf(c)), c));
          for (const alt of T[c].children.slice(1)) { wrap.append('('); firstOne = true; walk(alt); wrap.append(')'); }
          c = T[c].children[0];
        }
      };
      walk(start);
      return wrap;
    };
    const rows = [];
    if (!T[0].children.length) rows.push(el('div', { class: 'moves-empty', text: 'No actions yet. Make a move on the board, load a game, or open one from the Games tab.' }));
    const ml = this.mainline();
    let row = null;
    const closeRow = () => {
      if (row && n === 2 && row.children.length === 2) row.append(el('div', { class: 'mv empty' }));
      row = null;
    };
    for (let k = 1; k < ml.length; k++) {
      const id = ml[k], { round, starts, black } = infoOf(id);
      if (!row || starts) {
        closeRow();
        row = el('div', { class: 'mv-row' + (n > 2 ? ' vr-row4' : '') }, el('div', { class: 'mv-num', text: `${round}.` }));
        rows.push(row);
        if (black) row.append(el('div', { class: 'mv empty', text: '…' }));
        if (n > 2) row.append(el('div', { class: 'vr-cell' }));
      }
      const rv = this.reviewer, j = rv && rv.judgmentAt(id);
      const s = (rv && rv.scoreAt(id)) || (this.engine && this.engine.scoreAt(id));
      const mv = hook(el('div', { class: 'mv' + (j ? ` review-${j.kind}` : '') + (id === this.node ? ' cur' : ''), title: tip(id) + (j ? `  (${LAPSE[j.kind].name.toLowerCase()})` : '') }, dot(id), textOf(id),
        j ? el('span', { class: 'review-glyph', text: LAPSE[j.kind].glyph }) : null,
        s ? el('span', { class: 'mv-eval', text: fmtScore(s) }) : null), id);
      (n > 2 ? row.lastChild : row).append(mv);
      if (n === 2 && black) row = null;
      // A lapse's comment under its row, as the standard list.
      const advice = rv && rv.adviceEl(id);
      if (advice) { closeRow(); rows.push(advice); }
      const sibs = T[T[id].parent].children;
      if (sibs.length > 1) {
        closeRow();
        for (const sib of sibs.slice(1)) rows.push(el('div', { class: 'mv-row' }, variation(sib)));
      }
    }
    closeRow();
    // The main line ends before a forced variation: all of its last action's continuations are variations.
    for (const v of T[ml[ml.length - 1]].children) rows.push(el('div', { class: 'mv-row' }, variation(v)));
    d.moves.replaceChildren(...rows);
    const cur = d.moves.querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
}
