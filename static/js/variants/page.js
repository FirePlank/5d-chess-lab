// The rule variants page (./variants): the list of variants, and the routes that mount a game
// table (table.js) on it: a game on this page (./variants/local), an online one (online.js), and the
// variant's board on the Analysis page (hostAnalysis). Every variant is a ruleset of the variant
// core (core/rules.js) listed in registry.js; nothing here is specific to one variant.
import * as R from './core/rules.js';
import { loadAll, loadVariant } from './registry.js';
import { OnlineVariants } from './online.js';
import { kairosButton } from './kairos-play.js';
import { migrateSaved } from './records.js';
import { getGame } from '../history.js';
import { variantPreview } from './previews.js';
import { Table, showRules, resultText, seatRot, CURRENT, RULES_SEEN } from './table.js';
import { startsFor, defaultStart, rulesetOf, analysisRecord, analysisFrom, readRecord } from './record-io.js';
import { $, el, toast, store, fmtClock, svg } from '../util.js';
import { bindCameraKeys } from '../camera-keys.js';
import { goTo } from '../nav.js';

const FILTER = 'variantFilter';

export class VariantsPage {
  constructor(app) {
    this.app = app;
    this.root = $('#variants');
    this.game = null;
    // The variant analysis board, kept while other pages are shown, as the standard board is:
    // {id, rec}. Another variant, or a new board, starts clean.
    this.analysisBoard = null;
    try { localStorage.removeItem('kairos.variantAnalysis'); } catch { /* storage blocked */ } // (each variant's board was once kept across visits)
    this.keys = (e) => this.key(e);
    // Online play (rooms, the lobby, games against other players): online.js.
    this.onlinePlay = new OnlineVariants(this, { Table, toast, resultText, fmtClock, seatRot });
    // As the standard boards: WASD moves the camera, Ctrl+C copies the position shown.
    const shown = () => !!(this.game && this.game.board) && (app.route === 'variants' || (app.route === 'analysis' && !!app.pages.analysis.rulesId));
    const page = this;
    bindCameraKeys({ get cam() { return page.game.board.cam; }, moveTo: (...a) => page.game.board.moveTo(...a) }, shown);
    document.addEventListener('copy', (e) => {
      if (!shown() || e.target.closest?.('input, textarea, [contenteditable]') || String(getSelection()).length || !this.game.positionText) return;
      try {
        e.clipboardData.setData('text/plain', this.game.positionText());
        e.preventDefault();
        toast('Copied the position (5DUCI)');
      } catch (err) { toast(err.message, { error: true }); }
    });
  }

  async activate(params) {
    document.addEventListener('keydown', this.keys, true);
    const id = params.get('variant');
    const saved = params.get('saved');
    const online = params.get('online');
    if (online) return this.onlinePlay.openOnline(online);
    // The games kept here before they joined Your games: there now.
    if (saved != null) { await migrateSaved(); goTo('./games', { replace: true }); return; }
    if (id === 'local') return this.openLocal();
    if (id) return this.openGame(id);
    return this.showList();
  }

  deactivate() {
    document.removeEventListener('keydown', this.keys, true);
    this.onlinePlay.stopLobby();
    if (this.game) { this.game.stop(); this.game = null; }
  }

  // ------------------------------------------------------------------ the list

