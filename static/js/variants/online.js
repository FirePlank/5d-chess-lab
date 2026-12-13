// Online play of the rule variants (docs/design/rule_variants.md, section 4): the lobby of open
// rooms, the new-room dialog, and the online game table (a room until every seat is taken, then
// the game, this player playing their own seat). The `game` edge function checks every turn with
// the same rules core; the database (variant_games) keeps the record, the clocks and the seats.
// page.js hooks in through VariantsPage.onlinePlay; nothing here is specific to one variant.
import * as R from './core/rules.js';
import { stateFromView } from './core/view.js';
import { loadVariant } from './registry.js';
import { sounds } from '../sound.js';
import { el, store, confirmDialog } from '../util.js';
import { edge, rpc, query, live, sb, pid, tab, serverNow, syncClock, report } from '../net.js';

/** The Variants page's online part: `page` is the VariantsPage, `deps` what it shares (its Table). */
export class OnlineVariants {
  constructor(page, deps) {
    this.page = page;
    this.deps = deps;
  }

  /** The lobby: open rooms to join and games being played, kept current by realtime. */
  lobbySection(all) {
    this.lobbyNames = Object.fromEntries(all.map((v) => [v.id, v]));
    this.lobbyEl = el('div', { class: 'vr-rooms' }, el('p', { class: 'muted', text: 'Looking for rooms…' }));
    const load = () => this.loadLobby();
    let t = null;
    this.lobbyOff = live('variant-lobby', { table: 'variant_games', onSync: load, onChange: () => { clearTimeout(t); t = setTimeout(load, 300); } });
    return el('section', { class: 'vr-online panel' },
      el('h2', { text: 'Play online' }),
      el('p', { class: 'muted', text: 'Create an online game from a variant above, or join an open room. Each player plays their own seat from their own device.' }),
      this.lobbyEl);
  }

  stopLobby() {
    if (this.lobbyOff) { this.lobbyOff(); this.lobbyOff = null; }
  }

  async loadLobby() {
    if (!this.lobbyEl || !this.lobbyEl.isConnected) return;
    let rooms;
    try { rooms = await query('variant_rooms'); } catch (e) {
      this.lobbyEl.replaceChildren(el('p', { class: 'muted', text: e.network ? 'Online play is not reachable right now.' : e.message }));
      return;
    }
    if (!rooms.length) { this.lobbyEl.replaceChildren(el('p', { class: 'muted', text: 'No open rooms right now. Create one!' })); return; }
    this.lobbyEl.replaceChildren(...rooms.map((r) => {
      const v = this.lobbyNames[r.variant];
      const name = v ? v.meta.name : r.variant;
      const mode = v && v.meta.modes ? v.meta.modes.find((m) => m.id === r.mode) : null;
      const seats = v ? v.ruleset.seats : [];
      const taken = r.taken.filter(Boolean).length;
      const open = r.status === 'open';
      return el('div', { class: 'vr-room-row' + (open ? '' : ' playing') },
        el('span', { class: 'vr-saved-name', text: name + (mode ? ` · ${mode.name}` : '') + (r.start ? ` · ${r.start.replace(/^Standard - /, '')}` : '') }),
        el('span', { class: 'vr-room-seats' }, seats.map((s, i) => el('i', { class: 'vr-dot' + (r.taken[i] ? '' : ' free'), style: `background:${r.taken[i] ? s.color : 'transparent'}; border-color:${s.color}`, title: `${s.name}: ${r.taken[i] ? (r.names[i] || 'Anonymous') : 'open'}` }))),
        el('span', { class: 'muted', text: r.base_ms ? `${r.base_ms / 60000}+${r.inc_ms / 1000}` : 'Unlimited' }),
        el('span', { class: 'muted', text: open ? `${taken}/${r.seats} players` : `playing · turn ${r.ply}` }),
        open ? el('button', { class: 'btn sm primary', type: 'button', text: 'Join', onclick: () => this.join(r.id) })
          : el('a', { class: 'btn sm', href: `#/variants/online/${r.id}`, text: 'Watch' }));
    }));
  }

