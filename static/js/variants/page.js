// The rule variants page (#/variants): the list of variants, a hot-seat game table for any of
// them, and the viewer of saved games. Every variant is a ruleset of the variant core
// (core/rules.js) listed in registry.js; nothing here is specific to one variant.
import * as R from './core/rules.js';
import { VariantBoard } from './board.js';
import { VARIANTS, loadAll, loadVariant } from './registry.js';
import { stateFromView } from './core/view.js';
import { sounds } from '../sound.js';
import { $, el, toast as siteToast, store, confirmDialog } from '../util.js';
import { edge, rpc, query, live, sb, pid, tab, serverNow, syncClock, report } from '../net.js';

/** A toast over the variant board (the site's toast host is on the other board page). */
function toast(msg, { error = false, ms = 3200 } = {}) {
  const host = document.getElementById('vr-toasts');
  if (!host || !host.isConnected) return siteToast(msg, { error, ms });
  const t = el('div', { class: 'toast' + (error ? ' err' : ''), text: msg });
  host.append(t);
  setTimeout(() => t.remove(), ms);
}

const CURRENT = 'variantCurrent';
const SAVED = 'variantGames';
const MAX_SAVED = 60;

const fmtClock = (ms) => {
  if (ms == null) return '';
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (ms < 10000) return `0:${(ms / 1000).toFixed(1).padStart(4, '0')}`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};
const seatRot = (n, s) => Math.round((s * 4) / n) % 4;
const samePoint = (a, b) => a && b && a.every((c, i) => c === b[i]);

