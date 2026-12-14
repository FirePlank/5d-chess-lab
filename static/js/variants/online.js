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
import { account, profileHref } from '../account.js';

const CHAT_PRESETS = ['Hello', 'Good luck', 'Have fun!', 'You too!', 'Good game', 'Well played', 'Thank you', "I've got to go", 'Bye!'];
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
      el('p', { class: 'muted', text: 'Open rooms and games being played. Join a room, or create one with Play online on a variant above (rooms show in the home lobby too).' }),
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
    if (this.page.lobbyRooms) this.page.lobbyRooms(rooms); // the counts on the variants' cards
    if (!rooms.length) { this.lobbyEl.replaceChildren(el('p', { class: 'muted', text: 'No open rooms right now. Create one!' })); return; }
    this.lobbyEl.replaceChildren(...rooms.map((r) => {
      const v = this.lobbyNames[r.variant];
      const name = v ? v.meta.name : r.variant;
      const mode = v && v.meta.modes ? v.meta.modes.find((m) => m.id === r.mode) : null;
      const seats = v ? v.meta.roles || v.meta.room || v.ruleset.seats : [];
      const taken = r.taken.filter(Boolean).length;
      const open = r.status === 'open';
      return el('div', { class: 'vr-room-row' + (open ? '' : ' playing') },
        el('span', { class: 'vr-saved-name', text: name + (mode ? ` · ${mode.name}` : '') + (r.start ? ` · ${r.start.replace(/^Standard - /, '')}` : '') }),
        el('span', { class: 'vr-room-seats' }, seats.map((s, i) => el('i', { class: 'vr-dot' + (r.taken[i] ? '' : ' free'), style: `background:${r.taken[i] ? s.color : 'transparent'}; border-color:${s.color}`, title: `${s.name}: ${r.engines && r.engines[i] ? `Kairos · Level ${r.engines[i]}` : r.taken[i] ? (r.names[i] || 'Anonymous') : 'open'}` }))),
        el('span', { class: 'muted', text: r.base_ms ? `${r.base_ms / 60000}+${r.inc_ms / 1000}${r.delay_ms ? (r.tl_delay ? ` · ${r.delay_ms / 1000}s/TL` : ` d${r.delay_ms / 1000}`) : ''}` : 'Unlimited' }),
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
    // Bughouse: a board's link opens its match; a match under way shows the player's board.
    if (row.match) { location.hash = `#/variants/online/${row.match}`; return; }
    if (row.boards) {
      const { data: rows } = await c.from('variant_games').select('*').in('id', row.boards);
      if (!rows || rows.length !== 2) { this.deps.toast('That game is gone', { error: true }); location.hash = '#/variants'; return; }
      rows.sort((a, b) => a.board - b.board);
      const Bug = await bughouseTable(OnlineTable, this.deps);
      if (location.hash !== `#/variants/online/${id}`) return;
      this.page.game = new Bug(this.page, v, row, me, rows);
      return;
    }
    const Table = v.meta.roles ? await handBrainTable(OnlineTable, this.deps) : OnlineTable;
    if (location.hash !== `#/variants/online/${id}`) return;
    this.page.game = new Table(this.page, v, row, me, view);
  }
}

/** Kairos's seat in a game against it (two seats, one of them the engine's), or -1. */
function kairosSeat(row) {
  if (!row.engines || row.seats !== 2 || row.match || row.boards || row.variant === 'handbrain') return -1;
  return row.engines.findIndex((e, i) => e != null && row.players[i] == null);
}

let OnlineTableClass = null;
let HandBrainClass = null;
let BughouseClass = null;
/** Bughouse's table (bughouse.js), a subclass of the online table, loaded on first use. */
async function bughouseTable(OnlineTable, deps) {
  if (!BughouseClass) BughouseClass = (await import('./bughouse.js')).makeBughouseTable(OnlineTable, deps);
  return BughouseClass;
}
/** Hand and Brain's table (handbrain.js), a subclass of the online table, loaded on first use. */
async function handBrainTable(OnlineTable, deps) {
  if (!HandBrainClass) HandBrainClass = (await import('./handbrain.js')).makeHandBrainTable(OnlineTable, deps);
  return HandBrainClass;
}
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
      const rec = new.target.record(v, row, view);
      // A game against Kairos: its creator's page plays Kairos's seat (kairos-play.js's TableEngine).
      const k = kairosSeat(row);
      if (k >= 0 && seat >= 0 && row.owner === me) rec.engine = { seat: k, level: row.engines[k] };
      super(page, v, rec, {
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
      this.syncTeam();
      this.buildChat();
      this.loadChat();
    }

    /** Teams: be on the channel of this player's team (a seat taken or changed after loading too). */
    syncTeam() {
      const o = this.online;
      const seat = o.row.mode === 'teams' && o.seat >= 0 ? o.seat : -1;
      if (seat === this.teamSeat) return;
      this.teamSeat = seat;
      if (this.teamOff) { this.teamOff(); this.teamOff = null; }
      this.board.onMarks = null;
      this.board.setTeamMarks(null);
      // Your arrows and squares in your seat's colour, as your teammate sees them (Free-for-all: the usual purple).
      this.board.setMarkColor(seat >= 0 ? this.rs.seats[seat].color : null);
      if (seat >= 0) this.joinTeam();
    }

    /**
     * Teams: the teammate sees your arrows and ringed squares, and you theirs (as chess.com's),
     * on the team's private channel (its name from the server).
     */
    async joinTeam() {
      let r;
      const asked = this.teamSeat;
      try { r = await edge('variant_team', { id: this.online.id }); } catch (e) { return; }
      if (!r || !r.channel || this.stopped || this.teamSeat !== asked || r.seat !== asked) return;
      const mate = this.rs.teams.findIndex((t, s) => t === r.team && s !== this.online.seat);
      const send = () => { if (this.teamOff) this.teamOff.send('marks', { seat: this.online.seat, ...this.board.marksData() }); };
      this.teamOff = live(r.channel, {
        broadcast: {
          marks: (m) => { if (m && m.seat === mate) this.board.setTeamMarks(m, this.rs.seats[mate].color); },
          hello: (m) => { if (m && m.seat === mate) send(); }, // a teammate (re)joined: what we have
        },
        onSync: () => this.teamOff && this.teamOff.send('hello', { seat: this.online.seat }),
      });
      let t = null;
      this.board.onMarks = () => { clearTimeout(t); t = setTimeout(send, 60); };
    }

    /** The record of a game row (with this player's view of a hidden game). */
    static record(v, row, view) {
      return {
        variant: row.variant, mode: row.mode, online: row.id, start: row.start || null,
        names: this.names(v, row),
        tc: row.base_ms ? (row.tl_delay ? { base: row.base_ms, inc: row.inc_ms, delay: 0, delayPerTimeline: row.delay_ms || 0 } : { base: row.base_ms, inc: row.inc_ms, delay: row.delay_ms || 0 }) : null,
        turns: (view && view.turns ? view.turns : row.turns || []).slice(),
        clocks: row.clocks ? row.clocks.map(Number) : null,
        view: view && view.view ? view.view : null,
        date: Date.parse(row.created_at),
      };
    }

    static names(v, row) {
      return v.ruleset.seats.map((s, i) => row.names[i] || (row.players[i] ? s.name
        : row.engines && row.engines[i] != null ? `Kairos · Level ${row.engines[i]}` : 'Open seat'));
    }

    /** A game against Kairos: whether Kairos may play its turn now (the server has the record so far). */
    engineMayPlay() {
      const o = this.online, r = o.row;
      return o.pending == null && r.status === 'playing' && r.ply === this.rec.turns.length && r.to_move === this.seat;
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
      if (this.teamOff) { this.teamOff(); this.teamOff = null; }
      if (this.board) this.board.onMarks = null;
      if (this.accountOff) { this.accountOff(); this.accountOff = null; }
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
      // Bughouse: the room filled and started its boards: open the player's board.
      if (row.boards && !prev.boards && !this.bh) { this.page.onlinePlay.openOnline(row.id); return; }
      o.row = row;
      o.seat = row.players.indexOf(o.me);
      this.syncTeam();
      if (o.pending != null && (row.ply > o.pending || row.status !== 'playing')) o.pending = null;
      this.rec.names = this.constructor.names(this.v, row);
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
      if ((row.chat_count || 0) > this.chatSince || row.status !== prev.status) this.loadChat();
    }

    // ---- chat (as the standard games'): everyone's, the team's own (4-player Teams), the spectators'
    buildChat() {
      const d = this.dom;
      this.chatLines = [];
      this.chatSince = 0;
      this.chatRoom = null;
      d.chatTabs = el('div', { class: 'og-chat-tabs', role: 'tablist' });
      d.chatOn = el('input', { type: 'checkbox', 'aria-label': 'Chat on', onchange: (e) => { store('chatOn', e.target.checked); this.renderChat(); } });
      d.chatLog = el('div', { class: 'chat-log' });
      d.chatPresets = el('div', { class: 'chat-presets hidden' }, CHAT_PRESETS.map((t) => el('button', { type: 'button', text: t, onclick: () => this.say(t) })));
      d.chatInput = el('input', { class: 'input', maxlength: 140, autocomplete: 'off', placeholder: 'Please be nice!', oninput: () => d.chatErr.classList.add('hidden') });
      d.chatErr = el('p', { class: 'chat-error hidden' });
      d.chat = el('div', { class: 'panel og-chat vr-chat hidden' },
        el('div', { class: 'og-chat-head' }, d.chatTabs, el('label', { class: 'switch', title: 'Chat on or off' }, d.chatOn, el('span'))),
        d.chatLog, d.chatPresets, el('form', { class: 'chat-form', onsubmit: (e) => { e.preventDefault(); this.say(); } }, d.chatInput), d.chatErr);
      const side = this.page.root.querySelector('.vr-side');
      if (side) side.append(d.chat);
      this.accountOff = account.onChange ? account.onChange(() => this.renderChat()) : null;
    }

    async loadChat() {
      if (this.chatLoading || this.stopped || !this.dom.chat) return;
      this.chatLoading = true;
      try {
        const lines = await rpc('variant_chat', { p_id: this.chatId || this.online.id, p_since: 0 });
        this.chatLines = lines || [];
        this.chatSince = this.chatLines.reduce((m, c) => Math.max(m, c.idx + 1), (this.chatRow || this.online.row).chat_count || 0);
      } catch (e) { /* the chat stays as it was */ }
      this.chatLoading = false;
      this.renderChat();
    }

    /** The rooms this page shows: 'all', 'team' (4-player Teams), 'spec'. */
    chatRooms() {
      const o = this.online, r = o.row;
      if (o.seat < 0) return ['spec'];
      // Against Kairos: nobody to talk to while it plays; the spectators' chat once it is over.
      if (kairosSeat(r) >= 0) return r.status === 'over' && this.chatLines.some((c) => c.room === 'spec') ? ['spec'] : [];
      const rooms = ['all'];
      if ((r.mode === 'teams' && r.variant === 'four') || (r.variant === 'bughouse' && r.seats === 4)) rooms.push('team');
      if (r.status === 'over' && this.chatLines.some((c) => c.room === 'spec')) rooms.push('spec');
      return rooms;
    }

    /** Whether this room's players write freely (else the quick messages only: a guest is seated in a public game). */
    chatFree(room) {
      const r = this.online.row;
      if (r.private) return true;
      const seats = r.players.map((p, i) => i).filter((i) => r.players[i] != null);
      const team = (i) => (r.variant === 'bughouse' ? (i === 0 || i === 3 ? 0 : 1) : i % 2);
      const inRoom = room === 'team' ? seats.filter((i) => team(i) === team(this.online.seat)) : seats;
      return inRoom.every((i) => r.users[i] != null);
    }

    async say(preset) {
      const d = this.dom;
      const text = preset || d.chatInput.value.trim();
      if (!text) return;
      try {
        await rpc('variant_say', { p_id: this.chatId || this.online.id, p_room: this.shownRoom, p_text: text });
        if (!preset) d.chatInput.value = '';
        this.loadChat();
      } catch (e) {
        d.chatErr.textContent = e.message;
        d.chatErr.classList.remove('hidden');
        clearTimeout(this.chatErrTimer);
        this.chatErrTimer = setTimeout(() => d.chatErr.classList.add('hidden'), 10000);
      }
    }

    async reportLine(c) {
      const ok = await confirmDialog('Report this message?', { text: `“${c.message}” An admin will read it with the rest of this game's chat.`, ok: 'Report', danger: true });
      if (!ok) return;
      try {
        await rpc('variant_chat_report', { p_id: this.chatId || this.online.id, p_idx: c.idx });
        toast('Reported. Thank you.');
      } catch (e) { toast(e.message, { error: true }); }
    }

    /** A seat's name in the chat: the player's name, or the seat's (Black, Red, White brain...). */
    seatLabel(seat) {
      const r = this.online.row;
      const roles = this.v.meta.roles || this.v.meta.room || this.rs.seats;
      return r.names[seat] || (roles[seat] ? roles[seat].name : 'Player');
    }

    renderChat() {
      const d = this.dom;
      if (!d.chat || this.stopped) return;
      const r = this.chatRow || this.online.row;
      const rooms = this.chatRooms(); // the waiting room too: who sits where
      d.chat.classList.toggle('hidden', !rooms.length);
      if (!rooms.length) return;
      const room = rooms.includes(this.chatRoom) ? this.chatRoom : rooms[0];
      const switched = room !== this.shownRoom;
      this.shownRoom = room;
      const label = { all: rooms.includes('team') ? 'Everyone' : 'Chat', team: 'Team', spec: 'Spectators' };
      d.chatTabs.replaceChildren(...rooms.map((x) => el('button', {
        type: 'button', role: 'tab', class: 'og-chat-tab' + (x === room ? ' active' : ''), 'aria-selected': String(x === room), text: label[x],
        onclick: () => { this.chatRoom = x; this.renderChat(); },
      })));
      const on = store('chatOn') !== false;
      d.chatOn.checked = on;
      d.chat.classList.toggle('off', !on);
      let presets = false;
      if (room === 'spec') {
        d.chatInput.disabled = this.online.seat >= 0 || !account.profile;
        d.chatInput.placeholder = this.online.seat >= 0 ? 'Only spectators write here.' : account.profile ? 'Please be nice!' : 'Sign in to chat.';
      } else {
        const free = this.chatFree(room);
        presets = !free;
        d.chatInput.disabled = !free;
        d.chatInput.placeholder = free ? (room === 'team' ? 'Only your teammate reads this' : 'Please be nice!') : 'Quick messages only: a guest is playing.';
      }
      d.chatPresets.classList.toggle('hidden', !presets);
      if (switched) d.chatErr.classList.add('hidden');
      const box = d.chatLog;
      const atBottom = switched || box.scrollHeight - box.scrollTop - box.clientHeight < 8;
      if (!on) return;
      const roles = this.v.meta.roles || this.v.meta.room || this.rs.seats;
      const lines = this.chatLines.filter((c) => (room === 'team' ? c.room.startsWith('team') : c.room === room)).map((c) => {
        const who = c.mine ? 'You' : c.seat != null ? this.seatLabel(c.seat) : c.name || 'Someone';
        const dot = c.seat != null && roles[c.seat] ? el('i', { class: 'vr-dot', style: `background:${roles[c.seat].color}` }) : null;
        const name = c.user_id && !c.mine ? el('a', { class: 'chat-name', href: profileHref(c.user_id), text: who }) : el('b', { text: who });
        const flag = c.mine ? null : el('button', { type: 'button', class: 'chat-flag', title: 'Report this message', 'aria-label': 'Report this message', onclick: () => this.reportLine(c) });
        if (flag) flag.innerHTML = '<svg aria-hidden="true"><use href="#i-flag"/></svg>';
        return el('div', { class: 'chat-line' }, dot, name, ': ', c.message, flag);
      });
      box.replaceChildren(...(lines.length ? lines : [el('div', { class: 'chat-empty', text: 'No messages yet.' })]));
      if (atBottom) box.scrollTop = box.scrollHeight;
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
      const kairos = seat !== o.seat;
      edge('variant_turn', { id: o.id, ply, turn, think_ms: think }).then((r) => {
        if (r && r.error) {
          o.pending = null;
          if (r.error === 'illegal') toast(r.message || 'That turn is not possible', { error: true });
          else if (r.error === 'over') toast('The game is over');
          else if (kairos && this.engine) this.engine.played = null; // Kairos tries again on the record as it is
          this.refresh();
        } else if (this.engine && this.engine.seat != null) this.refresh(); // Kairos's turn next, or the player's
      }, (e) => { o.pending = null; report(e); if (kairos && this.engine) this.engine.played = null; this.refresh(); });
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

    /** Kairos resigns (it found no turn): its seat's event, from its creator's page. */
    leave(seat, how) {
      const o = this.online;
      if (how !== 'resign' || !this.engine || seat !== this.engine.seat) return;
      edge('variant_turn', { id: o.id, ply: o.row.ply, turn: { seat, event: 'resign' } }).then(() => this.refresh(), (e) => { report(e); this.refresh(); });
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
      if (r.status === 'playing' && r.ticking && r.to_move === s) ms -= Math.max(0, serverNow() - Date.parse(r.turn_started_at) - (r.turn_delay_ms ?? r.delay_ms ?? 0));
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
      // While the room fills it is the panel: no status, timelines or (empty) move list under it.
      for (const x of [d.status, d.tl, d.moves, d.nav]) x.classList.toggle('vr-room-off', open);
      d.bars.classList.toggle('hidden', open && !!this.v.meta.room); // Bughouse: the room lists the four seats
      // Phones: a small board while the room fills, so its seats come first.
      const game = this.page.root.querySelector('.vr-game');
      if (game) game.classList.toggle('vr-waiting', open);
      if (open) this.renderRoom();
      // As the standard game's: only once the turn has a move (blindfolded, also for the peek).
      d.draft.classList.toggle('hidden', !this.myTurn || (!this.draft.length && !this.rec.blind));
      d.resign.classList.toggle('hidden', !(r.status === 'playing' && mine && this.committed.alive[o.seat]));
      d.claim.classList.toggle('hidden', !(r.status === 'playing' && mine && R.canClaim(this.committed, o.seat)));
      d.drawBtn.classList.add('hidden');
      // The finished game on the analysis board (a hidden game once its record is revealed).
      d.newGame.classList.toggle('hidden', !(r.status === 'over' && this.rec.turns.length && (!this.hidden || this.revealed)));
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
      this.renderChat();
    }

    renderRoom() {
      const o = this.online, r = o.row, seats = this.v.meta.room || this.rs.seats;
      // Each seat a row: its colour, its role over who sits there, and Sit here when it is open.
      const rows = seats.map((s, i) => {
        const taken = r.players[i] != null, me = r.players[i] === o.me;
        return el('div', { class: 'vr-seat-card' + (me ? ' me' : '') + (taken ? '' : ' open') },
          el('i', { class: 'vr-dot', style: `background:${s.color}` }),
          el('div', { class: 'vr-seat-who' },
            el('span', { class: 'vr-seat-role', text: s.name + (s.team != null ? ` · team ${s.team === 0 ? 'A' : 'B'}` : '') }),
            el('span', { class: 'vr-seat-player', text: taken ? (r.names[i] || 'Guest') + (me ? ' (you)' : '') : 'Open seat' })),
          taken ? null : el('button', { class: 'btn sm primary', type: 'button', text: o.seat >= 0 ? 'Move here' : 'Sit here', onclick: () => this.page.onlinePlay.join(r.id, i).then((ok) => ok && this.refresh()) }));
      });
      const mode = this.v.meta.modes ? this.v.meta.modes.find((m) => m.id === r.mode) : null;
      const taken = r.players.filter((x) => x != null).length;
      // The room's settings on one line (the variant's name is the panel's title).
      const facts = [
        r.start ? r.start.name.replace(/^Standard - /, '') : 'Standard',
        mode ? mode.name : null,
        r.base_ms ? `${r.base_ms / 60000}+${r.inc_ms / 1000}${r.delay_ms ? ` · ${r.delay_ms / 1000}s${r.tl_delay ? '/TL' : ' delay'}` : ''}` : 'Unlimited',
        'Casual',
        r.private ? 'Private' : 'Open',
      ].filter(Boolean);
      this.dom.room.replaceChildren(
        el('div', { class: 'vr-room-head' }, el('b', { text: 'Waiting for players' }),
          el('span', { class: 'vr-room-count', text: `${taken} of ${seats.length}` })),
        el('div', { class: 'vr-room-bar' }, el('i', { style: `width:${(100 * taken) / seats.length}%` })),
        el('div', { class: 'vr-room-line muted', title: r.private ? 'Private: only people with the link' : 'Open: listed in the lobby', text: facts.join(' · ') }),
        el('div', { class: 'vr-seat-cards' }, ...rows),
        el('div', { class: 'vr-room-actions' },
          el('button', { class: 'btn sm', type: 'button', text: 'Copy link', onclick: () => navigator.clipboard.writeText(location.href).then(() => toast('Link copied'), () => toast(location.href)) }),
          o.seat >= 0 ? el('button', { class: 'btn sm', type: 'button', text: 'Leave', onclick: () => rpc('variant_leave', { p_id: r.id }).then(() => { location.hash = '#/variants'; }, report) }) : null));
    }
  };
}