  async join(id, seat = null) {
    try {
      await rpc('variant_join', { p_tab: tab, p_id: id, p_seat: seat });
    } catch (e) { report(e); return false; }
    if (location.hash !== `#/variants/online/${id}`) location.hash = `#/variants/online/${id}`;
    return true;
  }

  /** The options of a new online game: mode, clock, seat, private. */
  async setupOnline(v) {
    const prev = store('variantOnlineSetup') || {};
    const modes = v.meta.modes || null;
    const mode = modes ? el('select', { class: 'input' }, modes.map((m) => el('option', { value: m.id, text: m.name, selected: prev.mode === m.id }))) : null;
    const minutes = el('select', { class: 'input' }, ['none', 1, 3, 5, 10, 15, 30, 60].map((x) => el('option', { value: x, text: x === 'none' ? 'Unlimited' : `${x} min`, selected: String(prev.minutes ?? 10) === String(x) })));
    const inc = el('select', { class: 'input' }, [0, 2, 5, 10, 20, 30].map((x) => el('option', { value: x, text: `+${x} s`, selected: String(prev.inc ?? 5) === String(x) })));
    const seat = el('select', { class: 'input' }, v.ruleset.seats.map((s, i) => el('option', { value: i, text: s.name, selected: i === 0 })));
    const priv = el('input', { type: 'checkbox', checked: !!prev.private });
    // Two players: any of the site's start positions this variant can be played from.
    const starts = v.ruleset.seats.length === 2 ? await this.deps.startPositions(v) : [];
    let startName = (prev.start && prev.start[v.id]) || 'Standard';
    if (!starts.some((p) => p.name === startName)) startName = 'Standard';
    const pickerRoot = el('div', { class: 'variant-selector vr-start' });
    if (starts.length > 1) new this.deps.VariantPicker(pickerRoot, { variants: starts, value: startName, onChange: (name) => { startName = name; } });
    const dlg = el('dialog', { class: 'modal vr-setup' },
      el('form', { method: 'dialog', class: 'modal-body' },
        el('h2', { class: 'panel-title', text: `${v.meta.name} online` }),
        starts.length > 1 ? el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Start position' }), pickerRoot) : null,
        mode ? el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Mode' }), mode) : null,
        el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Clock (per player)' }), el('div', { class: 'vr-row' }, minutes, inc)),
        el('div', { class: 'vr-field' }, el('span', { class: 'vr-label', text: 'Your seat' }), seat),
        el('label', { class: 'vr-row' }, priv, el('span', { text: 'Private (only players with the link can join)' })),
        el('div', { class: 'modal-actions' },
          el('button', { class: 'btn', value: 'cancel', type: 'submit', text: 'Cancel' }),
          el('button', { class: 'btn primary', value: 'go', type: 'submit', text: 'Create' }))));
    document.body.append(dlg);
    dlg.addEventListener('close', async () => {
      dlg.remove();
      if (dlg.returnValue !== 'go') return;
      store('variantOnlineSetup', { mode: mode ? mode.value : prev.mode, minutes: minutes.value, inc: inc.value, private: priv.checked, start: { ...(prev.start || {}), [v.id]: startName } });
      const sp = starts.find((p) => p.name === startName);
      const start = sp && sp.name !== 'Standard' ? { name: sp.name, text: sp.position } : undefined;
      const base = minutes.value === 'none' ? null : Number(minutes.value) * 60000;
      try {
        const r = await edge('variant_create', { variant: v.id, mode: mode ? mode.value : undefined, base_ms: base, inc_ms: base ? Number(inc.value) * 1000 : 0, private: priv.checked, seat: Number(seat.value), start });
        location.hash = `#/variants/online/${r.id}`;
      } catch (e) { report(e); }
    });
    dlg.showModal();
  }