/** The words for a finished game. */
export function resultText(st, names) {
  const o = st.over;
  if (!o) return '';
  const nm = (s) => names[s] || st.rs.seats[s].name;
  const why = { last: 'last player standing', claim: 'claimed win', royal: 'king captured', checkmate: 'checkmate', stalemate: 'stalemate', resign: 'resignation', flag: 'time out', agreement: 'agreement', abandoned: 'abandoned' }[o.reason] || o.reason;
  if (o.reason === 'aborted') return 'Aborted';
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
  }

  async activate(params) {
    document.addEventListener('keydown', this.keys, true);
    const id = params.get('variant');
    const saved = params.get('saved');
    const online = params.get('online');
    if (online) return this.openOnline(online);
    if (saved != null) return this.openSaved(Number(saved));
    if (id) return this.openGame(id);
    return this.showList();
  }

  deactivate() {
    document.removeEventListener('keydown', this.keys, true);
    this.stopLobby();
    if (this.game) { this.game.stop(); this.game = null; }
  }

  // ------------------------------------------------------------------ the list

  async showList() {
    if (this.game) { this.game.stop(); this.game = null; }
    this.stopLobby();
    const all = await loadAll();
    const saved = store(SAVED) || [];
    const current = store(CURRENT);
    this.root.replaceChildren(el('div', { class: 'vr-list' },
      el('header', { class: 'vr-hero' },
        el('h1', { text: 'Rule variants' }),
        el('p', { class: 'muted', text: 'The variants on the Play page are start positions with the normal rules. These change the rules themselves: more players, a duck, hidden pieces. Play them here on one device (hot-seat) or online, each player on their own device, and every game is saved so you can step through it afterwards. Kairos does not play them yet.' })),
      current && !current.over ? el('a', { class: 'vr-resume panel', href: `#/variants/${current.variant}` },
        el('span', { text: `Continue your ${(all.find((v) => v.id === current.variant) || {}).meta?.name || current.variant} game` }), el('span', { class: 'muted', text: `${current.turns.length} turn${current.turns.length === 1 ? '' : 's'}` })) : null,
      el('div', { class: 'vr-cards' }, all.map((v) => this.card(v))),
      this.lobbySection(all),
      el('section', { class: 'vr-saved panel' },
        el('h2', { text: 'Your variant games' }),
        saved.length ? el('div', { class: 'vr-saved-rows' }, saved.slice().reverse().map((g, ri) => {
          const i = saved.length - 1 - ri;
          const v = all.find((x) => x.id === g.variant);
          return el('a', { class: 'vr-saved-row', href: `#/variants/saved/${i}` },
            el('span', { class: 'vr-saved-name', text: v ? v.meta.name : g.variant }),
            el('span', { text: g.mode === 'teams' ? 'Teams' : '' }),
            el('span', { class: 'vr-saved-res', text: g.result || 'Unfinished' }),
            el('span', { class: 'muted', text: `${g.turns.length} turn${g.turns.length === 1 ? '' : 's'} · ${new Date(g.date).toLocaleDateString()}` }));
        })) : el('p', { class: 'muted', text: 'Games you finish here are kept in this browser.' })),
      el('p', { class: 'muted vr-more', html: null }, 'More ideas and how variants are classified: ', el('a', { href: 'https://github.com/FirePlank/5d-chess-lab/blob/main/docs/design/variant_catalog.md', target: '_blank', rel: 'noopener', text: 'the variant catalogue' }), '.')));
  }

  card(v) {
    const m = v.meta;
    const modes = m.modes || [{ id: 'ffa', name: 'Play' }];
    return el('article', { class: 'vr-card panel' },
      el('div', { class: 'vr-card-head' },
        el('h2', { text: m.name }),
        el('div', { class: 'vr-tags' }, v.tags.map((t) => el('span', { class: 'vr-tag', text: t })))),
      el('p', { class: 'vr-tagline', text: m.tagline }),
      el('details', { class: 'vr-rules' }, el('summary', { text: 'Rules' }), el('ul', {}, m.rules.map((r) => el('li', { text: r })))),
      el('div', { class: 'vr-card-actions' }, modes.map((md, i) => el('button', {
        class: 'btn' + (i === 0 ? ' primary' : ''), type: 'button', title: md.note || '',
        onclick: () => this.setup(v, md.id),
      }, modes.length > 1 ? md.name : 'Play'))),
      el('button', { class: 'btn vr-online-btn', type: 'button', text: 'Create online game', title: 'A room other players join from the lobby or by its link', onclick: () => this.setupOnline(v) }));
  }

  /** The new-game options: names, time control, view. */
  setup(v, mode) {
    const n = v.ruleset.seats.length;
    const prev = store('variantSetup') || {};
    const names = v.ruleset.seats.map((s, i) => el('input', { class: 'input', value: (prev.names && prev.names[n] && prev.names[n][i]) || s.name, maxlength: 20, 'aria-label': `${s.name}'s name` }));
    const minutes = el('select', { class: 'input' }, ['none', 1, 3, 5, 10, 15, 30, 60].map((x) => el('option', { value: x, text: x === 'none' ? 'Unlimited' : `${x} min`, selected: String(prev.minutes ?? 10) === String(x) })));
    const inc = el('select', { class: 'input' }, [0, 2, 5, 10, 20, 30].map((x) => el('option', { value: x, text: `+${x} s`, selected: String(prev.inc ?? 5) === String(x) })));
    const follow = el('input', { type: 'checkbox', checked: prev.follow !== false });
    const blind = el('input', { type: 'checkbox', checked: !!prev.blind });
    const dlg = el('dialog', { class: 'modal vr-setup' },
      el('form', { method: 'dialog', class: 'modal-body' },
        el('h2', { class: 'panel-title', text: `${v.meta.name}${v.meta.modes ? ' · ' + v.meta.modes.find((x) => x.id === mode).name : ''}` }),
        el('div', { class: 'vr-names' }, v.ruleset.seats.map((s, i) => el('label', { class: 'vr-name' }, el('i', { class: 'vr-dot', style: `background:${s.color}` }), names[i]))),
        el('div', { class: 'vr-row' }, el('span', { text: 'Clock' }), minutes, inc),
        el('label', { class: 'vr-row' }, follow, el('span', { text: 'Turn the boards to the player to move' })),
        el('label', { class: 'vr-row' }, blind, el('span', { text: 'Blindfold (pieces hidden; hold Peek to see them)' })),
        el('div', { class: 'modal-actions' },
          el('button', { class: 'btn', value: 'cancel', type: 'submit', text: 'Cancel' }),
          el('button', { class: 'btn primary', value: 'go', type: 'submit', text: 'Start' }))));
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (dlg.returnValue !== 'go') return;
      const opts = { names: names.map((x, i) => x.value.trim() || v.ruleset.seats[i].name), minutes: minutes.value, inc: Number(inc.value), follow: follow.checked, blind: blind.checked };
      store('variantSetup', { ...prev, names: { ...(prev.names || {}), [n]: opts.names }, minutes: opts.minutes, inc: opts.inc, follow: opts.follow, blind: opts.blind });
      const base = opts.minutes === 'none' ? null : Number(opts.minutes) * 60000;
      store(CURRENT, { variant: v.id, mode, names: opts.names, tc: base ? { base, inc: opts.inc * 1000 } : null, follow: opts.follow, blind: opts.blind, turns: [], clocks: base ? new Array(n).fill(base) : null, date: Date.now() });
      if (location.hash === `#/variants/${v.id}`) this.openGame(v.id); else location.hash = `#/variants/${v.id}`;
    });
    dlg.showModal();
  }

  // ------------------------------------------------------------------ a game

  async openGame(id) {
    const v = await loadVariant(id);
    if (!v) { toast('That variant could not be loaded', { error: true }); location.hash = '#/variants'; return; }
    let rec = store(CURRENT);
    if (!rec || rec.variant !== id || rec.over) {
      // No game of this variant going on: the options first.
      this.showList();
      this.setup(v, (v.meta.modes && v.meta.modes[0].id) || 'ffa');
      return;
    }
    this.mount(v, rec, { live: true });
  }

  async openSaved(i) {
    const g = (store(SAVED) || [])[i];
    if (!g) { location.hash = '#/variants'; return; }
    const v = await loadVariant(g.variant);
    if (!v) { location.hash = '#/variants'; return; }
    this.mount(v, g, { live: false });
  }

  mount(v, rec, { live }) {
    if (this.game) this.game.stop();
    this.stopLobby();
    this.root.replaceChildren();
    this.game = new Table(this, v, rec, { live });
  }

  // ------------------------------------------------------------------ online play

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
        el('span', { class: 'vr-saved-name', text: name + (mode ? ` · ${mode.name}` : '') }),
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
  setupOnline(v) {
    const prev = store('variantOnlineSetup') || {};
    const modes = v.meta.modes || null;
    const mode = modes ? el('select', { class: 'input' }, modes.map((m) => el('option', { value: m.id, text: m.name, selected: prev.mode === m.id }))) : null;
    const minutes = el('select', { class: 'input' }, ['none', 1, 3, 5, 10, 15, 30, 60].map((x) => el('option', { value: x, text: x === 'none' ? 'Unlimited' : `${x} min`, selected: String(prev.minutes ?? 10) === String(x) })));
    const inc = el('select', { class: 'input' }, [0, 2, 5, 10, 20, 30].map((x) => el('option', { value: x, text: `+${x} s`, selected: String(prev.inc ?? 5) === String(x) })));
    const seat = el('select', { class: 'input' }, v.ruleset.seats.map((s, i) => el('option', { value: i, text: s.name, selected: i === 0 })));
    const priv = el('input', { type: 'checkbox', checked: !!prev.private });
    const dlg = el('dialog', { class: 'modal vr-setup' },
      el('form', { method: 'dialog', class: 'modal-body' },
        el('h2', { class: 'panel-title', text: `${v.meta.name} online` }),
        mode ? el('div', { class: 'vr-row' }, el('span', { text: 'Mode' }), mode) : null,
        el('div', { class: 'vr-row' }, el('span', { text: 'Clock' }), minutes, inc),
        el('div', { class: 'vr-row' }, el('span', { text: 'Your seat' }), seat),
        el('label', { class: 'vr-row' }, priv, el('span', { text: 'Private (only players with the link can join)' })),
        el('div', { class: 'modal-actions' },
          el('button', { class: 'btn', value: 'cancel', type: 'submit', text: 'Cancel' }),
          el('button', { class: 'btn primary', value: 'go', type: 'submit', text: 'Create' }))));
    document.body.append(dlg);
    dlg.addEventListener('close', async () => {
      dlg.remove();
      if (dlg.returnValue !== 'go') return;
      store('variantOnlineSetup', { mode: mode ? mode.value : prev.mode, minutes: minutes.value, inc: inc.value, private: priv.checked });
      const base = minutes.value === 'none' ? null : Number(minutes.value) * 60000;
      try {
        const r = await edge('variant_create', { variant: v.id, mode: mode ? mode.value : undefined, base_ms: base, inc_ms: base ? Number(inc.value) * 1000 : 0, private: priv.checked, seat: Number(seat.value) });
        location.hash = `#/variants/online/${r.id}`;
      } catch (e) { report(e); }
    });
    dlg.showModal();
  }

  async openOnline(id) {
    if (this.game) { this.game.stop(); this.game = null; }
    this.stopLobby();
    this.root.replaceChildren(el('p', { class: 'muted vr-loading', text: 'Opening the game…' }));
    const c = sb();
    if (!c) { toast('Online play is not available here', { error: true }); return; }
    const { data: row } = await c.from('variant_games').select('*').eq('id', id).maybeSingle();
    if (!row) { toast('That game is gone', { error: true }); location.hash = '#/variants'; return; }
    const v = await loadVariant(row.variant);
    if (!v) { toast('That variant could not be loaded', { error: true }); location.hash = '#/variants'; return; }
    const me = await pid;
    let view = null;
    if (row.hidden && row.status !== 'open') {
      try { view = await edge('variant_view', { id }); } catch (e) { report(e); }
    }
    if (location.hash !== `#/variants/online/${id}`) return; // left while loading
    this.root.replaceChildren();
    this.game = new OnlineTable(this, v, row, me, view);
  }

  key(e) {
    if (!this.game || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input, textarea, select, dialog, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if (this.game.key(e)) { e.preventDefault(); e.stopPropagation(); }
  }
}

