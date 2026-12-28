// The "Game options" dialog behind the home page's three buttons (after infinitechess.org's):
// variant, time (timed with minutes, increment and the 5D per-timeline delay, or unlimited), side,
// rated or casual against people (rated needs an account, a clock and a rated variant), and
// against Kairos its strength and opening book, and against Kairos or a friend Blindfold (this
// browser's display only) and a clock of its own for each side. The last choices are remembered. Submitting
// creates a lobby seek, a private challenge (and opens its page), a challenge to a player (from
// their profile; they see it in their header), or a game against Kairos.
import { VariantPicker } from './variant-picker.js';
import { edge, rpc, report } from './net.js';
import { loadModule } from './kairos.js';
import { MINUTES, INCREMENTS, TL_DELAYS, PRESETS, tcLabel } from './tc.js';
import { account } from './account.js';
import { setGameView } from './prefs.js';
import { nativePlay, setNativePlay } from './external-engine.js';
import { loadAll } from './variants/registry.js';
import { withPosition } from './variants/core/positions.js';
import { enginePlays } from './variants/engine.js';
import { $, $$, el, store, toast } from './util.js';
import { goTo } from './nav.js';

/** The variants rated games are played in (the server's private.rated_variant). */
export const RATED_VARIANTS = ['Standard', 'Standard - Turn Zero'];

const SUBMIT = { online: 'Create online game', friend: 'Challenge a friend', computer: 'Play against computer' };
const TL_TITLE = 'Each turn the clock first waits this long per active timeline; unused delay is lost (the 5D tournament format: 5 minutes and 3 s per timeline)';
const DEFAULTS = { dbMine: 3, dbTheirs: 3, variant: 'Standard - Turn Zero', timed: true, minutes: 5, inc: 0, tl: 3, side: 'r', level: 4, book: true, rated: true, view: 'normal', rules: 'standard', vmode: 'ffa', seat: -1 };
/** Whether rule variant v is a game of two players on one board (a standard game's shape). */
const twoPlayers = (v) => v.ruleset.seats.length === 2 && !v.meta.roles && !v.meta.room;
/** A king in each seat's colour for the 4-player seat buttons. */
const SEAT_ICON = (color) => `<span class="seat-king" style="--c:${color}"></span>`;

