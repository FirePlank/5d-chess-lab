// The home page (after infinitechess.org's): the 5D title screen's vortex and flying pieces
// behind, three ways to play (a lobby game, a friend, Kairos), the lobby of open seeks, and the
// games being played now. The lobby is live: seeks come and go as people create, cancel and
// accept them; our own is green, a click cancels it; a click on another accepts it.
import { Rules, loadModule } from './kairos.js';
import { TitleScreen } from './title-screen.js';
import { GameSetup } from './setup.js';
import { START_POSITIONS } from './start-positions.js';
import { preview } from './openings.js';
import { sounds } from './sound.js';
import { sb, rpc, query, pid, tab, live, setPresence, serverNow, syncClock, report, onConnection } from './net.js';
import { tcLabel, tcText, speed, clockText, gameLabel, gameText } from './tc.js';
import { account, ratingText } from './account.js';
import { loadAll } from './variants/registry.js';
import { $, el, toast, store } from './util.js';
import { goTo } from './nav.js';

const TAGLINES = [
  'Chess with multiverse time travel', 'Every move a new timeline', 'Checkmate across time',
  'Travel back, branch out, mate forward', 'The board is only the beginning',
];
/** A lobby row that a different seek just slid into ignores clicks this long. */
const GRACE_MS = 667;
/** After this long without input the lobby stops updating ("Hover to reconnect."). */
const IDLE_MS = 30 * 60 * 1000;
/** A finished featured game stays on show this long. */
const HOLD_MS = 7000;
const MAX_FEATURED = 3;

/** localStorage key of the dismissed "New?" prompt; index.html's head script reads it too. */
const PROMPT_KEY = 'kairos.homePromptDismissed';

/**
 * The "New?" prompt above the lobby (after infinitechess.org's): "Take the tutorial" or "I'm
 * experienced". Either one hides it for good; on later visits the document's head script marks
 * <html data-home-prompt="dismissed"> before first paint, so it never flashes.
 */
function newPlayerPrompt() {
  const dismissed = () => { try { localStorage.setItem(PROMPT_KEY, '1'); } catch (e) { /* private mode */ } };
  $('#new-prompt-dismiss').onclick = () => {
    dismissed();
    $('#new-prompt').classList.add('collapsed');
  };
  $('#new-prompt-tutorial').addEventListener('click', dismissed);
}

export class Home {
  constructor(app) {
    this.app = app;
    this.seeks = new Map();
    this.seen = new Set();
    this.lastSeekSound = 0;
    this.slotTimes = [];
    this.ingame = null;
    this.games = new Map();
    this.featured = [];
    this.rooms = []; // open rooms of the rule variants (variants/online.js), shown with the seeks
    this.ruleVariants = {};
    this.cards = new Map(); // game id -> {el, board, at}: the cards of the games being played (keepCard)
  }

  async init() {
    newPlayerPrompt();
    this.setup = new GameSetup(this.app, START_POSITIONS);
    this.title = new TitleScreen($('#title-canvas'), {
      onScore: (n) => {
        $('#annihilation').textContent = `Annihilated: ${n}`;
        $('#annihilation').classList.toggle('hidden', !n);
      },
    });
    $('#hero-tag').textContent = TAGLINES[Math.floor(Math.random() * TAGLINES.length)];
    // Signing in (or the account becoming known) may reveal a game played from another browser.
    account.onChange(() => { if (this.subs) this.loadActive(); });
    const created = (mode, r) => this.created(mode, r);
    $('#btn-create-game').onclick = () => this.setup.open('online', { onCreated: created });
    $('#btn-challenge-friend').onclick = () => this.setup.open('friend', { onCreated: created });
    $('#btn-play-ai').onclick = () => this.setup.open('computer', { onCreated: created });
    $('#seek-rows').addEventListener('click', (e) => {
      const row = e.target.closest('.seek-row[data-id]');
      if (row) this.clickSeek(row);
    });
    const wake = () => this.wake();
    $('#lobby-idle').addEventListener('pointerenter', wake);
    $('#lobby-idle').addEventListener('pointerdown', wake);
    for (const ev of ['pointermove', 'pointerdown', 'keydown']) {
      document.addEventListener(ev, () => { this.lastInput = Date.now(); }, { capture: true, passive: true });
    }
    onConnection((on) => { if (on && this.active && !this.idle) this.refresh(); });
    document.addEventListener('visibilitychange', () => this.onVisibility());
    setInterval(() => this.tick(), 1000);
  }

