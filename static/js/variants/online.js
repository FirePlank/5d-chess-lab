// Online play of the rule variants (docs/design/rule_variants.md, section 4): the lobby of open
// rooms, the new-room dialog, and the online game table (a room until every seat is taken, then
// the game, this player playing their own seat). The `game` edge function checks every turn with
// the same rules core; the database (variant_games) keeps the record, the clocks and the seats.
// page.js hooks in through VariantsPage.onlinePlay; nothing here is specific to one variant.
import * as R from './core/rules.js';
import { stateFromView } from './core/view.js';
import { loadVariant } from './registry.js';
import { rulesetOf } from './record-io.js';
import { roomPanel, roomFacts, seatCard } from './room-ui.js';
import { sounds } from '../sound.js';
import { el, svg, store, confirmDialog } from '../util.js';
import { account, profileHref } from '../account.js';
import { CHAT_PRESETS, mergeGiven, noticeText, takebackWait } from '../online.js'; // the standard game's chat: the same quick messages and notices
import { rowById, variantRows, edge, rpc, query, live, sb, pid, tab, serverNow, syncClock, report, setPresence, onConnection } from '../net.js';
import { gameView, setGameView } from '../prefs.js';
import { tcLabel, tcText, speed } from '../tc.js';
import { refreshChallenges } from '../header.js';
import { showRules } from './table.js';
import { variantPreview } from './previews.js';
import { enginePlays } from './engine.js';
import { address, goTo, shareUrl } from '../nav.js';

/** As the standard game (online.js): a block that just appeared ignores clicks this long. */
const GRACE_MS = 667;
/** Offer draw and Resign need a second click within this long. */
const CONFIRM_MS = 3000;
const samePoint = (a, b) => a && b && a.every((c, i) => c === b[i]);

/** A button that needs a second click within 3 s (the standard game's Resign and Offer draw). */
function confirmable(btn, fn) {
  btn.onclick = () => {
    if (btn.disabled) return;
    if (btn.classList.contains('confirming')) {
      btn.classList.remove('confirming');
      clearTimeout(btn.confirmTimer);
      fn();
    } else {
      btn.classList.add('confirming');
      btn.title = 'Click again to confirm';
      btn.confirmTimer = setTimeout(() => { btn.classList.remove('confirming'); btn.title = btn.dataset.title || ''; }, CONFIRM_MS);
    }
  };
  btn.dataset.title = btn.title;
}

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
          : el('a', { class: 'btn sm', href: `./variants/online/${r.id}`, text: 'Watch' }));
    }));
  }

  async join(id, seat = null) {
    try {
      await rpc('variant_join', { p_tab: tab, p_id: id, p_seat: seat });
    } catch (e) { report(e); return false; }
    if (address() !== `./variants/online/${id}`) goTo(`./variants/online/${id}`);
    return true;
  }

  async openOnline(id) {
    if (this.page.game) { this.page.game.stop(); this.page.game = null; }
    this.stopLobby();
    this.page.root.replaceChildren(el('p', { class: 'muted vr-loading', text: 'Opening the game…' }));
    const c = sb();
    if (!c) { this.deps.toast('Online play is not available here', { error: true }); return; }
    const { data: row } = await rowById('variant_games', id);
    if (!row) { this.deps.toast('That game is gone', { error: true }); goTo('./variants'); return; }
    const v = await loadVariant(row.variant);
    if (!v) { this.deps.toast('That variant could not be loaded', { error: true }); goTo('./variants'); return; }
    const me = await pid;
    let view = null;
    if (row.hidden && row.status !== 'open') {
      try { view = await edge('variant_view', { id }); } catch (e) { report(e); }
    }
    // Drawback 5D: the drawbacks this page may see (its player's, the revealed ones, all at the end).
    if (v.meta.drawbacks) {
      try { row._drawbacks = await edge('variant_drawbacks', { id }); } catch (e) { report(e); }
    }
    if (address() !== `./variants/online/${id}`) return; // left while loading
    this.page.root.replaceChildren();
    const OnlineTable = onlineTable(this.deps);
    // Bughouse: a board's link opens its match; a match under way shows the player's board.
    if (row.match) { goTo(`./variants/online/${row.match}`); return; }
    if (row.boards) {
      const { data: rows } = await variantRows(row.boards);
      if (!rows || rows.length !== 2) { this.deps.toast('That game is gone', { error: true }); goTo('./variants'); return; }
      rows.sort((a, b) => a.board - b.board);
      const Bug = await bughouseTable(OnlineTable, this.deps);
      if (address() !== `./variants/online/${id}`) return;
      this.page.game = new Bug(this.page, v, row, me, rows);
      return;
    }
    const Table = v.meta.roles ? await handBrainTable(OnlineTable, this.deps) : OnlineTable;
    if (address() !== `./variants/online/${id}`) return;
    this.page.game = new Table(this.page, v, row, me, view);
  }
}

/** Kairos's seat in a game against it (two seats, one of them the engine's), or -1. */
function kairosSeat(row) {
  if (!row.engines || row.seats !== 2 || row.match || row.boards || row.variant === 'handbrain') return -1;
  return row.engines.findIndex((e, i) => e != null && row.players[i] == null);
}

/** 4-player 5D: Kairos's seats ({seat: level}: empty seats the room's creator gave it), or null. */
function fourEngines(row) {
  if (row.variant !== 'four' || !row.engines) return null;
  const out = {};
  row.engines.forEach((e, i) => { if (e != null && row.players[i] == null) out[i] = e; });
  return Object.keys(out).length ? out : null;
}

/** After this long on Kairos's turn another player's page takes it over (the server's KAIROS_TAKEOVER_MS). */
const KAIROS_TAKEOVER_MS = 15_000;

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