export class GameSetup {
  constructor(app, variants) {
    this.app = app;
    this.dialog = $('#dlg-game-setup');
    this.o = { ...DEFAULTS, ...(store('gameSetup') || {}) };
    if (!MINUTES.includes(this.o.minutes)) this.o.minutes = DEFAULTS.minutes;
    if (!INCREMENTS.includes(this.o.inc)) this.o.inc = DEFAULTS.inc;
    if (!TL_DELAYS.includes(this.o.tl)) this.o.tl = DEFAULTS.tl;
    // The other side's clock, when the sides play different ones (this.o.split).
    this.o.opp = { ...(this.o.opp || { minutes: this.o.minutes, inc: this.o.inc, tl: this.o.tl }) };
    if (!MINUTES.includes(this.o.opp.minutes)) this.o.opp.minutes = this.o.minutes;
    if (!INCREMENTS.includes(this.o.opp.inc)) this.o.opp.inc = this.o.inc;
    if (!TL_DELAYS.includes(this.o.opp.tl)) this.o.opp.tl = this.o.tl;
    this.clockSide = 'me'; // whose clock the sliders show: 'me' or 'opp'
    this.custom = null;
    this.variants = variants;
    this.rulesList = []; // the rule variants (registry.js), once loaded
    loadAll().then((all) => { this.rulesList = all.filter((v) => v.tags.includes('Online')); if (this.dialog.open) this.render(); });
    this.makePicker(variants);
    $$('#setup-timed button').forEach((b) => (b.onclick = () => { this.o.timed = b.dataset.v === 'timed'; this.save(); }));
    const slider = (id, list, key) => {
      const input = $(id);
      input.max = list.length - 1;
      input.value = Math.max(0, list.indexOf(this.clock()[key]));
      input.oninput = () => { this.clock()[key] = list[+input.value]; this.render(); };
      input.onchange = () => this.save();
    };
    slider('#setup-minutes', MINUTES, 'minutes');
    slider('#setup-inc', INCREMENTS, 'inc');
    slider('#setup-tl', TL_DELAYS, 'tl');
    $('#setup-presets').replaceChildren(...PRESETS.map((p) => el('button', {
      type: 'button', dataset: { m: p.m, i: p.i, tl: p.tl }, title: p.title || '',
      onclick: () => { Object.assign(this.clock(), { minutes: p.m, inc: p.i, tl: p.tl }); this.o.timed = true; this.syncSliders(); this.save(); },
    }, p.label || `${p.m}+${p.i}`)));
    $$('#setup-side button').forEach((b) => (b.onclick = () => { this.o.side = b.dataset.v; this.save(); }));
    $('#setup-level').replaceChildren(...Array.from({ length: 8 }, (_, i) => {
      const level = i + 1;
      return el('label', { title: level === 8 ? 'Level 8 · Full strength' : `Level ${level}` },
        el('input', { type: 'radio', name: 'setup-level', value: level, 'aria-label': `Level ${level}`, onchange: () => { this.o.level = level; this.save(); } }),
        el('span', { text: level }));
    }));
    $('#setup-blind').onchange = () => { this.o.view = $('#setup-blind').checked ? 'blindfold' : 'normal'; this.save(); };
    $('#setup-split').onchange = () => {
      this.o.split = $('#setup-split').checked;
      // The other side starts from this one's clock.
      if (this.o.split) this.o.opp = { minutes: this.o.minutes, inc: this.o.inc, tl: this.o.tl };
      this.clockSide = 'me';
      this.syncSliders();
      this.save();
    };
    $$('#setup-clock-side button').forEach((b) => (b.onclick = () => { this.clockSide = b.dataset.v; this.syncSliders(); this.render(); }));
    $('#setup-book').onchange = () => { this.o.book = $('#setup-book').checked; this.save(); };
    $('#setup-native').onchange = () => { setNativePlay($('#setup-native').checked); this.render(); };
    app.playEngine.on((m) => { if ((m.type === 'status' || m.type === 'switch') && this.dialog.open) this.render(); });
    $('#setup-rated').onchange = () => { this.o.rated = $('#setup-rated').checked; this.save(); };
    account.onChange(() => { if (this.dialog.open) this.render(); });
    $('#setup-close').onclick = () => this.dialog.close();
    $('#setup-form').onsubmit = (e) => { e.preventDefault(); this.submit(); };
  }

  /**
   * The start-position picker, over `list` (all positions, or those a rule variant can use).
   * `desc`: what the variant's own start is, when its board isn't the 8x8 one (Hex, the cube).
   */
  makePicker(list, desc = null) {
    this.pickerList = list;
    this.pickerDesc = desc;
    const value = list.some((v) => v.name === this.o.variant) ? this.o.variant : list.some((v) => v.name === DEFAULTS.variant) ? DEFAULTS.variant : list[0].name;
    this.picker = new VariantPicker($('#setup-variant'), {
      variants: desc ? list.map((v) => (v.name === 'Standard' ? { ...v, desc } : v)) : list,
      value,
      onChange: (name) => { if (name !== '__custom') { this.o.variant = name; this.save(); } else this.render(); },
    });
    if (this.custom && list === this.variants) this.picker.setCustom('__custom', 'Custom position');
  }

  /**
   * The rule variants offered in this mode: all online and with a friend, those Kairos plays
   * against it, the two-player ones to a player (from their profile).
   */
  rulesOffered() {
    if (this.mode === 'computer') return this.rulesList.filter((v) => enginePlays(v.id, v.ruleset) && !v.meta.roles && !v.meta.room);
    if (this.mode === 'challenge') return this.rulesList.filter((v) => twoPlayers(v));
    return this.mode === 'online' || this.mode === 'friend' ? this.rulesList : [];
  }