  async openOnline(id) {
    if (this.page.game) { this.page.game.stop(); this.page.game = null; }
    this.stopLobby();
    this.page.root.replaceChildren(el('p', { class: 'muted vr-loading', text: 'Opening the game…' }));
    const c = sb();
    if (!c) { this.deps.toast('Online play is not available here', { error: true }); return; }
    const { data: row } = await c.from('variant_games').select('*').eq('id', id).maybeSingle();
    if (!row) { this.deps.toast('That game is gone', { error: true }); location.hash = '#/variants'; return; }
    const v = await loadVariant(row.variant);
    if (!v) { this.deps.toast('That variant could not be loaded', { error: true }); location.hash = '#/variants'; return; }
    const me = await pid;
    let view = null;
    if (row.hidden && row.status !== 'open') {
      try { view = await edge('variant_view', { id }); } catch (e) { report(e); }
    }
    if (location.hash !== `#/variants/online/${id}`) return; // left while loading
    this.page.root.replaceChildren();
    const OnlineTable = onlineTable(this.deps);
    this.page.game = new OnlineTable(this.page, v, row, me, view);
  }
}

let OnlineTableClass = null;
/** The online game table, a subclass of the page's hot-seat Table (made once, on first use). */
function onlineTable(deps) {
  if (!OnlineTableClass) OnlineTableClass = makeOnlineTable(deps);
  return OnlineTableClass;
}