  async showList() {
    if (this.game) { this.game.stop(); this.game = null; }
    this.onlinePlay.stopLobby();
    const all = await loadAll();
    this.all = all;
    this.liveBadges = new Map();
    this.filter = sessionStorage.getItem(FILTER) || 'All';
    this.search = '';
    // The filters: every tag that more than one variant has (2 players, 4 players, Teams, Engine...).
    const counts = new Map();
    for (const v of all) for (const t of v.tags) if (t !== 'Online') counts.set(t, (counts.get(t) || 0) + 1);
    const tags = [...counts].filter(([, n]) => n > 1).map(([t]) => t)
      .sort((a, b) => (/players/.test(b) - /players/.test(a)) || a.localeCompare(b));
    if (this.filter !== 'All' && !tags.includes(this.filter)) this.filter = 'All';
    this.chips = el('div', { class: 'vr-chips', role: 'toolbar', 'aria-label': 'Filter the variants' },
      ['All', ...tags].map((t) => el('button', { type: 'button', class: 'vr-chip', dataset: { tag: t }, 'aria-pressed': String(t === this.filter),
        onclick: () => { this.filter = t; sessionStorage.setItem(FILTER, t); this.drawCatalog(); } },
        t === 'Engine' ? svg('i-cpu', 'vr-chip-ic') : null, t, el('span', { class: 'vr-chip-n', text: String(t === 'All' ? all.length : counts.get(t)) }))));
    const search = el('input', { class: 'input vr-search', type: 'search', placeholder: 'Search variants', 'aria-label': 'Search variants',
      oninput: (e) => { this.search = e.target.value.trim().toLowerCase(); this.drawCatalog(); } });
    this.catalog = el('div', { class: 'vr-catalog' });
    this.root.replaceChildren(el('div', { class: 'vr-list' },
      el('header', { class: 'vr-hero' },
        el('div', { class: 'vr-hero-text' },
          el('h1', { text: 'Rule variants' }),
          el('p', { class: 'muted', text: 'New rules in the multiverse: more players, a duck, hidden pieces, explosions, drops, spells, hexagons. Play them online from any start position, against the engine, or study them on the analysis board.' })),
        el('div', { class: 'vr-hero-stats' },
          el('div', {}, el('b', { text: String(all.length) }), el('span', { text: 'variants' })),
          el('div', {}, el('b', { text: String(all.filter((v) => v.tags.includes('Engine')).length) }), el('span', { text: 'with engine' })),
          el('div', { class: 'vr-hero-live' }, el('b', { class: 'vr-open-total', text: '–' }), el('span', { text: 'open rooms' })))),
      el('div', { class: 'vr-toolbar' }, this.chips, search),
      this.catalog,
      this.onlinePlay.lobbySection(all),
      el('p', { class: 'muted vr-more' }, 'Your variant games are in ', el('a', { href: './games', text: 'Your games' }), ', with the others. More ideas and how variants are classified: ', el('a', { href: 'https://github.com/FirePlank/5d-chess-lab/blob/main/docs/design/variant_catalog.md', target: '_blank', rel: 'noopener', text: 'the variant catalogue' }), '.')));
    this.drawCatalog();
  }