  /** The rule variant chosen ({ruleset, meta, ...} from the registry), or null for standard 5D. */
  ruleVariant() {
    return this.rulesOffered().find((v) => v.id === this.o.rules) || null;
  }

  /**
   * Choose the rules. The clock goes with them: a rule variant keeps the standard game's clock
   * aside (and gives it back), and four players start at 1 minute with a 10 s delay.
   */
  pickRules(id) {
    const was = this.o.rules || 'standard';
    if (was === id) return;
    if (was === 'standard') this.o.stdClock = { minutes: this.o.minutes, inc: this.o.inc, tl: this.o.tl };
    this.o.rules = id;
    if (id === 'standard') { if (this.o.stdClock) Object.assign(this.o, this.o.stdClock); return; }
    if (id === 'four') Object.assign(this.o, { minutes: 1, inc: 0, tl: 10, timed: true });
    else if (was === 'four' || was === 'standard') Object.assign(this.o, { ...(this.o.stdClock || {}) });
  }

  /** The Rules choice: standard 5D or a rule variant (against Kairos, one it plays), as chips. */
  renderRules() {
    const offered = this.rulesOffered();
    const show = offered.length > 0 && !this.opening;
    $('#setup-rules-row').classList.toggle('hidden', !show);
    const rv = this.ruleVariant();
    // One dropdown, as lichess's variant list: each variant with a line on what it is.
    if (show) {
      const items = [{ name: 'standard', label: 'Standard', blurb: 'The normal rules of 5D chess' },
        ...offered.map((v) => ({ name: v.id, label: v.meta.name.replace(/ 5D$/, ''), blurb: v.meta.tagline }))];
      const key = items.map((i) => i.name).join();
      if (this.rulesKey !== key) {
        this.rulesKey = key;
        this.rulesPicker = new VariantPicker($('#setup-rules'), { variants: items, value: rv ? rv.id : 'standard', flat: true, onChange: (id) => { this.pickRules(id); this.syncSliders(); this.save(); } });
      } else if (this.rulesPicker.value !== (rv ? rv.id : 'standard')) this.rulesPicker.setValue(rv ? rv.id : 'standard');
    }
    // The start positions: every one for standard 5D, those the rule variant can be played from.
    // (Hand and Brain: Kairos plays it too, from the positions whose timelines it numbers alike: odd ones.)
    const list = !rv ? this.variants : rv.ruleset.seats.length === 2 ? this.variants.filter((p) => p.name === 'Standard'
      || (withPosition(rv.ruleset, p.name, p.position) && (!rv.meta.roles || / odd /.test(p.position)))) : null;
    $('#setup-variant-row').classList.toggle('hidden', !list || !!this.opening);
    const desc = (rv && rv.meta.startDesc) || null;
    if (list && (list.length !== this.pickerList.length || list[0] !== this.pickerList[0] || desc !== this.pickerDesc)) this.makePicker(list, desc);
    // Modes (4-player: free-for-all or teams).
    const modes = rv && rv.meta.modes;
    $('#setup-mode-row').classList.toggle('hidden', !modes || !!this.opening);
    if (modes) {
      if (!modes.some((m) => m.id === this.o.vmode)) this.o.vmode = modes[0].id;
      $('#setup-mode').replaceChildren(...modes.map((m) => el('button', { type: 'button', class: m.id === this.o.vmode ? 'on' : '', title: m.note || '', text: m.name, onclick: () => { this.o.vmode = m.id; this.save(); } })));
    }
    // Drawback 5D: each side's level (0 none, 1-5, 'r' random); the drawbacks are dealt in secret.
    const dbRow = !!(rv && rv.meta.drawbacks);
    $('#setup-drawback-row').classList.toggle('hidden', !dbRow);
    if (dbRow) {
      const LV = ['None', 'Light', 'Mild', 'Medium', 'Heavy', 'Brutal'];
      const seg = (key) => [0, 1, 2, 3, 4, 5, 'r'].map((lv) => el('button', {
        type: 'button', class: this.o[key] === lv ? 'on' : '', title: lv === 'r' ? 'A random level (1 to 5), shown when the game starts' : lv ? `${LV[lv]} (level ${lv})` : 'No drawback',
        text: lv === 'r' ? '?' : lv ? String(lv) : '–', onclick: () => { this.o[key] = lv; this.save(); },
      }));
      $('#setup-db-mine').replaceChildren(...seg('dbMine'));
      $('#setup-db-theirs').replaceChildren(...seg('dbTheirs'));
      const word = (lv) => (lv === 'r' ? 'a random level' : lv ? `${LV[lv]} (${lv})` : 'no drawback');
      $('#setup-db-note').textContent = `You: ${word(this.o.dbMine)} · Opponent: ${word(this.o.dbTheirs)}. Each drawback is dealt at random from its level when the game starts.`;
    }
    // Sides: more than two seats pick a seat by its colour.
    // (Hand and Brain: the four roles, a brain and a hand per side.)
    const seats = rv && (rv.meta.roles || rv.meta.room || (rv.ruleset.seats.length > 2 ? rv.ruleset.seats : null));
    $('#setup-seat').classList.toggle('hidden', !seats);
    $('#setup-side').classList.toggle('hidden', !!seats);
    if (seats) {
      if (this.o.seat >= seats.length) this.o.seat = -1;
      const btn = (i, title, html) => { const b = el('button', { type: 'button', class: this.o.seat === i ? 'on' : '', title, 'aria-label': title, onclick: () => { this.o.seat = i; this.save(); } }); b.innerHTML = html; return b; };
      $('#setup-seat').replaceChildren(...seats.map((s, i) => btn(i, s.name, SEAT_ICON(s.color) + (s.role ? `<span class="seat-role">${s.role === 'brain' ? 'Brain' : 'Hand'}</span>` : s.label ? `<span class="seat-role">${s.label}</span>` : ''))),
        btn(-1, 'Random seat', `<svg viewBox="0 0 24 24" width="30" height="30">${seats.map((s, i) => `<path d="M12 12 L${12 + 9 * Math.cos((i - 1) * Math.PI / 2)} ${12 + 9 * Math.sin((i - 1) * Math.PI / 2)} A9 9 0 0 1 ${12 + 9 * Math.cos(i * Math.PI / 2)} ${12 + 9 * Math.sin(i * Math.PI / 2)} Z" fill="${s.color}"/>`).join('')}</svg>`));
    }
    // The variants' clocks have standard 5D's delay per active timeline too.
    const tlRow = $('#setup-tl-row');
    tlRow.firstElementChild.textContent = 'Delay per active timeline';
    tlRow.title = TL_TITLE;
  }