function makeOnlineTable({ Table, toast, resultText, fmtClock, seatRot, SAVED, MAX_SAVED }) {
  /**
   * An online game of a rule variant (or its room, before every seat is taken): this player plays
   * their own seat only, the other seats' turns arrive by realtime, and every turn goes through the
   * `game` edge function, which checks it with the same rules core. Hidden information (Fog of war):
   * the page holds only this player's view (core/view.js) until the end reveals the record.
   */
  return class OnlineTable extends Table {
    constructor(page, v, row, me, view) {
      const seat = row.players.indexOf(me);
      super(page, v, OnlineTable.record(v, row, view), {
        live: true,
        online: { id: row.id, row, me, seat, pending: null, viewPly: view ? view.ply : null },
      });
      this.revealed = row.status === 'over';
      const d = this.dom;
      d.room = el('div', { class: 'vr-room hidden' });
      d.bars.after(d.room);
      this.off = live(`variant:${row.id}`, {
        table: 'variant_games', filter: `id=eq.${row.id}`,
        onChange: (p) => { if (p.new && p.new.id) this.onRow(p.new); },
        onSync: () => this.refresh(),
      });
      syncClock();
      this.startTurn(false);
      this.render();
      this.board.goPresent();
      this.saveFinished();
    }

    /** The record of a game row (with this player's view of a hidden game). */
    static record(v, row, view) {
      return {
        variant: row.variant, mode: row.mode, online: row.id, start: row.start || null,
        names: OnlineTable.names(v, row),
        tc: row.base_ms ? { base: row.base_ms, inc: row.inc_ms } : null,
        turns: (view && view.turns ? view.turns : row.turns || []).slice(),
        clocks: row.clocks ? row.clocks.map(Number) : null,
        view: view && view.view ? view.view : null,
        date: Date.parse(row.created_at),
      };
    }

    static names(v, row) {
      return v.ruleset.seats.map((s, i) => row.names[i] || (row.players[i] ? s.name : 'Open seat'));
    }

    loadPositions(rec) {
      if (!rec.view) { this.viewVisible = null; return super.loadPositions(rec); }
      const { st, visible } = stateFromView(this.rs, rec.view);
      this.viewVisible = visible;
      return [st];
    }

    /** Whether this player may play now. */
    get myTurn() {
      const o = this.online;
      return o.row.status === 'playing' && !this.over && this.seat === o.seat && o.pending == null && this.viewAt == null;
    }

    stop() {
      super.stop();
      this.stopped = true;
      if (this.off) { this.off(); this.off = null; }
    }

    // ---- the server
    async refresh() {
      const c = sb();
      if (!c || this.stopped) return;
      const { data } = await c.from('variant_games').select('*').eq('id', this.online.id).maybeSingle();
      if (data) this.onRow(data, true);
    }

    async onRow(row, force = false) {
      const o = this.online;
      if (this.stopped) return;
      const prev = o.row;
      // Realtime may deliver an older row after a fresher read.
      if (!force && Date.parse(row.updated_at) < Date.parse(prev.updated_at)) return;
      o.row = row;
      o.seat = row.players.indexOf(o.me);
      if (o.pending != null && (row.ply > o.pending || row.status !== 'playing')) o.pending = null;
      this.rec.names = OnlineTable.names(this.v, row);
      this.rec.clocks = row.clocks ? row.clocks.map(Number) : null;
      if (row.status !== 'open') {
        if (this.hidden && !this.revealed) {
          if (force || row.ply !== o.viewPly || row.status !== prev.status) await this.loadView();
        } else {
          this.syncTurns(row.turns || []);
        }
      }
      if (prev.status !== row.status) {
        if (row.status === 'playing') { sounds.play('move'); toast('The game starts'); }
        if (row.status === 'over') sounds.play('end');
        this.startTurn(false);
      }
      this.saveFinished();
      this.render();
    }

    /** Hidden information: this player's view, or the whole record once the game is over. */
    async loadView() {
      const o = this.online;
      let r;
      try { r = await edge('variant_view', { id: o.id }); } catch (e) { return; }
      if (!r || r.error || this.stopped) return;
      o.viewPly = r.ply;
      const before = this.committed;
      this.rec.turns = r.turns.slice();
      this.rec.view = r.view || null;
      if (!r.view) this.revealed = true;
      this.positions = this.loadPositions(this.rec);
      this.afterSync(before);
    }

    /** The record as the server has it: new turns are played on, anything else is replayed. */
    syncTurns(turns) {
      const o = this.online;
      const local = this.rec.turns;
      if (o.pending != null && turns.length <= o.pending) return; // this player's turn is on its way
      const key = (t) => JSON.stringify([t.seat, t.moves || null, t.event || null]);
      let k = 0;
      while (k < local.length && k < turns.length && key(local[k]) === key(turns[k])) k++;
      if (k === local.length && turns.length === local.length) return;
      const before = this.committed;
      let replay = k < local.length;
      if (!replay) {
        try {
          for (const t of turns.slice(k)) { this.positions.push(R.playTurn(this.committed, t)); local.push(t); }
        } catch (e) { console.error(e); replay = true; }
      }
      if (replay) { this.rec.turns = turns.slice(); this.positions = this.loadPositions(this.rec); }
      this.viewAt = null;
      this.afterSync(before);
    }

    afterSync(before) {
      this.startTurn(this.committed !== before);
      if (before) this.announce(before, this.committed);
      this.board.setState(this.cur);
      this.render();
      this.board.goPresent();
    }

    startTurn(sound = true) {
      super.startTurn(sound);
      this.curtain = false;
      const o = this.online;
      if (o && o.seat >= 0 && this.board && !this.rotTouched) this.board.setRotation(seatRot(this.n, o.seat));
    }

    // ---- input: this player's seat only
    canDrag(p) { return this.myTurn && super.canDrag(p); }
    click(p) {
      if (!this.myTurn) { if (this.viewAt != null) this.go(null); return; }
      super.click(p);
    }
    submit() { if (this.myTurn) super.submit(); }

    finishTurn() {
      const o = this.online;
      const seat = this.seat;
      const turn = { seat, moves: this.draft.map((d) => R.stepRecord(d.step)) };
      const think = Math.round(performance.now() - this.turnStarted);
      const ply = o.row.ply;
      o.pending = ply;
      // Shown at once; the server's record replaces it if it differs. A hidden game's next view comes
      // from the server (the page can't play the turn on with what it doesn't see).
      this.rec.turns.push(turn);
      const st = this.cur;
      this.positions.push(st.over || this.hidden ? st : R.submitTurn(st, seat));
      this.afterCommit();
      edge('variant_turn', { id: o.id, ply, turn, think_ms: think }).then((r) => {
        if (r && r.error) {
          o.pending = null;
          if (r.error === 'illegal') toast(r.message || 'That turn is not possible', { error: true });
          else if (r.error === 'over') toast('The game is over');
          this.refresh();
        }
      }, (e) => { o.pending = null; report(e); this.refresh(); });
    }

    resign() {
      const o = this.online;
      if (o.row.status !== 'playing' || o.seat < 0 || !this.committed.alive[o.seat]) return;
      const others = this.n > 2 && !this.committed.teams;
      confirmDialog('Resign?', { text: others ? 'You are out; the others play on.' : '', ok: 'Resign', danger: true }).then((ok) => {
        if (ok) this.sendEvent('resign');
      });
    }

    claim() {
      if (R.canClaim(this.committed, this.online.seat)) this.sendEvent('claim');
    }

    draw() {}

    sendEvent(event) {
      const o = this.online;
      edge('variant_turn', { id: o.id, ply: o.row.ply, turn: { seat: o.seat, event } }).then((r) => {
        if (r && r.error) { if (r.error === 'illegal') toast(r.message, { error: true }); this.refresh(); }
      }, (e) => { report(e); this.refresh(); });
    }

    go(i) {
      if (this.hidden && !this.revealed) return; // a hidden game's past is the players' secret
      super.go(i);
    }

    // ---- the clocks: the server's
    clockOf(s) {
      const r = this.online.row;
      if (!r.clocks) return null;
      let ms = Number(r.clocks[s]);
      if (r.status === 'playing' && r.ticking && r.to_move === s) ms -= Math.max(0, serverNow() - Date.parse(r.turn_started_at));
      return ms;
    }
    chargeClock() {}
    saveCurrent() {}
    finish() {}

    tick() {
      const r = this.online.row;
      if (!r || r.status !== 'playing' || !r.clocks || r.to_move == null) return;
      const s = r.to_move;
      const left = this.clockOf(s);
      const bar = this.dom.bars.children[s];
      const c = bar && bar.querySelector('.clock');
      if (c) { c.textContent = fmtClock(left); bar.classList.toggle('low', left < 20000); }
      // A flag past its grace: the server lets it fall (any page may ask; the sweep does too).
      if (r.ticking && left < -2200 && Date.now() - (this.checkedAt || 0) > 3000) {
        this.checkedAt = Date.now();
        query('variant_check', { p_id: r.id }).catch(() => {});
      }
    }

    /** A finished game joins this browser's saved variant games (once). */
    saveFinished() {
      const o = this.online, r = o.row;
      if (this.savedOnline || r.status !== 'over' || o.seat < 0 || (this.hidden && !this.revealed) || !this.rec.turns.length) return;
      this.savedOnline = true;
      const saved = store(SAVED) || [];
      if (saved.some((g) => g.online === r.id)) return;
      saved.push({
        variant: r.variant, mode: r.mode, names: this.rec.names, tc: this.rec.tc, online: r.id, over: true,
        turns: this.rec.turns.map((t) => (t.event ? { seat: t.seat, event: t.event } : { seat: t.seat, moves: t.moves })),
        result: this.resultText(), date: Date.parse(r.created_at) || Date.now(),
      });
      store(SAVED, saved.slice(-MAX_SAVED));
    }

    resultText() {
      const r = this.online.row;
      return r.result ? resultText({ over: r.result, rs: this.rs, scoring: !!r.result.points }, this.rec.names) : '';
    }

    // ---- the panel
    fog() {
      const o = this.online;
      if (o.row.status === 'over') return () => true;
      if (o.seat < 0) return () => false; // spectators of a hidden game see nothing until the end
      const own = this.rs.hooks.visibility(this.cur, o.seat);
      const vv = this.viewVisible;
      return (l, v, x, y) => { const a = vv ? vv(l, v, x, y) : null; return a == null ? own(l, v, x, y) : a; };
    }

    render() {
      super.render();
      const d = this.dom, o = this.online;
      if (!d.room) return; // the first render, from the table's constructor
      const r = o.row;
      const open = r.status === 'open';
      const mine = o.seat >= 0;
      d.room.classList.toggle('hidden', !open);
      if (open) this.renderRoom();
      d.draft.classList.toggle('hidden', !this.myTurn);
      d.resign.classList.toggle('hidden', !(r.status === 'playing' && mine && this.committed.alive[o.seat]));
      d.claim.classList.toggle('hidden', !(r.status === 'playing' && mine && R.canClaim(this.committed, o.seat)));
      d.drawBtn.classList.add('hidden');
      d.newGame.classList.add('hidden');
      [...d.bars.children].forEach((b, i) => {
        b.classList.toggle('me', i === o.seat);
        b.classList.toggle('running', r.status === 'playing' && i === r.to_move);
        const n = b.querySelector('.pname');
        if (n && i === o.seat) n.textContent = `${this.rec.names[i]} (you)`;
      });
      if (open) {
        d.status.textContent = `Waiting for players (${r.players.filter(Boolean).length}/${r.seats})`;
        d.status.style.color = '';
      } else if (r.status === 'playing' && this.viewAt == null) {
        const s = this.seat;
        d.status.textContent = o.pending != null ? 'Sending your turn…' : this.myTurn ? 'Your turn' : s != null ? `${this.rec.names[s]} to move` : '';
        // Seat colours read on the dark panel only with more than two players (White and Black don't).
        d.status.style.color = s != null && this.n > 2 ? this.rs.seats[s].color : '';
      } else if (r.status === 'over') {
        d.status.textContent = '';
      }
      d.result.classList.toggle('hidden', r.status !== 'over');
      if (r.status === 'over') d.result.textContent = this.resultText();
    }

    renderRoom() {
      const o = this.online, r = o.row, seats = this.rs.seats;
      const rows = seats.map((s, i) => {
        const taken = r.players[i] != null, me = r.players[i] === o.me;
        return el('div', { class: 'vr-room-seat' + (me ? ' me' : '') },
          el('i', { class: 'vr-dot', style: `background:${s.color}` }),
          el('span', { class: 'vr-room-seat-name', text: s.name }),
          el('span', { class: 'vr-room-player' + (taken ? '' : ' muted'), text: taken ? (r.names[i] || 'Guest') + (me ? ' (you)' : '') : 'Open' }),
          taken ? null : el('button', { class: 'btn sm', type: 'button', text: o.seat >= 0 ? 'Move here' : 'Sit here', onclick: () => this.page.onlinePlay.join(r.id, i).then((ok) => ok && this.refresh()) }));
      });
      this.dom.room.replaceChildren(
        el('div', { class: 'vr-room-head' }, el('b', { text: this.v.meta.name }), el('span', { class: 'muted', text: r.private ? 'Private room: share the link' : 'Open room: in the lobby' })),
        ...rows,
        el('div', { class: 'vr-room-actions' },
          el('button', { class: 'btn sm', type: 'button', text: 'Copy link', onclick: () => navigator.clipboard.writeText(location.href).then(() => toast('Link copied'), () => toast(location.href)) }),
          o.seat >= 0 ? el('button', { class: 'btn sm', type: 'button', text: 'Leave', onclick: () => rpc('variant_leave', { p_id: r.id }).then(() => { location.hash = '#/variants'; }, report) }) : null));
    }
  };
}