  /** The variants shown under the filters: the variant of the day, then the cards by player count. */
  drawCatalog() {
    const all = this.all;
    for (const b of this.chips.children) b.setAttribute('aria-pressed', String(b.dataset.tag === this.filter));
    const q = this.search;
    const shown = all.filter((v) => (this.filter === 'All' || v.tags.includes(this.filter))
      && (!q || `${v.meta.name} ${v.meta.tagline} ${v.tags.join(' ')}`.toLowerCase().includes(q)));
    this.liveBadges = new Map();
    const parts = [];
    const browsing = this.filter === 'All' && !q;
    if (browsing) {
      // The variant of the day: a different one each day, the same for everyone.
      const day = Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000);
      parts.push(this.spotlight(all[day % all.length]));
    }
    const groups = [
      { title: 'Two players', note: 'One opponent, new rules.', has: (v) => v.ruleset.seats.length === 2 && !v.meta.format },
      { title: 'Four players and teams', note: 'Four seats in one multiverse, or two boards played as a team.', has: (v) => !(v.ruleset.seats.length === 2 && !v.meta.format) },
    ];
    for (const g of groups) {
      const list = shown.filter(g.has);
      if (!list.length) continue;
      parts.push(el('section', { class: 'vr-group' },
        el('header', { class: 'vr-group-head' },
          el('h2', {}, g.title, el('span', { class: 'vr-group-n', text: String(list.length) })),
          el('span', { class: 'muted', text: g.note })),
        el('div', { class: 'vr-cards' }, list.map((v) => this.card(v)))));
    }
    if (!shown.length) parts.push(el('div', { class: 'vr-empty panel' }, el('p', { class: 'muted', text: 'No variant matches.' }),
      el('button', { class: 'btn', type: 'button', text: 'Show all', onclick: () => { this.filter = 'All'; this.search = ''; this.root.querySelector('.vr-search').value = ''; sessionStorage.setItem(FILTER, 'All'); this.drawCatalog(); } })));
    this.catalog.replaceChildren(...parts);
    this.drawLive();
  }

  /** A variant's tags as chips (Engine marked: the engine plays it). */
  tagChips(v, players = true) {
    return el('div', { class: 'vr-tags' }, v.tags.filter((t) => t !== 'Online' && (players || !/players/.test(t))).map((t) => (t === 'Engine'
      ? el('span', { class: 'vr-tag kairos', title: 'The engine (Kairos) plays this variant' }, svg('i-cpu', 'vr-tag-ic'), 'Engine')
      : el('span', { class: 'vr-tag', text: t }))));
  }

  /** The play actions of a variant: Play online, and Play engine if the engine plays it. */
  actions(v, big = false) {
    return el('div', { class: 'vr-card-actions' + (big ? ' big' : '') },
      el('button', { class: 'btn primary', type: 'button', text: 'Play online', title: 'The game options, as for any game: start position, clock, side, open or for a friend', onclick: () => this.playOnline(v) }),
      kairosButton(this, v));
  }

  /** The small actions: its analysis board (if it has one) and the rules. */
  iconActions(v) {
    const m = v.meta;
    return el('span', { class: 'vr-icon-actions' },
      m.format ? null : el('a', { class: 'btn vr-icon-btn', href: `./analysis?rules=${encodeURIComponent(v.id)}`, title: 'Analysis board', 'aria-label': `${m.name} analysis board` }, svg('i-search')),
      el('button', { class: 'btn vr-icon-btn vr-rules-btn', type: 'button', title: 'Rules', 'aria-label': `${m.name} rules`, onclick: () => showRules(v) }, el('span', { class: 'vr-q', text: '?' })));
  }

  /** A badge of open rooms and games being played, filled by the lobby (drawLive). */
  liveBadge(v) {
    const b = el('span', { class: 'vr-live-badge hidden' });
    this.liveBadges.set(v.id, [...(this.liveBadges.get(v.id) || []), b]);
    return b;
  }

  /** The lobby's rooms (online.js), counted per variant on the cards. */
  lobbyRooms(rooms) {
    this.rooms = rooms;
    this.drawLive();
  }

  drawLive() {
    const rooms = this.rooms;
    const total = this.root.querySelector('.vr-open-total');
    if (total) total.textContent = rooms ? String(rooms.filter((r) => r.status === 'open').length) : '–';
    for (const [id, badges] of this.liveBadges) {
      const mine = (rooms || []).filter((r) => r.variant === id);
      const open = mine.filter((r) => r.status === 'open').length, playing = mine.length - open;
      const text = [open ? `${open} open` : '', playing ? `${playing} playing` : ''].filter(Boolean).join(' · ');
      for (const b of badges) { b.textContent = text; b.classList.toggle('hidden', !text); b.classList.toggle('open', open > 0); }
    }
  }

  /** The variant of the day: a large picture, the first rules, the actions. */
  spotlight(v) {
    const m = v.meta;
    return el('article', { class: 'vr-spot panel' },
      el('button', { class: 'vr-spot-pic', type: 'button', title: 'Rules', 'aria-label': `${m.name} rules`, onclick: () => showRules(v) }, variantPreview(v)),
      el('div', { class: 'vr-spot-body' },
        el('div', { class: 'vr-eyebrow' }, el('span', { text: 'Variant of the day' }), this.liveBadge(v)),
        el('div', { class: 'vr-card-head' }, el('h2', { text: m.name }), this.iconActions(v)),
        el('p', { class: 'vr-spot-tagline', text: m.tagline }),
        this.tagChips(v),
        el('ul', { class: 'vr-spot-rules' }, m.rules.slice(0, 3).map(([t, x]) => el('li', {}, el('strong', { text: t + ':' }), ' ', x))),
        el('button', { class: 'vr-link', type: 'button', text: 'All the rules', onclick: () => showRules(v) }),
        this.actions(v, true)));
  }

  card(v) {
    const m = v.meta;
    const players = m.players || v.ruleset.seats.length;
    return el('article', { class: 'vr-card panel', dataset: { id: v.id } },
      el('button', { class: 'vr-pic', type: 'button', title: 'Rules', 'aria-label': `${m.name} rules`, onclick: () => showRules(v) },
        variantPreview(v), this.liveBadge(v)),
      el('div', { class: 'vr-card-body' },
        el('div', { class: 'vr-card-head' },
          el('h3', { text: m.name }),
          this.iconActions(v)),
        el('p', { class: 'vr-tagline', text: m.tagline }),
        el('div', { class: 'vr-card-meta' },
          el('span', { class: 'vr-players', title: `${players} players` }, svg(players > 2 ? 'i-users' : 'i-user'), `${players} players`),
          this.tagChips(v, false)),
        this.actions(v)));
  }

  /** The site's game dialog (setup.js) with this variant's rules chosen; the rules first, the first time. */
  playOnline(v, mode = 'online', opening = null) {
    if (!(store(RULES_SEEN) || {})[v.id]) { showRules(v, { then: () => this.playOnline(v, mode, opening), action: 'Continue' }); return; }
    const setup = this.app.pages.home && this.app.pages.home.setup;
    if (!setup) { toast('Online play is still loading'); return; }
    setup.open(mode, { rules: v.id, opening });
  }

  // ------------------------------------------------------------------ a game

  /** #/variants/<id>, the old address of a variant's analysis board: it is on the Analysis page now. */
  openGame(id) {
    goTo(`./analysis?rules=${encodeURIComponent(id)}`, { replace: true });
  }

  /** Keep `rec` as variant `id`'s analysis board (the next hostAnalysis of `id` shows it); null forgets it. */
  keepAnalysis(id, rec) { this.analysisBoard = rec ? { id, rec } : null; }

  /**
   * The analysis board of rule variant `id` inside the Analysis page (analysis.js), which gives
   * `host`: {area, side} for the board and the side panels, and `sync(table)`, called after each
   * render (the page's own controls: Continue from here, Save...). `game`: a game of Your games
   * to open (history.js id); `fresh`: a new board, not the one kept. Resolves to the variant, or null
   * (undefined if the page went on to another board while this one was loading: nothing is drawn).
   */
  async hostAnalysis(id, host, { game = null, record = null, fresh = false } = {}) {
    const run = this.hostRun = (this.hostRun || 0) + 1;
    const v = await loadVariant(id);
    if (this.hostRun !== run) return undefined;
    if (!v || v.meta.format) return null;
    const saved = game != null ? await getGame(game).catch(() => null) : null;
    if (this.hostRun !== run) return undefined;
    if (game != null && !(saved && saved.rules === id && saved.record)) toast('That game is no longer in Your games', { error: true });
    if (this.game) this.game.stop();
    this.hosting = host;
    if (!this.hostKeys) document.addEventListener('keydown', (this.hostKeys = this.keys), true);
    let linked = null;
    if (record) try { linked = (await readRecord(record, id)).rec; } catch (e) { toast(e.message, { error: true }); }
    if (this.hostRun !== run) return undefined;
    const kept = !fresh && this.analysisBoard && this.analysisBoard.id === id ? this.analysisBoard.rec : null;
    let rec = linked || (saved && saved.rules === id && saved.record
      // Its name on the game card, and the board turned to the side its owner played.
      ? { ...analysisFrom(v, saved.record, saved.id), name: saved.name || null, viewSeat: saved.human === 'black' ? 1 : saved.human === 'white' ? 0 : null }
      : kept);
    // A new board (or an empty one left from before Turn Zero was the default) starts at Turn Zero.
    if (!rec || (!rec.turns.length && !rec.start && !(rec.tree && rec.tree.length > 1))) rec = analysisRecord(v, { start: await defaultStart(v), mode: rec ? rec.mode : undefined }); // (the mode chosen stays)
    if (this.hostRun !== run) return undefined;
    // The analysis board plays by today's rules: a board left from before a rule changed moves
    // to them when its turns are still legal (a game opened from its record keeps its own).
    if (!rec.fromGame && rec.date && rulesetOf(v, rec) !== rulesetOf(v, { ...rec, date: Date.now() })) {
      const now = { ...rec, date: Date.now() };
      // Turns the new rules refuse are dropped from the end (the line up to them stays).
      for (let k = now.turns.length; k >= 0; k--) {
        // All of them legal: the record as it is (its variations too); else the line, cut.
        const cut = k === now.turns.length ? now : { ...now, turns: now.turns.slice(0, k), redoFrom: null, tree: undefined, at: undefined, forced: undefined };
        try { R.replay(rulesetOf(v, cut), cut); rec = cut; break; } catch { /* shorter */ }
      }
    }
    host.area.replaceChildren();
    host.side.replaceChildren();
    this.game = new Table(this, v, rec, { live: true, host });
    return v;
  }

  /** The Analysis page shows standard 5D (or leaves): its rule variant board goes. */
  unhost() {
    this.hostRun = (this.hostRun || 0) + 1; // a board still loading is not drawn when it arrives
    if (!this.hosting) return;
    if (this.game) { this.game.stop(); this.game = null; }
    this.hosting.area.replaceChildren();
    this.hosting.side.replaceChildren();
    this.hosting = null;
    if (this.hostKeys) document.removeEventListener('keydown', this.hostKeys, true);
    this.hostKeys = null;
  }

  /** The start positions rule variant `v` may begin from. */
  startsFor(v) { return startsFor(v); }

  /** The variant hosted on the Analysis page: a new board from start position `start`. */
  hostStart(start) {
    if (this.hosting && this.game) this.game.resetAnalysis({ start });
  }

  /** #/variants/local: the game being played on this page (Continue from here against Kairos). */
  async openLocal() {
    const rec = store(CURRENT);
    const v = rec && await loadVariant(rec.variant);
    if (!v) { goTo('./variants', { replace: true }); return; }
    this.mount(v, rec, { live: true });
  }

  mount(v, rec, { live }) {
    if (this.game) this.game.stop();
    this.onlinePlay.stopLobby();
    this.root.replaceChildren();
    this.game = new Table(this, v, rec, { live });
  }

  key(e) {
    if (!this.game || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input, textarea, select, dialog, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if (this.game.key(e)) { e.preventDefault(); e.stopPropagation(); }
  }
}