export function makeOnlineTable({ Table, toast, resultText, fmtClock, seatRot }) {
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
      // 4 players: every player's page may run Kairos's seats (runsKairos says which, when).
      const fe = fourEngines(row);
      if (fe && seat >= 0) { const s0 = Number(Object.keys(fe)[0]); rec.engine = { seat: s0, level: fe[s0], levels: fe }; }
      // Blindfold (the game dialog's View, kept in this browser by game id): while you play.
      const gv = gameView(row.id);
      if (gv && gv.mode === 'blindfold' && seat >= 0 && row.status !== 'over') { rec.blind = true; rec.peeks = gv.peeks || 0; }
      super(page, v, rec, {
        live: true,
        online: { id: row.id, row, me, seat, pending: null, viewPly: view ? view.ply : null },
      });
      this.revealed = row.status === 'over';
      this.drawbackInfo = row._drawbacks || null;
      const d = this.dom;
      d.room = el('div', { class: 'vr-room hidden' });
      d.bars.after(d.room);
      this.revealAt = 0;
      this.buildStandard();
      // The players' and the watchers' pages on the game (the watcher count; whether the opponent
      // is still here after the game, for the rematch).
      this.off = live(`variant:${row.id}`, {
        table: 'variant_games', filter: `id=eq.${row.id}`, feed: row.feed || undefined,
        onChange: (p) => {
          if (p.new && p.new.id) this.onRow(p.new);
          else if (p.eventType === 'DELETE') this.roomGone();
        },
        onSync: () => this.refresh(),
        presence: { key: tab, state: { pid: me } },
        onPresence: (s) => this.onPresence(s),
      });
      syncClock();
      this.startTurn(false);
      this.render();
      this.board.goPresent();
      this.syncTeam();
      this.buildChat();
      this.loadChat();
      d.live.after(d.info);
      this.syncPresence();
      // As the standard game: leaving a game in progress asks first; the tab's title calls you
      // back when it is your move; the connection's state shows.
      this.onUnload = (e) => { if (!this.stopped && this.online.seat >= 0 && this.online.row.status === 'playing') e.preventDefault(); };
      window.addEventListener('beforeunload', this.onUnload);
      this.onVisible = () => this.flashTitle();
      document.addEventListener('visibilitychange', this.onVisible);
      this.offConnection = onConnection((on) => this.onConnection(on));
      this.metaTimer = setInterval(() => this.renderInfo(), 30000);
      this.render();
    }

    /**
     * The standard game's parts (index.html #side-game, online.js): Offer draw and Resign with a
     * second click, Abort, the draw offer's Accept/Decline, Rematch, the opponent's absence (claim
     * victory or call a draw), your own connection, and the game's info under the panel.
     */
    buildStandard() {
      const d = this.dom;
      const act = (icon, text, cls = '') => el('button', { class: 'ctrl-text ' + cls, type: 'button', title: text }, svg(icon), el('span', { text }));
      // The table's Draw and Resign, without its handlers (a dialog each): a second click instead.
      for (const k of ['drawBtn', 'resign']) { const b = d[k].cloneNode(true); d[k].replaceWith(b); d[k] = b; }
      d.drawBtn.querySelector('span').textContent = 'Offer draw';
      d.drawBtn.title = 'Offer draw';
      d.drawBtn.classList.add('vr-draw');
      confirmable(d.drawBtn, () => this.offerDraw());
      d.resign.title = 'Resign';
      confirmable(d.resign, () => this.resign());
      d.abort = act('i-x', 'Abort');
      d.abort.onclick = () => this.abort();
      d.rematch = act('i-redo', 'Rematch', 'vr-rematch');
      d.rematch.onclick = (e) => this.graced(e) || this.rematch();
      d.takeback = act('i-undo', 'Takeback');
      d.takeback.onclick = () => this.takeback();
      d.actions.prepend(d.takeback, d.drawBtn, d.abort, d.resign);
      d.newGame.before(d.rematch);
      const yes = el('button', { class: 'ctrl-text', type: 'button', title: 'Accept', onclick: (e) => this.graced(e) || this.answerDraw(true) }, svg('i-check'));
      const no = el('button', { class: 'ctrl-text', type: 'button', title: 'Decline', onclick: (e) => this.graced(e) || this.answerDraw(false) }, svg('i-x'));
      d.drawBar = el('div', { class: 'og-actions og-draw-offer vr-actions hidden' }, el('span', { class: 'og-draw-q', text: 'Accept draw offer?' }), yes, no);
      d.actions.after(d.drawBar);
      d.takebackBar = el('div', { class: 'og-actions og-draw-offer vr-actions hidden' }, el('span', { class: 'og-draw-q', text: 'Accept takeback?' }),
        el('button', { class: 'ctrl-text', type: 'button', title: 'Accept', onclick: (e) => this.graced(e) || this.answerTakeback(true) }, svg('i-check')),
        el('button', { class: 'ctrl-text', type: 'button', title: 'Decline', onclick: (e) => this.graced(e) || this.answerTakeback(false) }, svg('i-x')));
      d.actions.before(d.takebackBar);
      d.oppText = el('p');
      d.claimWin = el('button', { class: 'btn', type: 'button', text: 'Claim victory', onclick: () => this.claimAbsent(false) });
      d.claimDraw = el('button', { class: 'btn', type: 'button', text: 'Call a draw', onclick: () => this.claimAbsent(true) });
      d.claims = el('div', { class: 'og-claims hidden' }, d.claimWin, d.claimDraw);
      d.opp = el('div', { class: 'disconnect-status vr-opp hidden' }, d.oppText, d.claims);
      d.bars.after(d.opp);
      d.self = el('div', { class: 'self-disconnect vr-self hidden' });
      d.bars.before(d.self);
      d.ogMeta = el('div', { class: 'og-meta' });
      d.watchersN = el('span');
      d.watchers = el('div', { class: 'og-watchers hidden', title: 'Spectators' }, svg('i-eye'), d.watchersN);
      d.info = el('div', { class: 'panel og-info vr-info' }, d.ogMeta, d.watchers);
      // Blindfold's peeks are counted in this browser's record of the game, as the standard game's.
      d.peek.addEventListener('pointerdown', () => { if (this.rec.blind) setGameView(this.online.id, { mode: 'blindfold', peeks: this.rec.peeks || 0 }); this.renderInfo(); });
    }

    /** A game of two players on one board: the standard game's shape (draws, abort, rematch, claims). */
    get duel() {
      const r = this.online.row;
      return r.seats === 2 && !r.match && !r.boards && !this.v.meta.roles && !this.v.meta.room;
    }

    /** Kairos's seat in a game against it, or -1. */
    get kairos() { return kairosSeat(this.online.row); }

    /** The turns of this game (a game from a position: from where it started). */
    get played() { const r = this.online.row; return r.ply - (r.start_ply || 0); }

    /** A click on a block that only just appeared is ignored. */
    graced(e) {
      if (performance.now() - this.revealAt < GRACE_MS) { e.preventDefault(); return true; }
      return false;
    }

    // ---- the standard game's actions
    /** A player's call to the database, then the game read again. */
    act(fn, args = {}) {
      return rpc(fn, { p_id: this.online.id, ...args }).then(() => this.refresh(), (e) => { report(e); this.refresh(); });
    }

    drawOffered() {
      const o = this.online, r = o.row;
      return this.duel && r.status === 'playing' && o.seat >= 0 && r.draw_offer != null && r.draw_offer === 1 - o.seat;
    }

    /** Not against Kairos, not before the second turn, not with an offer open, and two turns after your last. */
    canOfferDraw() {
      const o = this.online, r = o.row;
      if (!this.duel || r.status !== 'playing' || o.seat < 0 || r.engines || r.draw_offer != null || this.played < 2) return false;
      const last = r.offer_plys ? r.offer_plys[o.seat] : null;
      return last == null || r.ply - last >= 2;
    }

    /** Takebacks, as the standard game's (online.js): in a game of two people, nothing hidden (the database's variant_takeback). */
    takebacks() {
      const o = this.online, r = o.row;
      return r.status === 'playing' && o.seat >= 0 && this.duel && !r.engines && !r.hidden;
    }
    takebackOffered() { return this.takebacks() && this.online.row.takeback_by === 1 - this.online.seat; }
    takebackAsked() { return this.takebacks() && this.online.row.takeback_by === this.online.seat; }
    canTakeback() {
      const o = this.online, r = o.row;
      return this.takebacks() && this.played >= 2 && r.takeback_by == null && o.pending == null && takebackWait(r, o.seat) === 0;
    }
    takeback() {
      if (this.takebackAsked()) this.act('variant_takeback', { p_yes: false });
      else if (this.canTakeback()) this.act('variant_takeback', { p_yes: true });
    }
    /** Accept (through the edge function, which replays the game to there) or decline the other player's request. */
    answerTakeback(accept) {
      if (!this.takebackOffered()) return;
      if (!accept) { this.act('variant_takeback', { p_yes: false }); return; }
      edge('variant_takeback', { id: this.online.id }).then(() => this.refresh(), (e) => { report(e); this.refresh(); });
    }

    /** Whether this player may give the other more time (the database's rule: variant_give_time). */
    canGiveTime() {
      const o = this.online, r = o.row;
      return r.status === 'playing' && o.seat >= 0 && this.duel && !r.engines && !!r.base_ms;
    }

    offerDraw() { if (this.canOfferDraw()) this.act('variant_offer_draw'); }

    /** Accept (the core's 'draw' event, through the edge function) or decline the other player's offer. */
    answerDraw(accept) {
      if (!this.drawOffered()) return;
      if (accept) this.sendEvent('draw'); else this.act('variant_decline_draw');
    }

    abort() {
      const o = this.online;
      if (o.row.status === 'playing' && o.seat >= 0 && this.duel && this.played <= 2) this.act('variant_abort');
    }

    claimAbsent(draw) { this.act('variant_claim', { p_draw: draw }); }

    async rematch() {
      const b = this.dom.rematch;
      if (b.disabled) return;
      b.disabled = true;
      try {
        const r = await rpc('variant_rematch', { p_tab: tab, p_id: this.online.id });
        if (r && r.id) this.goRematch(r.id); else this.refresh();
      } catch (e) {
        report(e);
        b.disabled = false;
      }
    }

    /** The rematch started: there, keeping this game's view (blindfold) with no peeks yet. */
    goRematch(id) {
      if (this.leftFor === id) return;
      this.leftFor = id;
      const view = gameView(this.online.id);
      if (view) setGameView(id, { mode: view.mode, peeks: 0 });
      sounds.play('start');
      goTo(`./variants/online/${id}`);
    }

    /** "You are watching this game" and the like, for a click that can't move (the standard game's). */
    blockedHint() {
      const o = this.online, r = o.row;
      if (o.seat < 0) toast('You are watching this game');
      else if (r.status !== 'playing') toast('The game is over');
      else if (this.viewAt != null) toast('Go to the latest position to move');
      else if (r.to_move === this.kairos) toast('Kairos is thinking…');
      else toast("It is your opponent's turn");
    }

    // ---- presence: the server's (claims), the channel's (watchers, the opponent after the game)
    /** Ping the server from this game's page while this player has a seat in it. */
    syncPresence() {
      const o = this.online;
      const want = !this.stopped && o.seat >= 0 && o.row.status !== 'open';
      if (want === !!this.pinging) return;
      this.pinging = want;
      setPresence(want ? 'vgame' : null, want ? o.id : null);
    }

    onPresence(state) {
      this.members = Object.values(state || {}).flat();
      this.here = new Set(this.members.map((m) => m.pid));
      if (!this.stopped) this.render();
    }

    /** The pages watching: on the game's channel, not a player's. */
    get watchers() {
      const players = this.online.row.players;
      return (this.members || []).filter((m) => !players.includes(m.pid)).length;
    }

    onConnection(on) {
      const o = this.online;
      if (this.stopped || o.seat < 0 || o.row.status !== 'playing') return;
      const self = this.dom.self;
      clearTimeout(this.selfTimer);
      if (!on) {
        self.textContent = 'You have disconnected.';
        self.className = 'self-disconnect vr-self lost';
      } else {
        this.refresh();
        if (!self.classList.contains('hidden')) {
          self.textContent = 'Reconnected.';
          self.className = 'self-disconnect vr-self';
          this.selfTimer = setTimeout(() => self.classList.add('hidden'), 2000);
        }
      }
      this.render();
    }

    /** The opponent's absence: a countdown to the claim, then Claim victory / Call a draw. */
    renderOpponent() {
      const d = this.dom, o = this.online, r = o.row;
      const opp = o.seat >= 0 && this.duel ? 1 - o.seat : null;
      const claimAt = opp != null && !r.engines && r.status === 'playing' && r.claim_at ? r.claim_at[opp] : null;
      this.oppClaimAt = claimAt;
      const lost = d.self.classList.contains('lost');
      d.opp.classList.toggle('hidden', !claimAt || lost);
      if (!claimAt || lost) return;
      const voluntary = r.claim_voluntary && r.claim_voluntary[opp];
      const lead = voluntary ? 'Opponent disconnected.' : 'Opponent lost connection.';
      let text = lead;
      let claimable = false;
      if (this.played >= 2) {
        const secs = Math.ceil((Date.parse(claimAt) - serverNow()) / 1000);
        if (secs > 0) text = `${lead} You can claim victory in ${secs} second${secs === 1 ? '' : 's'}.`;
        else { text = `${lead} You may claim victory, call a draw, or wait.`; claimable = true; }
      }
      d.oppText.textContent = text;
      d.claims.classList.toggle('hidden', !claimable);
    }

    // ---- the tab's title: YOUR MOVE while away on your turn, and one reminder after 20 s
    flashTitle() {
      const ours = !this.stopped && this.myTurn;
      if (!document.hidden || !ours) { this.restoreTitle(); return; }
      if (this.titleTimer) return;
      this.baseTitle = this.baseTitle || document.title;
      let on = false;
      this.titleTimer = setInterval(() => { on = !on; document.title = on ? 'YOUR MOVE' : this.baseTitle; }, 1500);
      if (this.online.row.ply >= 2) this.reminder = setTimeout(() => sounds.play('move'), 20000);
    }

    restoreTitle() {
      clearInterval(this.titleTimer);
      clearTimeout(this.reminder);
      this.titleTimer = null;
      if (this.baseTitle) document.title = this.baseTitle;
    }

    /** The game's info, as the standard #og-info: variant · speed and clock · Casual · Private; started; watchers. */
    renderInfo() {
      const d = this.dom, o = this.online, r = o.row;
      if (!d.ogMeta || this.stopped) return;
      const tc = { base_ms: r.base_ms, inc_ms: r.inc_ms, delay_ms: r.tl_delay ? 0 : r.delay_ms, tl_delay_ms: r.tl_delay ? r.delay_ms : 0 };
      const mins = Math.round((Date.now() - Date.parse(r.created_at)) / 60000);
      const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} minute${mins === 1 ? '' : 's'} ago` : `${Math.round(mins / 60)} h ago`;
      const mode = this.v.meta.modes ? this.v.meta.modes.find((m) => m.id === r.mode) : null;
      const view = o.seat >= 0 ? gameView(r.id) : null;
      const peeks = view && view.peeks ? ` · ${view.peeks} peek${view.peeks === 1 ? '' : 's'}` : '';
      d.ogMeta.replaceChildren(
        el('div', { class: 'og-meta-line' }, el('b', { text: this.v.meta.name }), mode ? ` · ${mode.name}` : '',
          r.start ? ` · ${r.start.name.replace(/^Standard - /, '')}` : '', ` · ${speed(tc)} ${tcLabel(tc)}`,
          this.kairos >= 0 ? ' · Against Kairos' : ' · Casual', r.private ? ' · Private' : '',
          view && view.mode === 'blindfold' ? ` · Blindfold${peeks}` : '', ' ',
          el('button', { class: 'vr-help', type: 'button', title: 'Rules', 'aria-label': 'Rules', text: '?', onclick: () => showRules(this.v) })),
        el('div', { class: 'og-meta-line muted', title: tcText(tc), text: `Started ${ago}` }));
      d.watchers.classList.toggle('hidden', !this.watchers);
      d.watchersN.textContent = this.watchers || '';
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
        ...(row._drawbacks && row._drawbacks.drawbacks ? { drawbacks: row._drawbacks.drawbacks.slice() } : {}),
      };
    }

    static names(v, row) {
      // Kairos as the standard game names it: its level below full strength.
      return v.ruleset.seats.map((s, i) => row.names[i] || (row.players[i] ? s.name
        : row.engines && row.engines[i] != null ? `Kairos${row.engines[i] < 8 ? ` · Level ${row.engines[i]}` : ''}` : 'Open seat'));
    }

    /** A game against Kairos: whether Kairos may play its turn now (the server has the record so far). */
    engineMayPlay() {
      const o = this.online, r = o.row;
      return o.pending == null && r.status === 'playing' && r.ply === this.rec.turns.length && r.to_move === this.seat && this.runsKairos(this.seat);
    }

    /**
     * Whether this page plays Kairos's seat `seat` now. In a game against Kairos its creator's page.
     * With four players its runner's: its teammate's in Teams when a person, else the room's
     * creator's (out of the game or not). When the runner is away (not on the game's page), the
     * first other player here takes over, in seat order from Kairos's teammate, once the turn has
     * waited KAIROS_TAKEOVER_MS (the server accepts it from then on); a timer redraws then.
     */
    runsKairos(seat) {
      const o = this.online, r = o.row;
      if (r.variant !== 'four') return r.owner === o.me;
      if (o.seat < 0) return false;
      const mateSeat = (seat + 2) % 4;
      const runner = r.mode === 'teams' && r.players[mateSeat] != null ? r.players[mateSeat] : r.owner;
      if (runner === o.me) return true;
      const here = this.here;
      if (!here || here.has(runner)) return false;
      const order = [mateSeat, 0, 1, 2, 3].map((i) => r.players[i]).filter((p) => p != null && p !== runner && here.has(p));
      if (order[0] !== o.me) return false;
      const wait = Date.parse(r.turn_started_at) + KAIROS_TAKEOVER_MS + 1000 - serverNow();
      if (wait > 0) {
        clearTimeout(this.takeoverTimer);
        this.takeoverTimer = setTimeout(() => { if (!this.stopped) this.render(); }, wait);
        return false;
      }
      return true;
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
      if (this.pinging) { this.pinging = false; setPresence(null); }
      this.restoreTitle();
      window.removeEventListener('beforeunload', this.onUnload);
      document.removeEventListener('visibilitychange', this.onVisible);
      if (this.offConnection) { this.offConnection(); this.offConnection = null; }
      clearInterval(this.metaTimer);
      clearTimeout(this.takeoverTimer);
      clearTimeout(this.selfTimer);
      if (this.off) { this.off(); this.off = null; }
      if (this.teamOff) { this.teamOff(); this.teamOff = null; }
      if (this.board) this.board.onMarks = null;
      if (this.accountOff) { this.accountOff(); this.accountOff = null; }
    }

    // ---- the server
    async refresh() {
      const c = sb();
      if (!c || this.stopped) return;
      const { data } = await rowById('variant_games', this.online.id);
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
      // 4 players: Kairos's seats as the room has them (its creator sets them before the start).
      if (this.engine && row.variant === 'four') {
        const fe = o.seat >= 0 ? fourEngines(row) : null;
        const e = this.engine;
        e.levels = fe || {};
        e.seat = fe ? Number(Object.keys(fe)[0]) : null;
        if (fe) e.level = fe[e.seat];
      }
      this.syncTeam();
      this.syncPresence();
      // The rematch started: both players go there (as the standard game's rematch_id).
      if (row.rematch_id && !prev.rematch_id && o.seat >= 0) { this.goRematch(row.rematch_id); return; }
      // The other player's draw offer: shown with a sound; its block ignores a click meant for the one before.
      if (o.seat >= 0 && ((row.draw_offer != null && row.draw_offer === 1 - o.seat && prev.draw_offer !== row.draw_offer)
        || (row.takeback_by != null && row.takeback_by === 1 - o.seat && prev.takeback_by !== row.takeback_by))) {
        this.revealAt = performance.now();
        sounds.play('start', { volume: 0.6 });
      }
      if (row.status === 'over' && prev.status !== 'over') { this.revealAt = performance.now(); this.rec.blind = false; }
      if (o.pending != null && (row.ply > o.pending || row.status !== 'playing' || (row.takebacks || 0) !== (prev.takebacks || 0))) o.pending = null;
      this.rec.names = this.constructor.names(this.v, row);
      this.rec.clocks = row.clocks ? row.clocks.map(Number) : null;
      if (row.status !== 'open') {
        if (this.hidden && !this.revealed) {
          if (force || row.ply !== o.viewPly || row.status !== prev.status) await this.loadView();
        } else {
          this.syncTurns(row.turns || []);
        }
      }
      // Drawback 5D: the game starts (dealt), ends (all shown) or a player revealed theirs.
      if (this.v.meta.drawbacks && (prev.status !== row.status || JSON.stringify(prev.settings) !== JSON.stringify(row.settings))) this.syncDrawbacks();
      if (prev.status !== row.status) {
        if (row.status === 'playing') { sounds.play(this.duel ? 'start' : 'move'); if (!this.duel) toast('The game starts'); }
        if (row.status === 'over') sounds.play('end');
        this.startTurn(false);
      }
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
      const lines = mergeGiven(this.chatLines.filter((c) => (room === 'team' ? c.room.startsWith('team') : c.room === room)), (c) => c.mine).map((c) => {
        // A notice (draw and rematch offers), in the standard chat's words.
        if (c.notice) return el('div', { class: 'chat-notice', text: noticeText(c, c.mine) });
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

    /** Drawback 5D: what the server lets this page see now; new drawbacks replay the record with them. */
    async syncDrawbacks(r = null) {
      if (!r) {
        try { r = await edge('variant_drawbacks', { id: this.online.id }); } catch (e) { return; }
      }
      if (!r || r.error || this.stopped) return;
      this.drawbackInfo = r;
      const known = JSON.stringify(this.rec.drawbacks || null), now = JSON.stringify(r.drawbacks || null);
      if (known !== now) {
        this.rec.drawbacks = r.drawbacks.slice();
        this.rs = rulesetOf(this.v, this.rec);
        this.positions = this.loadPositions(this.rec);
        this.viewAt = null;
        this.startTurn(false);
        this.board.setState(this.cur);
      }
      this.render();
    }

    /** Drawback 5D: show this player's drawback to the opponent (a notice in the chat says so). */
    async revealDrawback() {
      const ok = await confirmDialog('Reveal your drawback to your opponent? Spectators still won\'t see it until the end.', { ok: 'Reveal' });
      if (!ok || this.stopped) return;
      let r;
      try { r = await edge('variant_reveal', { id: this.online.id }); } catch (e) { report(e); return; }
      if (r && r.error) { toast(r.message || r.error, { error: true }); return; }
      this.syncDrawbacks(r);
      this.loadChat();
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
      this.keepLook();
      this.afterSync(before);
    }

    /**
     * A turn arrived while the player was stepping back through the game (a spectator, or a player
     * who is out): they stay where they are, and the live position follows only those who were on it.
     */
    keepLook() {
      if (this.viewAt != null && this.viewAt >= this.positions.length - 1) this.viewAt = null;
    }

    afterSync(before) {
      this.startTurn(this.committed !== before);
      if (before) this.announce(before, this.committed);
      this.board.setState(this.shown);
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
    /**
     * As the standard board: not your turn, a click on a piece shows where it could go; stepping
     * back (or a finished game), a click on your piece says why it can't move.
     */
    click(p) {
      if (this.myTurn) { super.click(p); return; }
      if (!p) { this.select(null); return; }
      const o = this.online, r = o.row;
      const pc = R.pieceAt(this.shown, ...p);
      if (this.viewAt != null || this.over || r.status !== 'playing' || this.curtain) {
        if (pc && pc.s >= 0 && (pc.s === o.seat || this.viewAt != null) && o.seat >= 0) this.blockedHint();
        this.select(null);
        return;
      }
      if (this.peekSel && samePoint(this.peekSel, p)) { this.select(null); return; }
      const moves = pc && pc.s >= 0 && !(this.hidden && !this.revealed) ? R.movesFrom(this.cur, pc.s, ...p) : [];
      this.select(null);
      if (moves.length) { this.peekSel = p; this.render(); return; }
      if (pc && pc.s === o.seat) this.blockedHint();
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
      edge('variant_turn', { id: o.id, ply, takebacks: o.row.takebacks || 0, turn, think_ms: think }).then((r) => {
        if (r && r.error) {
          o.pending = null;
          if (r.error === 'illegal') toast(r.message || 'That turn is not possible', { error: true });
          else if (r.error === 'over') toast('The game is over');
          else if (kairos && this.engine) this.engine.played = null; // Kairos tries again on the record as it is
          this.refresh();
        } else if (this.engine && this.engine.seat != null) this.refresh(); // Kairos's turn next, or the player's
      }, (e) => { o.pending = null; report(e); if (kairos && this.engine) this.engine.played = null; this.refresh(); });
    }

    /** Resign (its button asks for a second click, as the standard game's). */
    resign() {
      const o = this.online;
      if (o.row.status !== 'playing' || o.seat < 0 || !this.committed.alive[o.seat]) return;
      this.sendEvent('resign');
    }

    claim() {
      if (R.canClaim(this.committed, this.online.seat)) this.sendEvent('claim');
    }

    /** Kairos resigns (it found no turn): its seat's event, from its creator's page. */
    leave(seat, how) {
      const o = this.online;
      if (how !== 'resign' || !this.engine || this.engine.levels[seat] == null) return;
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
    /** Seat s's clock now, as the server runs it. */
    liveClock(s) {
      const r = this.online.row;
      if (!r.clocks) return null;
      let ms = Number(r.clocks[s]);
      if (r.status === 'playing' && r.ticking && r.to_move === s) ms -= Math.max(0, serverNow() - Date.parse(r.turn_started_at) - (r.turn_delay_ms ?? r.delay_ms ?? 0));
      return ms;
    }
    /** The clock shown: as it was at the turn shown (stepping back), else the live one. */
    clockOf(s) {
      const past = this.pastClocks();
      return past ? past[s] : this.liveClock(s);
    }

    /**
     * The clocks as they were at the turn shown, as the standard game's (lila's replay): each
     * seat's time when it last played by then (`clk`, its time after the turn), the start time
     * before; null at the live end.
     */
    pastClocks() {
      const r = this.online && this.online.row;
      if (!r || this.viewAt == null || !r.base_ms) return null;
      const out = Array.from({ length: this.n }, () => r.base_ms);
      for (const t of this.rec.turns.slice(0, this.viewAt)) if (t.clk != null && t.seat < this.n) out[t.seat] = Number(t.clk);
      return out;
    }

    /** The delay left in the running turn (5D's per active timeline), ms. */
    delayLeft(s) {
      const r = this.online.row;
      if (!(r.status === 'playing' && r.ticking && r.to_move === s)) return 0;
      return Math.max(0, (r.turn_delay_ms ?? 0) - (serverNow() - Date.parse(r.turn_started_at)));
    }

    /** The bars' clocks as the standard game's: running or delaying ("3 TL · 2.4s"), low time at an eighth of the start. */
    paintClocks() {
      const o = this.online, r = o.row;
      if (!r.clocks || !this.dom.bars) return;
      const past = this.pastClocks();
      [...this.dom.bars.children].forEach((child, s) => {
        const b = child.classList.contains('player-bar') ? child : child.querySelector('.player-bar');
        const c = b && b.querySelector('.clock');
        if (!c || s >= this.n) return;
        const ms = past ? past[s] : this.liveClock(s);
        const running = !past && r.status === 'playing' && r.ticking && r.to_move === s;
        const dl = running ? this.delayLeft(s) : 0;
        c.textContent = fmtClock(ms);
        const delay = b.querySelector('.clock-delay');
        if (delay) delay.textContent = dl > 0 ? `${r.tl_delay && r.delay_ms ? `${Math.round(r.turn_delay_ms / r.delay_ms)} TL · ` : ''}${(dl / 1000).toFixed(1)}s` : '';
        b.classList.toggle('running', running && dl <= 0);
        b.classList.toggle('delaying', running && dl > 0);
        b.classList.toggle('lowtime', ms < r.base_ms / 8);
        // Your clock below an eighth of the start: one sound a game.
        if (running && s === o.seat && !this.lowtimePlayed && ms < r.base_ms / 8 && r.base_ms >= 60000) {
          this.lowtimePlayed = true;
          sounds.play('end', { volume: 0.7 });
        }
      });
    }
    chargeClock() {}
    saveCurrent() {}
    finish() {}

    tick() {
      const r = this.online.row;
      if (!r || this.stopped) return;
      if (this.oppClaimAt) this.renderOpponent();
      if (r.status !== 'playing' || !r.clocks || r.to_move == null) return;
      this.paintClocks();
      // A flag past its grace: the server lets it fall (any page may ask; the sweep does too).
      const left = this.liveClock(r.to_move);
      if (r.ticking && left < -2200 && Date.now() - (this.checkedAt || 0) > 3000) {
        this.checkedAt = Date.now();
        query('variant_check', { p_id: r.id }).catch(() => {});
      }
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
      // What this player saw when the turn began (the server's view, else the rules' own); a turn
      // being built and not yet submitted reveals nothing more (the table's seen()).
      const own = this.rs.hooks.visibility(this.committed, o.seat);
      const vv = this.viewVisible;
      const atStart = (l, v, x, y) => { const a = vv ? vv(l, v, x, y) : null; return a == null ? own(l, v, x, y) : a; };
      return this.seen(this.cur, true, o.seat, atStart);
    }

    render() {
      super.render();
      const d = this.dom, o = this.online;
      if (!d.room) return; // the first render, from the table's constructor
      const r = o.row;
      const open = r.status === 'open';
      const mine = o.seat >= 0;
      // Two players: the room is the standard game's challenge ticket.
      const ticket = open && this.duel;
      d.room.classList.toggle('hidden', !open || ticket);
      this.showTicket(ticket);
      // While the room fills it is the panel: no status, timelines or (empty) move list under it.
      for (const x of [d.status, d.tl, d.moves, d.nav]) x.classList.toggle('vr-room-off', open);
      d.bars.classList.toggle('hidden', open && !ticket); // the room's seat cards list the players
      // Phones: a small board while the room fills, so its seats come first.
      const game = this.page.root.querySelector('.vr-game');
      if (game) game.classList.toggle('vr-waiting', open);
      if (open && !ticket) this.renderRoom();
      // As the standard game's: only once the turn has a move (blindfolded, also for the peek).
      d.draft.classList.toggle('hidden', !this.myTurn || (!this.draft.length && !this.rec.blind));
      // The standard game's actions: Offer draw, Abort until both sides have moved, then Resign;
      // the other player's draw offer in their place; Rematch at the end.
      const playing = r.status === 'playing', over = r.status === 'over';
      const offered = this.drawOffered();
      const early = this.duel && this.played < 2;
      d.actions.classList.toggle('hidden', offered);
      d.drawBar.classList.toggle('hidden', !offered);
      d.resign.classList.toggle('hidden', !(playing && mine && this.committed.alive[o.seat] && !early));
      d.abort.classList.toggle('hidden', !(playing && mine && early));
      d.claim.classList.toggle('hidden', !(playing && mine && R.canClaim(this.committed, o.seat)));
      d.drawBtn.classList.toggle('hidden', !(playing && mine && this.duel && !r.engines));
      d.drawBtn.disabled = !this.canOfferDraw();
      d.takebackBar.classList.toggle('hidden', !this.takebackOffered());
      d.takeback.classList.toggle('hidden', !this.takebacks());
      if (this.takebacks()) {
        const asked = this.takebackAsked(), wait = takebackWait(r, o.seat);
        d.takeback.classList.toggle('waiting', asked);
        d.takeback.querySelector('span').textContent = asked ? 'Cancel' : 'Takeback';
        d.takeback.title = asked ? 'Waiting for your opponent: click to cancel the takeback' : wait ? 'You can ask again in a moment' : 'Ask for a takeback';
        d.takeback.disabled = !(asked || this.canTakeback());
        clearTimeout(this.takebackTimer);
        if (wait) this.takebackTimer = setTimeout(() => { if (!this.stopped) this.render(); }, wait + 50);
      }
      const rematch = over && mine && this.duel && !this.leftFor;
      d.rematch.classList.toggle('hidden', !rematch);
      if (rematch) {
        const asked = !!(r.rematch && r.rematch[o.seat]), theirs = !!(r.rematch && r.rematch[1 - o.seat]);
        const gone = !r.engines && !!this.here && !this.here.has(r.players[1 - o.seat]);
        d.rematch.disabled = asked || (gone && !theirs) || !!r.rematch_id;
        d.rematch.classList.toggle('rematch-offered', theirs && !asked);
        d.rematch.title = asked ? 'Waiting for your opponent' : theirs ? 'Your opponent wants a rematch: accept' : gone ? 'Your opponent left' : 'Rematch';
      }
      // The finished game on the analysis board (a hidden game once its record is revealed).
      d.newGame.classList.toggle('hidden', !(r.status === 'over' && this.rec.turns.length && (!this.hidden || this.revealed)));
      d.review.classList.toggle('hidden', !(r.status === 'over' && this.rec.turns.length && (!this.hidden || this.revealed) && this.kairosPlays()));
      // The player bars as the standard game's: the name links to the profile, the seat to move
      // has the `tempo` mark, Kairos on the desktop app is "Native" (more than two players: your
      // own bar is lit too, standard having no such panel).
      const native = this.engine && this.engine.native;
      [...d.bars.children].forEach((child, i) => {
        const b = child.classList.contains('player-bar') ? child : child.querySelector('.player-bar');
        if (!b || i >= r.seats) return;
        b.classList.toggle('me', i === o.seat && !this.duel);
        b.classList.toggle('tempo', playing && i === r.to_move);
        const n = b.querySelector('.pname');
        if (n && n.tagName !== 'A') {
          // A guest is "You" or "Anonymous", as the standard game names them (two players).
          const guest = this.duel && r.players[i] && !r.names[i] ? (r.players[i] === o.me ? 'You' : 'Anonymous') : null;
          const a = el('a', { class: 'pname', text: guest || n.textContent });
          if (r.users && r.users[i]) a.href = profileHref(r.users[i]);
          if (i === this.kairos && native) a.append(' ', el('i', { class: 'engine-tech', text: 'Native', title: `${native.info.name}: Kairos on your computer` }));
          n.replaceWith(a);
        }
        const c = b.querySelector('.clock');
        if (c && !b.querySelector('.clock-delay')) c.before(el('span', { class: 'clock-delay' }));
        if (c && i !== o.seat && this.canGiveTime() && !b.querySelector('.give-time')) {
          c.before(el('button', { type: 'button', class: 'give-time', title: 'Give 15 seconds', 'aria-label': 'Give your opponent 15 seconds', onclick: () => { if (this.canGiveTime()) this.act('variant_give_time'); } }, svg('i-plus')));
        }
      });
      this.paintClocks();
      // The status line as the standard game's.
      d.title.classList.add('hidden');
      if (open) {
        d.status.textContent = `Waiting for players (${r.players.filter(Boolean).length}/${r.seats})`;
        d.status.style.color = '';
      } else if (playing) {
        const s = r.to_move;
        let text = '';
        if (s != null && (s === this.kairos || (r.engines && r.engines[s] != null && r.players[s] == null))) text = 'Kairos is thinking…'; // until the server has its turn
        else if (o.pending != null) text = 'Sending…';
        else if (mine && s === o.seat) text = 'Your move';
        else if (mine && this.n === 2) text = "Opponent's move";
        else if (s != null) text = `${mine ? this.rec.names[s] : this.rs.seats[s].name} to move`;
        d.status.textContent = text;
        // Seat colours read on the dark panel only with more than two players (White and Black don't).
        d.status.style.color = s != null && this.n > 2 && s !== o.seat ? this.rs.seats[s].color : '';
      } else {
        d.status.textContent = '';
        d.status.style.color = '';
      }
      d.status.classList.toggle('yours', playing && this.myTurn);
      d.spectating.classList.toggle('hidden', mine || r.status !== 'playing');
      this.renderOpponent();
      if (!mine || !playing) d.self.classList.add('hidden');
      else if (d.self.classList.contains('lost')) d.self.classList.remove('hidden');
      this.renderInfo();
      this.flashTitle();
      this.showResult(r.status === 'over' ? this.resultText() : '', r.result);
      this.renderChat();
    }

    /** As the standard list: a turn on its way to the server is shown faded until it is acknowledged. */
    renderMoves() {
      super.renderMoves();
      const o = this.online;
      if (!o || o.pending == null || !this.dom.moves) return;
      for (const m of [...this.dom.moves.querySelectorAll('.mv:not(.empty)')].slice(o.pending)) m.classList.add('pending');
    }

    // ---- a two-player room: the standard game's challenge ticket (index.html #challenge)
    showTicket(on) {
      const d = this.dom;
      const game = this.page.root.querySelector('.vr-game');
      if (game) game.classList.toggle('hidden', on);
      if (!on) { if (d.ticket) d.ticket.classList.add('hidden'); return; }
      if (!d.ticket) {
        d.ticketTitle = el('h1', { class: 'ticket-title' });
        d.ticketProps = el('p', { class: 'ticket-props' });
        d.ticketWait = el('p');
        d.ticketLink = el('span');
        d.ticketOwner = el('div', { class: 'ticket-owner' }, d.ticketWait,
          el('button', { class: 'copy-link', type: 'button', title: 'Copy link', onclick: () => this.copyLink() }, svg('i-copy'), d.ticketLink),
          el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => this.cancelRoom() }));
        d.ticketAccept = el('button', { class: 'btn primary', type: 'button', text: 'Accept', onclick: () => this.acceptRoom() });
        d.ticketDecline = el('button', { class: 'btn hidden', type: 'button', text: 'Decline', onclick: () => this.declineRoom() });
        d.ticketWhy = el('p', { class: 'ticket-reason hidden' });
        d.ticketVisitor = el('div', { class: 'ticket-visitor' }, el('div', { class: 'ticket-btns' }, d.ticketAccept, d.ticketDecline), d.ticketWhy);
        d.ticket = el('section', { class: 'challenge vr-challenge', 'aria-label': 'Challenge' },
          el('div', { class: 'ticket' }, el('div', { class: 'ticket-stub' }, variantPreview(this.v)),
            el('div', { class: 'ticket-main' }, d.ticketTitle, d.ticketProps, d.ticketOwner, d.ticketVisitor)));
        this.page.root.append(d.ticket);
      }
      d.ticket.classList.remove('hidden');
      const o = this.online, r = o.row;
      const owner = o.seat >= 0;
      const ownerSeat = r.players.findIndex((x) => x != null);
      const ownerName = ownerSeat >= 0 ? r.names[ownerSeat] : null;
      const free = r.players.findIndex((x) => x == null);
      const to = r.to_user ? r.to_name : null;
      d.ticketTitle.textContent = to ? (owner ? `Challenge to ${to}` : `Challenge from ${ownerName || 'Anonymous'}`) : owner ? 'Challenge a friend' : 'Open challenge';
      d.ticketWait.textContent = to ? `Waiting for ${to} to accept. They see your challenge at the top of every page; you can also send them this link:`
        : 'Send this link to your friend to play:';
      const tc = { base_ms: r.base_ms, inc_ms: r.inc_ms, delay_ms: r.tl_delay ? 0 : r.delay_ms, tl_delay_ms: r.tl_delay ? r.delay_ms : 0 };
      const side = owner ? o.seat : free;
      d.ticketProps.replaceChildren(...[
        el('span', { text: this.v.meta.name + (r.start ? ` · ${r.start.name.replace(/^Standard - /, '')}` : '') }), ' · ',
        el('span', { title: tcText(tc), text: `${speed(tc)} ${tcLabel(tc)}` }), ' · ', el('span', { text: 'Casual' }),
        side >= 0 ? ' · ' : null, side >= 0 ? el('span', { text: `You play ${this.rs.seats[side].name}` }) : null,
        !owner && ownerName ? el('span', { text: ` · from ${ownerName}` }) : null,
      ].filter((x) => x != null));
      if (!owner) d.ticketLink.textContent = '';
      else if (!d.ticketLink.dataset.copied) d.ticketLink.textContent = this.link();
      d.ticketOwner.classList.toggle('hidden', !owner);
      d.ticketVisitor.classList.toggle('hidden', owner);
      const me = account.profile && account.profile.user_id;
      const mineToTake = !r.to_user || me === r.to_user;
      d.ticketAccept.disabled = !mineToTake || !!this.accepting;
      d.ticketDecline.classList.toggle('hidden', !(r.to_user && mineToTake));
      d.ticketWhy.classList.toggle('hidden', mineToTake);
      if (!mineToTake) d.ticketWhy.textContent = `This challenge is for ${to}.`;
      // Accept from the header's challenges: accepted at once.
      if (!owner && sessionStorage.getItem('variantAccept') === r.id) {
        sessionStorage.removeItem('variantAccept');
        if (mineToTake) this.acceptRoom();
      }
    }

    link() { return shareUrl(`./variants/online/${this.online.id}`); }

    async copyLink() {
      const label = this.dom.ticketLink;
      try { await navigator.clipboard.writeText(this.link()); } catch (e) { toast(this.link()); return; }
      label.textContent = '✓ Copied';
      label.dataset.copied = '1';
      setTimeout(() => { delete label.dataset.copied; if (!this.stopped) label.textContent = this.link(); }, 1500);
    }

    cancelRoom() {
      this.cancelled = true;
      rpc('variant_leave', { p_id: this.online.id }).then(() => { goTo('./'); }, (e) => { this.cancelled = false; report(e); });
    }

    async acceptRoom() {
      if (this.accepting) return;
      this.accepting = true;
      this.dom.ticketAccept.disabled = true;
      const ok = await this.page.onlinePlay.join(this.online.id);
      if (ok) { refreshChallenges(); this.refresh(); }
      this.accepting = false;
      if (!this.stopped) this.render();
    }

    async declineRoom() {
      this.cancelled = true;
      try {
        await query('challenge_decline', { p_id: this.online.id });
        refreshChallenges();
        toast('Challenge declined.');
        goTo('./');
      } catch (e) { this.cancelled = false; report(e); }
    }

    /** The room went (its owner cancelled, the challenge was declined, or it expired). */
    roomGone() {
      const o = this.online, r = o.row;
      if (this.stopped || this.cancelled || r.status !== 'open') return;
      toast(o.seat >= 0 && r.to_user ? `${r.to_name} declined your challenge.` : 'The challenge was cancelled.');
      goTo('./');
    }

    renderRoom() {
      const o = this.online, r = o.row, seats = this.v.meta.room || this.rs.seats;
      // 4-player 5D: the room's creator can put Kairos in any open seat, then starts the game.
      const kairosRoom = this.v.id === 'four' && enginePlays(this.v.id, this.rs);
      const owner = r.owner === o.me;
      const level = (i) => (r.engines && r.players[i] == null ? r.engines[i] ?? null : null);
      // Rooms of four (4 players, Bughouse) wait for their creator's Start, who can swap seats first.
      const ownerStarts = this.v.id === 'four' || this.v.id === 'bughouse';
      const swapFrom = this.swapFrom;
      const card = (i) => {
        const s = seats[i], taken = r.players[i] != null, me = r.players[i] === o.me, lv = level(i);
        return seatCard({
          color: s.color, role: s.name, name: lv != null ? 'Kairos' : r.names[i] || 'Guest', me, empty: !taken && lv == null,
          kairos: lv, host: owner && kairosRoom, onKairos: kairosRoom ? (n) => this.seatKairos(i, n) : null,
          onSwap: ownerStarts && owner ? () => this.swapClick(i) : null,
          swap: swapFrom == null ? null : swapFrom === i ? 'from' : 'to',
          sitText: o.seat >= 0 ? 'Move here' : 'Sit here',
          onSit: () => this.page.onlinePlay.join(r.id, i).then((ok) => ok && this.refresh()),
        });
      };
      const mode = this.v.meta.modes ? this.v.meta.modes.find((m) => m.id === r.mode) : null;
      const taken = seats.filter((_, i) => r.players[i] != null || level(i) != null).length;
      // Teams (Bughouse's room, 4 players in Teams): a column per team.
      const teamOf = (i) => (seats[i].team != null ? seats[i].team : r.mode === 'teams' && this.rs.teams ? this.rs.teams[i] : null);
      const teams = teamOf(0) != null ? [0, 1] : null;
      const groups = teams ? teams.map((t) => ({ name: `Team ${t ? 'B' : 'A'}`, cards: seats.map((_, i) => i).filter((i) => teamOf(i) === t).map(card) }))
        : [{ name: null, cards: seats.map((_, i) => card(i)) }];
      const open = seats.length - taken;
      const levels = this.v.meta.drawbacks ? (r.settings && r.settings.levels ? r.settings.levels : [3, 3]) : null;
      const LV = ['None', 'Light', 'Mild', 'Medium', 'Heavy', 'Brutal'];
      this.dom.room.replaceChildren(...roomPanel({
        title: 'Waiting for players', state: ownerStarts && taken === seats.length ? 'ready' : 'waiting', filled: taken, total: seats.length,
        note: ownerStarts ? (owner ? (open ? `Fill every seat${kairosRoom ? ' (a person or Kairos)' : ''}: ${open} open. Then start the game.` : 'Ready: swap seats if you like, then start the game.') : open ? `Waiting for players: ${open} open. The room's creator starts the game.` : 'Waiting for the room\'s creator to start the game.')
          : o.seat >= 0 ? `The game starts when every seat is taken: ${open} open. Share the link to invite someone.` : `Pick an open seat to play. The game starts when every seat is taken.`,
        facts: roomFacts(r, {
          start: r.start ? r.start.name.replace(/^Standard - /, '') : 'Standard', mode: mode ? mode.name : null,
          clock: r.base_ms ? `${r.base_ms / 60000}+${r.inc_ms / 1000}${r.delay_ms ? ` · ${r.delay_ms / 1000}s${r.tl_delay ? '/TL' : ' delay'}` : ''}` : 'Unlimited',
          extra: levels ? [['i-flag', `Drawbacks: ${levels.map((l, i) => `${this.rs.seats[i].name} ${LV[l]}`).join(', ')}`, 'Each side\'s drawback level; the drawbacks are dealt when the game starts']] : [],
        }),
        link: shareUrl(address()), groups,
        start: ownerStarts && owner ? { ready: !open, onclick: () => rpc('variant_room_start', { p_id: r.id }).then(() => this.refresh(), report) } : null,
        leave: o.seat >= 0 ? () => rpc('variant_leave', { p_id: r.id }).then(() => { goTo('./variants'); }, report) : null,
      }));
    }

    /** A room of four, by its creator: the first click picks a seat, the second swaps it there. */
    async swapClick(i) {
      if (this.swapFrom == null) { this.swapFrom = i; this.render(); return; }
      const a = this.swapFrom;
      this.swapFrom = null;
      if (a === i) { this.render(); return; }
      try { await rpc('variant_room_swap', { p_id: this.online.id, p_a: a, p_b: i }); } catch (e) { report(e); }
      this.refresh();
    }

    /** 4-player room, by its creator: Kairos at `level` in open seat `i`, or (null) out of it. */
    async seatKairos(i, level) {
      try { await rpc('variant_room_engine', { p_id: this.online.id, p_seat: i, p_level: level }); } catch (e) { report(e); }
      this.refresh();
    }
  };
}
