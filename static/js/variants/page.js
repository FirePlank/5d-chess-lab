// The rule variants page (#/variants): the list of variants, and the game table every variant
// game is played on: a game on this page (#/variants/local), an online one (online.js), and the
// variant's board on the Analysis page (hostAnalysis), with the standard pages' panels and
// controls. Every variant is a ruleset of the variant core (core/rules.js) listed in
// registry.js; nothing here is specific to one variant.
import * as R from './core/rules.js';
import { VariantBoard } from './board.js';
import { VARIANTS, loadAll, loadVariant } from './registry.js';
import { openMoveMenu } from '../move-menu.js';
import { toPgn, toUci, pgnParts, readPgnMoves, uciParts, readUciMoves } from './notation.js';
import { OnlineVariants } from './online.js';
import { kairosButton, openVsKairos, TableEngine } from './kairos-play.js';
import { gameRecord, migrateSaved } from './records.js';
import { getGame, saveGame, putGame } from '../history.js';
import { variantPreview } from './previews.js';
import { enginePlays } from './engine.js';
import { withPosition } from './core/positions.js';
import { Rules } from '../kairos.js';
import { sounds } from '../sound.js';
import { prefs, togglePerspective, boardViewTitle } from '../prefs.js';
import { $, el, toast, store, confirmDialog, fmtClock, svg } from '../util.js';

const CURRENT = 'variantCurrent'; // the game played on this page (#/variants/local)
const ANALYSIS = 'variantAnalysis'; // the analysis board of each variant, {id: record}

const seatRot = (n, s) => Math.round((s * 4) / n) % 4;
const RULES_SEEN = 'variantRulesSeen';
const FILTER = 'variantFilter';
const GLYPH = { p: '\u265F', n: '\u265E', b: '\u265D', r: '\u265C', q: '\u265B' };

/** The site's start positions (from the Kairos rules), loaded once: [{name, position}]. */
let positionsP = null;
function startPositions() {
  positionsP ||= Rules.create().then((r) => r.call({ cmd: 'variants' }).variants).catch((e) => { console.warn('start positions:', e); return []; });
  return positionsP;
}

/** The start positions variant `v` can be played from (Standard first). */
async function startsFor(v) {
  return (await startPositions()).filter((p) => p.name === 'Standard' || withPosition(v.ruleset, p.name, p.position));
}

/** A new board's start position: Turn Zero, as standard 5D's, for 2-player variants on the standard board (else the variant's own). */
export async function defaultStart(v) {
  if (v.ruleset.seats.length !== 2) return null;
  const p = (await startsFor(v)).find((x) => x.name === 'Standard - Turn Zero');
  return p ? { name: p.name, text: p.position } : null;
}

/** The ruleset a record is played with: the variant's, from the record's start position if any. */
export function rulesetOf(v, rec) {
  const rs = rec && rec.start && rec.start.name !== 'Standard' ? withPosition(v.ruleset, rec.start.name, rec.start.text) || v.ruleset : v.ruleset;
  return R.rulesAt(rs, rec ? rec.date : null);
}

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
      el('ol', { class: 'vr-rules-list' }, m.rules.map((r) => el('li', { text: r }))),
      v.ruleset.seats.length === 2 ? el('p', { class: 'muted vr-rules-note', text: 'Plays from any of the usual start positions (Turn Zero, Two Timelines, the small boards...): pick one when you start a game.' }) : null,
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
export function resultText(st, names) {
  const o = st.over;
  if (!o) return '';
  const nm = (s) => names[s] || st.rs.seats[s].name;
  const WHY = { hill: 'king of the hill', explosion: 'king blown up', last: 'last player standing', claim: 'claimed win', royal: 'king captured', checkmate: 'checkmate', stalemate: 'stalemate', exiled: 'stalemate, the other side exiled', resign: 'resignation', flag: 'time out', agreement: 'agreement', abandoned: 'abandoned' };
  const why = WHY[o.reason] || o.reason;
  if (o.reason === 'aborted') return 'Aborted';
  if (o.reason === 'partner') {
    const on = `${WHY[o.why] || o.why || 'the end'} on the other board`;
    return o.draw ? `Draw (${on})` : `${o.winners.map(nm).join(' & ')} wins (${on})`;
  }
  if (o.draw) return `Draw (${why})`;
  if (o.ranking && st.scoring) return `${nm(o.winners[0])} wins on points (${why})`;
  return `${o.winners.map(nm).join(' & ')} ${o.winners.length > 1 ? 'win' : 'wins'} (${why})`;
}