  /**
   * A hidden lobby follows nothing (no realtime messages, and its connection closes once no
   * channel is left), unless our seek waits for an opponent; shown again, it subscribes and reads
   * the lobby afresh at once.
   */
  onVisibility() {
    if (!this.active || this.idle) return;
    if (document.hidden) {
      const ours = [...this.seeks.values()].some((s) => s.owner === this.mePid);
      if (ours || !this.subs) return;
      this.hiddenOff = true;
      this.unsubscribe();
    } else if (this.hiddenOff) {
      this.hiddenOff = false;
      this.subscribe();
    }
  }

  activate(params) {
    this.active = true;
    this.lastInput = Date.now();
    this.title.start();
    const offline = !sb();
    $('#lobby-offline').classList.toggle('hidden', !offline);
    if (!offline) this.subscribe();
    // A position handed over from the editor or the analysis board: play it against Kairos.
    const position = params && params.get('position');
    if (params && params.get('play')) {
      history.replaceState(null, '', './');
      this.setup.open(params.get('play'), { position, onCreated: (mode, r) => this.created(mode, r) });
    }
  }

  deactivate() {
    this.active = false;
    this.title.stop();
    this.hiddenOff = false;
    this.unsubscribe();
    // Leaving the lobby takes our public seek away (as closing it does).
    setPresence(null);
    // And our two-player variant seek (a four-player room keeps filling on its own page).
    const myRoom = store('variantMyRoom');
    const room = myRoom && this.rooms.find((r) => r.id === myRoom);
    if (room && room.seats === 2) {
      store('variantMyRoom', null);
      rpc('variant_leave', { p_id: myRoom }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- live data
  async subscribe() {
    if (this.subs) return;
    const me = await pid;
    this.subs = [
      live('lobby-seeks', { table: 'seeks', onChange: (p) => this.onSeek(p), onSync: () => this.loadSeeks() }),
      live(`active-${me}`, { table: 'active_players', filter: `player=eq.${me}`, onChange: (p) => this.onActive(p), onSync: () => this.loadActive() }),
      live('lobby-games', { table: 'live_games', topic: 'live:lobby', onChange: (p) => this.onGame(p), onSync: () => this.loadGames() }),
      live('lobby-variant-rooms', { table: 'variant_games', onChange: () => { clearTimeout(this.roomT); this.roomT = setTimeout(() => this.loadRooms(), 300); }, onSync: () => this.loadRooms() }),
      live('lobby-viewers', { presence: { key: tab, state: {} }, onPresence: (s) => { $('#lobby-viewers').textContent = Math.max(0, Object.keys(s).length - 1); } }),
    ];
    syncClock();
  }

  unsubscribe() {
    if (this.subs) for (const off of this.subs) off();
    this.subs = null;
  }

  /** The rule variants' open rooms (public ones), for the lobby. */
  async loadRooms() {
    const n = this.roomsAsked = (this.roomsAsked || 0) + 1;
    try {
      const [rooms, all] = await Promise.all([query('variant_rooms'), loadAll()]);
      if (n !== this.roomsAsked) return; // a later answer is on its way
      this.ruleVariants = Object.fromEntries(all.map((v) => [v.id, v]));
      this.rooms = (rooms || []).filter((r) => r.status === 'open');
      this.variantGames = (rooms || []).filter((r) => r.status === 'playing');
      // Our room: someone took the last seat, so the game is on (as an accepted seek); or it is gone.
      const myRoom = store('variantMyRoom');
      const mine = myRoom && (rooms || []).find((r) => r.id === myRoom);
      if (myRoom && (!mine || mine.status !== 'open')) {
        store('variantMyRoom', null);
        if (mine && mine.status === 'playing' && this.active) {
          sounds.play('start');
          goTo(`./variants/online/${mine.id}`);
          return;
        }
      }
    } catch (e) { /* a request that failed: what is shown stays */ }
    this.renderSeeks();
    this.renderGames();
  }

  refresh() {
    this.loadRooms();
    this.loadSeeks();
    this.loadActive();
    this.loadGames();
  }

  async loadSeeks() {
    const { data, error } = await sb().from('seeks')
      .select('id,created_at,owner,variant,base_ms,inc_ms,delay_ms,tl_delay_ms,color,rated,owner_name,owner_rating,owner_provisional').order('created_at');
    if (error) return;
    const fresh = new Map(data.map((s) => [s.id, s]));
    this.seeks = fresh;
    this.renderSeeks({ initial: !this.loadedOnce });
    this.loadedOnce = true;
  }

  onSeek(p) {
    if (p.eventType === 'DELETE') this.seeks.delete(p.old.id);
    else if (!p.new.private) this.seeks.set(p.new.id, p.new);
    this.renderSeeks();
  }

  async loadActive() {
    const me = await pid;
    const { data } = await sb().from('active_players').select('*').eq('player', me);
    if (data && data[0]) return this.setIngame(data[0], { fresh: true });
    this.setIngame(await this.accountGame());
  }

  /**
   * Signed in: the account's live game when another browser of it holds the seat (opening the
   * game here takes it over), as an active_players row; else null.
   */
  async accountGame() {
    if (!account.profile) return null;
    try {
      const r = await query('account_game');
      return r && r.id ? { game_id: r.id, role: r.role } : null;
    } catch (e) {
      return null;
    }
  }

  onActive(p) {
    // Gone from this browser: the game may have moved to another browser of the account.
    if (p.eventType === 'DELETE') this.loadActive();
    else this.setIngame(p.new, { fresh: p.eventType === 'INSERT' });
  }

  /** In a game: this tab goes there if it is the one the game was started from, else the banner. */
  setIngame(a, { fresh = false } = {}) {
    this.ingame = a || null;
    if (a && fresh && a.navigate_tab === tab && this.active) {
      sounds.play('start');
      goTo(`./game/${a.game_id}`);
      return;
    }
    $('#lobby-ingame').classList.toggle('hidden', !a);
    if (a) $('#lobby-rejoin').href = `./game/${a.game_id}`;
    for (const id of ['#btn-create-game', '#btn-challenge-friend', '#btn-play-ai']) $(id).disabled = !!a;
    if (a && this.setup.dialog.open) this.setup.dialog.close();
  }

  async created(mode, r) {
    if (mode === 'friend') goTo(`./game/${r.id}`);
    else if (mode === 'computer') {
      sounds.play('start');
      goTo(`./game/${r.id}`);
    } else {
      // Our seek is in the lobby: stay here (the page tells the server we are) until accepted.
      setPresence('lobby');
      this.loadSeeks();
    }
  }

  // ---------------------------------------------------------------- the lobby
  async renderSeeks({ initial = false } = {}) {
    const me = await pid;
    const rows = [...this.seeks.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    const ours = rows.find((s) => s.owner === me);
    // Our public seek lives while we are in the lobby.
    if (this.active) setPresence(ours ? 'lobby' : null);
    // A new seek from someone else: a sound (at most one per 10 s).
    let fresh = false;
    for (const s of rows) {
      if (!this.seen.has(s.id)) {
        this.seen.add(s.id);
        if (!initial && s.owner !== me) fresh = true;
      }
    }
    if (fresh && Date.now() - this.lastSeekSound > 10000) {
      this.lastSeekSound = Date.now();
      sounds.play('move');
    }
    // A row whose seek changed is unclickable for a moment (a click meant for the old one).
    const now = performance.now();
    const old = this.slots || [];
    this.slots = rows.map((s) => s.id);
    this.slots.forEach((id, i) => {
      if (old[i] !== undefined && old[i] !== id && !(rows[i].owner === me && this.seeks.get(old[i])?.owner === me)) this.slotTimes[i] = now;
    });
    // Rows that would come out the same stay as they are (a turn in any variant game gets here):
    // the pointer, the focus and a new row's highlight are kept.
    const myRoom = store('variantMyRoom');
    const waiting = rows.some((_, i) => this.slotTimes[i] && now - this.slotTimes[i] < GRACE_MS);
    const drawn = JSON.stringify([rows, me, myRoom, rows.map((_, i) => !!this.slotTimes[i] && now - this.slotTimes[i] < GRACE_MS),
      this.rooms.map(({ ply, ...r }) => [r, !!this.ruleVariants[r.variant]])]);
    if (drawn === this.drawnSeeks) return;
    this.drawnSeeks = drawn;
    $('#seek-rows').replaceChildren(...rows.map((s, i) => {
      const mine = s.owner === me;
      const graced = this.slotTimes[i] && now - this.slotTimes[i] < GRACE_MS;
      const side = s.color ? el('span', { class: `side-dot ${s.color === 1 ? 'white' : 'black'}`, title: `Invite owner chooses to be ${s.color === 1 ? 'white' : 'black'}` }) : null;
      const tc = { base_ms: s.base_ms, inc_ms: s.inc_ms, delay_ms: s.delay_ms, tl_delay_ms: s.tl_delay_ms };
      const row = el('div', {
        class: 'seek-row' + (mine ? ' ours' : '') + (initial || this.pulsed?.has(s.id) ? '' : ' fresh'), role: 'row',
        dataset: { id: s.id }, title: mine ? 'Cancel seek' : 'Accept seek', tabindex: '0',
        'aria-disabled': graced ? 'true' : 'false',
      },
      el('span', { role: 'cell', class: 'seek-player' }, side, mine ? '(You)' : s.owner_name || 'Anonymous',
        s.owner_rating != null && !mine ? el('span', { class: 'seek-rating', text: ratingText(s.owner_rating, s.owner_provisional) }) : null),
      el('span', { role: 'cell', class: 'seek-variant', text: s.variant.replace(/^Standard - /, '') }),
      el('span', { role: 'cell', class: 'seek-time', title: `${speed(tc)} · ${tcText(tc)} · ${s.rated ? 'Rated' : 'Casual'}` },
        el('span', { class: 'speed', text: speed(tc) }), tcLabel(tc), s.rated ? el('span', { class: 'seek-rated', text: 'Rated' }) : null));
      row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.clickSeek(row); } };
      return row;
    }));
    // The rule variants' open rooms: the variant, its start, the seats taken, the clock.
    for (const r of this.rooms) {
      const v = this.ruleVariants[r.variant];
      if (!v) continue;
      const seats = v.meta.roles || v.meta.room || v.ruleset.seats;
      const mode = v.meta.modes ? v.meta.modes.find((m) => m.id === r.mode) : null;
      const mine = r.id === myRoom;
      const who = r.names.find(Boolean) || 'Anonymous';
      const tc = r.tl_delay ? { base_ms: r.base_ms, inc_ms: r.inc_ms, delay_ms: 0, tl_delay_ms: r.delay_ms || 0 } : { base_ms: r.base_ms, inc_ms: r.inc_ms, delay_ms: r.delay_ms || 0, tl_delay_ms: 0 };
      const taken = r.taken.filter(Boolean).length;
      const waits = seats.length > 2; // four players: a waiting room fills its seats
      const row = el('div', { class: 'seek-row variant-room' + (mine ? ' ours' : ''), role: 'row', tabindex: '0',
        title: mine ? (waits ? 'Your room: open it' : 'Cancel seek') : waits ? `Join (${taken} of ${r.seats} seats taken)` : 'Accept seek' },
      el('span', { role: 'cell', class: 'seek-player' }, mine ? '(You)' : who,
        el('span', { class: 'seek-seats', title: seats.map((s, i) => `${s.name}: ${r.engines && r.engines[i] ? `Kairos · Level ${r.engines[i]}` : r.taken[i] ? r.names[i] || 'taken' : 'open'}`).join(' · ') },
          seats.map((s, i) => el('i', { style: `border-color:${s.color};background:${r.taken[i] ? s.color : 'transparent'}` })))),
      el('span', { role: 'cell', class: 'seek-variant' }, el('b', { text: v.meta.name.replace(/ 5D$/, '') }),
        mode ? ` · ${mode.name}` : '', r.start ? ` · ${r.start.replace(/^Standard - /, '')}` : ''),
      el('span', { role: 'cell', class: 'seek-time', title: `${r.base_ms ? `${speed(tc)} · ${tcText(tc)}` : 'Unlimited'} · Casual` },
        r.base_ms ? el('span', { class: 'speed', text: speed(tc) }) : null, r.base_ms ? tcLabel(tc) : '∞'));
      const go = async () => {
        try {
          if (mine && waits) { goTo(`./variants/online/${r.id}`); return; }
          if (mine) {
            await rpc('variant_leave', { p_id: r.id });
            store('variantMyRoom', null);
            this.loadRooms();
            return;
          }
          if (this.ingame) return toast("You're already in a game.");
          await rpc('variant_join', { p_tab: tab, p_id: r.id, p_seat: null });
          if (!waits) sounds.play('start');
          goTo(`./variants/online/${r.id}`);
        } catch (e) { report(e); this.loadRooms(); }
      };
      row.onclick = go;
      row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
      $('#seek-rows').append(row);
    }
    this.pulsed = new Set(rows.map((s) => s.id));
    if (waiting) setTimeout(() => this.renderSeeks(), GRACE_MS);
    $('#lobby-empty').classList.toggle('hidden', rows.length + this.rooms.length > 0);
  }

  async clickSeek(row) {
    if (row.getAttribute('aria-disabled') === 'true' || this.busy) return;
    const s = this.seeks.get(row.dataset.id);
    if (!s) return;
    const me = await pid;
    this.busy = true;
    try {
      if (s.owner === me) await rpc('seek_cancel', { p_id: s.id });
      else {
        if (this.ingame) return toast("You're already in a game.");
        loadModule().catch(() => {}); // the game page's rules, while the server answers
        const r = await rpc('seek_accept', { p_tab: tab, p_id: s.id });
        if (r && r.id) {
          sounds.play('start');
          goTo(`./game/${r.id}`);
        }
      }
    } catch (e) {
      report(e);
      this.loadSeeks();
    } finally {
      this.busy = false;
    }
  }

  // ---------------------------------------------------------------- idleness
  tick() {
    if (!this.active) return;
    if (!this.idle && Date.now() - this.lastInput > IDLE_MS) {
      // Unless we have a seek waiting for an opponent, stop following the lobby.
      const ours = [...this.seeks.values()].some((s) => s.owner === this.mePid);
      if (!ours) {
        this.idle = true;
        this.unsubscribe();
        $('#lobby-idle').classList.remove('hidden');
      }
    }
    this.tickClocks();
  }

  wake() {
    if (!this.idle) return;
    this.idle = false;
    this.lastInput = Date.now();
    $('#lobby-idle').classList.add('hidden');
    this.subscribe();
  }

  // ---------------------------------------------------------------- games being played
  async loadGames() {
    pid.then((p) => { this.mePid = p; });
    const { data, error } = await sb().from('live_games')
      .select('id,variant,position,moves,ply,white,black,engine_color,engine_level,private,base_ms,inc_ms,delay_ms,tl_delay_ms,black_base_ms,black_inc_ms,black_delay_ms,black_tl_delay_ms,white_ms,black_ms,color_ticking,turn_started_at,turn_delay_ms,result,termination,ended_at,updated_at,rated,white_name,black_name,white_rating,black_rating,white_rd,black_rd')
      .order('updated_at', { ascending: false }).limit(50);
    if (error) return;
    this.games = new Map(data.map((g) => [g.id, g]));
    this.renderGames();
  }

  onGame(p) {
    if (p.eventType === 'DELETE') this.games.delete(p.old.id);
    else this.games.set(p.new.id, p.new);
    clearTimeout(this.gamesTimer);
    this.gamesTimer = setTimeout(() => this.renderGames(), 250);
  }

  /** Up to three live public games: people against people first, then the most recently active. */
  renderGames() {
    const now = Date.now();
    const playing = [...this.games.values()].filter((g) => !g.private && !g.result);
    // The rule variants' games count too (their cards fill the places the standard games leave).
    const variants = this.variantGames || [];
    const total = playing.length + variants.length;
    $('#featured-title').textContent = `${total} Active Game${total === 1 ? '' : 's'}`;
    const keep = this.featured.filter((id) => {
      const g = this.games.get(id);
      return g && !g.private && (!g.result || now - Date.parse(g.ended_at) < HOLD_MS);
    });
    const rank = (g) => (g.engine_color == null ? 0 : 1);
    const candidates = playing.filter((g) => !keep.includes(g.id))
      .sort((a, b) => rank(a) - rank(b) || (a.updated_at < b.updated_at ? 1 : -1));
    this.featured = [...keep, ...candidates.map((g) => g.id)].slice(0, MAX_FEATURED);
    const cards = this.featured.map((id) => this.card(this.games.get(id)));
    for (const r of variants.slice(0, Math.max(0, MAX_FEATURED - cards.length))) cards.push(this.variantCard(r));
    const grid = $('#featured-grid');
    cards.forEach((c, i) => { if (grid.children[i] !== c) grid.insertBefore(c, grid.children[i] || null); });
    while (grid.children.length > cards.length) grid.lastElementChild.remove();
    for (const [id, c] of this.cards) if (!cards.includes(c.el)) this.cards.delete(id);
    this.tickClocks();
  }

  /**
   * A rule variant's game being played: its players with their seat colours, the board where the
   * game is now (none for hidden information: fog of war), the variant, start and clock.
   */
  variantCard(r) {
    const v = (this.ruleVariants || {})[r.variant];
    const seats = v ? v.meta.roles || v.meta.room || v.ruleset.seats : [];
    const names = (r.names || []).map((n, i) => n || (r.engines && r.engines[i] ? `Kairos · Level ${r.engines[i]}` : null));
    const bar = (i) => el('div', { class: 'fg-bar' }, el('i', { class: 'vr-dot', style: `background:${seats[i] ? seats[i].color : '#888'}` }),
      el('span', { class: 'fg-name', text: names[i] || 'Anonymous' }));
    const name = v ? v.meta.name : r.variant;
    const tc = r.tl_delay ? { base_ms: r.base_ms, inc_ms: r.inc_ms, delay_ms: 0, tl_delay_ms: r.delay_ms || 0 } : { base_ms: r.base_ms, inc_ms: r.inc_ms, delay_ms: r.delay_ms || 0, tl_delay_ms: 0 };
    const meta = [name, r.start && r.start !== 'Standard' ? r.start.replace(/^Standard - /, '') : null, r.mode === 'teams' ? 'Teams' : null,
      r.base_ms ? tcLabel(tc) : 'Unlimited', `${r.ply} turn${r.ply === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    const top = seats.length > 2 ? [0, 1] : [1], bottom = seats.length > 2 ? [2, 3] : [0];
    return this.keepCard(r.id, { href: `./variants/online/${r.id}`, dataset: { variant: r.id }, title: `${name} · watch` },
      top.map(bar), [...bottom.map(bar), el('div', { class: 'fg-meta', text: meta })], r.ply, v && (() => this.variantBoard(r, v)));
  }

  /** The board of a variant's game where it is now (its record from the database). */
  async variantBoard(r, v) {
    const [{ data, error }, R, B, page] = await Promise.all([
      sb().from('variant_games').select('turns,start,mode,hidden,created_at').eq('id', r.id).maybeSingle(),
      import('./variants/core/rules.js'), import('./variants/board.js'), import('./variants/record-io.js')]);
    if (error) throw new Error(error.message);
    if (!data || data.hidden) return el('div', { class: 'fg-board fg-fog', text: 'Fog of war' });
    const rec = { mode: data.mode, start: data.start, turns: data.turns || [], date: Date.parse(data.created_at) };
    const st = R.replay(page.rulesetOf(v, rec), rec).pop();
    return preview(B.viewOf(st, { last: rec.turns.filter((t) => t.moves).at(-1) || null }), { eager: true });
  }

  /** The boards of game g where they are now. */
  async gameBoard(g) {
    const lans = g.moves.map((m) => m.lan);
    let view;
    try {
      view = (await import('./live-preview.js')).viewAfter(g.position, lans);
    } catch (e) {
      // A position with pieces only the Kairos rules know: their file loads for it.
      const rules = await (this.rules ||= Rules.create().catch((err) => { this.rules = null; throw err; }));
      rules.call({ cmd: 'new', position: g.position });
      const node = lans.length ? rules.call({ cmd: 'play_line', node: 0, line: lans.map((l) => l + ' submit').join(' ') }).node : 0;
      view = rules.call({ cmd: 'view', node, draft: [] }).view;
    }
    return preview(view, { eager: true });
  }

  /**
   * The card of game `id`: one element for as long as the game is shown, in which only what
   * changed is changed. `above` and `below` are what is around its board; `at` says which position
   * the board is at, and `load` makes that board (the one shown stays until the new one is ready).
   */
  keepCard(id, attrs, above, below, at, load) {
    let c = this.cards.get(id);
    if (!c) {
      c = { board: el('div', { class: 'fg-board' }), at: null };
      c.el = el('a', { class: 'featured-card' }, c.board);
      this.cards.set(id, c);
    }
    const { dataset, ...rest } = attrs;
    Object.assign(c.el.dataset, dataset);
    for (const [k, v] of Object.entries(rest)) if (c.el.getAttribute(k) !== v) c.el.setAttribute(k, v);
    for (const n of [...c.el.childNodes]) if (n !== c.board) n.remove();
    c.board.before(...above);
    c.board.after(...below.filter(Boolean));
    if (load && c.at !== at) {
      c.at = at;
      load().then((board) => {
        if (c.at !== at) return; // the game went on meanwhile
        board.classList.add('fg-board');
        c.board.replaceWith(board);
        c.board = board;
      }).catch((e) => {
        console.warn(`game ${id}: no board:`, e);
        if (c.at === at) c.at = null; // tried again at the next update
      });
    }
    return c.el;
  }

  card(g) {
    const name = (side) => (g.engine_color === side ? `Kairos${g.engine_level < 8 ? ` · Level ${g.engine_level}` : ''}`
      : (side === 1 ? g.white_name : g.black_name) || 'Anonymous');
    const rating = (side) => {
      const r = side === 1 ? g.white_rating : g.black_rating;
      return g.rated && r != null ? el('span', { class: 'fg-rating', text: ratingText(Math.trunc(r), (side === 1 ? g.white_rd : g.black_rd) >= 110) }) : null;
    };
    const bar = (side) => el('div', { class: 'fg-bar' }, el('span', { class: `side-dot ${side === 1 ? 'white' : 'black'}` }), el('span', { class: 'fg-name', text: name(side) }),
      rating(side), el('span', { class: 'fg-clock', dataset: { side } }));
    const result = g.result ? el('div', { class: 'fg-result', text: g.result === '*' ? 'Aborted' : g.result.replace('1/2-1/2', '½-½') }) : null;
    return this.keepCard(g.id, { href: `./game/${g.id}`, dataset: { id: g.id }, title: `${g.variant} · ${gameText(g)}` },
      [bar(2)], [bar(1), el('div', { class: 'fg-meta', text: `${g.variant.replace(/^Standard - /, '')} · ${gameLabel(g)} · ${g.ply} action${g.ply === 1 ? '' : 's'}` }), result],
      g.moves.length, () => this.gameBoard(g));
  }

  tickClocks() {
    for (const c of document.querySelectorAll('#featured-grid .fg-clock')) {
      const g = this.games.get(c.closest('.featured-card').dataset.id);
      if (!g || g.base_ms == null) { c.textContent = ''; continue; }
      const side = +c.dataset.side;
      let ms = side === 1 ? g.white_ms : g.black_ms;
      if (g.color_ticking === side && !g.result) ms -= Math.max(0, serverNow() - Date.parse(g.turn_started_at) - g.turn_delay_ms);
      c.textContent = clockText(ms);
      c.classList.toggle('running', g.color_ticking === side && !g.result);
    }
  }
}
