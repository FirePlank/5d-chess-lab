// Hand and Brain online (rules: handbrain/ruleset.js): the room and the game table.
//
// The room has four seats (White brain, White hand, Black brain, Black hand). People take and
// change seats; the creator can seat Kairos in an empty seat (level 1 to 8, never as a whole team),
// swap seats, and starts the game when every seat is filled.
//
// The game: a turn is built one step at a time through the `game` edge function (variant_hb_step),
// and the turn so far (the row's `draft`: its moves and the piece named) shows on everyone's board.
// The brain clicks a piece to name its kind on that board, then confirms; the hand moves a piece of
// the named kind from the named board; once no board must move the brain may name another or end
// the turn. A seat of Kairos is played on its teammate's page: the engine searches the rest of the
// turn with the moves already played kept and, as the hand, with its next move restricted to the
// named board and kind (the engine's restricted root, `draft` and `require`).
import { textOpts } from './notation.js';
import * as R from './core/rules.js';
import * as H from './handbrain/ruleset.js';
import { Rules } from '../kairos.js';
import { sounds } from '../sound.js';
import { el, parseLan, confirmDialog } from '../util.js';
import { edge, rpc, report, serverNow } from '../net.js';

const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟', u: '♟', d: '♟', s: '♛', c: '♚' };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const pieceName = (k) => H.PIECE_NAMES[k] || k;
const same = (a, b) => a.length === b.length && a.every((c, i) => c === b[i]);
/** Kairos's levels and the room's default. */
const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8];
const DEFAULT_LEVEL = 4;

/** Seat i's occupant: a person's name, Kairos and its level, or open. */
export function seatName(row, i) {
  const lv = row.engines && row.engines[i];
  if (lv) return `Kairos${lv < 8 ? ` · Level ${lv}` : ''}`;
  if (row.players[i]) return row.names[i] || 'Guest';
  return 'Open';
}

/** A side's team: "brain & hand". */
export const teamName = (row, side) => `${seatName(row, side * 2)} & ${seatName(row, side * 2 + 1)}`;

/** A Kairos move object of variant move record r ([l, v, x, y, l, v, x, y]). */
const toKairos = (r) => ({ from: [r[0], (r[1] >> 1) + 1, r[2], r[3]], to: [r[4], (r[5] >> 1) + 1, r[6], r[7]] });
/** A variant move record of Kairos's move (parseLan's) by `side`. */
const fromKairos = (m, side) => [m.from[0], 2 * (m.from[1] - 1) + side, m.from[2], m.from[3], m.to[0], 2 * (m.to[1] - 1) + side, m.to[2], m.to[3]];