export class VariantsPage {
  constructor(app) {
    this.app = app;
    this.root = $('#variants');
    this.game = null;
    this.keys = (e) => this.key(e);
    // Online play (rooms, the lobby, games against other players): online.js.
    this.onlinePlay = new OnlineVariants(this, { Table, toast, resultText, fmtClock, seatRot });
  }

  async activate(params) {
    document.addEventListener('keydown', this.keys, true);
    const id = params.get('variant');
    const saved = params.get('saved');
    const online = params.get('online');
    if (online) return this.onlinePlay.openOnline(online);
    // The games kept here before they joined Your games: there now.
    if (saved != null) { await migrateSaved(); location.replace('#/games'); return; }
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
    // The filters: every tag that more than one variant has (2 players, 4 players, Teams, Kairos...).
    const counts = new Map();
    for (const v of all) for (const t of v.tags) if (t !== 'Online') counts.set(t, (counts.get(t) || 0) + 1);
    const tags = [...counts].filter(([, n]) => n > 1).map(([t]) => t)
      .sort((a, b) => (/players/.test(b) - /players/.test(a)) || a.localeCompare(b));
    if (this.filter !== 'All' && !tags.includes(this.filter)) this.filter = 'All';
    this.chips = el('div', { class: 'vr-chips', role: 'toolbar', 'aria-label': 'Filter the variants' },
      ['All', ...tags].map((t) => el('button', { type: 'button', class: 'vr-chip', dataset: { tag: t }, 'aria-pressed': String(t === this.filter),
        onclick: () => { this.filter = t; sessionStorage.setItem(FILTER, t); this.drawCatalog(); } },
        t === 'Kairos' ? svg('i-cpu', 'vr-chip-ic') : null, t, el('span', { class: 'vr-chip-n', text: String(t === 'All' ? all.length : counts.get(t)) }))));
    const search = el('input', { class: 'input vr-search', type: 'search', placeholder: 'Search variants', 'aria-label': 'Search variants',
      oninput: (e) => { this.search = e.target.value.trim().toLowerCase(); this.drawCatalog(); } });
    this.catalog = el('div', { class: 'vr-catalog' });
    this.root.replaceChildren(el('div', { class: 'vr-list' },
      el('header', { class: 'vr-hero' },
        el('div', { class: 'vr-hero-text' },
          el('h1', { text: 'Rule variants' }),
          el('p', { class: 'muted', text: 'New rules in the multiverse: more players, a duck, hidden pieces, explosions, drops, spells, hexagons. Play them online from any start position, against Kairos, or study them on the analysis board.' })),
        el('div', { class: 'vr-hero-stats' },
          el('div', {}, el('b', { text: String(all.length) }), el('span', { text: 'variants' })),
          el('div', {}, el('b', { text: String(all.filter((v) => v.tags.includes('Kairos')).length) }), el('span', { text: 'with Kairos' })),
          el('div', { class: 'vr-hero-live' }, el('b', { class: 'vr-open-total', text: '–' }), el('span', { text: 'open rooms' })))),
      el('div', { class: 'vr-toolbar' }, this.chips, search),
      this.catalog,
      this.onlinePlay.lobbySection(all),
      el('p', { class: 'muted vr-more' }, 'Your variant games are in ', el('a', { href: '#/games', text: 'Your games' }), ', with the others. More ideas and how variants are classified: ', el('a', { href: 'https://github.com/FirePlank/5d-chess-lab/blob/main/docs/design/variant_catalog.md', target: '_blank', rel: 'noopener', text: 'the variant catalogue' }), '.')));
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

  /** A variant's tags as chips (Kairos marked as the engine's). */
  tagChips(v, players = true) {
    return el('div', { class: 'vr-tags' }, v.tags.filter((t) => t !== 'Online' && (players || !/players/.test(t))).map((t) => (t === 'Kairos'
      ? el('span', { class: 'vr-tag kairos', title: 'Kairos, the site\'s engine, plays this variant' }, svg('i-cpu', 'vr-tag-ic'), 'Kairos')
      : el('span', { class: 'vr-tag', text: t }))));
  }

  /** The play actions of a variant: Play online, and Play Kairos if the engine plays it. */
  actions(v, big = false) {
    return el('div', { class: 'vr-card-actions' + (big ? ' big' : '') },
      el('button', { class: 'btn primary', type: 'button', text: 'Play online', title: 'The game options, as for any game: start position, clock, side, open or for a friend', onclick: () => this.playOnline(v) }),
      kairosButton(this, v, startsFor));
  }

  /** The small actions: its analysis board (if it has one) and the rules. */
  iconActions(v) {
    const m = v.meta;
    return el('span', { class: 'vr-icon-actions' },
      m.format ? null : el('a', { class: 'btn vr-icon-btn', href: `#/analysis?rules=${encodeURIComponent(v.id)}`, title: 'Analysis board', 'aria-label': `${m.name} analysis board` }, svg('i-search')),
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
        el('ul', { class: 'vr-spot-rules' }, m.rules.slice(1, 4).map((r) => el('li', { text: r }))),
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
  playOnline(v, mode = 'online') {
    if (!(store(RULES_SEEN) || {})[v.id]) { showRules(v, { then: () => this.playOnline(v, mode), action: 'Continue' }); return; }
    const setup = this.app.pages.home && this.app.pages.home.setup;
    if (!setup) { toast('Online play is still loading'); return; }
    setup.open(mode, { rules: v.id });
  }

  // ------------------------------------------------------------------ a game

  /** #/variants/<id>, the old address of a variant's analysis board: it is on the Analysis page now. */
  openGame(id) {
    location.replace(`#/analysis?rules=${encodeURIComponent(id)}`);
  }

  /**
   * The analysis board of rule variant `id` inside the Analysis page (analysis.js), which gives
   * `host`: {area, side} for the board and the side panels, and `sync(table)`, called after each
   * render (the page's own controls: Continue from here, Save...). `game`: a game of Your games
   * to open (history.js id). Resolves to the variant, or null.
   */
  async hostAnalysis(id, host, { game = null, record = null } = {}) {
    const v = await loadVariant(id);
    if (!v || v.meta.format) return null;
    const saved = game != null ? await getGame(game).catch(() => null) : null;
    if (game != null && !(saved && saved.rules === id && saved.record)) toast('That game is no longer in Your games', { error: true });
    if (this.game) this.game.stop();
    this.hosting = host;
    if (!this.hostKeys) document.addEventListener('keydown', (this.hostKeys = this.keys), true);
    let linked = null;
    if (record) try { linked = (await readRecord(record, id)).rec; } catch (e) { toast(e.message, { error: true }); }
    let rec = linked || (saved && saved.rules === id && saved.record ? analysisFrom(v, saved.record, saved.id) : (store(ANALYSIS) || {})[id]);
    // A new board (or an empty one left from before Turn Zero was the default) starts at Turn Zero.
    if (!rec || (!rec.turns.length && !rec.start && !(rec.tree && rec.tree.length > 1))) rec = analysisRecord(v, { start: await defaultStart(v) });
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
      store(ANALYSIS, { ...(store(ANALYSIS) || {}), [id]: rec });
    }
    host.area.replaceChildren();
    host.side.replaceChildren();
    this.game = new Table(this, v, rec, { live: true, host });
    return v;
  }

  /** The Analysis page shows standard 5D (or leaves): its rule variant board goes. */
  unhost() {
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
    if (!v) { location.replace('#/variants'); return; }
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

/** A fresh analysis record of variant v (from start position `start`, in `mode`). */
function analysisRecord(v, { start = null, mode = null } = {}) {
  return { variant: v.id, analysis: true, mode: mode || (v.meta.modes ? v.meta.modes[0].id : 'ffa'), start,
    names: v.ruleset.seats.map((s) => s.name), tc: null, turns: [], clocks: null, date: Date.now() };
}

/** The variant a text names (5dpgn's [Rules] or [Variant], 5DUCI's `variant`, a JSON record's), or null. */
export function textVariant(text) {
  const t = String(text).trim();
  if (t.startsWith('{')) {
    try { const o = JSON.parse(t.split('\n')[0]); const r = o.record || o; return o.rules || (Array.isArray(r.turns) && typeof r.variant === 'string' ? r.variant : null); } catch { return null; }
  }
  const { head } = pgnParts(t);
  if (head.Rules) return head.Rules;
  if (head.Variant) { const v = VARIANTS.find((x) => x.id === head.Variant.toLowerCase()); if (v) return v.id; }
  const u = !Object.keys(head).length && uciParts(t);
  return u && u.variant ? u.variant : null;
}

/** A start position by its name (one of the variant's), or a position's text ('Custom'). */
async function startNamed(v, name) {
  if (!name || name === 'Standard') return null;
  if (/^size\s/.test(name)) return { name: 'Custom', text: name };
  const p = (await startsFor(v)).find((x) => x.name === name);
  if (!p) throw new Error(`${v.meta.name} has no start position "${name}"`);
  return { name: p.name, text: p.position };
}

/**
 * A record pasted, loaded or linked, as the analysis record of its variant's board: 5dpgn (every
 * line), 5DUCI (the line), or a JSON record (Your games' export). Its variant is the text's, else
 * `fallback` (a standard 5D game read on a variant's board). Resolves to {v, rec}.
 */
export async function readRecord(text, fallback = null) {
  const t = String(text).trim();
  const id = textVariant(t) || fallback;
  const v = id && await loadVariant(id);
  if (!v) throw new Error(id ? `Unknown variant "${id}"` : 'Paste a 5dpgn or 5DUCI of a rule variant game, as Export gives it');
  if (v.meta.format) throw new Error(`${v.meta.name} has no analysis board`);
  const fresh = (start, mode, date) => ({ ...analysisRecord(v, { start, mode }), date: date || Date.now(), fromGame: true });
  const startOf = (rec) => R.replay(rulesetOf(v, rec), { ...rec, turns: [] })[0];
  if (t.startsWith('{')) {
    const o = JSON.parse(t.split('\n')[0]);
    const r = o.record || o;
    if (!Array.isArray(r.turns)) throw new Error('That is not a rule variant record');
    const base = analysisRecord(v, { start: null, mode: r.mode || null });
    const start = typeof r.start === 'string' ? await startNamed(v, r.start) : r.start || null;
    return { v, rec: analysisFrom(v, { ...base, ...r, start, variant: v.id, names: Array.isArray(r.names) && r.names.length === base.names.length ? r.names : base.names, analysis: Array.isArray(r.tree) }) };
  }
  const { head, body } = pgnParts(t);
  const u = !Object.keys(head).length ? uciParts(t) : null;
  if (u) {
    const rec = fresh(await startNamed(v, u.position), u.mode, u.date);
    rec.turns = readUciMoves(startOf(rec), u.moves);
    return { v, rec };
  }
  const when = head.UTCDate ? Date.parse(`${head.UTCDate.replace(/\./g, '-')}T${head.UTCTime || '00:00:00'}Z`) : null;
  const rec = fresh(await startNamed(v, head.Position || head.Board), head.VariantMode, Number.isFinite(when) ? when : null);
  const seats = v.ruleset.seats;
  rec.names = seats.map((s, i) => head[seats.length === 2 ? (i ? 'Black' : 'White') : s.name.replace(/\s+/g, '')] || s.name);
  const { tree, at } = readPgnMoves(startOf(rec), body);
  if (tree.length < 2 && /\S/.test(body.replace(/(1-0|0-1|1\/2-1\/2|\*)/g, ''))) throw new Error('No turns could be read');
  const path = [];
  for (let c = at; c; c = tree[c][0]) path.unshift(tree[c][1]);
  return { v, rec: { ...rec, turns: path, tree, at } };
}

/**
 * The analysis record of game record `rec` (a game played, or an analysis saved: its tree too),
 * by its own rules; `saved`: its id in Your games, to save it there again.
 */
function analysisFrom(v, rec, saved = null) {
  if (rec.analysis) return { ...rec, fromGame: true, saved };
  const turns = rec.turns.map((t) => (t.event ? { seat: t.seat, event: t.event } : { seat: t.seat, moves: t.moves }));
  // A resignation or a flag at the end is not a position: play on from the last move.
  while (turns.length && turns[turns.length - 1].event) turns.pop();
  return { ...analysisRecord(v, { start: rec.start, mode: rec.mode }), names: rec.names.slice(), turns,
    date: rec.date || Date.now(), fromGame: true, saved, result: rec.result || null };
}

/** One game on the page: the analysis board, a saved game, or (online.js) an online game. */
class Table {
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
    this.offPersp = () => window.removeEventListener('prefs-change', showPersp);
    window.addEventListener('prefs-change', showPersp);
    this.board.onSquare = (p) => this.click(p);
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
    else if (this.board && !this.rotTouched) this.board.setRotation(0);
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
    d.undo = el('button', { class: 'btn sm', type: 'button', text: 'Undo', title: 'Take back the last move of this turn (Backspace)', onclick: () => this.undo() });
    d.clear = el('button', { class: 'btn sm', type: 'button', text: 'Clear', title: 'Clear this turn (Esc)', onclick: () => this.clear() });
    d.submit = el('button', { class: 'btn sm primary', type: 'button', text: 'Submit', title: 'Submit the turn (Enter)', onclick: () => this.submit() });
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
        d.persp = tool('i-cube', 'View (V)', () => togglePerspective())),
      d.draft, d.coord, d.curtain, el('div', { class: 'toast-host', id: 'vr-toasts' }));
    d.canvas.addEventListener('pointermove', (e) => {
      const p = this.board && this.board.hit(e.clientX, e.clientY);
      d.coord.textContent = p ? `${R.boardName(this.shown, p[0], p[1])} ${R.squareName(this.shown, p[2], p[3])}` : '';
    });
    // The side panel.
    d.title = el('div', { class: 'vr-title' });
    d.bars = el('div', { class: 'vr-bars' });
    d.status = el('div', { class: 'play-status' });
    d.tl = el('div', { class: 'tl-line vr-tl' });
    d.note = el('div', { class: 'vr-note hidden' });
    d.moves = el('div', { class: 'moves play-moves vr-moves' });
    const ctrl = (icon, title, fn) => el('button', { class: 'ctrl', type: 'button', title, 'aria-label': title, onclick: fn }, svg(icon));
    // The analysis board's has auto-play between them, as the standard analysis board's.
    d.play = this.analysis ? el('button', { class: 'ctrl', type: 'button', title: 'Auto-play (Space)', 'aria-label': 'Auto-play', onclick: () => this.toggleAutoplay() },
      svg('i-play', 'when-paused'), svg('i-pause', 'when-playing')) : null;
    d.nav = el('div', { class: 'controls og-nav', role: 'toolbar', 'aria-label': 'Navigate' },
      ctrl('i-first', 'First (Home)', () => this.go(0)), ctrl('i-prev', 'Previous (←)', () => this.step(-1)), d.play,
      ctrl('i-next', 'Next (→)', () => this.step(1)), ctrl('i-last', 'Last (End)', () => this.go(null)));
    d.result = el('div', { class: 'game-result hidden' });
    const act = (icon, text, fn) => el('button', { class: 'ctrl-text', type: 'button', onclick: fn }, svg(icon), el('span', { text }));
    d.resign = act('i-flag', 'Resign', () => this.resign());
    d.claim = act('i-trophy', 'Claim win', () => this.claim());
    d.drawBtn = act('i-half', 'Draw', () => this.draw());
    // The standard game's actions (index.html #side-game): Resign and Draw while it is played;
    // Analysis and New game at the end; Spectating for those watching.
    d.newGame = act('i-search', 'Analysis', () => this.analyse());
    d.newGame.title = 'Open in the analysis board';
    d.newLink = el('a', { class: 'ctrl-text', href: '#/', title: 'Back to the lobby' }, svg('i-plus'), el('span', { text: 'New game' }));
    d.spectating = el('span', { class: 'og-spectating hidden' }, svg('i-eye'), 'Spectating');
    d.tools = el('div', { class: 'vr-tools' });
    d.actions = el('div', { class: 'og-actions vr-actions' }, d.resign, d.claim, d.drawBtn, d.newGame, d.newLink, d.spectating);
    d.live = el('div', { class: 'panel play-live vr-live' }, d.title, d.tools, d.bars, d.status, d.tl, d.note, d.moves, d.nav, d.result, d.actions);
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
    d.moves.className = 'moves';
    d.moves.setAttribute('tabindex', '0');
    d.moves.setAttribute('aria-label', 'Actions');
    d.nav.className = 'controls';
    return [
      el('div', { class: 'panel game-info' }, d.players, d.meta, d.bars, d.status, d.tl, d.note, d.tools),
      d.engineSlot,
      el('div', { class: 'panel moves-panel' }, d.moves, d.nav),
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
      if (s1) this.push(s1, { place: p });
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
      this.stop();
      const rec = analysisRecord(this.v, { start, mode });
      const all = store(ANALYSIS) || {};
      store(ANALYSIS, { ...all, [this.v.id]: rec });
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
  async analyse() {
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
    store(ANALYSIS, { ...(store(ANALYSIS) || {}), [this.v.id]: analysisFrom(this.v, this.rec) });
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
    this.push(s1, m, R.moveText(before, m));
    sounds.play(m.cap ? 'capture' : 'move');
    this.dropKind = null;
    if (s1.over) this.finishTurn();
  }

  push(st, step, text) {
    this.draft.push({ st, step, text: text || R.moveText(this.cur, step) });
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
      store(ANALYSIS, { ...(store(ANALYSIS) || {}), [this.v.id]: this.snapshot() });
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
    if (bar) {
      bar.querySelector('.clock').textContent = fmtClock(left);
      bar.classList.toggle('low', left < 20000);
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

  key(e) {
    const k = e.key;
    if (k === 'ArrowLeft') this.step(-1);
    else if (k === 'ArrowRight') this.step(1);
    else if (k === 'Home') this.go(0);
    else if (k === 'End') this.go(null);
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
    if (this.rec.turns.length && !this.kairosPlays()) return { ok: false, why: `Kairos does not play ${this.v.meta.name}: a game from here can only start at the start position` };
    return { ok: true, why: 'Play on from the position shown: against the computer, a friend or online' };
  }

  kairosPlays() { return this.n === 2 && !this.v.meta.format && enginePlays(this.v.id, this.rs); }

  /**
   * "Continue from here", as the standard board's dialog: against Kairos from the position
   * shown (on this page, the line so far as its record); a friend or online from the start.
   */
  continueHere() {
    this.stopAutoplay();
    if (!this.continueState().ok) return;
    const dlg = $('#dlg-continue');
    const atStart = !this.rec.turns.length;
    for (const a of dlg.querySelectorAll('a[data-mode]')) {
      const mode = a.dataset.mode;
      a.classList.toggle('hidden', mode === 'computer' ? !this.kairosPlays() : !atStart);
      a.href = location.hash;
      a.onclick = (e) => { e.preventDefault(); dlg.close(); this.continueWith(mode); };
    }
    dlg.showModal();
  }

  continueWith(mode) {
    if (mode !== 'computer') { this.page.playOnline(this.v, mode); return; }
    if (!this.rec.turns.length) { openVsKairos(this.page, this.v, startsFor); return; }
    const seat = R.toMove(this.committed);
    const level = Number(localStorage.getItem('variantKairosLevel')) || 4;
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
    store(ANALYSIS, { ...(store(ANALYSIS) || {}), [v.id]: rec });
    if (v.id !== this.v.id) { location.hash = `#/analysis?rules=${encodeURIComponent(v.id)}`; return; }
    this.stop();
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
      const live = st.alive[i];
      // Free-for-all: each player's own timelines made, by the score.
      const mineTl = tlc.bySeat ? tlc.bySeat[i] : null;
      const bar = el('div', { class: 'player-bar vr-bar' + (playing && i === this.seat ? ' running' : '') + (live ? '' : ' out') },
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
        const orbs = el('div', { class: 'vr-mana', title: `Mana ${book.mana} of ${book.max}` },
          ...Array.from({ length: book.max }, (_, k) => el('span', { class: 'vr-orb' + (k < book.mana ? ' full' : '') })),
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
            style: `color:${this.n === 2 ? (i === 0 ? '#f4f4f0' : '#1c1c1c') : s.color}`, onclick: () => this.pickDrop(k),
          }, el('span', { class: 'g', text: GLYPH[k] }), n > 1 ? el('span', { class: 'n', text: String(n) }) : null))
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
      d.gmResult.textContent = this.over ? (this.committed.over.draw ? '½-½' : this.committed.over.winners && this.committed.over.winners.includes(0) ? '1-0' : '0-1') : '*';
      d.meta.textContent = [this.v.meta.name, this.rec.start ? this.rec.start.name : 'Standard', this.v.meta.modes ? this.v.meta.modes.find((m) => m.id === this.rec.mode).name : null].filter(Boolean).join(' · ');
    }
    // Status.
    let status = '';
    if (this.over) status = '';
    else if (viewing) status = `Turn ${this.viewAt} of ${this.positions.length - 1}`;
    else if (this.seat != null) status = `${names[this.seat]} to move`;
    if (this.analysis && this.over) status = resultText(this.committed, names);
    d.status.textContent = status;
    d.tl.replaceChildren(...this.timelineLine(st, tlc, names, seats));
    d.status.style.color = !this.over && !viewing && this.seat != null && this.n > 2 ? seats[this.seat].color : '';
    const note = !this.over && !viewing && this.rs.hooks && this.rs.hooks.note ? this.rs.hooks.note(this.committed, this.seat, names) : '';
    d.note.textContent = note;
    d.note.classList.toggle('hidden', !note);
    this.renderMoves();
    this.showResult(this.over ? resultText(this.committed, names) : '', this.committed.over);
    d.resign.classList.toggle('hidden', !playing || this.analysis);
    d.drawBtn.classList.toggle('hidden', !playing || this.analysis || !!this.rec.engine); // no draw offers to Kairos
    d.claim.classList.toggle('hidden', !(playing && !this.analysis && R.canClaim(this.committed, this.seat)));
    // Variants without an analysis board (Bughouse) have nowhere to open a game.
    d.newGame.classList.toggle('hidden', (!this.analysis && this.live && !this.over) || (!this.analysis && !!this.v.meta.format && this.v.meta.format !== true));
    d.newLink.classList.toggle('hidden', this.analysis || !this.over);
    d.tools.classList.toggle('hidden', !this.analysis);
    // The action bar.
    // As the standard game's: only once the turn has a move (or, blindfolded, for the peek).
    // A spell being aimed shows the bar too: its hint says how to aim.
    d.draft.classList.toggle('hidden', !playing || (!this.draft.length && !this.rec.blind && !this.spellArm));
    d.chips.replaceChildren(...this.draft.map((x) => el('span', { class: 'chip', text: x.text })));
    d.undo.disabled = !this.draft.length;
    d.clear.disabled = !this.draft.length;
    d.peek.classList.toggle('hidden', !this.rec.blind);
    const overlay = { must: new Set(), may: new Set(), checks: [], targets: [], draft: [], last: null };
    if (playing) {
      const ss = R.submitStatus(this.cur, this.seat);
      d.submit.disabled = !ss.ok;
      let hint = ss.ok ? 'Ready: submit the turn' : ss.reason;
      d.hint.classList.toggle('bad', !!ss.check);
      if (ss.check) overlay.checks.push({ from: ss.check.from, to: ss.check.to });
      const p = R.playable(this.cur, this.seat);
      overlay.must = new Set(p.must);
      overlay.may = new Set(p.may);
      // As the standard board: a "!" beside each timeline that must move where not moving leaves
      // a king in check; a click shows the check. Four players add threats (attacks by the
      // players after the next one, legal to leave), in orange, behind the same badges.
      overlay.badgeChecks = [];
      const own = (c) => [...new Set([c.from[0], c.to[0]])].filter((l) => overlay.must.has(l) || overlay.may.has(l));
      if (!this.draft.length && this.rs.check !== 'none') {
        for (const c of R.passChecks(this.committed, this.seat)) {
          const lines = [...new Set([c.from[0], c.to[0]])].filter((l) => overlay.must.has(l));
          if (lines.length) overlay.badgeChecks.push({ from: c.from, to: c.to, lines });
        }
      }
      if (this.rs.check !== 'none' && this.n > 2) {
        const th = R.threats(this.cur, this.seat);
        for (const t of th) {
          const lines = own(t).length ? own(t) : [t.to[0]];
          overlay.badgeChecks.push({ from: t.from, to: t.to, lines, color: 'rgba(240,150,30,.9)', arrow: 'rgba(240,150,30,.75)' });
        }
        if (th.length && ss.ok) hint = `Ready. Threat: ${[...new Set(th.map((t) => names[t.by]))].join(', ')} attacks your king (${this.draft.length ? 'the orange arrow' : 'the ! shows it'})`;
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
    // The last turn (the standard board's last action): its moves' squares and arrows.
    const ti = viewing ? this.viewAt - 1 : this.rec.turns.length - 1;
    const lastTurn = this.rec.turns[ti];
    if (lastTurn && lastTurn.moves && !(playing && this.draft.length)) overlay.last = lastTurn;
    // Hidden information: the seat to move sees its own view; everything once the game is over.
    if (this.hidden && !this.over && this.rs.hooks.visibility) {
      // The last turn's squares show where this seat sees them (the board hides the rest).
      overlay.visible = this.fog(st, playing, viewing);
    }
    if (this.analysis && this.viewAs != null) overlay.visible = this.rs.hooks.visibility(st, this.viewAs);
    overlay.blind = !!this.rec.blind && !this.over && !this.peeking;
    if (this.rs.hooks && this.rs.hooks.marks) overlay.marks = this.rs.hooks.marks(st);
    d.curtain.classList.toggle('hidden', !(this.curtain && playing));
    if (this.curtain && playing) d.curtainText.textContent = `${names[this.seat]} to move. Pass the device, then show the boards.`;
    // A turn being built shows the boards the eliminated seats after it will pass on (4 players).
    this.board.setState(playing && this.draft.length ? R.withPasses(st) : st);
    if (this.engine && this.engine.pvArrows) overlay.pv = this.engine.pvArrows();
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
    return this.rs.hooks.visibility(st, who);
  }

  renderMoves() {
    if (this.analysis) { this.renderTree(); return; }
    // As the standard game's list: a numbered row per round, a column per side (two players), or
    // the round's turns one under another, each with its seat's dot (four players).
    const d = this.dom, seats = this.rs.seats, n = seats.length;
    const rows = [];
    let row = null, round = -1;
    if (!this.rec.turns.length) rows.push(el('div', { class: 'moves-empty', text: 'No actions yet.' }));
    const first = this.positions[0] ? R.toMove(this.positions[0]) : 0;
    this.rec.turns.forEach((t, i) => {
      const before = this.positions[i], after = this.positions[i + 1];
      let text;
      if (this.hidden && !this.over && !t.event) {
        const k = t.n != null ? t.n : t.moves.filter((r) => r.length === 8).length;
        text = `${k} move${k === 1 ? '' : 's'}`;
      } else {
        try { text = R.turnText(before, t, after); } catch (e) { text = '?'; }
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
      const mv = el('div', { class: 'mv' + (cur ? ' cur' : '') + (this.hidden && !this.over ? ' vr-hidden' : ''), title: this.rec.names[t.seat], onclick: () => (cur ? this.focusTurn(t) : this.go(i + 1)) },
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
    const textOf = (id) => { try { return R.turnText(this.posOf(T[id].parent), T[id].turn, this.posOf(id)); } catch (e) { return '?'; } };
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
          wrap.append(hook(el('span', { class: 'vmv' + (c === this.node ? ' cur' : ''), title: this.rec.names[T[c].turn.seat] }, dot(c), label + textOf(c)), c));
          for (const alt of T[c].children.slice(1)) { wrap.append('('); firstOne = true; walk(alt); wrap.append(')'); }
          c = T[c].children[0];
        }
      };
      walk(start);
      return wrap;
    };
    const rows = [];
    if (!T[0].children.length) rows.push(el('div', { class: 'moves-empty', text: 'No actions yet.' }));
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
      const mv = hook(el('div', { class: 'mv' + (id === this.node ? ' cur' : ''), title: this.rec.names[T[id].turn.seat] }, dot(id), textOf(id)), id);
      (n > 2 ? row.lastChild : row).append(mv);
      if (n === 2 && black) row = null;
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

export { VARIANTS };