  /** The clock the sliders edit: yours, or (with different clocks) the other side's. */
  clock() {
    return this.splitting() && this.clockSide === 'opp' ? this.o.opp : this.o;
  }

  /** Whether each side may have its own clock: with a friend or Kairos (never the lobby), a timed standard game. */
  splitAllowed() {
    return this.o.timed && !this.ruleVariant() && !this.opening && this.mode !== 'online';
  }

  /** Whether the sides play different clocks. */
  splitting() { return !!this.o.split && this.splitAllowed(); }

  /** What the other side is called in the clock tabs. */
  opponentName() {
    return this.mode === 'computer' ? 'Kairos' : this.mode === 'challenge' && this.target ? this.target.name : 'Opponent';
  }

  syncSliders() {
    const c = this.clock();
    $('#setup-minutes').value = MINUTES.indexOf(c.minutes);
    $('#setup-inc').value = INCREMENTS.indexOf(c.inc);
    $('#setup-tl').value = TL_DELAYS.indexOf(c.tl);
  }

  save() {
    store('gameSetup', this.o);
    this.render();
  }

  /** The chosen time control in ms (base null: unlimited). */
  timeControl() {
    if (!this.o.timed) return { base_ms: null, inc_ms: 0, delay_ms: 0, tl_delay_ms: 0 };
    // The rule variants keep it in delay_ms (their rooms count it per active timeline).
    if (this.ruleVariant()) return { base_ms: this.o.minutes * 60000, inc_ms: this.o.inc * 1000, delay_ms: this.o.tl * 1000, tl_delay_ms: 0 };
    return { base_ms: this.o.minutes * 60000, inc_ms: this.o.inc * 1000, delay_ms: 0, tl_delay_ms: this.o.tl * 1000 };
  }