/** One game on the page: hot-seat play, the clocks, the record and stepping through it. */
class Table {
  constructor(page, v, rec, { live, online = null }) {
    this.page = page;
    this.online = online;
    this.v = v;
    this.rs = v.ruleset;
    this.n = this.rs.seats.length;
    this.rec = rec;
    this.live = live;
    this.hidden = !!(this.rs.hooks && this.rs.hooks.visibility);
    this.build();
    this.board = new VariantBoard(this.dom.canvas);
    this.board.onSquare = (p) => this.click(p);
    this.board.onDragStart = (p) => this.canDrag(p);
    this.board.onDrop = (a, b) => this.drop(a, b);
    this.positions = this.loadPositions(rec);
    this.viewAt = null; // an index into positions while stepping through the game
    this.startTurn(false);
    this.timer = setInterval(() => this.tick(), 100);
    // Leaving or reloading the page keeps the time used so far in this turn.
    this.onHide = () => { if (this.live && !this.over && this.clockBase && !this.curtain) { this.chargeClock(this.seat, false); this.clockBase = this.rec.clocks.slice(); this.turnStarted = performance.now(); } this.saveCurrent(); };
    window.addEventListener('pagehide', this.onHide);
    this.board.setState(this.cur);
    this.render();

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
    clearInterval(this.timer);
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
    this.seat = this.over ? null : R.toMove(this.committed);
    this.curtain = this.live && this.hidden && !this.over;
    this.turnStarted = performance.now();
    this.clockBase = this.rec.clocks ? this.rec.clocks.slice() : null;
    if (this.rec.follow && this.seat != null) this.board && this.board.setRotation(seatRot(this.n, this.seat));
    else if (this.board && !this.rotTouched) this.board.setRotation(0);
    if (sound) sounds.play(this.over ? 'end' : 'move');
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
        tool('i-flip', 'Turn the boards (U)', () => this.rotate())),
      d.draft, d.coord, d.curtain, el('div', { class: 'toast-host', id: 'vr-toasts' }));
    d.canvas.addEventListener('pointermove', (e) => {
      const p = this.board && this.board.hit(e.clientX, e.clientY);
      d.coord.textContent = p ? `${R.boardName(this.shown, p[0], p[1])} ${R.squareName(this.shown, p[2], p[3])}` : '';
    });
    // The side panel.
    d.title = el('div', { class: 'vr-title' });
    d.bars = el('div', { class: 'vr-bars' });
    d.status = el('div', { class: 'play-status' });
    d.moves = el('div', { class: 'vr-moves' });
    const ctrl = (icon, title, fn) => el('button', { class: 'ctrl', type: 'button', title, 'aria-label': title, onclick: fn }, svg(icon));
    d.nav = el('div', { class: 'controls og-nav', role: 'toolbar' },
      ctrl('i-first', 'First (Home)', () => this.go(0)), ctrl('i-prev', 'Previous (←)', () => this.step(-1)),
      ctrl('i-next', 'Next (→)', () => this.step(1)), ctrl('i-last', 'Last (End)', () => this.go(null)));
    d.result = el('div', { class: 'game-result hidden' });
    const act = (icon, text, fn) => el('button', { class: 'ctrl-text', type: 'button', onclick: fn }, svg(icon), el('span', { text }));
    d.resign = act('i-flag', 'Resign', () => this.resign());
    d.claim = act('i-trophy', 'Claim win', () => this.claim());
    d.drawBtn = act('i-half', 'Draw', () => this.draw());
    d.newGame = act('i-plus', 'New game', () => this.page.setup(this.v, this.rec.mode));
    d.back = el('a', { class: 'ctrl-text', href: '#/variants' }, svg('i-chevron-left'), el('span', { text: 'Variants' }));
    d.actions = el('div', { class: 'og-actions vr-actions' }, d.resign, d.claim, d.drawBtn, d.newGame, d.back);
    const side = el('aside', { class: 'vr-side' },
      el('div', { class: 'panel play-live vr-live' }, d.title, d.bars, d.status, d.moves, d.nav, d.result, d.actions));
    this.page.root.append(el('div', { class: 'vr-game' }, area, side));
    void r;
  }

  // ---- input
  canDrag(p) {
    if (!this.live || this.over || this.viewAt != null || this.curtain || !p) return false;
    const pc = R.pieceAt(this.cur, ...p);
    return !!(pc && pc.s === this.seat && R.movesFrom(this.cur, this.seat, ...p).length);
  }

  click(p) {
    if (!this.live || this.over || this.curtain) return;
    if (this.viewAt != null) { this.go(null); return; }
    if (!p) { this.select(null); return; }
    const st = this.cur;
    if (st.pending.length) {
      const s1 = R.place(st, p);
      if (s1) this.push(s1, { place: p });
      return;
    }
    if (this.selected) {
      const m = R.findMove(st, this.seat, this.selected, p);
      if (m) { this.play(m); return; }
    }
    const pc = R.pieceAt(st, ...p);
    this.select(pc && pc.s === this.seat && R.movesFrom(st, this.seat, ...p).length ? p : null);
  }

  drop(from, to) {
    if (!to || !from || samePoint(from, to)) { this.select(from); return; }
    const m = R.findMove(this.cur, this.seat, from, to);
    if (m) this.play(m); else this.select(null);
  }

  select(p) {
    this.selected = p;
    this.render();
  }

  play(m) {
    const before = this.cur;
    const s1 = R.applyMove(before, m);
    this.push(s1, m, R.moveText(before, m));
    sounds.play(m.cap ? 'capture' : 'move');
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
    const before = this.positions[this.positions.length - 2];
    this.startTurn();
    this.announce(before, this.committed);
    if (this.over) this.finish();
    this.saveCurrent();
    this.board.setState(this.cur);
    this.render();
    this.board.goPresent();
  }

  /** Toasts for what happened between two positions (eliminations, points). */
  announce(a, b) {
    const names = this.rec.names;
    for (const e of b.events.slice(a.events.length)) {
      if (e.type === 'out') {
        const how = { checkmate: 'is checkmated', stalemate: 'is stalemated', royal: 'lost a king', resign: 'resigned', flag: 'ran out of time' }[e.how] || 'is out';
        toast(`${names[e.seat]} ${how}${e.by != null ? ` (${names[e.by]})` : ''}`);
      } else if (e.type === 'multicheck') toast(`${names[e.seat]} attacks ${e.n} kings: +${e.n === 2 ? 5 : 20}`);
    }
  }

  finish() {
    const st = this.committed;
    this.rec.over = true;
    this.rec.result = resultText(st, this.rec.names);
    const saved = store(SAVED) || [];
    saved.push({ ...this.rec, clocks: undefined, date: this.rec.date || Date.now() });
    store(SAVED, saved.slice(-MAX_SAVED));
    this.savedIndex = Math.min(saved.length, MAX_SAVED) - 1;
  }

  saveCurrent() {
    if (!this.live) return;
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
    this.viewAt = i == null || i >= this.positions.length - 1 ? null : Math.max(0, i);
    this.selected = null;
    this.board.setState(this.shown);
    this.render();
  }
  step(d) {
    const last = this.positions.length - 1;
    const at = this.viewAt == null ? last : this.viewAt;
    this.go(at + d);
  }

  key(e) {
    const k = e.key;
    if (k === 'ArrowLeft') this.step(-1);
    else if (k === 'ArrowRight') this.step(1);
    else if (k === 'Home') this.go(0);
    else if (k === 'End') this.go(null);
    else if (k === 'Backspace') this.undo();
    else if (k === 'Escape') { if (this.selected) this.select(null); else this.clear(); }
    else if (k === 'Enter' || k === 'f' || k === 'F') this.submit();
    else if (k === 'p' || k === 'P') this.board.goPresent();
    else if (k === '0') this.board.fit();
    else if (k === '+' || k === '=') this.board.zoomAt(1.25);
    else if (k === '-' || k === '_') this.board.zoomAt(0.8);
    else if (k === 'u' || k === 'U') this.rotate();
    else return false;
    return true;
  }

  // ---- drawing the panel and the overlay
  render() {
    const d = this.dom, st = this.shown, seats = this.rs.seats, names = this.rec.names;
    const viewing = this.viewAt != null;
    const playing = this.live && !this.over && !viewing;
    d.title.replaceChildren(...[el('b', { text: this.v.meta.name }), el('span', { class: 'muted', text: this.v.meta.modes ? ' · ' + this.v.meta.modes.find((m) => m.id === this.rec.mode).name : '' }),
      this.rec.tc ? el('span', { class: 'muted', text: ` · ${this.rec.tc.base / 60000}+${this.rec.tc.inc / 1000}` }) : null,
      this.rec.blind ? el('span', { class: 'muted', text: ` · Blindfold${this.rec.peeks ? ` (${this.rec.peeks} peeks)` : ''}` }) : null].filter(Boolean));
    // Player bars, in turn order.
    d.bars.replaceChildren(...seats.map((s, i) => {
      const live = st.alive[i];
      const bar = el('div', { class: 'player-bar vr-bar' + (playing && i === this.seat ? ' running' : '') + (live ? '' : ' out') },
        el('span', { class: 'side-dot', style: `background:${live ? s.color : '#8d8d8d'}` }),
        el('span', { class: 'pname', text: names[i] }),
        st.teams ? el('span', { class: 'vr-team muted', text: st.teams[i] === 0 ? 'A' : 'B' }) : null,
        st.scoring ? el('span', { class: 'vr-points', title: 'Points', text: String(st.points[i]) }) : null,
        !live ? el('span', { class: 'vr-out', text: 'out' }) : null,
        this.rec.clocks ? el('span', { class: 'clock', text: fmtClock(this.clockOf(i)) }) : null);
      return bar;
    }));
    // Status.
    let status = '';
    if (this.over) status = '';
    else if (viewing) status = `Turn ${this.viewAt} of ${this.positions.length - 1}`;
    else if (this.seat != null) status = `${names[this.seat]} to move`;
    d.status.textContent = status;
    d.status.style.color = !this.over && !viewing && this.seat != null ? seats[this.seat].color : '';
    this.renderMoves();
    d.result.classList.toggle('hidden', !this.over);
    d.result.textContent = this.over ? resultText(this.committed, names) : '';
    d.resign.classList.toggle('hidden', !playing);
    d.drawBtn.classList.toggle('hidden', !playing);
    d.claim.classList.toggle('hidden', !(playing && R.canClaim(this.committed, this.seat)));
    d.newGame.classList.toggle('hidden', this.live && !this.over);
    // The action bar.
    d.draft.classList.toggle('hidden', !playing);
    d.chips.replaceChildren(...this.draft.map((x) => el('span', { class: 'chip', text: x.text })));
    if (!this.draft.length) d.chips.append(el('span', { class: 'muted', text: this.seat != null ? `${names[this.seat]}: your turn` : '' }));
    d.undo.disabled = !this.draft.length;
    d.clear.disabled = !this.draft.length;
    d.peek.classList.toggle('hidden', !this.rec.blind);
    const overlay = { must: new Set(), may: new Set(), arrows: [], checks: [], targets: [] };
    if (playing) {
      const ss = R.submitStatus(this.cur, this.seat);
      d.submit.disabled = !ss.ok;
      let hint = ss.ok ? 'Ready: submit the turn' : ss.reason;
      d.hint.classList.toggle('bad', !!ss.check);
      if (ss.check) overlay.checks.push({ from: ss.check.from, to: ss.check.to });
      // Threats (4 players): attacks by players after the next one.
      if (this.rs.check !== 'none' && this.n > 2) {
        const th = R.threats(this.cur, this.seat);
        for (const t of th) overlay.checks.push({ from: t.from, to: t.to, color: 'rgba(240,150,30,.9)', arrow: 'rgba(240,150,30,.75)' });
        if (th.length && ss.ok) hint = `Ready. Threat: ${[...new Set(th.map((t) => names[t.by]))].join(', ')} attacks your king`;
      }
      d.hint.textContent = hint;
      const p = R.playable(this.cur, this.seat);
      overlay.must = new Set(p.must);
      overlay.may = new Set(p.may);
      if (!this.draft.length && this.rs.check !== 'none') {
        const ch = R.inCheck(this.committed, this.seat);
        if (ch) overlay.checks.push({ from: ch.from, to: ch.to });
      }
      if (this.cur.pending.length) overlay.targets = R.placeOptions(this.cur);
      else if (this.selected) {
        overlay.selected = this.selected;
        overlay.targets = R.movesFrom(this.cur, this.seat, ...this.selected).map((m) => m.to);
      }
      for (const x of this.draft) if (x.step.from && (x.step.from[0] !== x.step.to[0] || x.step.from[1] !== x.step.to[1])) overlay.arrows.push({ from: x.step.from, to: x.step.to, color: hexA(seats[this.seat].color, 0.85) });
    }
    // The last turn's travels, faintly.
    const ti = viewing ? this.viewAt - 1 : this.rec.turns.length - 1;
    const lastTurn = this.rec.turns[ti];
    if (lastTurn && lastTurn.moves && !(playing && this.draft.length)) {
      for (const r of lastTurn.moves) if (r.length === 8 && (r[0] !== r[4] || r[1] !== r[5])) overlay.arrows.push({ from: r.slice(0, 4), to: r.slice(4, 8), color: hexA(seats[lastTurn.seat].color, 0.5), width: 0.2 });
    }
    // Hidden information: the seat to move sees its own view; everything once the game is over.
    if (this.hidden && !this.over && this.rs.hooks.visibility) {
      overlay.visible = this.fog(st, playing, viewing);
      if (!playing) overlay.arrows = [];
    }
    overlay.blind = !!this.rec.blind && !this.over && !this.peeking;
    d.curtain.classList.toggle('hidden', !(this.curtain && playing));
    if (this.curtain && playing) d.curtainText.textContent = `${names[this.seat]} to move. Pass the device, then show the boards.`;
    this.board.setState(st);
    this.board.setOverlay(overlay);
  }

  /** What the board shows through the fog (hidden information): the seat to move's view. */
  fog(st, playing, viewing) {
    const who = playing ? this.seat : (viewing ? null : this.seat);
    if (who == null || this.curtain) return () => false;
    return this.rs.hooks.visibility(st, who);
  }

  renderMoves() {
    const d = this.dom, names = this.rec.names, seats = this.rs.seats;
    const rows = [];
    this.rec.turns.forEach((t, i) => {
      const before = this.positions[i];
      const after = this.positions[i + 1];
      let text;
      if (t.event) text = { resign: 'resigns', flag: 'runs out of time', claim: 'claims the win', draw: 'draw agreed' }[t.event];
      else {
        let s = before;
        const parts = [];
        if (this.hidden && !this.over) {
          const n = t.n != null ? t.n : t.moves.filter((r) => r.length === 8).length;
          text = `${n} move${n === 1 ? '' : 's'}`;
        }
        else {
          for (const r of t.moves) {
            try {
              const step = r.length === 4 ? { place: r } : R.findMove(s, t.seat, r.slice(0, 4), r.slice(4, 8));
              parts.push(R.moveText(s, step));
              s = r.length === 4 ? R.place(s, r) : R.applyMove(s, step);
            } catch (e) { parts.push('?'); }
          }
          text = parts.join(' ');
        }
      }
      const row = el('button', { class: 'vr-turn' + (this.viewAt === i + 1 || (this.viewAt == null && i === this.rec.turns.length - 1) ? ' cur' : ''), type: 'button', onclick: () => this.go(i + 1) },
        el('i', { class: 'vr-dot', style: `background:${seats[t.seat].color}` }),
        el('span', { class: 'vr-turn-n', text: `${names[t.seat]}` }),
        el('span', { class: 'vr-turn-moves', text }));
      rows.push(row);
      if (after) for (const e of after.events.slice(before.events.length)) {
        if (e.type === 'out') rows.push(el('div', { class: 'vr-event', text: `${names[e.seat]} is out (${e.how})${e.by != null ? ` · ${names[e.by]}` : ''}` }));
        if (e.type === 'multicheck') rows.push(el('div', { class: 'vr-event', text: `${names[e.seat]} attacks ${e.n} kings: +${e.n === 2 ? 5 : 20}` }));
      }
    });
    d.moves.replaceChildren(...rows);
    if (this.viewAt == null) d.moves.scrollTop = d.moves.scrollHeight;
  }
}