export function makeHandBrainTable(OnlineTable, { toast, seatRot }) {
  return class HandBrainTable extends OnlineTable {
    static names(v, row) { return [0, 1].map((side) => teamName(row, side)); }

    constructor(page, v, row, me, view) {
      super(page, v, row, me, view);
      this.app = page.app;
      this.syncDraft();
      this.render();
    }

    // ---- who is who
    /** This player's seat (0-3; -1 watching), side and role. */
    get me() {
      const s = this.online.seat;
      return s < 0 ? null : { seat: s, side: s >> 1, role: s % 2 ? 'hand' : 'brain' };
    }
    /** The step to take now: {side, role, seat} of the side to move (null when nobody is to act). */
    get acting() {
      const r = this.online.row;
      if (r.status !== 'playing' || this.over || r.to_move == null) return null;
      const side = r.to_move;
      const role = this.hbDraft && this.hbDraft.name ? 'hand' : 'brain';
      return { side, role, seat: H.roleSeat(side, role) };
    }
    /** Whether this page takes the acting step: its player's own, or Kairos's on its teammate's page. */
    get actsNow() {
      const a = this.acting, me = this.me;
      if (!a || !me || me.side !== a.side || this.viewAt != null) return false;
      return me.seat === a.seat;
    }
    get engineActs() {
      const a = this.acting, me = this.me, r = this.online.row;
      return !!(a && me && me.side === a.side && r.players[a.seat] == null && r.engines && r.engines[a.seat]);
    }
    // The base table's turn input (a whole turn, then Submit) is never used here.
    get myTurn() { return false; }

    // ---- the turn so far
    /** The row's draft, if it belongs to this turn; the board shows its moves. */
    syncDraft() {
      const r = this.online.row;
      const d = r.status === 'playing' && r.draft && r.draft.ply === r.ply && r.draft.ply === this.rec.turns.length ? r.draft : null;
      // A move sent from here shows at once; the row catches up.
      if (this.hbLocal && (!d || (d.n || 0) < this.hbLocal.n) && this.hbLocal.ply === r.ply) return this.applyDraft(this.hbLocal);
      this.hbLocal = null;
      this.applyDraft(d);
    }

    applyDraft(d) {
      const prev = this.hbDraft;
      this.hbDraft = d;
      this.draft = [];
      if (d && d.moves && !this.over) {
        let s = this.committed;
        const side = R.toMove(s);
        for (const rec of d.moves) {
          const m = R.findMove(s, side, rec.slice(0, 4), rec.slice(4, 8));
          if (!m) break;
          const s1 = R.applyMove(s, m);
          this.draft.push({ st: s1, step: m, text: R.moveText(s, m, textOpts(s)) });
          s = s1;
        }
      }
      const moved = (d ? d.moves.length : 0) > (prev && prev.ply === (d && d.ply) ? prev.moves.length : 0);
      if (moved) {
        const last = this.draft[this.draft.length - 1];
        if (last) sounds.play(last.step.cap ? 'capture' : 'move');
      }
      const key = d ? `${d.ply}:${d.n}` : `${this.online.row.ply}:0`;
      if (key !== this.hbKey) {
        this.hbKey = key;
        this.pendingName = null;
        this.selected = null;
        this.hbPhase = null;
        this.kindCache = new Map();
      }
    }

    /** The position of the turn so far (the draft's last). */
    get hbState() { return this.draft.length ? this.draft[this.draft.length - 1].st : this.committed; }

    /** Where the turn stands: 'name', 'choose' (the brain may end it) or 'hand'. Cached per step. */
    get turnPhase() {
      if (this.hbDraft && this.hbDraft.name) return 'hand';
      if (!this.draft.length) return 'name';
      if (this.hbPhase == null) this.hbPhase = H.phase(this.hbState, R.toMove(this.committed));
      return this.hbPhase;
    }

    /** The kinds the brain may name on board (l, v), cached for this step. */
    kinds(l, v) {
      const k = `${l},${v}`;
      if (!this.kindCache.has(k)) this.kindCache.set(k, H.kindsOn(this.hbState, R.toMove(this.committed), l, v));
      return this.kindCache.get(k);
    }

    // ---- the server
    async onRow(row, force = false) {
      this.lastRowAt = Date.now();
      if (!this.engineTimer) this.engineTimer = setInterval(() => this.engineWatch(), 2000);
      await super.onRow(row, force);
      if (this.stopped) return;
      this.syncDraft();
      this.render();
      this.maybeEngine();
    }

    afterSync(before) {
      super.afterSync(before);
      this.syncDraft();
    }

    startTurn(sound = true) {
      super.startTurn(sound);
      const me = this.me;
      if (me && this.board && !this.rotTouched) this.board.setRotation(seatRot(2, me.side));
    }

    /** Send one step: {kind: 'name' | 'move' | 'end' | 'resign', ...}. */
    async sendStep(s) {
      const o = this.online, r = o.row;
      if (this.hbBusy && s.kind !== 'resign') return false;
      this.hbBusy = s.kind !== 'resign';
      const d = this.hbDraft;
      const n = d ? d.n || 0 : 0;
      // The hand's move shows at once.
      if (s.kind === 'move' && d) {
        this.hbLocal = { ...d, moves: d.moves.concat([s.move]), name: null, n: n + 1, ply: r.ply };
        this.applyDraft(this.hbLocal);
        this.render();
      }
      let ok = false;
      try {
        const res = await edge('variant_hb_step', { id: o.id, ply: r.ply, n: s.kind === 'resign' ? 0 : n, step: s });
        ok = !!(res && res.ok);
        if (res && res.error) {
          this.hbLocal = null;
          if (res.error === 'illegal') toast(res.message || 'That step is not possible', { error: true });
          else if (res.error === 'over') toast('The game is over');
        }
      } catch (e) { this.hbLocal = null; report(e); }
      this.hbBusy = false;
      this.refresh();
      return ok;
    }

    resign() {
      const o = this.online, me = this.me;
      if (o.row.status !== 'playing' || !me) return;
      confirmDialog('Resign?', { text: 'Your team loses the game.', ok: 'Resign', danger: true }).then((ok) => { if (ok) this.sendStep({ kind: 'resign' }); });
    }
    claim() {}
    sendEvent() {}

    // ---- input
    canDrag(p) {
      if (!this.actsNow || this.turnPhase !== 'hand' || !p) return false;
      if (this.pendingMove) this.unstage();
      return this.handMovesAt(p).length > 0;
    }

    /** The hand's moves from square p of the named board. */
    handMovesAt(p) {
      const d = this.hbDraft;
      if (!d || !d.name || p[0] !== d.name.l || p[1] !== d.name.v) return [];
      const pc = R.pieceAt(this.hbState, ...p);
      if (!pc || pc.k !== d.name.k || pc.s !== R.toMove(this.committed)) return [];
      return H.handMoves(this.hbState, R.toMove(this.committed), d.name, [p[2], p[3]]);
    }

    click(p) {
      if (this.viewAt != null) { this.go(null); return; }
      if (!this.actsNow || this.hbBusy) return;
      const side = R.toMove(this.committed);
      const ph = this.turnPhase;
      if (ph === 'hand') {
        if (this.pendingMove) this.unstage(); // a click elsewhere takes the move back
        if (this.selected && p) {
          const m = this.handMovesAt(this.selected).find((x) => same(x.to, p));
          if (m) { this.stage(m); return; }
        }
        this.selected = p && this.handMovesAt(p).length ? p : null;
        this.render();
        return;
      }
      // The brain: a click on one of its pieces on a board it may play names that kind there.
      if (!p) { this.pendingName = null; this.render(); return; }
      const pc = R.pieceAt(this.hbState, ...p);
      const own = H.ownBoards(this.hbState, side).some((b) => b.l === p[0] && b.v === p[1]);
      if (!pc || pc.s !== side || !own) { this.pendingName = null; this.render(); return; }
      if (!this.kinds(p[0], p[1]).includes(pc.k)) {
        toast(`No ${pieceName(pc.k)} on that board can move without leaving no legal turn`);
        return;
      }
      const pn = this.pendingName;
      if (pn && pn.l === p[0] && pn.v === p[1] && pn.k === pc.k) { this.confirmName(); return; } // a second click names it
      this.pendingName = { l: p[0], v: p[1], k: pc.k };
      this.render();
    }

    drop(from, to) {
      if (!from || !to || same(from, to)) { this.click(from); return; }
      if (!this.actsNow || this.turnPhase !== 'hand') return;
      const m = this.handMovesAt(from).find((x) => same(x.to, to));
      if (m) this.stage(m); else { this.selected = null; this.render(); }
    }

    /**
     * The hand's move, shown on the board until it is confirmed (as a standard turn's submit):
     * only then is it sent, and from then on it is final (no undo of the turn's earlier steps).
     */
    stage(m) {
      this.selected = null;
      this.pendingMove = m;
      try { this.board.setState(R.applyMove(this.hbState, m)); } catch { /* the board keeps the position */ }
      this.render();
    }

    /** Take the move shown back (the board shows the turn so far again). */
    unstage() {
      if (!this.pendingMove) return;
      this.pendingMove = null;
      this.board.setState(this.cur);
    }

    confirmMove() {
      const m = this.pendingMove;
      if (!m || !this.actsNow || this.turnPhase !== 'hand') return;
      this.pendingMove = null;
      this.sendStep({ kind: 'move', move: R.stepRecord(m) });
    }

    confirmName() {
      const pn = this.pendingName;
      if (!pn || !this.actsNow) return;
      this.pendingName = null;
      this.sendStep({ kind: 'name', board: [pn.l, pn.v], piece: pn.k });
    }

    endTurn() {
      if (this.actsNow && this.turnPhase === 'choose') this.sendStep({ kind: 'end' });
    }

    submit() { if (this.pendingName) this.confirmName(); else if (this.pendingMove) this.confirmMove(); }
    undo() {}
    clear() { this.pendingName = null; this.selected = null; this.unstage(); this.render(); }
    key(e) {
      if (e.key === 'Enter' && (this.pendingName || this.pendingMove)) { this.submit(); return true; }
      if (e.key === 'Escape' && (this.pendingName || this.selected || this.pendingMove)) { this.clear(); return true; }
      if (e.key === 'Backspace') return false;
      return super.key(e);
    }

    // ---- Kairos, on its teammate's page
    /** The Kairos rules core with the game's record, for the engine's 5DUCI position (built on demand). */
    async kairosPosition() {
      if (!this.kr) this.kr = await Rules.create();
      const turns = this.rec.turns.filter((t) => t.moves);
      if (!this.krNodes || this.krStart !== this.rec.start) {
        this.kr.call({ cmd: 'new', position: this.rec.start ? this.rec.start.text : 'Standard' });
        this.krNodes = [0];
        this.krTurns = [];
        this.krStart = this.rec.start;
      }
      // Replay what differs from the record the tree has.
      let k = 0;
      while (k < this.krTurns.length && k < turns.length && JSON.stringify(this.krTurns[k]) === JSON.stringify(turns[k].moves)) k++;
      this.krNodes.length = k + 1;
      this.krTurns.length = k;
      for (const t of turns.slice(k)) {
        const r = this.kr.call({ cmd: 'play', node: this.krNodes[this.krNodes.length - 1], moves: t.moves.map(toKairos) });
        this.krNodes.push(r.node);
        this.krTurns.push(t.moves);
      }
      return this.kr.call({ cmd: 'view', node: this.krNodes[this.krNodes.length - 1] }).view.position;
    }

    /**
     * One search on the site's engine: its best action's LAN, or null. Never hangs: a search
     * another one took the engine from, or one that never answers, gives null after `maxMs`.
     */
    search(args, maxMs) {
      const engine = this.app.engine;
      return new Promise((resolve) => {
        let id = null, finished = false, off = () => {}, timer = 0, watch = 0;
        const finish = (v) => {
          if (finished) return;
          finished = true;
          off();
          clearTimeout(timer);
          clearInterval(watch);
          resolve(v);
        };
        // Another search took the engine: this one's answer will never come.
        watch = setInterval(() => { if (id != null && engine.reqId !== id) finish(null); }, 250);
        off = engine.on((m) => {
          if (id == null || m.id !== id || (m.type !== 'done' && m.type !== 'error')) return;
          finish(m.type === 'done' ? m.bestmove : null);
        });
        timer = setTimeout(() => { if (engine.reqId === id) engine.stop(); finish(null); }, maxMs);
        engine.search(args).then((rid) => { if (rid !== id || engine.reqId !== id) finish(null); }, () => finish(null));
        id = engine.reqId; // taken when the call starts (Engine.search's first line)
      });
    }

    /**
     * The clock Kairos sees for one step, scaled by `share` (the brain 0.2, the hand 0.9): the
     * team's time left, its increment, and what is left of this turn's delay (free time; the
     * engine's time manager spends nearly all of a delay). Untimed: a fixed time.
     */
    engineLimits(side, share) {
      const r = this.online.row;
      if (!r.base_ms) {
        const ms = Math.round(2500 * share);
        return { limits: { movetime: ms }, maxMs: ms + 5000 };
      }
      const left = Math.max(0, this.clockOf(side));
      let delay = r.turn_delay_ms ?? r.delay_ms ?? 0;
      if (r.ticking) delay = Math.max(0, delay - Math.max(0, serverNow() - Date.parse(r.turn_started_at)));
      const limits = {
        movetime: null,
        timeLeft: Math.max(50, Math.round(left * share)),
        increment: Math.round((r.inc_ms || 0) * share),
        delay: Math.round(delay * share),
        delayPerTimeline: 0,
      };
      // The engine spends about its share of the delay and a small part of the base; past this
      // it has stopped answering.
      return { limits, maxMs: Math.round((delay + left / 8) * share) + 3000 };
    }

    /**
     * The game on the standard analysis board (its moves are standard 5D chess, the engine there
     * analyses it): the record as a 5D PGN with the teams' names.
     */
    async analyse() {
      try {
        await this.kairosPosition();
        const names = this.constructor.names(this.v, this.online.row);
        const headers = [['White', names[0]], ['Black', names[1]]];
        const r = this.kr.call({ cmd: 'export', node: this.krNodes[this.krNodes.length - 1], headers });
        location.hash = '#/analysis?uci=' + encodeURIComponent(r.pgn);
      } catch (e) { report(e); }
    }

    /** The current engine step's key: the ply and the draft's step. */
    engineStepKey() {
      const d = this.hbDraft;
      return `${this.online.row.ply}:${d ? d.n || 0 : 0}`;
    }

    async maybeEngine() {
      if (!this.engineActs || this.stopped) return;
      const o = this.online, r = o.row, a = this.acting;
      const d = this.hbDraft;
      const key = this.engineStepKey();
      if (this.engineKey === key) return;
      this.engineKey = key;
      this.engineSentAt = 0;
      this.engineThinking = true;
      const side = a.side, level = r.engines[a.seat];
      const ps = this.hbState;
      const played = d ? d.moves : [];
      let action = null;
      try {
        // Kairos plans the rest of the turn when it searches and plays on from that plan while the
        // turn follows it: the brain names its next move while the hand plays the moves it named;
        // the hand plays its planned move when the brain names that piece. It searches again only
        // when the turn went another way (the hand moved elsewhere, the brain named another piece).
        const plan = this.hbPlan;
        const follows = plan && plan.ply === r.ply && plan.role === a.role && played.every((m) => plan.action.some((p) => same(p, m)));
        const planned = follows && (a.role === 'brain' || plan.action.some((m) => !played.some((p) => same(p, m))
          && m[0] === d.name.l && m[1] === d.name.v && (R.pieceAt(ps, ...m.slice(0, 4)) || {}).k === d.name.k));
        if (planned) {
          action = plan.action;
          await new Promise((res) => setTimeout(res, 300));
        } else {
          const position = await this.kairosPosition();
          // A search mid-turn plans only what is left of it: its share shrinks with the boards
          // still to move (the live clock already counts the time this turn has taken).
          const left = H.ownBoards(ps, side).length;
          if (!this.hbTurnBoards || this.hbTurnBoards.ply !== r.ply) this.hbTurnBoards = { ply: r.ply, n: played.length ? left + played.length : left };
          const part = Math.max(0.3, Math.min(1, left / Math.max(1, this.hbTurnBoards.n)));
          const { limits, maxMs } = this.engineLimits(side, (a.role === 'brain' ? 0.2 : 0.9) * part);
          const best = await this.search({
            position, ...limits, skillLevel: level, book: false, draft: played.map(toKairos),
            require: a.role === 'hand' ? { board: [d.name.l, (d.name.v >> 1) + 1], kind: d.name.k } : undefined,
          }, maxMs);
          if (best != null) {
            action = best.split(/\s+/).filter((t) => t && t !== 'submit').map(parseLan).filter(Boolean).map((m) => fromKairos(m, side));
            this.hbPlan = { ply: r.ply, role: a.role, action: played.concat(action.filter((m) => !played.some((p) => same(p, m)))) };
          }
        }
      } catch (e) { console.warn('Kairos (Hand and Brain):', e); }
      this.engineThinking = false;
      if (this.stopped || this.engineKey !== key || !this.engineActs) return;
      const rest = (action || []).filter((m) => !played.some((p) => same(p, m)));
      let step = null;
      if (a.role === 'hand') {
        const n = d.name;
        const m = rest.find((x) => x[0] === n.l && x[1] === n.v);
        const ok = m && H.handMoves(ps, side, n, [m[2], m[3]]).some((x) => same(R.stepRecord(x), m));
        const first = H.handMoves(ps, side, n)[0];
        const pick = ok ? m : (first && R.stepRecord(first));
        if (pick) step = { kind: 'move', move: pick };
      } else {
        const ph = this.turnPhase;
        if (action && !rest.length && ph === 'choose') step = { kind: 'end' };
        else {
          // Name the next move of its action: a board that must move first.
          const must = new Set(H.ownBoards(ps, side).filter((b) => b.must).map((b) => `${b.l},${b.v}`));
          const order = rest.slice().sort((x, y) => must.has(`${y[0]},${y[1]}`) - must.has(`${x[0]},${x[1]}`));
          for (const m of order) {
            const pc = R.pieceAt(ps, ...m.slice(0, 4));
            if (pc && H.canName(ps, side, m[0], m[1], pc.k)) { step = { kind: 'name', board: [m[0], m[1]], piece: pc.k }; break; }
          }
          if (!step && ph === 'choose') step = { kind: 'end' };
          if (!step) {
            // No answer from the engine: a piece other than the king if there is one.
            const pref = ['n', 'b', 'p', 'q', 'r'];
            const rank = (k) => (pref.includes(k) ? pref.indexOf(k) : pref.length);
            const b = H.nameable(ps, side)[0];
            if (b) step = { kind: 'name', board: [b.l, b.v], piece: b.kinds.slice().sort((x, y) => rank(x) - rank(y))[0] };
          }
        }
      }
      if (!step) { this.engineRetry(key); return; }
      // A moment to see it coming.
      await new Promise((res) => setTimeout(res, 250));
      if (this.stopped || this.engineKey !== key) return;
      this.engineSentAt = Date.now();
      const sent = await this.sendStep(step);
      if (!sent && this.engineKey === key) this.engineRetry(key);
    }

    /** Try this step again soon (a send that failed or was refused), a few times. */
    engineRetry(key) {
      this.engineTries = this.engineTriesKey === key ? (this.engineTries || 0) + 1 : 1;
      this.engineTriesKey = key;
      if (this.engineTries > 5) return;
      setTimeout(() => {
        if (this.stopped || this.engineKey !== key) return;
        this.engineKey = null;
        this.refresh();
      }, 600 * this.engineTries);
    }

    /**
     * Every few seconds, while Kairos plays on this page: read the game again if nothing came for a
     * while (a missed update would leave its turn waiting), and start a step nobody started.
     */
    engineWatch() {
      if (this.stopped || this.online.row.status !== 'playing') return;
      const r = this.online.row;
      const mine = this.me;
      if (!mine || !(r.engines || []).some((lv, i) => lv != null && (i >> 1) === mine.side)) return;
      if (Date.now() - (this.lastRowAt || 0) > 8000) { this.lastRowAt = Date.now(); this.refresh(); return; }
      if (!this.engineActs || this.engineThinking || this.hbBusy) return;
      if (this.engineKey !== this.engineStepKey()) { this.maybeEngine(); return; }
      // Sent, but the game hasn't moved on: read it again and take the step anew if it is still ours.
      if (this.engineSentAt && Date.now() - this.engineSentAt > 6000) {
        this.engineSentAt = 0;
        this.engineKey = null;
        this.refresh();
      }
    }

    // ---- the panel
    render() {
      super.render();
      const d = this.dom, o = this.online;
      if (!d.room || !this.hbKey) return; // the first renders, from the constructors
      const r = o.row;
      this.renderTeams();
      if (!d.hb) {
        d.hb = el('div', { class: 'vr-hb' });
        d.status.after(d.hb);
      }
      d.claim.classList.add('hidden');
      d.resign.classList.toggle('hidden', !(r.status === 'playing' && this.me));
      // A move shown for confirming lasts only while it is still this player's hand step.
      if (this.pendingMove && !(r.status === 'playing' && !this.over && this.actsNow && this.turnPhase === 'hand')) this.unstage();
      // The table's render drew the turn so far: the move waiting for its confirm goes on top.
      if (this.pendingMove) { try { this.board.setState(R.applyMove(this.hbState, this.pendingMove)); } catch { /* as drawn */ } }
      if (r.status !== 'playing' || this.over) { d.hb.replaceChildren(); d.hb.classList.add('hidden'); this.paintOverlay(); return; }
      d.hb.classList.remove('hidden');
      const a = this.acting;
      const side = a.side;
      const who = seatName(r, a.seat);
      const name = this.hbDraft && this.hbDraft.name;
      const board = (l, v) => R.boardName(this.committed, l, v);
      const named = name ? `${GLYPH[name.k] || ''} ${cap(pieceName(name.k))} on ${board(name.l, name.v)}` : '';
      const ph = this.turnPhase;
      let text, actions = [];
      if (this.viewAt != null) text = 'Looking back. Click the board or press End for the game.';
      else if (this.actsNow && ph === 'hand' && this.pendingMove) {
        let mt = '';
        try { mt = R.moveText(this.hbState, this.pendingMove, textOpts(this.hbState)); } catch { /* no text */ }
        text = `Play ${mt || 'this move'}?`;
        actions.push(el('button', { class: 'btn sm primary', type: 'button', text: 'Confirm', title: 'Enter', onclick: () => this.confirmMove() }),
          el('button', { class: 'btn sm', type: 'button', text: 'Cancel', title: 'Escape', onclick: () => this.clear() }));
      } else if (this.actsNow && ph === 'hand') text = `Move a ${pieceName(name.k)} from ${board(name.l, name.v)}.`;
      else if (this.actsNow) {
        const pn = this.pendingName;
        if (pn) {
          text = `Name the ${pieceName(pn.k)} on ${board(pn.l, pn.v)}?`;
          actions.push(...this.kinds(pn.l, pn.v).map((k) => el('button', {
            class: 'btn sm vr-hb-kind' + (k === pn.k ? ' on' : ''), type: 'button', title: cap(pieceName(k)), text: GLYPH[k] || k,
            onclick: () => { this.pendingName = { ...pn, k }; this.render(); },
          })), el('button', { class: 'btn sm primary', type: 'button', text: 'Name it', title: 'Enter', onclick: () => this.confirmName() }),
          el('button', { class: 'btn sm', type: 'button', text: 'Cancel', onclick: () => this.clear() }));
        } else text = ph === 'choose' ? 'No board must move. Name a piece on another board, or end the turn.' : 'Click a piece to name its kind on that board.';
        if (ph === 'choose' && !pn) actions.push(el('button', { class: 'btn sm primary', type: 'button', text: 'End turn', onclick: () => this.endTurn() }));
      } else if (this.engineActs) text = a.role === 'hand' ? `Kairos is moving the ${named}…` : 'Kairos is choosing a piece…';
      else text = a.role === 'hand' ? `${who} (${side ? 'Black' : 'White'} hand) moves the ${named}.` : `${who} (${side ? 'Black' : 'White'} brain) is choosing a piece.`;
      const named2 = name && !(this.actsNow && ph === 'hand') ? el('div', { class: 'vr-hb-named', text: `Named: ${named}` }) : null;
      d.hb.replaceChildren(...[el('div', { class: 'vr-hb-text', text }), named2, actions.length ? el('div', { class: 'vr-hb-actions' }, ...actions) : null].filter(Boolean));
      if (this.me && this.me.side === side && !this.engineActs) d.status.textContent = this.actsNow ? 'Your step' : 'Your teammate\'s step';
      this.paintOverlay();
    }

    /** The teams' bars: each side's brain and hand, and the side's clock (the base tick updates it). */
    renderTeams() {
      const r = this.online.row, d = this.dom;
      const a = this.acting;
      const bars = [0, 1].map((side) => {
        const seatRow = (i) => el('div', { class: 'vr-hb-seat' + (this.online.seat === i ? ' me' : '') + (a && a.seat === i ? ' acting' : '') },
          el('span', { class: 'vr-hb-role muted', text: i % 2 ? 'Hand' : 'Brain' }),
          el('span', { class: 'pname', text: seatName(r, i) + (this.online.seat === i ? ' (you)' : '') }));
        return el('div', { class: 'player-bar vr-bar vr-hb-team' + (r.status === 'playing' && r.to_move === side ? ' running' : '') },
          el('span', { class: 'side-dot', style: `background:${side ? '#202020' : '#f0f0f0'}` }),
          el('div', { class: 'vr-hb-seats' }, seatRow(side * 2), seatRow(side * 2 + 1)),
          this.rec.clocks ? el('span', { class: 'clock', text: '' }) : null);
      });
      d.bars.replaceChildren(...bars);
      this.tick();
    }

    /** The named board and pieces, the hand's selection, the brain's choice. */
    paintOverlay() {
      const o = { ...(this.board.vo || {}) };
      const name = this.hbDraft && this.hbDraft.name;
      const hl = [];
      const mark = (l, v, k, side) => {
        const b = R.boardAt(this.hbState, l, v);
        if (!b) return;
        const w = this.committed.rs.width;
        b.sq.forEach((pc, i) => { if (pc && pc.k === k && pc.s === side) hl.push([l, v, i % w, (i - (i % w)) / w]); });
      };
      if (!this.over && this.online.row.status === 'playing') {
        const side = R.toMove(this.committed);
        if (name) { mark(name.l, name.v, name.k, side); o.must = new Set([name.l]); o.may = new Set(); }
        else if (this.pendingName) { const pn = this.pendingName; mark(pn.l, pn.v, pn.k, side); }
        if (this.actsNow && this.turnPhase === 'hand' && this.selected && !this.pendingMove) {
          o.selected = this.selected;
          o.targets = this.handMovesAt(this.selected).map((m) => m.to);
        }
        // The turn's moves so far.
        o.draft = this.draft.map((x) => x.step);
      }
      o.hl = hl;
      this.board.setOverlay(o);
    }

    // ---- the room
    renderRoom() {
      const o = this.online, r = o.row;
      const owner = r.owner === o.me;
      const roles = H.ROLES;
      const filled = (i) => r.players[i] != null || !!(r.engines && r.engines[i]);
      const swapFrom = this.swapFrom;
      const rows = roles.map((s, i) => {
        const me = r.players[i] === o.me;
        const lv = r.engines && r.engines[i];
        const actions = [];
        if (!filled(i)) {
          actions.push(el('button', { class: 'btn sm', type: 'button', text: o.seat >= 0 ? 'Move here' : 'Sit here', onclick: () => this.page.onlinePlay.join(r.id, i).then((ok) => ok && this.refresh()) }));
          const mate = i % 2 ? i - 1 : i + 1;
          if (owner && !(r.engines && r.engines[mate])) actions.push(el('button', { class: 'btn sm', type: 'button', text: 'Add Kairos', onclick: () => this.seatKairos(i, DEFAULT_LEVEL) }));
        }
        if (lv && owner) {
          const sel = el('select', { class: 'vr-hb-level', 'aria-label': 'Kairos level', onchange: (e) => this.seatKairos(i, Number(e.target.value)) },
            LEVELS.map((n) => el('option', { value: n, text: `Level ${n}`, selected: n === lv })));
          actions.push(sel, el('button', { class: 'btn sm', type: 'button', text: 'Remove', onclick: () => this.seatKairos(i, null) }));
        }
        if (owner) {
          actions.push(el('button', {
            class: 'btn sm' + (swapFrom === i ? ' primary' : ''), type: 'button', title: swapFrom == null ? 'Swap this seat with another' : swapFrom === i ? 'Cancel the swap' : 'Swap with the chosen seat',
            text: swapFrom == null ? 'Swap' : swapFrom === i ? 'Cancel' : 'Swap here',
            onclick: () => this.swapClick(i),
          }));
        }
        return el('div', { class: 'vr-room-seat' + (me ? ' me' : '') },
          el('i', { class: 'vr-dot', style: `background:${s.color}` }),
          el('span', { class: 'vr-room-seat-name', text: s.name }),
          el('span', { class: 'vr-room-player' + (filled(i) ? '' : ' muted'), text: seatName(r, i) + (me ? ' (you)' : '') }),
          el('span', { class: 'vr-room-seat-actions' }, ...actions));
      });
      const ready = roles.every((_, i) => filled(i)) && [0, 1].every((side) => r.players[side * 2] != null || r.players[side * 2 + 1] != null);
      const facts = [
        ['Start', r.start ? r.start.name.replace(/^Standard - /, '') : 'Standard'],
        ['Clock', r.base_ms ? `${r.base_ms / 60000} min + ${r.inc_ms / 1000} s per team${r.delay_ms ? `, ${r.delay_ms / 1000} s delay${r.tl_delay ? ' per active timeline' : ''}` : ''}` : 'Unlimited'],
        ['Game', 'Casual'],
        ['Room', r.private ? 'Private: only people with the link' : 'Open: listed in the lobby'],
      ];
      const taken = roles.filter((_, i) => filled(i)).length;
      const waiting = owner ? (ready ? 'Ready: start when everyone is in the right seat' : 'Fill every seat (each team needs a person), then start')
        : `Waiting for players (${taken} of 4), then for the room's creator to start`;
      this.dom.room.replaceChildren(
        el('div', { class: 'vr-room-head' }, el('b', { text: this.v.meta.name }), el('span', { class: 'muted', text: waiting })),
        el('dl', { class: 'vr-room-facts' }, facts.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
        ...rows,
        el('div', { class: 'vr-room-actions' },
          owner ? el('button', { class: 'btn sm primary', type: 'button', text: 'Start the game', disabled: !ready, onclick: () => this.start() }) : null,
          el('button', { class: 'btn sm', type: 'button', text: 'Copy link', onclick: () => navigator.clipboard.writeText(location.href).then(() => toast('Link copied'), () => toast(location.href)) }),
          o.seat >= 0 ? el('button', { class: 'btn sm', type: 'button', text: 'Leave', onclick: () => rpc('variant_leave', { p_id: r.id }).then(() => { location.hash = '#/variants'; }, report) }) : null));
    }

    async seatKairos(i, level) {
      try { await rpc('variant_hb_engine', { p_id: this.online.id, p_seat: i, p_level: level }); } catch (e) { report(e); }
      this.refresh();
    }

    async swapClick(i) {
      if (this.swapFrom == null) { this.swapFrom = i; this.render(); return; }
      const a = this.swapFrom;
      this.swapFrom = null;
      if (a === i) { this.render(); return; }
      try { await rpc('variant_hb_swap', { p_id: this.online.id, p_a: a, p_b: i }); } catch (e) { report(e); }
      this.refresh();
    }

    async start() {
      try { await rpc('variant_hb_start', { p_id: this.online.id }); } catch (e) { report(e); }
      this.refresh();
    }

    stop() {
      super.stop();
      clearInterval(this.engineTimer);
      if (this.engineThinking) this.app.engine.stop();
    }
  };
}