  /** The other side's clock in ms, when the sides play different ones (else null). */
  opponentClock() {
    if (!this.splitting()) return null;
    const o = this.o.opp;
    return { base_ms: o.minutes * 60000, inc_ms: o.inc * 1000, delay_ms: 0, tl_delay_ms: o.tl * 1000 };
  }

  render() {
    this.renderRules();
    const timed = this.o.timed;
    $$('#setup-timed button').forEach((b) => b.classList.toggle('on', (b.dataset.v === 'timed') === timed));
    $('#setup-clock').classList.toggle('hidden', !timed);
    // Different clocks: a tab for each side, showing its time control.
    const split = this.splitting();
    if (!split) this.clockSide = 'me';
    const c = this.clock();
    $('#setup-split-row').classList.toggle('hidden', !this.splitAllowed());
    $('#setup-split').checked = split;
    $('#setup-clock-side').classList.toggle('hidden', !split);
    if (split) {
      const tabs = $$('#setup-clock-side button');
      tabs[0].textContent = `You · ${tcLabel(this.timeControl())}`;
      tabs[1].textContent = `${this.opponentName()} · ${tcLabel(this.opponentClock())}`;
      tabs.forEach((b) => { b.classList.toggle('on', b.dataset.v === this.clockSide); b.setAttribute('aria-selected', String(b.dataset.v === this.clockSide)); });
    }
    $('#setup-minutes-v').textContent = c.minutes;
    $('#setup-inc-v').textContent = `${c.inc} s`;
    $('#setup-tl-v').textContent = `${c.tl} s`;
    $$('#setup-presets button').forEach((b) => b.classList.toggle('on', +b.dataset.m === c.minutes && +b.dataset.i === c.inc && +b.dataset.tl === c.tl));
    $$('#setup-side button').forEach((b) => b.classList.toggle('on', b.dataset.v === this.o.side));
    $$('#setup-level input').forEach((i) => { i.checked = +i.value === this.o.level; });
    $('#setup-book').checked = this.o.book !== false;
    $('#setup-blind').checked = this.o.view === 'blindfold';
    $('#setup-view-row').classList.toggle('hidden', !this.viewable());
    this.renderNative();
    const computer = this.mode === 'computer';
    $$('.setup-computer').forEach((n) => n.classList.toggle('hidden', !computer));
    // A rule variant against Kairos: its strength only (no opening book; the desktop app plays it
    // when it can, as the switch below says, else the browser's engine).
    $('#setup-book-row').classList.toggle('hidden', !computer || !!this.ruleVariant());
    $$('.setup-human').forEach((n) => n.classList.toggle('hidden', computer));
    const why = this.unratedReason();
    $('#setup-rated').disabled = !!why;
    $('#setup-rated').checked = !why && this.o.rated !== false;
    $('#setup-rated-note').textContent = why || '';
    $('#setup-rated-note').classList.toggle('hidden', !why || computer);
    $('#setup-submit').textContent = this.mode === 'challenge' ? `Challenge ${this.target.name}` : SUBMIT[this.mode] || SUBMIT.online;
    $('#setup-title').textContent = this.mode === 'challenge' ? `Challenge ${this.target.name}` : 'Game options';
    $('#setup-submit').title = !timed ? 'Unlimited time' : split ? `You ${tcLabel(this.timeControl())} · ${this.opponentName()} ${tcLabel(this.opponentClock())}` : tcLabel(this.timeControl());
    // (The rules dropdown names the variant; the title says only where the game starts when that's the board's position.)
    if (this.ruleVariant() && this.opening && this.mode !== 'challenge') $('#setup-title').textContent = this.ruleVariant().meta.name + ' · from the position on your board';
  }

