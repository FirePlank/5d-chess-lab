// Bughouse 5D's online table (variants/bughouse/ruleset.js): this player's board as any online
// game (the page's OnlineTable on that board's row), with the other board beside it in the panel:
// its players, clocks and hands, and its multiverse on a small board of its own. A spectator
// watches board 1 here and board 2 in the panel. The chat is the match room's (everyone's, and the
// team's: the partners talk across the boards). A piece the partner sends lands in the hand at
// once, a turn under way included.
import * as R from './core/rules.js';
import { replayBoard, handsKey, ROOM, partnerSeat, teamOf, PRESETS } from './bughouse/ruleset.js';
import { VariantBoard } from './board.js';
import { el } from '../util.js';
import { live, sb, serverNow } from '../net.js';
import { sounds } from '../sound.js';

const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛' };
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };

export function makeBughouseTable(OnlineTable, { toast, fmtClock, seatRot, resultText }) {
  return class BughouseTable extends OnlineTable {
    /** `room`: the match's row; `rows`: its two boards' rows, board 1 first. */
    constructor(page, v, room, me, rows) {
      const mine = rows.findIndex((r) => r.players.includes(me));
      const b = mine >= 0 ? mine : 0;
      rows[b]._other = rows[1 - b];
      super(page, v, rows[b], me, null);
      this.bh = { room, no: b, other: rows[1 - b], me };
      this.chatId = room.id;
      this.buildOther();
      this.roomOff = live(`variant:${room.id}`, {
        table: 'variant_games', filter: `id=eq.${room.id}`,
        onChange: (p) => { if (p.new && p.new.id) this.onRoom(p.new); },
      });
      const oid = rows[1 - b].id;
      this.otherOff = live(`variant:${oid}`, {
        table: 'variant_games', filter: `id=eq.${oid}`,
        onChange: (p) => { if (p.new && p.new.id) this.onOther(p.new); },
        onSync: () => this.refreshOther(),
      });
      // The partners' quick messages first (a guest in a public room has only these).
      this.dom.chatPresets.prepend(...PRESETS.map((t) => el('button', { type: 'button', class: 'bh-preset', text: t, onclick: () => this.say(t) })));
      this.loadChat();
      this.render();
    }

    static record(v, row, view) {
      const rec = super.record(v, row, view);
      rec.other = (row._other && row._other.turns) || [];
      return rec;
    }

    loadPositions(rec) {
      try {
        return replayBoard(this.rs, rec.turns, rec.other || []);
      } catch (e) {
        console.error(e);
        toast('This board\'s record could not be replayed: ' + e.message, { error: true, ms: 8000 });
        rec.turns = [];
        return [R.beginTurn(R.initialState(this.rs))];
      }
    }

    stop() {
      super.stop();
      if (this.roomOff) { this.roomOff(); this.roomOff = null; }
      if (this.otherOff) { this.otherOff(); this.otherOff = null; }
    }

    /** This player's seat in the room (board * 2 + colour), or -1. */
    get roomSeat() { return this.bh ? this.bh.room.players.indexOf(this.bh.me) : -1; }

    // ---- the server
    /** This board's record: replayed whole (a turn's hand depends on the other board's record). */
    syncTurns(turns) {
      const o = this.online;
      if (o.pending != null && turns.length <= o.pending) return;
      // With `sync` and `give`: the server's copy of this player's own turn replaces the page's.
      const key = (ts) => JSON.stringify(ts.map((t) => [t.seat, t.moves || null, t.event || null, t.sync ?? null, t.give || null]));
      if (key(turns) === key(this.rec.turns)) return;
      const before = this.committed;
      this.rec.turns = turns.slice();
      this.positions = this.loadPositions(this.rec);
      this.viewAt = null;
      this.afterSync(before);
    }

    async refreshOther() {
      const c = sb();
      if (!c || this.stopped || !this.bh) return;
      const { data } = await c.from('variant_games').select('*').eq('id', this.bh.other.id).maybeSingle();
      if (data) this.onOther(data, true);
    }

    /** The other board moved: its record (what it sent this board), its clocks, its end. */
    onOther(row, force = false) {
      const bh = this.bh;
      if (this.stopped || !bh) return;
      if (!force && Date.parse(row.updated_at) < Date.parse(bh.other.updated_at)) return;
      bh.other = row;
      const turns = row.turns || [];
      if (turns.length !== (this.rec.other || []).length) {
        this.rec.other = turns.slice();
        const before = this.committed;
        const was = handsKey(before);
        this.positions = this.loadPositions(this.rec);
        if (handsKey(this.committed) !== was) this.gotGift(before);
      }
      this.renderOther();
    }

    /** A piece arrived: into the hand, the turn under way kept (its moves played again on top). */
    gotGift(before) {
      const o = this.online;
      const steps = this.draft.map((d) => d.step);
      this.draft = [];
      let s = this.committed;
      try {
        for (const step of steps) {
          const s1 = R.applyMove(s, step);
          this.draft.push({ st: s1, step, text: R.moveText(s, step) });
          s = s1;
        }
      } catch (e) { this.draft = []; }
      const seat = o.seat;
      if (seat >= 0 && !this.over) {
        const a = before.vars.hands[seat], b = this.committed.vars.hands[seat];
        const got = Object.keys(b).filter((k) => b[k] > a[k]);
        if (got.length) {
          sounds.play('move');
          toast(`Your partner sent you ${got.map((k) => `a ${NAMES[k]}`).join(' and ')}`);
        }
      }
      this.board.setState(this.cur);
      this.render();
    }

    onRoom(row) {
      if (this.stopped || !this.bh) return;
      this.bh.room = row;
      if ((row.chat_count || 0) > this.chatSince) this.loadChat();
      this.render();
    }

    onRow(row, force) {
      super.onRow(row, force);
      if (this.bh) this.renderOther();
    }

    // ---- chat: the room's
    get chatRow() { return this.bh ? this.bh.room : this.online.row; }
    chatRooms() {
      if (!this.bh) return [];
      const r = this.bh.room;
      if (this.roomSeat < 0) return ['spec'];
      const rooms = ['all', 'team'];
      if (r.status === 'over' && this.chatLines.some((c) => c.room === 'spec')) rooms.push('spec');
      return rooms;
    }
    chatFree(room) {
      const r = this.bh.room;
      if (r.private) return true;
      const me = this.roomSeat;
      const seats = r.players.map((p, i) => i).filter((i) => r.players[i] != null);
      const inRoom = room === 'team' ? seats.filter((i) => ROOM[i].team === ROOM[me].team) : seats;
      return inRoom.every((i) => r.users[i] != null);
    }
    seatLabel(seat) {
      const r = this.bh ? this.bh.room : this.online.row;
      return r.names[seat] || (ROOM[seat] ? ROOM[seat].name : 'Player');
    }

    saveFinished() {} // a board's record replays only with the other's: not kept in this browser

    // ---- the clocks: both boards'
    otherClock(s) {
      const r = this.bh.other;
      if (!r.clocks) return null;
      let ms = Number(r.clocks[s]);
      if (r.status === 'playing' && r.ticking && r.to_move === s) ms -= Math.max(0, serverNow() - Date.parse(r.turn_started_at) - (r.turn_delay_ms ?? r.delay_ms ?? 0));
      return ms;
    }
    tick() {
      super.tick();
      const bh = this.bh, d = this.otherDom;
      if (!bh || !d) return;
      const r = bh.other;
      if (r.status !== 'playing' || !r.clocks || r.to_move == null) return;
      const c = d.bars[r.to_move] && d.bars[r.to_move].querySelector('.clock');
      const left = this.otherClock(r.to_move);
      if (c) { c.textContent = fmtClock(left); d.bars[r.to_move].classList.toggle('low', left < 20000); }
    }

    // ---- the other board, in the panel
    buildOther() {
      const d = this.otherDom = {};
      d.title = el('div', { class: 'vr-other-title' });
      d.barsEl = el('div', { class: 'vr-bars vr-other-bars' });
      d.canvas = el('canvas', { class: 'vr-other-canvas', 'aria-label': 'The other board' });
      d.result = el('div', { class: 'vr-other-result muted hidden' });
      // A small window in the corner of the board area (not the side panel, which it crowded),
      // shrinkable to its title and clocks.
      d.min = el('button', { class: 'vr-other-min', type: 'button', onclick: () => { localStorage.setItem('bhOtherMin', this.otherMin ? '' : '1'); this.showOtherMin(); } });
      d.box = el('div', { class: 'vr-other' }, el('div', { class: 'vr-other-head' }, d.title, d.min), el('div', { class: 'vr-other-area' }, d.canvas), d.barsEl, d.result);
      this.dom.canvas.parentElement.append(d.box);
      this.showOtherMin();
      this.otherBoard = new VariantBoard(d.canvas);
      this.otherBoard.onSquare = null;
      this.otherBoard.flatOnly = true; // the partner's small board stays flat
      this.otherBoard.onDragStart = () => false;
      // The partner sits at the other colour: the board turned their way.
      const seat = this.online.seat;
      this.otherBoard.setRotation(seat >= 0 ? seatRot(2, 1 - seat) : 0);
      this.renderOther(true);
    }

    get otherMin() { return !!localStorage.getItem('bhOtherMin'); }

    showOtherMin() {
      const d = this.otherDom, min = this.otherMin;
      d.box.classList.toggle('min', min);
      d.min.textContent = min ? '+' : '−';
      d.min.title = min ? 'Show the other board' : 'Shrink the other board';
      d.min.setAttribute('aria-label', d.min.title);
      if (!min && this.otherBoard) requestAnimationFrame(() => this.otherBoard.goPresent(false));
    }

    renderOther(first = false) {
      const bh = this.bh, d = this.otherDom;
      if (!bh || !d) return;
      const r = bh.other;
      // The other board's position (cached: the panel redraws often).
      const key = `${r.id}|${(r.turns || []).length}|${this.rec.turns.length}`;
      if (key !== this.otherKey) {
        try { this.otherSt = replayBoard(this.rs, r.turns || [], this.rec.turns).at(-1); } catch (e) { console.error(e); return; }
      }
      this.otherKey = key;
      const st = this.otherSt;
      const ob = 1 - bh.no; // the other board's number
      const me = this.roomSeat;
      const partner = me >= 0 ? partnerSeat(me) : -1;
      d.title.replaceChildren(el('b', { text: `Board ${ob + 1}` }),
        el('span', { class: 'muted', text: partner >= 0 ? ` · partner plays ${ROOM[partner].colour === 0 ? 'White' : 'Black'}` : '' }));
      d.bars = [0, 1].map((c) => {
        const rs = ob * 2 + c;
        const name = bh.room.names[rs] || r.names[c] || (c === 0 ? 'White' : 'Black');
        const hand = this.rs.hooks.hand(st, c);
        return el('div', { class: 'player-bar vr-bar' + (r.status === 'playing' && r.to_move === c ? ' running' : '') + (rs === partner ? ' me' : '') },
          el('span', { class: 'side-dot', style: `background:${c === 0 ? '#f0f0f0' : '#202020'}` }),
          el('span', { class: 'pname', text: name + (rs === partner ? ' (partner)' : '') }),
          el('span', { class: 'vr-team muted', text: teamOf(ob, c) === 0 ? 'A' : 'B' }),
          hand.length ? el('span', { class: 'vr-other-hand', title: 'In hand' }, hand.map(({ k, n }) => el('span', { class: 'vr-other-pc', style: `color:${c === 0 ? '#f4f4f0' : '#1c1c1c'}`, text: GLYPH[k] + (n > 1 ? n : '') }))) : null,
          r.clocks ? el('span', { class: 'clock', text: fmtClock(this.otherClock(c)) }) : null);
      });
      // The partner's bar last: their edge of the board (turned their way) is the bottom.
      const pc = partner >= 0 ? ROOM[partner].colour : 0;
      d.barsEl.replaceChildren(d.bars[1 - pc], d.bars[pc]);
      d.result.classList.toggle('hidden', r.status !== 'over');
      if (r.status === 'over' && r.result) d.result.textContent = `Board ${ob + 1}: ${resultText({ over: r.result, rs: this.rs }, [0, 1].map((c) => bh.room.names[ob * 2 + c] || (c === 0 ? 'White' : 'Black')))}`;
      const ob2 = this.otherBoard;
      ob2.setState(st);
      // Its last turn, as the standard board shows the last action (the board follows it).
      ob2.setOverlay({ last: (r.turns || []).filter((t) => t.moves).at(-1) || null });
      if (first) ob2.goPresent(false);
    }

    render() {
      super.render();
      const d = this.dom;
      if (!this.bh || !d.room) return;
      // A board's record replays only with the other's: no analysis board, and no draw offers.
      d.newGame.classList.add('hidden');
      const bh = this.bh;
      const me = this.roomSeat;
      const tag = el('span', { class: 'muted', text: ` · Board ${bh.no + 1}${me >= 0 ? `, team ${ROOM[me].team === 0 ? 'A' : 'B'}` : ''}` });
      d.title.insertBefore(tag, d.title.querySelector('.vr-help'));
      [...d.bars.children].forEach((b, c) => {
        const t = b.querySelector('.vr-bar') || b;
        if (!t.querySelector('.vr-team')) t.querySelector('.pname').after(el('span', { class: 'vr-team muted', text: teamOf(bh.no, c) === 0 ? 'A' : 'B' }));
      });
      const r = bh.room;
      if (r.status === 'over' && r.result) {
        const w = r.result.winners || [];
        d.result.textContent = r.result.reason === 'aborted' ? 'Aborted'
          : w.length ? `Team ${ROOM[w[0]].team === 0 ? 'A' : 'B'} wins (${w.map((s) => r.names[s] || ROOM[s].name).join(' & ')}) · ${this.resultText()}`
            : `Draw · ${this.resultText()}`;
        d.result.classList.remove('hidden');
      }
    }
  };
}