/**
 * An online game of a rule variant (or its room, before every seat is taken): this player plays
 * their own seat only, the other seats' turns arrive by realtime, and every turn goes through the
 * `game` edge function, which checks it with the same rules core. Hidden information (Fog of war):
 * the page holds only this player's view (core/view.js) until the end reveals the record.
 */
class OnlineTable extends Table {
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
      variant: row.variant, mode: row.mode, online: row.id,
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
        taken ? null : el('button', { class: 'btn sm', type: 'button', text: o.seat >= 0 ? 'Move here' : 'Sit here', onclick: () => this.page.join(r.id, i).then((ok) => ok && this.refresh()) }));
    });
    this.dom.room.replaceChildren(
      el('div', { class: 'vr-room-head' }, el('b', { text: this.v.meta.name }), el('span', { class: 'muted', text: r.private ? 'Private room: share the link' : 'Open room: in the lobby' })),
      ...rows,
      el('div', { class: 'vr-room-actions' },
        el('button', { class: 'btn sm', type: 'button', text: 'Copy link', onclick: () => navigator.clipboard.writeText(location.href).then(() => toast('Link copied'), () => toast(location.href)) }),
        o.seat >= 0 ? el('button', { class: 'btn sm', type: 'button', text: 'Leave', onclick: () => rpc('variant_leave', { p_id: r.id }).then(() => { location.hash = '#/variants'; }, report) }) : null));
  }
}

function svg(id) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#' + id);
  s.append(u);
  return s;
}

function hexA(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export { VARIANTS };