  /**
   * Open in `mode` (online | friend | computer | challenge, to `target` {user_id, name}), with
   * `position` (5DUCI) offered as a custom start.
   */
  open(mode, { position = null, onCreated = null, target = null, rules = null, opening = null } = {}) {
    this.mode = mode;
    loadModule().catch(() => {}); // the game's rules, while the options are chosen: its clock won't wait for them
    // A rule variant's game from a position (its analysis board's Continue from here): {rules,
    // start, mode, turns}, the variant, start and mode fixed by it.
    this.opening = opening;
    if (opening) rules = opening.rules;
    if (rules) { this.o.rules = rules; store('gameSetup', this.o); }
    this.target = target;
    this.onCreated = onCreated;
    if (position) {
      this.custom = position;
      this.picker.setCustom('__custom', 'Custom position');
    }
    $('#setup-error').classList.add('hidden');
    this.clockSide = 'me';
    this.syncSliders();
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  /** Why this game can't be rated (no account, no clock, another variant), or null. */
  unratedReason() {
    if (this.ruleVariant()) return 'Rule variants are casual for now';
    if (!account.profile) return 'Sign in to play rated';
    if (!this.o.timed) return 'Rated games need a clock';
    if (this.splitting()) return 'Different clocks are not rated';
    if (!RATED_VARIANTS.includes(this.variant())) return 'Rated: Standard and Turn Zero';
    return null;
  }

  /** Whether the View choice applies: games against Kairos, and with a friend (rule variants: two players). */
  viewable() {
    const rv = this.ruleVariant();
    return (this.mode === 'computer' || this.mode === 'friend') && (!rv || twoPlayers(rv));
  }

  /** Whether the game will be rated. */
  rated() { return this.mode !== 'computer' && !this.unratedReason() && this.o.rated !== false; }

  variant() {
    const v = this.picker.value;
    return v === '__custom' ? this.custom : v || DEFAULTS.variant;
  }

  async submit() {
    const btn = $('#setup-submit');
    if (btn.disabled) return;
    btn.disabled = true;
    const color = this.o.side === 'w' ? 1 : this.o.side === 'b' ? 2 : null;
    const opp = this.opponentClock();
    const body = { variant: this.variant(), color, ...this.timeControl(), ...(opp ? { opp } : {}) };
    if (!body.variant) {
      $('#setup-error').textContent = 'The custom position is no longer here: choose a start position.';
      $('#setup-error').classList.remove('hidden');
      btn.disabled = false;
      return;
    }
    const rv = this.ruleVariant();
    if (this.opening && !rv) { toast('The variants are still loading: try again in a moment'); return; }
    try {
      let r;
      if (rv) {
        // A rule variant: a room (variants/online.js). Two players: a lobby row like a seek (a click
        // cancels it; the game opens when someone accepts). A friend, or four players: the room's
        // page (the link to share, the seats filling up).
        const n = (rv.meta.roles || rv.meta.room || rv.ruleset.seats).length;
        const seat = n > 2 ? (this.o.seat >= 0 ? this.o.seat : Math.floor(Math.random() * n))
          : color === 1 ? 0 : color === 2 ? 1 : Math.floor(Math.random() * 2);
        const sp = (n === 2 || rv.meta.roles || rv.meta.room) && this.variants.find((p) => p.name === this.variant());
        let start = sp && sp.name !== 'Standard' ? { name: sp.name, text: sp.position } : undefined;
        // From a position: its start and mode, and the turns so far (the server replays them).
        const opening = this.opening && this.opening.rules === rv.id ? this.opening : null;
        if (opening) start = opening.start || undefined;
        const tc = this.timeControl();
        // Against Kairos: a public game on the server, Kairos's seat played from this page
        // (variants/online.js); where the server can't be reached, a game on this page only.
        const kairos = this.mode === 'computer' ? { level: this.o.level } : undefined;
        try {
          r = await edge('variant_create', { variant: rv.id, mode: opening ? opening.mode : rv.meta.modes ? this.o.vmode : undefined, base_ms: tc.base_ms, inc_ms: tc.base_ms ? tc.inc_ms : 0, delay_ms: tc.base_ms ? tc.delay_ms : 0, private: this.mode === 'friend' || this.mode === 'challenge', seat, start, kairos, turns: opening ? opening.turns : undefined,
            drawbacks: rv.meta.drawbacks ? { levels: seat === 0 ? [this.o.dbMine, this.o.dbTheirs] : [this.o.dbTheirs, this.o.dbMine] } : undefined });
        } catch (e) {
          if (!kairos || !e.network) throw e;
          toast('Online play is not reachable: playing on this page only');
          store('variantCurrent', { variant: rv.id, mode: 'ffa', start: start || null, names: rv.ruleset.seats.map((_, i) => (i === seat ? 'You' : `Kairos · Level ${kairos.level}`)),
            tc: null, turns: [], clocks: null, date: Date.now(), engine: { seat: 1 - seat, level: kairos.level }, follow: false });
          this.dialog.close();
          goTo('./variants/local');
          return;
        }
        // Blindfold is this browser's display of the game, kept by its id (variants/online.js reads it).
        if (r && r.id && this.viewable() && this.o.view === 'blindfold') setGameView(r.id, { mode: 'blindfold', peeks: 0 });
        if (kairos) { this.dialog.close(); goTo(`./variants/online/${r.id}`); return; }
        // A challenge to a player: the room is theirs to join, and shows in their header.
        if (this.mode === 'challenge') {
          try { await rpc('variant_challenge', { p_id: r.id, p_to: this.target.user_id }); } catch (e) {
            rpc('variant_leave', { p_id: r.id }).catch(() => {});
            throw e;
          }
        }
        store('variantMyRoom', r.id);
        this.dialog.close();
        if (n === 2 && this.mode === 'online') {
          goTo('./');
          const home = this.app.pages.home;
          if (home && home.loadRooms) home.loadRooms();
        } else goTo(`./variants/online/${r.id}`);
        return;
      }
      if (this.mode === 'computer') {
        const build = this.app.build && this.app.build.engine ? this.app.build.engine.sha.slice(0, 7) : 'local';
        const ext = this.nativeEngine();
        const version = ext ? `${ext.provider.engine || 'Kairos'} desktop`.slice(0, 40) : build;
        r = await edge('create_engine_game', { ...body, level: this.o.level, book: this.o.book !== false, version });
      } else {
        r = await edge('create_seek', { ...body, private: this.mode !== 'online', rated: this.rated(),
          to_user: this.mode === 'challenge' ? this.target.user_id : undefined });
      }
      // Blindfold is this browser's display of the game, kept by its id (online.js reads it).
      if (r && r.id && this.viewable() && this.o.view === 'blindfold') setGameView(r.id, { mode: 'blindfold', peeks: 0 });
      this.dialog.close();
      if (this.onCreated) this.onCreated(this.mode, r);
    } catch (e) {
      if (e.user) {
        $('#setup-error').textContent = e.message;
        $('#setup-error').classList.remove('hidden');
      } else report(e);
    } finally {
      btn.disabled = false;
    }
  }

  /** The desktop engine that would play a game started now, if any. */
  nativeEngine() {
    const e = this.app.playEngine.chosen;
    return e && nativePlay() && e.online && e.canPlay ? e : null;
  }

  /**
   * The desktop engine switch, beside the opening book: shown once this browser is paired with
   * the desktop app (the analysis board's engine settings), and on by default. Kairos on the
   * user's own computer searches faster than the browser's, so it is stronger at every level.
   */
  renderNative() {
    const e = this.app.playEngine.chosen;
    $('#setup-native-row').classList.toggle('hidden', !e || this.mode !== 'computer' || !!this.ruleVariant());
    if (!e) return;
    const on = nativePlay();
    $('#setup-native').checked = on;
    const why = !on ? null : !e.online ? 'The desktop app is not running: the browser engine plays until it is'
      : !e.canPlay ? 'Update the desktop app to play against it (version 1.1 or newer)'
        : null;
    $('#setup-native-row').title = why || `Play against ${e.info.name}: Kairos on your computer through the 5D Chess Lab Engine app, instead of the browser engine`;
  }
}
