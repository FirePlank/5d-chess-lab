// The analysis board / game viewer: a game tree with variations, step-through navigation,
// book and engine actions, the recorded eval graph and live engine analysis.
import { Rules, parseInfo, threadsSupported, MAX_HASH_MB } from './kairos.js';
import { VariantPicker } from './variant-picker.js';
import { openMoveMenu, closeMoveMenu } from './move-menu.js';
import { textVariant } from './variants/notation.js'; // no board code: the tests load analysis.js in node
import { loadAll } from './variants/registry.js';
import { sounds } from './sound.js';
import { moveText } from './notation.js';
import { prefs } from './prefs.js';
import { positionFromView, continueFrom } from './position.js';
import { openingAt, renderOpening, openingLink } from './opening.js';
import { apiGet } from './static-api.js';
import { sb, query, rowById } from './net.js';
import { puzzleRecord } from './puzzles.js';
import { getGame, saveGame, putGame, recordLine } from './history.js';
import { $, $$, el, toast, fmtScore, fmtNodes, winChance, recordScore, parseLan, store, confirmDialog, onWindow, morph, onTap } from './util.js';
import * as fairplay from './fairplay.js';
import { account } from './account.js';
import { showEngineName } from './engine-version.js';
import { trackOutput } from './steam-monitor.js';
import { CastLink, validRoom, positionPacket, enginePacket } from './cast.js';
import { EngineSwitch, externalEngines, engineChoice, setEngineChoice, removeEngine, addEngine, engineFromParams, APP_URL } from './external-engine.js';
import { Review, LEVELS, LEVEL, CHUNK, reviewKey, loadReview, saveReview, nodesFor, reviewEngines } from './review.js';
import { summarize, LAPSE, judgmentText } from './review-stats.js';
import { showStatus, isOver } from './game-status.js';
import { drawEvalGraph } from './eval-graph.js';
import { renderReviewSummary } from './review-summary.js';
import { address, goTo, ROUTE, shareUrl } from './nav.js';

const THROTTLE_MS = 70;
/** "Go deeper" searches the current position to this depth. */
const MAX_DEPTH = 64;
// Most engine lines (MultiPV) the Lines setting offers.
const MAX_LINES = 5;

/** Close the move list's menu, if one is open. */

/** The score of a position where the game is over (White's view), else null. */
function overScore(v) {
  if (v.status === 'checkmate') return { mate: v.player ? 1 : -1, recorded: true };
  if (v.status === 'exiled-white') return { mate: -1, recorded: true };
  if (v.status === 'exiled-black') return { mate: 1, recorded: true };
  if (v.status === 'stalemate' || v.status === 'repetition') return { cp: 0 };
  return null;
}

/** Whether two actions (LANs, moves separated by spaces) are the same set of moves. */
function sameAction(a, b) {
  const key = (lan) => (lan || '').trim().split(/\s+/).sort().join(' ');
  return !!a && !!b && key(a) === key(b);
}

export class Analysis {
  constructor(app) {
    this.app = app;
    this.board = app.board;
    this.input = app.input;
    // The browser's engine (shared with Play) or an external one on the desktop app.
    this.engine = new EngineSwitch(app.engine);
    this.tree = null;
    this.meta = null;
    this.cur = 0;
    this.cache = new Map(); // node id -> latest engine info (White's view)
    this.gameKey = 0;
    this.engineOn = !!store('engine');
    // Analysis searches each position to a fixed depth (engine settings), and the current
    // position deeper on request ("+").
    this.depth = Math.max(1, Math.min(MAX_DEPTH, +(store('engineSettings') || {}).depth || 20));
    // MultiPV: how many engine lines to show (the engine searches that many best actions).
    this.lines = Math.max(1, Math.min(MAX_LINES, +(store('engineSettings') || {}).lines || 1));
    // Engine lines (by position in the list) shown whole; the others on one clipped row, as on
    // lichess, with a toggle at the end of the line.
    this.expandedLines = new Set(store('expandedLines') || []);
    onWindow('prefs-change', () => { if (this.view) this.autoFlip(this.view, this.input.draft, true); });
    // The notation settings changed: write the moves again.
    onWindow('notation-change', () => {
      if (!this.tree) return;
      this.pvKey = null;
      this.renderMoves();
      this.renderEngine();
    });
    this.deeperNode = null;
    // Game review (review.js): {key, level, lans, movers, book, results, summary, running, ...}.
    this.review = null;
    this.reviewLevel = LEVEL[store('reviewLevel')] ? store('reviewLevel') : 'normal';
    this.autoplay = null;
    this.lastEmit = 0;
    this.pending = null;
    // The study shown (study.js, loaded with the first one), its chapter being this board's tree.
    this.study = null;
    this.source = {
      mode: 'analysis',
      rules: null,
      node: () => this.cur,
      canMove: () => !this.inStudy || this.study.lesson.canMove(),
      submit: async (moves) => (this.inStudy && this.study.lesson.playing ? this.study.lesson.play(moves) : this.play(moves)),
      onView: (v, draft) => this.onView(v, draft),
    };
  }

  async init() {
    this.rules = await Rules.create({ big: true });
    this.source.rules = this.rules;
    this.variants = this.rules.call({ cmd: 'variants' }).variants;
    this.bindUi();
    this.engine.on((m) => this.onEngine(m));
    this.bindSettings();
    this.bindCast();
    this.bindReview();
    this.renderLevels(0);
    $('#engine-toggle').checked = this.engineOn;
    this.newGame('Standard - Turn Zero', { quiet: true });
  }

  // ---------------------------------------------------------------- activation
  activate(params) {
    this.active = true;
    // While you play Kairos, analysis here would take CPU from the engine: off unless asked.
    this.suppressed = this.engineOn && this.playing();
    this.input.attach(this.source);
    this.castFromLink(params);
    this.engineFromLink(params);
    if (params.get('rules')) {
      this.enterRules(params.get('rules'), { game: params.get('game'), record: params.get('record') });
      return;
    }
    if (this.rulesId) {
      this.leaveRules();
      this.loadedKey = null;
    }
    this.board.setOverlay({ readonly: false });
    if (params.get('study')) {
      this.loadedKey = null;
      this.openStudy(params.get('study'), params.get('chapter'));
      return;
    }
    this.leaveStudy();
    this.applyFlip();
    if (this.pendingRecord) {
      const { text, ply } = this.pendingRecord;
      this.pendingRecord = null;
      this.loadedKey = null;
      this.load(text, null, { prepare: r => r.mainline[ply] ?? r.mainline[0] });
      return;
    }
    if (params.get('online')) {
      // ./analysis/<id>[/b]: a finished online game, from Black's side with /b (as
      // infinitechess.org's /analysis/<id>/<w|b>).
      const key = `online:${params.get('online')}:${params.get('color') || ''}`;
      if (this.loadedKey !== key) {
        this.loadedKey = key;
        this.loadOnline(params.get('online'), params.get('color') === 'b', params.get('review') === '1');
        return;
      }
    } else if (params.get('puzzle')) {
      // ./analysis/puzzle/<id>[/b]: a puzzle, its solution as the main line, from the solver's side.
      const key = `puzzle:${params.get('puzzle')}`;
      if (this.loadedKey !== key) {
        this.loadedKey = key;
        this.loadPuzzle(params.get('puzzle'));
        return;
      }
    } else if (params.get('file')) {
      const file = params.get('file'), index = +(params.get('index') || 0);
      const key = `${file}#${index}`;
      if (this.loadedKey !== key) {
        this.loadedKey = key;
        this.loadRemote(file, index);
        return;
      }
    } else if (params.get('game')) {
      // A game from Your games (played against Kairos, or a saved analysis).
      const key = 'game:' + params.get('game');
      if (this.loadedKey !== key) {
        this.loadedKey = key;
        this.loadSaved(+params.get('game'));
        return;
      }
    } else if (params.get('uci') && textVariant(params.get('uci'))) {
      this.openRuled(params.get('uci'));
      return;
    } else if (params.get('uci')) {
      const key = 'uci:' + params.get('uci');
      if (this.loadedKey !== key) {
        this.loadedKey = key;
        this.load(params.get('uci'));
        return;
      }
    } else {
      // Plain ./analysis (the tab, a link to it): a fresh board, whatever was done here or on
      // the other pages before.
      this.fresh();
      return;
    }
    this.show({ follow: false });
    this.restartEngine();
    // The game page's Review on a game already open here.
    if (params.get('review') === '1' && !this.review) this.startReview(this.reviewLevel);
  }

  // ---------------------------------------------------------------- studies
  get inStudy() { return !!(this.study && this.study.on && this.study.ready); }

  async openStudy(id, chapter) {
    const want = this.studyWanted = {};
    if (!this.study) {
      try {
        const { Study } = await import('./study.js');
        this.study ||= new Study(this);
      } catch (e) { toast('Could not load the study: ' + e.message, { error: true }); return; }
    }
    if (this.active && this.studyWanted === want) this.study.open(id, chapter);
  }

  /** Off the study (another board, another page): what was made is saved on the way. */
  leaveStudy() {
    this.studyWanted = null;
    if (this.study) this.study.close();
  }

  studyKey(e) {
    if (!this.inStudy) return false;
    // In a lesson only its own keys work: the arrows would show the answer.
    if (this.study.lesson.playing) return this.study.lesson.key(e) || /^(Arrow|Home|End)/.test(e.key) || 'eElL'.includes(e.key);
    return this.study.key(e);
  }

  /** A new standard board from White's side, as the Analysis tab opens. */
  fresh() {
    this.leaveStudy();
    // A rule variant's board: a new board of that variant, from its usual start.
    if (this.rulesId) {
      this.rulesKey = null;
      this.enterRules(this.rulesId, { fresh: true });
      return;
    }
    this.stopAutoplay();
    this.loadedKey = null;
    this.input.reset();
    this.flipped = false;
    this.applyFlip();
    this.newGame('Standard - Turn Zero', { quiet: true });
  }

  deactivate() {
    this.active = false;
    this.leaveStudy();
    this.leaveRules();
    this.stopAutoplay();
    // A review needs every core: it stops when you leave (a kept one comes back with the game).
    this.cancelReview();
    // The board is the other pages' now: no best-action arrow on it.
    this.board.setOverlay({ best: [] });
    this.engine.stop();
    this.searching = null;
    // Keep a turn the user gave the board here for when Analysis is shown again.
    this.flipped = this.board.flipped;
  }

  /** Show the board from Analysis's own side (Play turns the shared board to its game's). */
  applyFlip() {
    this.board.setFlipped(!!this.flipped);
  }

  /** A finished online game by its id: its record (headers and actions; the clock comments left out). */
  async loadOnline(id, black = false, review = false) {
    const c = sb();
    if (!c) return toast('Online games are not available right now.', { error: true });
    const { data, error } = await rowById('games', id);
    if (error || !data) return toast(error ? 'Could not load the game: ' + error.message : 'That game does not exist (or has not finished).', { error: true });
    try {
      this.load(data.record.replace(/ ?\{\[%clk [^\]]*\]\}/g, ''));
      // From the side the link names (after loading, which turns the board to White).
      this.flipped = black;
      this.applyFlip();
      this.show({ follow: false });
      // From the game page's Review: review it now, unless a review of it is kept here.
      if (review && !this.review) this.startReview(this.reviewLevel);
    } catch (e) {
      toast('Could not load the game: ' + e.message, { error: true });
    }
  }

  async loadPuzzle(id) {
    try {
      const { text, black } = await puzzleRecord(id);
      // At the puzzle's position, its solution ahead.
      this.load(text, null, { quiet: true, prepare: (r) => r.mainline[0] });
      this.flipped = black;
      this.applyFlip();
      this.show({ follow: false });
    } catch (e) {
      toast('Could not load the puzzle: ' + e.message, { error: true });
    }
  }

  async loadRemote(file, index) {
    try {
      const r = await apiGet(this.app, `api/games/get?file=${encodeURIComponent(file)}&index=${index}`);
      if (!r.ok) throw new Error(r.error);
      try {
        this.load(r.text, null, { source: { file, index, count: r.count } });
      } catch (e) {
        // Let the user fix it (e.g. give the start position) in the load dialog.
        this.openLoad(r.text);
        $('#load-error').textContent = e.message;
        $('#load-error').classList.remove('hidden');
      }
    } catch (e) {
      toast('Could not load the game: ' + e.message, { error: true });
    }
  }

  // ---------------------------------------------------------------- loading
  /** Load a record (JSONL line, 5dpgn, 5DUCI); throws with a readable message. */
  load(text, position = null, { source = null, quiet = false, prepare = null } = {}) {
    const r = this.rules.call({ cmd: 'load', text, position: position || undefined });
    this.setGame(r.tree, r.meta, source);
    // What was loaded, so a saved analysis of it keeps the record's scores and book marks.
    this.loadedText = text;
    this.loadedPosition = position;
    // Open at the end of the main line, like a finished game (or where `prepare` says).
    this.cur = prepare ? prepare(r) : r.mainline[r.mainline.length - 1];
    this.board.fitted = false;
    this.show({ follow: false });
    this.board.fit(false, true);
    this.restartEngine();
    if (!quiet) toast(r.meta.actions ? `Loaded ${r.meta.actions} actions` : 'Loaded the position');
    for (const w of r.meta.warnings || []) toast(w, { error: true, ms: 6000 });
  }

  newGame(position, { quiet = false } = {}) {
    const r = this.rules.call({ cmd: 'new', position });
    this.setGame(r.tree, r.meta, null);
    this.loadedText = null;
    this.loadedPosition = null;
    this.cur = 0;
    this.board.fitted = false;
    this.show({ follow: false });
    this.restartEngine();
    if (!quiet) toast('New board');
  }

  setGame(tree, meta, source) {
    this.tree = tree;
    this.meta = meta;
    this.meta.source = source;
    this.cache.clear();
    // First continuations shown as variations ("Force variation"), by node id.
    this.forced = new Set();
    this.board.clearMarks();
    // Node ids start over with every game: a "go deeper" on the last one does not carry over.
    this.deeperNode = null;
    // A review belongs to its game (a kept review of the new one is found when it is shown).
    this.cancelReview();
    this.review = null;
    this.reviewLookup = null;
    this.reviewAgain = false;
    this.gameKey++;
    this.input.attach(this.source);
    this.rootPlayer = this.rules.call({ cmd: 'view', node: 0, draft: [] }).view.player;
    // A new game is seen from the side to move at its start (White in Turn Zero, whose first
    // board is a Black one).
    this.flipped = this.rootPlayer === 1;
    if (this.app.route === 'analysis') this.applyFlip();
    this.renderGameCard();
    this.renderVariant();
  }

  /** Keep the shared picker in sync with loaded games and custom positions. */
  renderVariant() {
    this.variantPicker.setValue(this.meta && this.meta.variant);
  }

  bindVariantPicker() {
    this.variantPicker = new VariantPicker($('#variant-selector'), {
      variants: this.variants,
      onChange: (name) => this.pickVariant(name),
    });
    // The rules: standard 5D, or a rule variant (Atomic, Duck, Hex...), whose board the variants
    // page puts here (./analysis?rules=<id>); its start positions then fill the position picker.
    this.rulesList = [{ id: 'standard', name: 'Standard 5D', label: 'Standard' }];
    this.rulesPicker = new VariantPicker($('#rules-selector'), {
      variants: this.rulesList, flat: true, value: 'Standard 5D',
      onChange: (name) => {
        const r = this.rulesList.find((x) => x.name === name);
        if (!r) return;
        // Another variant starts a new board, as another position does in standard 5D.
        this.app.pages.variants.keepAnalysis(null);
        goTo(r.id === 'standard' ? './analysis' : `./analysis?rules=${r.id}`);
      },
    });
    loadAll().then((all) => {
      for (const v of all) if (!v.meta.format) this.rulesList.push({ id: v.id, name: v.meta.name, label: v.meta.name.replace(/ 5D$/, '') });
      this.rulesPicker.variants = this.rulesList;
      this.rulesPicker.setValue(this.rulesName());
    }).catch((e) => console.warn('rule variants:', e));
  }

  rulesName() {
    const r = this.rulesList && this.rulesList.find((x) => x.id === (this.rulesId || 'standard'));
    return r ? r.name : 'Standard 5D';
  }

  /**
   * Show rule variant `id`'s analysis board here (variants/page.js draws it in the hosts): its
   * board, or `game` of Your games, or the `record` of a link. The page's own controls (the
   * pickers, Continue from here, Save, More) act on it.
   */
  async enterRules(id, { game = null, record = null, fresh = false } = {}) {
    const variants = this.app.pages.variants;
    const key = `${id}|${game || ''}|${record || ''}`;
    if (this.rulesKey !== key) {
      if (this.rulesId !== id) {
        this.leaveRules();
        this.rulesId = id;
        this.stopAutoplay();
        // The standard board's engine and arrows rest while the variant's runs.
        this.engine.stop();
        this.searching = null;
        this.board.setOverlay({ best: [], pv: [] });
        $('#workspace').classList.add('ruled');
        $('#variant-selector').classList.add('hidden');
        $('#rules-position-selector').classList.remove('hidden');
        this.ruledControls(true);
      }
      this.rulesKey = key;
      const host = { area: $('#vr-host-area'), side: $('#vr-host-side'), engineCard: (this.engineCard ||= $('#engine-card')), reviewCard: (this.reviewCard ||= $('#review-card')), reviewLevel: () => this.reviewLevel, setReviewLevel: (id) => this.setReviewLevel(id), sync: (t) => this.syncRuled(t), load: () => this.openLoad() };
      const v = await variants.hostAnalysis(id, host, { game: game != null ? +game : null, record, fresh });
      if (v === undefined || this.rulesKey !== key) return;
      if (!v) { toast('That variant has no analysis board', { error: true }); goTo('./analysis', { replace: true }); return; }
      this.rulesVariant = v;
      this.renderRulesPositions();
    }
    if (this.rulesPicker) this.rulesPicker.setValue(this.rulesName());
  }

  /** The rule variant board shown here (variants/table.js), if any. */
  hosted() {
    const t = this.rulesId && this.app.pages.variants.game;
    return t && t.host ? t : null;
  }

  /**
   * The page's controls for a rule variant board (`on`) or standard 5D: the same links, those
   * that cannot apply hidden (the board editor is standard 5D's), Clear board shown; Export and
   * Load read and write its games as 5dpgn and 5DUCI (variants/notation.js).
   */
  ruledControls(on) {
    // The engine card: the variant board takes it into its panel; standard 5D's again after.
    this.engineCard ||= $('#engine-card'); // held: the variant board's rebuilds take it out of the page
    this.engineCard.querySelector('#set-review-level').closest('.setting').classList.toggle('hidden', on);
    this.reviewCard ||= $('#review-card');
    if (!on) {
      // The variant board's eval bar goes; the standard board's shows when it has a score.
      $('#eval-bar').classList.add('hidden');
      $('#side-analysis > .moves-panel').after(this.reviewCard);
      $('#side-analysis > .game-info').after(this.engineCard);
      this.engineCard.querySelector('#engine-toggle').disabled = false;
    }
    $('#btn-edit').classList.toggle('hidden', on);
    $('#btn-study').classList.toggle('hidden', on);
    $('#btn-clear').classList.toggle('hidden', !on);
    $('#load-position').closest('label').classList.toggle('hidden', on);
    const help = $('#load-help');
    help.dataset.standard ||= help.innerHTML;
    if (on) help.textContent = 'Paste a 5dpgn or 5DUCI game of a rule variant (Export gives them), or a standard 5D game to play its moves by these rules, or drop a file. Ctrl+V on the board loads straight from the clipboard.';
    else help.innerHTML = help.dataset.standard;
  }

  /** A rule variant's game read on the standard board: its variant's board, with the game. */
  openRuled(text) {
    const id = textVariant(text);
    if (!id) return false;
    history.replaceState(null, '', `./analysis?rules=${encodeURIComponent(id)}`);
    this.enterRules(id, { record: text });
    return true;
  }

  /** After each render of the rule variant board: the controls that depend on its position. */
  syncRuled(t) {
    const c = t.continueState();
    $('#btn-play-position').disabled = !c.ok;
    $('#btn-play-position').title = c.why;
  }

  /** The position picker of a rule variant: its start positions. */
  async renderRulesPositions() {
    const v = this.rulesVariant, variants = this.app.pages.variants;
    const starts = v.ruleset.seats.length === 2 ? await variants.startsFor(v) : [{ name: 'Standard' }];
    const game = variants.game;
    let cur = game && game.rec.start ? game.rec.start.name : 'Standard';
    // A board saved from a start position the variant no longer takes (Hex took square ones):
    // the variant's own start.
    if (!starts.some((p) => p.name === cur)) { cur = 'Standard'; if (game) game.rec.start = null; variants.hostStart(null); }
    new VariantPicker($('#rules-position-selector'), {
      // The variant's own start, when its board is not the 8x8 one (Hex, Actual 5D Chess).
      variants: starts.map((p) => ({ name: p.name, desc: p.name === 'Standard' ? v.meta.startDesc : undefined })), value: cur,
      onChange: (name) => {
        const p = starts.find((x) => x.name === name);
        variants.hostStart(p && p.name !== 'Standard' ? { name: p.name, text: p.position } : null);
      },
    });
  }

  /** Back to standard 5D (or off the page): the rule variant's board goes. */
  leaveRules() {
    if (!this.rulesId) return;
    this.rulesId = null;
    this.rulesKey = null;
    this.rulesVariant = null;
    this.app.pages.variants.unhost();
    $('#workspace').classList.remove('ruled', 'ruled-no-engine');
    this.ruledControls(false);
    this.renderEngine();
    this.renderReview();
    $('#variant-selector').classList.remove('hidden');
    $('#rules-position-selector').classList.add('hidden');
    if (this.rulesPicker) this.rulesPicker.setValue('Standard 5D');
    this.app.board.resize();
  }

  /** Start a new board of variant `name`. */
  pickVariant(name) {
    try {
      this.stopAutoplay();
      this.loadedKey = null;
      this.newGame(name);
      if (address() !== './analysis') history.replaceState(null, '', './analysis');
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  // ---------------------------------------------------------------- tree helpers
  node(id) { return this.tree.nodes[id]; }
  /** Root → current, then the first-child continuation. */
  line() {
    const path = [];
    for (let n = this.cur; n != null; n = this.node(n).parent) path.unshift(n);
    let c = this.cur;
    while (this.node(c).children.length) {
      c = this.node(c).children[0];
      path.push(c);
    }
    return path;
  }
  /** The main line: first children from the root, stopping before a forced variation. */
  mainline() {
    const ml = [0];
    let c = 0;
    while (this.node(c).children.length && !this.forced.has(this.node(c).children[0])) { c = this.node(c).children[0]; ml.push(c); }
    return ml;
  }
  /** Whether `id` is on the main line. */
  isMainLine(id) {
    for (let c = id; this.node(c).parent != null; c = this.node(c).parent) {
      if (this.node(this.node(c).parent).children[0] !== c || this.forced.has(c)) return false;
    }
    return true;
  }
  moveNumber(n) {
    const k = n.ply - 1 + this.rootPlayer;
    return { num: Math.floor(k / 2) + 1, black: k % 2 === 1 };
  }
  /** Best known score at node (engine analysis, else the record), White's view. */
  scoreAt(id) {
    const c = this.cache.get(id);
    if (c && (c.cp != null || c.mate != null)) return c;
    return this.recordedScoreAt(id);
  }
  /** The recorded score of the position after node's action. */
  recordedScoreAt(id) {
    const n = this.node(id);
    if (!n || n.eval == null) return null;
    return recordScore(n.eval, n.player);
  }

  // ---------------------------------------------------------------- navigation
  goto(id, { follow = true } = {}) {
    if (id == null || !this.tree.nodes[id] || (id === this.cur && !this.input.active)) return;
    const forward = this.node(id).ply > this.node(this.cur).ply;
    const san = this.node(id).san;
    this.cur = id;
    this.input.reset();
    this.show({ follow });
    if (forward) sounds.action(san);
    this.restartEngine();
  }
  next() { const c = this.node(this.cur).children; if (c.length) this.goto(c[0]); else this.stopAutoplay(); }
  prev() { const p = this.node(this.cur).parent; if (p != null) this.goto(p); }
  first() { this.goto(0); }
  last() { const l = this.line(); this.goto(l[l.length - 1]); }
  sibling(d) {
    const p = this.node(this.cur).parent;
    if (p == null) return;
    const sib = this.node(p).children;
    const i = sib.indexOf(this.cur);
    const j = i + d;
    if (j >= 0 && j < sib.length) this.goto(sib[j]);
  }
  toggleAutoplay() {
    if (this.autoplay) return this.stopAutoplay();
    if (!this.node(this.cur).children.length) this.first();
    this.autoplay = setInterval(() => this.next(), 1000);
    $('#nav-play').classList.add('playing');
  }
  stopAutoplay() {
    clearInterval(this.autoplay);
    this.autoplay = null;
    $('#nav-play').classList.remove('playing');
  }

  async play(moves) {
    const r = this.rules.call({ cmd: 'play', node: this.cur, moves });
    this.tree = r.tree;
    this.cur = r.node;
    this.input.reset();
    this.show();
    sounds.action(this.node(r.node).san, { move: false });
    this.restartEngine();
  }

  // ---------------------------------------------------------------- rendering
  show({ follow = true } = {}) {
    let v;
    try {
      v = this.input.refresh(follow);
    } catch (e) {
      toast(e.message, { error: true });
      return;
    }
    this.findReview();
    this.renderMoves();
    this.renderNav();
    this.renderGraph();
    this.renderEngine();
    this.renderBook();
    this.renderReview();
    this.renderLapseArrow();
    if (this.study && this.study.on) this.study.shown();
    const canPlay = !isOver(v);
    $('#btn-play-position').disabled = !canPlay;
    $('#btn-play-position').title = canPlay ? 'Play on from the position shown: against the computer, a friend or online' : 'The game is already over here';
  }

  /**
   * The opening book's actions for this position, as a hint (the engine still searches):
   * theory moves to play, and struck through, known moves that are not recommended.
   */
  renderBook() {
    const box = $('#book-hint');
    // A rule variant's board is shown (its engine card has this box): variants have no book.
    if (this.rulesId || (this.study && this.study.on && this.study.bookOff)) { box.classList.add('hidden'); return; }
    let moves = [], opening = null;
    try { ({ moves, opening } = this.rules.call({ cmd: 'book', node: this.cur })); } catch (e) { /* No theory here. */ }
    renderOpening($('#analysis-opening'), opening, openingLink(this.tree, opening, this.variants));
    box.classList.toggle('hidden', !moves.length);
    box.replaceChildren(...(moves.length ? [el('span', { class: 'book-label', text: 'Book' })] : []), ...moves.map((m) => {
      const title = m.play ? `Opening theory (weight ${m.weight})` : 'Known theory, not recommended';
      const span = el('span', { class: 'book-move' + (m.play ? '' : ' know'), title, text: m.pgn });
      // Played on a tap (onTap in bindUi), so a finger can scroll the row sideways.
      span.tap = () => {
        try {
          const r = this.rules.call({ cmd: 'play', node: this.cur, lan: m.lan });
          this.tree = r.tree;
          this.goto(r.node);
        } catch (err) {
          toast(err.message, { error: true });
        }
      };
      return span;
    }));
  }

  onView(v, draft) {
    this.view = v;
    this.castSoon();
    // Fair play: the analysis board on a game that is live in another tab says so, and the server
    // hears what it shows, for a live human game of this account or browser (fairplay.js).
    fairplay.analysing(v);
    fairplay.reportAnalysis(v, (key, fp) => query('fairplay_seen', { p_key: key, p_fp: fp }));
    this.autoFlip(v, draft);
    showStatus(draft.length ? null : v, { present: false });
  }

  /** With the preference on, turn the board to the side to move when the position changes. */
  autoFlip(v, draft, force = false) {
    if (!prefs.autoFlip || draft.length || (!force && this.flippedFor === v.id)) return;
    this.flippedFor = v.id;
    this.board.setFlipped(!!v.player);
  }

  renderGameCard() {
    const m = this.meta;
    $('#pl-white').textContent = m.white || 'White';
    $('#pl-black').textContent = m.black || 'Black';
    $('#gm-result').textContent = m.result ? m.result.replace('1/2-1/2', '½-½') : '*';
    const parts = [];
    if (m.variant) parts.push(m.variant);
    if (m.format && m.format !== 'new' && !(m.source && m.source.game != null)) parts.push({ sprt: 'SPRT record', '5dpgn': '5dpgn', '5duci': '5DUCI' }[m.format] || m.format);
    if (m.reason) parts.push(m.reason);
    if (m.actions) parts.push(`${m.actions} action${m.actions === 1 ? '' : 's'}`);
    if (m.book) parts.push(`${m.book} book (grey)`);
    if (m.game != null) parts.push(`game ${m.game}${m.pair != null ? `, pair ${m.pair}` : ''}`);
    // A saved game's name on a line of its own above the rest.
    const pills = parts.map((t, i) => el('span', { class: i ? 'sep' : '', text: t }));
    if (m.name) pills.unshift(el('span', { class: 'game-name', text: m.name }));
    if (m.source && m.source.file) {
      const { file, index, count } = m.source;
      const nav = (d) => () => { goTo(`./analysis?file=${encodeURIComponent(file)}&index=${index + d}`); };
      if (index > 0) pills.push(el('span', { class: 'sep' }, el('button', { text: '‹ previous', onclick: nav(-1) })));
      if (index + 1 < count) pills.push(el('span', { class: 'sep' }, el('button', { text: 'next game ›', onclick: nav(1) })));
    }
    $('#gm-meta').replaceChildren(...pills);
  }

  moveCell(id, cls = 'mv') {
    const n = this.node(id);
    const j = this.judgmentAt(id);
    const cell = el('div', { class: cls + (n.book ? ' book' : '') + (j ? ` review-${j.kind}` : '') + (id === this.cur ? ' cur' : ''), dataset: { id }, title: n.lan + (n.book ? '  (book)' : '') + (j ? `  (${LAPSE[j.kind].name.toLowerCase()})` : '') });
    cell.append(moveText(n) || n.lan, ...(this.inStudy ? this.study.glyphsEl(id) : []));
    if (this.inStudy && this.study.concealed(id)) cell.classList.add('concealed');
    if (j) cell.append(el('span', { class: 'review-glyph', text: LAPSE[j.kind].glyph }));
    const s = this.reviewScoreAt(id) || this.cache.get(id) || this.recordedScoreAt(id);
    if (s) cell.append(el('span', { class: 'mv-eval', text: fmtScore(s) }));
    return cell;
  }

  renderMoves() {
    const box = $('#moves');
    const frag = document.createDocumentFragment();
    const ml = this.mainline();
    // Empty only with no actions at all (a forced first action leaves the main line empty but
    // is shown as a variation below).
    const st = this.inStudy ? this.study : null;
    // A study's "Hide next moves": the main line up to the furthest action seen.
    const cut = st ? ml.findIndex((id) => id && st.concealed(id) === 'hide') : -1;
    if (cut > 0) ml.length = cut;
    const notes = (id) => {
      const n = this.node(id), own = n.comments.length ? [el('div', { class: 'mv-comment', text: n.comments.join(' ') })] : [];
      return st ? st.commentsEl(id) : own;
    };
    if (st) for (const c of notes(0)) frag.append(el('div', { class: 'mv-row' }, c));
    if (st && !this.node(0).children.length) {
      morph(box, frag);
      if (!frag.childNodes.length && !box.childNodes.length) box.append(el('div', { class: 'moves-empty', text: st.canWrite ? 'No actions yet. Make a move on the board: it is saved in the chapter.' : 'No actions yet.' }));
      return;
    }
    if (!this.node(0).children.length) {
      box.replaceChildren(el('div', { class: 'moves-empty', text: 'No actions yet. Make a move on the board, load a game, or open one from the Games tab.' }));
      if (this.node(0).comments.length) box.prepend(el('div', { class: 'mv-comment', text: this.node(0).comments.join(' ') }));
      return;
    }
    let row = null;
    const closeRow = () => {
      if (row && row.children.length === 2) row.append(el('div', { class: 'mv empty' }));
      row = null;
    };
    for (let k = 1; k < ml.length; k++) {
      const n = this.node(ml[k]);
      const { num, black } = this.moveNumber(n);
      if (!row || !black) {
        closeRow();
        row = el('div', { class: 'mv-row' }, el('div', { class: 'mv-num', text: num + '.' }));
        frag.append(row);
        if (black) row.append(el('div', { class: 'mv empty', text: '…' }));
      }
      row.append(this.moveCell(n.id));
      if (black) row = null;
      for (const c of notes(n.id)) { closeRow(); frag.append(el('div', { class: 'mv-row' }, c)); }
      const advice = this.adviceEl(n.id);
      if (advice) { closeRow(); frag.append(el('div', { class: 'mv-row' }, advice)); }
      const parent = this.node(n.parent);
      if (parent.children.length > 1) {
        closeRow();
        for (const sib of parent.children.slice(1)) frag.append(el('div', { class: 'mv-row' }, this.variationEl(sib)));
      }
    }
    closeRow();
    // The main line ends before a forced variation: all of the last action's continuations
    // are variations.
    if (cut > 0) frag.append(el('div', { class: 'moves-empty', text: 'The next actions are hidden: play on, or step forward.' }));
    else for (const v of this.node(ml[ml.length - 1]).children) frag.append(el('div', { class: 'mv-row' }, this.variationEl(v)));
    // In place: the engine re-renders this every quarter second, and a rebuilt list stops a finger's scroll.
    morph(box, frag);
    // Follow the current action only when it changes: a re-render for new engine scores must not
    // pull back a list the user scrolled.
    if (this.scrolledTo === this.cur && this.scrolledTree === this.tree) return;
    this.scrolledTo = this.cur;
    this.scrolledTree = this.tree;
    // The list's own box where it scrolls; on phones it grows and the side panel scrolls instead
    // (with the arrows fixed at the bottom edge, which the panel's bottom padding leaves free).
    const sc = box.scrollHeight > box.clientHeight + 1 ? box : box.closest('.side');
    const cur = box.querySelector('.cur');
    if (!sc) return;
    if (cur) {
      const r = cur.getBoundingClientRect(), b = sc.getBoundingClientRect();
      const bottom = sc === box ? b.bottom : Math.min(b.bottom, (document.querySelector('#side-analysis .controls') || sc).getBoundingClientRect().top);
      if (sc === box) { if (r.top < b.top + 8 || r.bottom > b.bottom - 8) box.scrollTop += r.top - b.top - b.height / 2 + r.height / 2; }
      // The panel: only as far as brings the action into view, so it does not jump.
      else if (r.top < b.top + 8) sc.scrollTop += r.top - b.top - 8;
      else if (r.bottom > bottom - 8) sc.scrollTop += r.bottom - bottom + 8;
    } else if (this.cur === 0 && sc === box) box.scrollTop = 0;
  }

  variationEl(start) {
    const wrap = el('div', { class: 'variation' });
    let first = true;
    const walk = (id) => {
      for (let c = id; c != null;) {
        const n = this.node(c);
        const { num, black } = this.moveNumber(n);
        const label = !black ? `${num}. ` : first ? `${num}… ` : '';
        first = false;
        wrap.append(el('span', { class: 'vmv' + (c === this.cur ? ' cur' : ''), dataset: { id: c } }, label + (moveText(n) || n.lan), ...(this.inStudy ? this.study.glyphsEl(c) : [])));
        if (this.inStudy) { const notes = this.study.commentsEl(c, 'vcomment'); wrap.append(...notes); if (notes.length) first = true; }
        const kids = n.children;
        for (const alt of kids.slice(1)) {
          wrap.append('(');
          first = true;
          walk(alt);
          wrap.append(')');
        }
        c = kids[0];
      }
    };
    walk(start);
    return wrap;
  }

  renderNav() {
    const n = this.node(this.cur);
    $('#nav-first').disabled = $('#nav-prev').disabled = n.parent == null;
    $('#nav-next').disabled = $('#nav-last').disabled = !n.children.length;
  }

  // ---------------------------------------------------------------- eval graph
  renderGraph() {
    const cv = $('#graph');
    const wrap = $('#graph-wrap');
    const line = this.line();
    // A reviewed position's score is the review's (one budget for every position), else the best known.
    const scoreOf = (id) => this.reviewScoreAt(id) || this.scoreAt(id);
    const hasData = line.some((id) => scoreOf(id));
    wrap.classList.toggle('hidden', line.length < 3 || !hasData);
    wrap.classList.toggle('reviewed', !!this.review);
    if (wrap.classList.contains('hidden')) return;
    let book = 0;
    while (book + 1 < line.length && this.node(line[book + 1]).book) book++;
    const { X, n } = drawEvalGraph(cv, {
      scores: line.map((id) => scoreOf(id) || null), book,
      marks: line.map((id) => { const j = this.judgmentAt(id); return j ? j.kind : null; }), cur: line.indexOf(this.cur),
    });
    this.graphGeom = { X, n, line };
  }

  // ---------------------------------------------------------------- engine
  /** A Play game of this browser is in progress (its engine needs the CPU). */
  playing() {
    const p = this.app.pages.play;
    const st = p && p.state;
    return !!(st && st.you && st.game && !st.game.over);
  }

  /**
   * Point the engine at the current position (as infinitechess.org's ceval). `restart`: search
   * it afresh from depth 1 (a Lines change) instead of resuming the engine's last search of it.
   */
  restartEngine({ restart = false } = {}) {
    // A rule variant's board is shown: its own engine runs (variants/kairos-play.js).
    if (this.rulesId) return;
    // Off the Analysis page nothing searches for it (a setting changed, a game loaded from another
    // page): activate points the engine at the position again. The engine is another page's now,
    // so it is left alone.
    if (!this.active) {
      this.searching = null;
      return;
    }
    if (this.suppressed && !this.playing()) this.suppressed = false;
    // A game review has every core: live analysis waits for it.
    if (!this.engineOn || this.suppressed || !this.tree || this.reviewRunning() || (this.study && this.study.on && this.study.engineOff)) {
      this.engine.stop();
      this.searching = null;
      this.renderEngine();
      return;
    }
    const v = this.view;
    if (!v || isOver(v)) {
      this.engine.stop();
      this.searching = null;
      this.renderEngine();
      return;
    }
    const node = this.cur;
    const blackToMove = v.player === 1;
    const key = this.gameKey;
    const depth = this.targetDepth();
    // A position newly shown whose cached result has fewer lines than now wanted: drop it and
    // search afresh rather than show a short list until the engine catches up.
    if (node !== this.lastSearchedNode && (this.cache.get(node)?.multiPv || 1) < this.lines) this.cache.delete(node);
    this.lastSearchedNode = node;
    // Already searched to the target depth with enough lines: show it without searching again.
    const cached = this.cache.get(node);
    if (cached && cached.depth >= depth && (cached.multiPv || 1) >= this.lines) {
      this.engine.stop();
      this.searching = { node, key, blackToMove, finished: true };
      this.renderEngine();
      return;
    }
    // After Lines was raised, the fresh search's shallower lines may replace the deeper cached
    // ones (so the new lines show at once) until it gets as deep again.
    this.searching = { node, key, blackToMove, started: performance.now(), multiPv: this.lines, regress: restart && !!this.allowRegression };
    this.allowRegression = false;
    // The movetime only bounds the search (and lets a stop interrupt it); the depth ends it.
    // `resume`: when the engine's last search was this position (go deeper, a raised depth, a
    // stopped search revisited), it continues from the depth reached instead of from 1; never
    // after a Lines change, whose search has to produce every line.
    const multi = this.lines > 1 ? { multiPV: this.lines } : {};
    // The search's id is taken by the call itself (`reqId`), so that nothing of an earlier
    // search, which may still be waiting for the engine, is taken for this one's.
    const me = this.searching;
    this.engine.search({ position: v.position, depth, movetime: 86_400_000, resume: !restart, ...multi }).catch((e) => {
      toast('Engine failed to start: ' + e.message, { error: true });
      this.setEngine(false);
    });
    me.id = this.engine.reqId;
    this.renderEngine();
  }

  publishPv(s) {
    const next = s.pvSet;
    if (!next) return;
    s.pvSet = null;
    const prev = this.cache.get(s.node);
    if (!prev || next.depth >= prev.depth || s.regress) {
      this.cache.set(s.node, next);
      if (s.node === this.cur && this.engineOn && this.app.route === 'analysis' && !this.rulesId && !this.input.draft?.length)
        trackOutput(s,this.view,next,query,this.engine.external ? 'external' : this.app.build?.engine?.sha,()=>account.profile?.user_id);
      if (!s.reported && s.node === this.cur && this.engineOn && this.view) {
        s.reported = true;
        fairplay.reportAnalysis(this.view, (key, fp) => query('fairplay_seen', { p_key:key, p_fp:fp, p_result:true }), true);
      }
      if (prev && next.depth >= prev.depth) s.regress = false;
    }
  }

  onEngine(m) {
    if (m.type === 'ready' || m.type === 'status') return this.renderEngine();
    if (m.type === 'switch') {
      this.syncEngineSettings();
      this.renderEngine();
      if (this.engineOn) this.restartEngine({ restart: true });
      return;
    }
    const s = this.searching;
    if (!s || (s.id != null && m.id !== s.id)) return;
    if (m.type === 'info') {
      const info = parseInfo(m.line, s.blackToMove);
      // Info lines come once per completed depth; keep the deepest one per position, so a
      // revisited position shows its best result until the new search gets deeper.
      if (info.depth == null || (info.cp == null && info.mate == null) || !info.pv) return;
      // MultiPV: `multipv k` numbers the lines (1 the best); without it there is one line.
      const k = info.multipv || 1;
      // Keep the last depth visible until the next MultiPV set is complete. Updating one
      // rank at a time briefly hides rows (and can duplicate actions when rankings swap).
      if (k === 1) {
        // Fewer legal alternatives than requested may produce a shorter set.
        this.publishPv(s);
        s.pvSet = { ...info, lines: [{ ...info }], multiPv: s.multiPv || 1, at: performance.now() };
      } else if (s.pvSet && s.pvSet.depth === info.depth && k <= MAX_LINES) {
        s.pvSet.lines[k - 1] = { ...info };
      }
      if (s.pvSet && s.pvSet.lines.filter(Boolean).length >= (s.multiPv || 1)) this.publishPv(s);
      this.scheduleRender();
    } else if (m.type === 'done') {
      this.publishPv(s);
      const c = this.cache.get(s.node);
      if (c) c.done = true;
      this.searching = { ...s, finished: true };
      this.renderEngine();
      this.renderMovesSoon();
    } else if (m.type === 'error') {
      toast('Engine error: ' + m.message, { error: true });
      this.searching = null;
      this.renderEngine();
    }
  }

  scheduleRender() {
    const now = performance.now();
    if (now - this.lastEmit > THROTTLE_MS) {
      this.lastEmit = now;
      this.renderEngine();
      this.renderMovesSoon();
    } else if (!this.pending) {
      this.pending = setTimeout(() => {
        this.pending = null;
        this.lastEmit = performance.now();
        this.renderEngine();
        this.renderMovesSoon();
      }, THROTTLE_MS);
    }
  }
  renderMovesSoon() {
    clearTimeout(this.movesTimer);
    this.movesTimer = setTimeout(() => { this.renderMoves(); this.renderGraph(); }, 250);
  }

  setEngine(on) {
    const t = this.hosted();
    if (t) { if (t.engine) t.engine.setOn(on); return; }
    this.suppressed = false;
    this.engineOn = on;
    store('engine', on);
    $('#engine-toggle').checked = on;
    if (on) this.restartEngine();
    else {
      this.engine.stop();
      this.searching = null;
      this.renderEngine();
    }
  }

  renderEngine() {
    if (this.rulesId) return; // the engine card is the rule variant board's (kairos-play.js)
    this.castSoon();
    const card = $('#engine-card');
    $('#engine-toggle').checked = this.engineOn && !this.suppressed;
    const ext = this.engine.external;
    const n = ext ? ext.threads : this.engine.ready ? this.engine.threadsActive : threadsSupported ? this.engine.threads : 1;
    showEngineName(ext, n, (!ext && this.engine.threadNote) || '');
    const info = this.cache.get(this.cur);
    const s = this.searching;
    const running = this.engineOn && s && s.node === this.cur && !s.finished;
    card.classList.toggle('computing', !!running);
    const score = this.scoreAt(this.cur);
    $('#engine-eval').textContent = this.engineOn && info ? fmtScore(info) : score ? fmtScore(score) : '-';
    let stats;
    if (this.engineOn && this.suppressed) stats = 'Paused while your game against Kairos runs (E to start)';
    else if (this.engineOn && this.reviewRunning()) stats = 'Paused during the game review';
    // Touch screens have no E key: the switch beside this says how.
    else if (!this.engineOn) stats = matchMedia('(hover: none)').matches ? (score && !info ? 'Recorded eval · analysis off' : 'Off') : score && !info ? 'Recorded eval · analysis off (E)' : 'Off · press E';
    else if (this.view && isOver(this.view)) stats = 'Game over';
    else if (ext && !ext.online) stats = 'Waiting for the desktop app';
    else if (!info) stats = running ? 'Starting…' : 'Waiting';
    else stats = null;
    if (stats != null) { $('#engine-stats').textContent = stats; $('#engine-stats').title = stats; }
    else {
      // "nodes/s" becomes "n/s" in a narrow column (app.css), so the speed is never cut off.
      // The speed shortens, then goes, as the column narrows (app.css); the title keeps it.
      const nps = info.nps ? `${fmtNodes(info.nps)} nodes/s` : '';
      $('#engine-stats').replaceChildren(`Depth ${info.depth}/${this.targetDepth()}`, ...(info.nps
        ? [el('span', { class: 'st-nps' }, ` · ${fmtNodes(info.nps)} `, el('span', { class: 'u-long', text: 'nodes/s' }), el('span', { class: 'u-short', text: 'n/s' }))]
        : []));
      $('#engine-stats').title = nps;
    }
    $('#engine-progress').style.width = this.engineOn && info ? `${Math.min(100, (info.depth / this.targetDepth()) * 100)}%` : '0%';
    $('#engine-deeper').classList.toggle('hidden', !this.engineOn || this.targetDepth() >= MAX_DEPTH);
    // Eval bar.
    const bar = $('#eval-bar');
    if (score) {
      bar.classList.remove('hidden');
      const w = winChance(score);
      $('#eval-bar-black').style.height = `${50 - w * 50}%`;
      bar.classList.toggle('flipped', this.board.flipped);
    } else bar.classList.add('hidden');
    // Lines (MultiPV): the best first, each with its score and clickable actions.
    const lines = $('#engine-lines');
    const firsts = new Set();
    const shown = this.engineOn && info && info.pv
      ? (info.lines || [info]).filter((l) => {
        if (!l || !l.pv) return false;
        // A line repeating an earlier line's first action is that action's weaker follow-up.
        const first = l.pv.split('submit')[0].trim();
        if (firsts.has(first)) return false;
        firsts.add(first);
        return true;
      }).slice(0, this.lines)
      : [];
    if (shown.length) {
      const key = this.cur + '|' + this.lines + '|' + shown.map((l) => l.pv).join('|');
      if (this.pvKey !== key) {
        this.pvKey = key;
        const base = this.node(this.cur);
        const pad = Array.from({ length: Math.max(0, this.lines - shown.length) }, () => this.placeholderLine());
        lines.replaceChildren(...shown.map((line, rank) => {
          let acts = [];
          try { acts = this.rules.call({ cmd: 'line_san', node: this.cur, line: line.pv }).actions; } catch (e) { acts = []; }
          const moves = el('div', { class: 'line-moves' });
          acts.forEach((a, i) => {
            const { num, black } = this.moveNumber({ ply: base.ply + 1 + i });
            const span = el('span', { class: 'line-move', title: a.lan }, (i === 0 || !black) ? el('span', { class: 'num', text: black ? `${num}…` : `${num}.` }) : null, moveText(a));
            span.tap = () => this.playPv(line.pv, i + 1);
            moves.append(span);
          });
          const open = this.expandedLines.has(rank);
          const toggle = el('button', { type: 'button', class: 'line-toggle', 'aria-expanded': String(open), title: open ? 'Show less of this line' : 'Show the whole line', 'aria-label': 'Show the whole line' });
          const row = el('div', { class: 'engine-line' + (open ? '' : ' collapsed') }, el('span', { class: 'line-eval', text: fmtScore(line) }), moves, toggle);
          toggle.addEventListener('click', () => {
            const now = row.classList.toggle('collapsed') === false;
            if (now) this.expandedLines.add(rank); else this.expandedLines.delete(rank);
            store('expandedLines', [...this.expandedLines]);
            toggle.setAttribute('aria-expanded', String(now));
            toggle.title = now ? 'Show less of this line' : 'Show the whole line';
          });
          return row;
        }), ...pad);
        // A collapsed line that fits on its row needs no toggle (an open one keeps it).
        requestAnimationFrame(() => {
          for (const row of lines.querySelectorAll('.engine-line.collapsed')) {
            const mv = row.querySelector('.line-moves');
            row.classList.toggle('fits', mv.scrollWidth <= mv.clientWidth + 1);
          }
        });
        // Arrows for each line's first action, weaker lines fainter.
        const player = this.view ? this.view.player : 0;
        this.board.setOverlay({
          pv: shown.flatMap((line, r) => (line.pv.split('submit')[0] || '').trim().split(/\s+/).map(parseLan).filter(Boolean)
            .map((m) => ({ ...m, c: player, alpha: r === 0 ? 1 : Math.max(0.25, 0.7 - 0.15 * (r - 1)) }))),
        });
      } else {
        lines.querySelectorAll('.line-eval').forEach((ev, i) => { if (shown[i]) ev.textContent = fmtScore(shown[i]); });
      }
    } else {
      // While the engine runs, every requested line keeps an empty row until its result comes in.
      const reserve = this.engineOn && !this.suppressed && !this.reviewRunning() ? this.lines : 0;
      const key = `placeholder|${reserve}`;
      if (this.pvKey !== key) {
        this.pvKey = key;
        lines.replaceChildren(...Array.from({ length: reserve }, () => this.placeholderLine()));
        this.board.setOverlay({ pv: [] });
      }
    }
  }

  placeholderLine() {
    return el('div', { class: 'engine-line placeholder', 'aria-hidden': 'true' }, el('span', { class: 'line-eval', text: ' ' }));
  }

  /** The depth to search the current position to. */
  targetDepth() {
    return this.deeperNode === this.cur ? MAX_DEPTH : this.depth;
  }

  playPv(pv, count) {
    try {
      const r = this.rules.call({ cmd: 'play_line', node: this.cur, line: pv, count });
      this.tree = r.tree;
      this.goto(r.node);
    } catch (e) {
      toast(e.message, { error: true });
    }
  }

  // ---------------------------------------------------------------- game review
  /**
   * Game review (as lichess's computer analysis): every position of the main line searched to
   * one node budget by a pool of engines (review.js), each action judged by what it cost its
   * player (review-stats.js), shown as glyphs and comments in the move list, dots on the graph,
   * the best action's arrow on a lapse, and a summary per player. A review belongs to the actions
   * it covered (`lans`), wherever they are in the tree now; it is kept in this browser and comes
   * back when the same game is opened again.
   */
  reviewRunning() {
    return !!(this.review && this.review.running);
  }

  /** The main line's LANs (its actions in order). */
  mainLans() {
    return this.mainline().slice(1).map((id) => this.node(id).lan);
  }

  /** The start position's 5DUCI (the review's key with the actions). */
  startPosition() {
    if (this.startPos == null || this.startPosKey !== this.gameKey) {
      this.startPos = this.rules.call({ cmd: 'view', node: 0, draft: [] }).view.position;
      this.startPosKey = this.gameKey;
    }
    return this.startPos;
  }

  /** With no review shown, a kept review of the main line (looked up once per main line). */
  findReview() {
    if (this.review || !this.tree) return;
    const lans = this.mainLans();
    if (!lans.length) return;
    const key = reviewKey(this.startPosition(), lans);
    if (this.reviewLookup === key) return;
    this.reviewLookup = key;
    const kept = loadReview(key, lans.length + 1);
    if (!kept) return;
    const ml = this.mainline();
    this.review = {
      key, level: kept.level, nodes: kept.nodes, lans, results: kept.results, at: kept.at, kept: true,
      movers: ml.map((id) => !!this.node(id).player), book: ml.map((id) => !!this.node(id).book),
    };
    this.summarizeReview();
  }

  /** Node id -> index along the reviewed actions (0 the start), for the tree as it is now. */
  reviewIndex() {
    const rv = this.review;
    if (!rv) return null;
    if (rv.indexTree === this.tree) return rv.index;
    const index = new Map([[0, 0]]);
    let c = 0;
    for (let k = 0; k < rv.lans.length; k++) {
      const next = this.node(c).children.find((x) => this.node(x).lan === rv.lans[k]);
      if (next == null) break;
      index.set(next, k + 1);
      c = next;
    }
    rv.index = index;
    rv.indexTree = this.tree;
    return index;
  }

  reviewResultAt(id) {
    const i = this.reviewIndex()?.get(id);
    return i == null ? null : this.review.results[i];
  }
  reviewScoreAt(id) {
    const r = this.reviewResultAt(id);
    return r ? r.score : null;
  }
  judgmentAt(id) {
    const i = this.reviewIndex()?.get(id);
    return i == null || !this.review.summary ? null : this.review.summary.judgments[i];
  }

  summarizeReview() {
    const rv = this.review;
    const scores = rv.results.map((r) => (r ? r.score : null));
    // An action that is the engine's own choice from the position before it.
    rv.best = rv.results.map((r, i) => i > 0 && !!rv.results[i - 1]?.best && sameAction(rv.results[i - 1].best, rv.lans[i - 1]));
    rv.summary = summarize(scores, rv.movers, rv.book, rv.best);
    rv.bestSan = rv.bestSan || [];
  }

  /** Review the main line at `levelId` (a review in progress is replaced). */
  startReview(levelId) {
    // A rule variant's board is shown: its own review (variants/review.js).
    const t = this.hosted();
    if (t) { if (t.reviewer) t.reviewer.start(levelId); return; }
    const level = LEVEL[levelId] || LEVEL.normal;
    const ml = this.mainline();
    if (ml.length < 2) return;
    if (this.playing()) return toast('The game review waits until your game against Kairos is over.', { error: true });
    this.cancelReview();
    const previous = this.review && !this.review.running ? this.review : null;
    this.reviewAgain = false;
    let positions;
    try {
      positions = ml.map((id) => {
        const v = this.rules.call({ cmd: 'view', node: id, draft: [] }).view;
        return { position: v.position, blackToMove: v.player === 1, score: overScore(v) };
      });
    } catch (e) {
      return toast('Could not review this game: ' + e.message, { error: true });
    }
    const lans = ml.slice(1).map((id) => this.node(id).lan);
    const rv = {
      key: reviewKey(this.startPosition(), lans), level: level.id, lans,
      movers: ml.map((id) => !!this.node(id).player), book: ml.map((id) => !!this.node(id).book),
      running: true, progress: { done: 0, total: 0 }, started: performance.now(), previous,
    };
    const run = new Review(positions, level, {
      onResult: (i, r) => {
        rv.results[i] = r;
        if (this.review !== rv) return;
        this.summarizeReview();
        this.reviewRendered();
      },
      onProgress: (p) => {
        rv.progress = p;
        if (this.review === rv) this.renderReviewProgress();
      },
    });
    rv.run = run;
    rv.nodes = run.nodes;
    rv.results = run.results.slice();
    this.review = rv;
    this.reviewLookup = rv.key;
    this.summarizeReview();
    // Live analysis stops for the review (restartEngine sees it running).
    this.restartEngine();
    this.show({ follow: false });
    run.run().then((results) => {
      if (this.review !== rv || !this.active) return;
      rv.running = false;
      rv.ms = run.ms;
      rv.previous = null;
      rv.results = results;
      saveReview(rv.key, rv.level, rv.nodes, results);
      this.summarizeReview();
      this.show({ follow: false });
      this.restartEngine();
    }).catch((e) => {
      if (this.review === rv) {
        this.review = rv.previous || null;
        // Cancelled by leaving the page: the board is another page's now.
        if (this.active) {
          this.show({ follow: false });
          this.restartEngine();
        }
      }
      if (e.message !== 'cancelled') toast('Game review failed: ' + e.message, { error: true, ms: 6000 });
    });
  }

  /** Stop a review in progress (the review shown before it, if any, comes back). */
  cancelReview() {
    const t = this.hosted();
    if (t && t.reviewer) t.reviewer.cancel();
    const rv = this.review;
    if (!rv || !rv.running) return;
    rv.run.cancel();
  }

  /** Redraw what a new review result changes, at most every 150 ms. */
  reviewRendered() {
    if (this.reviewTimer) return;
    this.reviewTimer = setTimeout(() => {
      this.reviewTimer = null;
      if (!this.active) return;
      this.renderMoves();
      this.renderGraph();
      this.renderReview();
      this.renderLapseArrow();
    }, 150);
  }

  /**
   * The move list's comment under a lapse, as lichess's: "(+0.3 → -1.8) Mistake. X was best.",
   * the best action clickable (it is played as a variation, with the engine's line after it).
   */
  adviceEl(id) {
    const j = this.judgmentAt(id);
    if (!j) return null;
    const i = this.reviewIndex().get(id);
    const rv = this.review, before = rv.results[i - 1], after = rv.results[i];
    const box = el('div', { class: `mv-comment review-comment ${j.kind}` });
    if (before && after) box.append(`(${fmtScore(before.score)} → ${fmtScore(after.score)}) `);
    box.append(el('span', { class: 'review-judgment', text: judgmentText(j) }));
    const parent = this.node(id).parent;
    if (before && before.best && parent != null) {
      if (rv.bestSan[i] === undefined) {
        try {
          const a = this.rules.call({ cmd: 'line_san', node: parent, line: before.best + ' submit' }).actions[0];
          rv.bestSan[i] = a ? moveText(a) : null;
        } catch (e) { rv.bestSan[i] = null; }
      }
      const san = rv.bestSan[i];
      if (san) {
        const best = el('span', { class: 'review-best', title: "Play it, with the engine's line after it" }, san);
        best.addEventListener('click', (e) => { e.stopPropagation(); this.playBest(parent, before); });
        box.append(' ', best, ' was best.');
      }
    }
    return box;
  }

  /** Play a reviewed position's best action (and its line, up to 6 actions) from `parent`, and show it. */
  playBest(parent, result) {
    try {
      const firstOf = (pv) => pv.split('submit')[0] || '';
      const pv = result.pv && sameAction(firstOf(result.pv), result.best) ? result.pv : result.best + ' submit';
      const count = Math.min(6, pv.split('submit').filter((x) => x.trim()).length);
      const r = this.rules.call({ cmd: 'play_line', node: parent, line: pv, count });
      this.tree = r.tree;
      const first = this.node(parent).children.find((c) => sameAction(this.node(c).lan, result.best));
      this.goto(first ?? r.node);
    } catch (e) {
      toast(e.message, { error: true });
    }
  }

  /** On a lapse, the best action from the position before it as a green arrow (lichess's). */
  renderLapseArrow() {
    const j = this.judgmentAt(this.cur);
    let best = [];
    if (j && !this.input.draft.length) {
      const i = this.reviewIndex().get(this.cur);
      const r = this.review.results[i - 1];
      const c = this.review.movers[i] ? 1 : 0;
      if (r && r.best) best = r.best.trim().split(/\s+/).map(parseLan).filter(Boolean).map((m) => ({ ...m, c }));
    }
    this.board.setOverlay({ best });
  }

  /** Go to `side`'s next lapse of `kind` after the position shown (round to the first). */
  jumpToLapse(side, kind) {
    const rv = this.review;
    if (!rv || !rv.summary) return;
    const idx = [...this.reviewIndex().entries()].sort((a, b) => a[1] - b[1]);
    const hits = idx.filter(([, i]) => !!rv.movers[i] === !!side && rv.summary.judgments[i]?.kind === kind);
    if (!hits.length) return;
    const curI = this.reviewIndex().get(this.cur) ?? -1;
    const next = hits.find(([, i]) => i > curI) || hits[0];
    this.goto(next[0]);
  }

  /**
   * The seconds a review at `level` should take here: its time for 30 positions on 7 engines
   * (as calibrated), in proportion to this game's nodes and this machine's engines. A game with
   * many timelines takes longer (its nodes cost more).
   */
  reviewEstimate(level, positions) {
    if (!positions) return null;
    const engines = Math.max(1, Math.min(reviewEngines(), Math.ceil(positions / CHUNK)));
    return level.seconds * ((positions * nodesFor(level, positions)) / (30 * level.nodes)) * (7 / engines);
  }

  renderReviewProgress() {
    const rv = this.review;
    if (!rv || !rv.running) return;
    const { done, total } = rv.progress;
    $('#review-bar-fill').style.width = `${total ? (100 * done) / total : 0}%`;
    const elapsed = (performance.now() - rv.started) / 1000;
    const left = done >= 2 ? Math.max(0, Math.round((elapsed / done) * (total - done))) : null;
    $('#review-running-text').textContent = `${LEVEL[rv.level].label} review · ${done} / ${total} positions` + (left != null && done < total ? ` · about ${left} s left` : '');
  }

  renderReview() {
    if (this.rulesId) return; // the review card is the rule variant board's (variants/review.js)
    const card = $('#review-card');
    const rv = this.review;
    $('#side-analysis').classList.toggle('reviewed', !!rv);
    const lans = this.tree ? this.mainLans() : [];
    card.classList.toggle('hidden', !rv && !lans.length);
    if (card.classList.contains('hidden')) return;
    const running = !!(rv && rv.running);
    // The review no longer covers the main line (a variation promoted, actions added or removed).
    const stale = !!rv && !running && (lans.length !== rv.lans.length || lans.some((l, k) => l !== rv.lans[k]));
    // The start row (button and level): before a review, when it no longer fits the main line, or
    // after Review again.
    const again = !!rv && !running && (stale || this.reviewAgain);
    $('#review-start').classList.toggle('hidden', !!rv && !again);
    $('#review-running').classList.toggle('hidden', !running);
    $('#review-summary').classList.toggle('hidden', !rv || !rv.summary);
    $('#review-foot').classList.toggle('hidden', !rv || running);
    $('#review-go').lastChild.textContent = again ? 'Review again' : 'Game review';
    this.renderLevels(lans.length + 1);
    if (running) this.renderReviewProgress();
    if (!rv) return;
    this.renderSummary(rv);
    const level = LEVEL[rv.level];
    const parts = [`${level.label} review`, `${Math.round(rv.nodes / 1000)}k nodes per position`];
    if (rv.ms) parts.push(`${(rv.ms / 1000).toFixed(1)} s`);
    else if (rv.at) parts.push(new Date(rv.at).toLocaleDateString(undefined, { dateStyle: 'medium' }));
    const foot = [el('span', { class: 'review-foot-text', text: parts.join(' · ') })];
    if (stale) foot.unshift(el('span', { class: 'review-stale', text: 'The main line changed since this review.' }));
    if (!again) {
      foot.push(el('button', {
        type: 'button', class: 'link-btn review-deeper', title: 'Review this game again, at any level',
        onclick: () => {
          this.reviewAgain = true;
          // One level deeper is the likely wish.
          const deeper = LEVELS[LEVELS.findIndex((l) => l.id === rv.level) + 1];
          if (deeper && LEVELS.findIndex((l) => l.id === this.reviewLevel) <= LEVELS.findIndex((l) => l.id === rv.level)) this.setReviewLevel(deeper.id);
          this.renderReview();
        },
      }, 'Review again'));
    }
    $('#review-foot').replaceChildren(...foot);
  }

  setReviewLevel(id) {
    this.reviewLevel = id;
    store('reviewLevel', id);
    const t = this.hosted();
    if (t && t.reviewer) { t.reviewer.render(); return; }
    this.renderLevels();
  }

  /**
   * The level pickers (Fast / Normal / Deep / Max): beside the Game review button, and in the engine
   * settings. Each button says what its level searches and how long it should take here.
   */
  renderLevels(positions = this.tree ? this.mainline().length : 0) {
    for (const box of [$('#review-levels'), $('#set-review-level')]) box.replaceChildren(...LEVELS.map((l) => {
      const est = this.reviewEstimate(l, positions);
      const time = est == null ? `about ${l.seconds} s for a typical game` : `about ${est < 10 ? Math.max(1, Math.round(est)) : Math.round(est / 5) * 5} s for this game on this machine`;
      return el('button', {
        type: 'button', role: 'radio', 'aria-checked': String(l.id === this.reviewLevel), class: l.id === this.reviewLevel ? 'on' : '',
        title: `${l.label}: ${Math.round(nodesFor(l, positions) / 1000)}k nodes per position, ${time}`,
        onclick: () => this.setReviewLevel(l.id),
      }, l.label);
    }));
  }

  /** Per player: accuracy, lapses (each a link to the next one) and average loss (lichess's advice summary). */
  renderSummary(rv) {
    renderReviewSummary($('#review-summary'), rv.summary, [this.meta.white || 'White', this.meta.black || 'Black'], (side, kind) => this.jumpToLapse(side, kind));
  }

  bindReview() {
    $('#review-go').onclick = () => this.startReview(this.reviewLevel);
    $('#review-cancel').onclick = () => this.cancelReview();
  }

  // ---------------------------------------------------------------- engine settings
  /** Depth, threads and hash for the in-browser engine (saved; threads and hash restart it). */
  // ---------------------------------------------------------------- casting to a stream
  // The Cast button sends this board (the shown position, its last actions and the engine's
  // lines) to a stream overlay's room (cast.js; the room is the broadcast control panel's, from
  // this browser's storage, or one pasted in).
  // The button shows only in a browser that has a room: one where the control panel was opened,
  // or one that came from the panel's "Open the Analysis board" link (./analysis#cast=<room>,
  // which also works on another computer).
  bindCast() {
    this.cast = null;
    $('#engine-cast').onclick = () => this.setCast(!this.cast);
    addEventListener('storage', (e) => {
      if (e.key !== 'kairos.castRoom') return;
      // The control panel in another tab moved to another room: follow it.
      if (this.cast) this.setCast(true);
      else this.renderCast();
    });
    this.renderCast();
  }

  /** `./analysis#cast=<room>` (the control panel's link): remember the room and start casting. */
  castFromLink(params) {
    const room = params.get('cast');
    if (!validRoom(room)) return;
    store('castRoom', room);
    history.replaceState(null, '', './analysis');
    if (!this.cast || this.cast.room !== room) this.setCast(true);
  }

  setCast(on) {
    if (this.cast) this.cast.close();
    this.cast = null;
    this.castPosKey = this.castEngKey = null;
    if (on) {
      const room = store('castRoom');
      if (!validRoom(room)) return this.renderCast();
      this.cast = new CastLink(room, 'source', (m) => { if (m.type === 'hello') this.castSend(true); });
      this.board.onMarks = (m) => { if (this.cast) this.cast.send('marks', { src: 'analysis', ...m }); };
      this.cast.onSync = () => this.castSend(true);
      this.bindCastCamera();
      toast(`Casting this board to the stream (room ${room})`);
      if (!this.engineOn) toast('Turn the engine on (E) to send its evaluation too');
      this.castSend(true);
    }
    this.renderCast();
  }

  renderCast() {
    const b = $('#engine-cast');
    b.classList.toggle('hidden', !this.cast && !validRoom(store('castRoom')));
    b.classList.toggle('casting', !!this.cast);
    b.setAttribute('aria-pressed', String(!!this.cast));
    b.title = this.cast ? 'Casting to the stream overlay: click to stop' : 'Cast to the stream overlay (Broadcast)';
  }

  /**
   * The camera, for the stream's Free camera: sent as it changes (the overlay uses it only in
   * Free mode). Moving the board by hand (a drag or the wheel) marks it `user`, which puts the
   * stream's camera in Free mode (the control panel does that).
   */
  bindCastCamera() {
    if (this.castCamBound) return;
    this.castCamBound = true;
    const canvas = this.board.canvas;
    let down = null;
    canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointermove', (e) => {
      if (down && e.buttons && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; this.castCamUser = true; }
    });
    addEventListener('pointerup', () => { down = null; });
    canvas.addEventListener('wheel', () => { this.castCamUser = true; }, { passive: true });
    let at = 0, last = null;
    const tick = (now) => {
      requestAnimationFrame(tick);
      const b = this.board;
      if (!this.cast || !b.w || !b.view || !address().startsWith('./analysis') || now - at < 80) return;
      const c = { x: b.cam.x, y: b.cam.y, s: b.cam.s, w: b.w, h: b.h, flipped: b.flipped };
      const same = last && Math.abs(last.x - c.x) < 1e-3 && Math.abs(last.y - c.y) < 1e-3 && Math.abs(last.s / c.s - 1) < 1e-3 && last.w === c.w && last.h === c.h;
      if (same && !this.castCamUser) return;
      at = now;
      last = c;
      this.castCam = c;
      this.cast.send('camera', { ...c, src: 'analysis', user: !!this.castCamUser });
      this.castCamUser = false;
    };
    requestAnimationFrame(tick);
  }

  castSoon() {
    if (!this.cast || this.castTimer) return;
    this.castTimer = setTimeout(() => { this.castTimer = 0; this.castSend(false); }, 250);
  }

  castSend(force) {
    const c = this.cast;
    if (!c || !this.tree || !this.rules) return;
    try {
      const key = `${this.cur}:${this.tree.nodes.length}`;
      if (force || key !== this.castPosKey) {
        this.castPosKey = key;
        this.castPos = this.castPacket();
        c.send('position', this.castPos);
      }
      if (force && this.castCam) c.send('camera', { ...this.castCam, src: 'analysis', user: false });
      if (force) c.send('marks', { src: 'analysis', ...this.board.getMarks() });
      const info = this.engineOn && !this.suppressed ? this.cache.get(this.cur) : null;
      const ek = key + '|' + (info ? `${info.depth}|${fmtScore(info)}|${(info.lines || [info]).map((l) => l && l.pv).join('|')}` : '-');
      if (force || ek !== this.castEngKey) {
        this.castEngKey = ek;
        const v = this.castPos.view;
        // `off`: the engine is turned off here (the overlay says so instead of waiting for it).
        const off = !(this.engineOn && !this.suppressed);
        c.send('engine', { ...enginePacket(this.rules, this.cur, info, { src: 'analysis', key: v.position, player: v.player, max: 3 }), off, native: !!this.engine.external });
      }
    } catch (e) {
      console.warn('cast', e);
    }
  }

  /**
   * The cast's position packet. The game is the main line's end: any other position (a side
   * line, or an earlier move of the game) is `analysis`, which the stream shows greyed with an
   * Analysis badge, and the actions off the main line are marked `var`.
   */
  castPacket() {
    const p = positionPacket(this.rules, this.tree, this.cur, { src: 'analysis', variant: (this.meta && this.meta.variant) || null, recent: 16 });
    const ml = this.mainline();
    if (this.cur === ml[ml.length - 1]) return p;
    let off = 0;
    for (let c = this.cur; c != null && !this.isMainLine(c); c = this.node(c).parent) off++;
    const n = Math.min(off, p.recent.length);
    const recent = p.recent.map((a, i) => (i >= p.recent.length - n ? { ...a, var: true } : a));
    // The game itself, for the stream's Live card.
    const end = positionPacket(this.rules, this.tree, ml[ml.length - 1], { src: 'analysis', recent: 1 });
    return { ...p, recent, analysis: true, live: { key: end.key, view: end.view, last: end.last } };
  }

  bindSettings() {
    const btn = $('#engine-settings-btn'), panel = $('#engine-settings');
    const threads = $('#set-threads'), hash = $('#set-hash'), depth = $('#set-depth'), lines = $('#set-lines');
    lines.max = String(MAX_LINES);
    lines.value = String(this.lines);
    depth.max = String(MAX_DEPTH);
    depth.value = String(this.depth);
    const show = () => {
      $('#set-threads-v').textContent = threads.value;
      $('#set-depth-v').textContent = depth.value;
      $('#set-lines-v').textContent = lines.value;
      $('#set-note').textContent = threadsSupported || this.engine.external ? '' : 'This page is not cross-origin isolated, so the engine runs on one thread.';
    };
    this.showSettings = show;
    this.syncEngineSettings();
    const pick = $('#set-engine');
    pick.onchange = () => {
      if (pick.value === 'add') {
        pick.value = engineChoice();
        this.openEngineDialog();
        return;
      }
      setEngineChoice(pick.value);
    };
    $('#set-engine-remove').onclick = async () => {
      const ext = this.engine.external;
      if (!ext) return;
      const ok = await confirmDialog(`Remove ${ext.info.name}?`, { text: 'This browser forgets the engine. To use it again, click Connect in the desktop app.', ok: 'Remove', danger: true });
      if (!ok) return;
      removeEngine(ext.info.id);
      ext.close();
      this.syncEngineSettings();
    };
    btn.onclick = () => {
      const open = panel.classList.toggle('hidden') === false;
      btn.setAttribute('aria-expanded', String(open));
    };
    const apply = () => {
      const s = { threads: +threads.value, hashMb: +hash.value, depth: +depth.value, lines: +lines.value };
      // Threads and memory belong to the engine in use (the browser's are kept for Play too).
      if (this.engine.external) store('engineSettings', { ...(store('engineSettings') || {}), depth: s.depth, lines: s.lines });
      else store('engineSettings', s);
      const linesChanged = s.lines !== this.lines;
      // Raising Lines lets the restarted search's first, shallower lines replace the cache.
      this.allowRegression = s.lines > this.lines;
      this.depth = s.depth;
      this.lines = s.lines;
      this.pvKey = null;
      this.engine.configure(s);
      const t = this.hosted();
      if (t) { if (t.engine) t.engine.settingsChanged(); return; }
      // Show the new line count at once (fewer lines when lowered), before the engine re-runs.
      this.renderEngine();
      if (this.engineOn) this.restartEngine({ restart: linesChanged });
    };
    threads.oninput = show;
    depth.oninput = show;
    lines.oninput = show;
    lines.onchange = apply;
    threads.onchange = apply;
    depth.onchange = apply;
    hash.onchange = apply;
  }

  /** The engine settings for the engine in use: the engine list, its thread and memory limits. */
  syncEngineSettings() {
    const pick = $('#set-engine');
    const choice = engineChoice();
    const ext = this.engine.external;
    pick.replaceChildren(
      el('option', { value: 'browser', text: 'Kairos in the browser' }),
      ...externalEngines().map((e) => el('option', { value: e.id, text: e.name })),
      el('option', { value: 'add', text: 'Add a desktop engine…' }),
    );
    pick.value = choice;
    $('#set-engine-remove').classList.toggle('hidden', !ext);
    $('#set-engine-row').classList.toggle('solo', !ext);
    const threads = $('#set-threads'), hash = $('#set-hash');
    const cores = navigator.hardwareConcurrency || 2;
    threads.max = String(ext ? ext.info.maxThreads : threadsSupported ? Math.max(1, Math.min(16, cores)) : 1);
    threads.value = String(this.engine.threads);
    // Memory: powers of two up to what the engine allows (in the browser 512 MB, less on phones).
    const maxHash = ext ? ext.info.maxHash : MAX_HASH_MB;
    const sizes = [];
    for (let mb = 16; mb <= maxHash; mb *= 2) sizes.push(mb);
    hash.replaceChildren(...sizes.map((mb) => el('option', { value: String(mb), text: mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB` })));
    hash.value = String(sizes.includes(this.engine.hashMb) ? this.engine.hashMb : sizes.filter((x) => x <= this.engine.hashMb).pop() || 16);
    if (this.showSettings) this.showSettings();
  }

  openEngineDialog() {
    $('#engine-app-dl').href = APP_URL;
    $('#dlg-engine').showModal();
  }

  /** A pairing link from the desktop app (./analysis?engine=<id>&name=…&threads=…&hash=…). */
  async engineFromLink(params) {
    const e = engineFromParams(params);
    if (!e) return;
    history.replaceState(null, '', './analysis');
    const known = externalEngines().find((x) => x.id === e.id);
    if (!known) {
      const mem = e.maxHash >= 1024 ? `${Math.round(e.maxHash / 1024)} GB` : `${e.maxHash} MB`;
      const ok = await confirmDialog(`Add ${e.name}?`, {
        text: `The 5D Chess Lab Engine app on your computer offers Kairos with up to ${e.maxThreads} threads and ${mem} of memory. Positions you analyse here will be sent to it.`,
        ok: 'Add engine',
      });
      if (!ok) return;
    }
    addEngine(e);
    this.syncEngineSettings();
    toast(`Analysing with ${e.name}`);
    if (!this.engineOn) this.setEngine(true);
  }

  // ---------------------------------------------------------------- UI wiring
  bindUi() {
    onTap($('#book-hint'), '.book-move', (item) => item.tap && item.tap());
    onTap($('#engine-lines'), '.line-move', (item) => item.tap && item.tap());
    $('#moves').addEventListener('click', (e) => {
      const c = e.target.closest('[data-id]');
      // The move shown already: clicked again, the camera goes to its boards.
      if (c) { if (+c.dataset.id === this.cur && !this.input.active) this.board.focusAction(); else this.goto(+c.dataset.id); }
    });
    $('#moves').addEventListener('contextmenu', (e) => {
      const c = e.target.closest('[data-id]');
      if (!c) return;
      e.preventDefault();
      c.blur();
      this.openMoveMenu(+c.dataset.id, e.clientX, e.clientY);
    });
    $('#nav-first').onclick = () => this.first();
    $('#nav-prev').onclick = () => this.prev();
    $('#nav-next').onclick = () => this.next();
    $('#nav-last').onclick = () => this.last();
    $('#nav-play').onclick = () => this.toggleAutoplay();
    $('#engine-toggle').onchange = (e) => this.setEngine(e.target.checked);
    $('#engine-deeper').onclick = () => {
      const t = this.hosted();
      if (t) { if (t.engine) t.engine.goDeeper(); return; }
      this.deeperNode = this.cur;
      this.restartEngine();
    };
    const graph = $('#graph');
    graph.addEventListener('click', (e) => {
      const g = this.graphGeom;
      if (!g) return;
      const r = graph.getBoundingClientRect();
      const i = Math.round(((e.clientX - r.left - 6) / (r.width - 12)) * (g.n - 1));
      this.goto(g.line[Math.max(0, Math.min(g.n - 1, i))]);
    });
    // Hovering the graph names the action there, its score and the review's judgment.
    const tip = el('div', { class: 'graph-tip hidden', role: 'tooltip' });
    $('#graph-wrap').append(tip);
    graph.addEventListener('mousemove', (e) => {
      const g = this.graphGeom;
      if (!g) return;
      const r = graph.getBoundingClientRect();
      const i = Math.max(0, Math.min(g.n - 1, Math.round(((e.clientX - r.left - 6) / (r.width - 12)) * (g.n - 1))));
      const id = g.line[i], n = this.node(id);
      const s = this.reviewScoreAt(id) || this.scoreAt(id);
      const j = this.judgmentAt(id);
      const parts = [];
      if (n.parent != null) {
        const { num, black } = this.moveNumber(n);
        parts.push(`${num}${black ? '…' : '.'} ${moveText(n) || n.lan}`);
      } else parts.push('Start');
      if (s) parts.push(fmtScore(s));
      tip.replaceChildren(parts.join(' · '), ...(j ? [' · ', el('span', { class: `review-${j.kind} graph-tip-judgment`, text: LAPSE[j.kind].name })] : []));
      tip.classList.remove('hidden');
      const x = g.X(i);
      tip.style.left = `${Math.max(4, Math.min(r.width - tip.offsetWidth - 4, x - tip.offsetWidth / 2))}px`;
    });
    graph.addEventListener('mouseleave', () => tip.classList.add('hidden'));

    // Load dialog.
    const dlg = $('#dlg-load');
    $('#btn-load').onclick = () => this.openLoad();
    $('#load-file').onchange = async (e) => {
      const f = e.target.files[0];
      if (f) { $('#load-text').value = await f.text(); this.updatePick(); }
    };
    $('#load-text').addEventListener('input', () => this.updatePick());
    $('#load-go').onclick = async (e) => {
      e.preventDefault();
      const text = this.pickedText();
      const t = this.hosted();
      try {
        if (t) { await t.loadText(text); dlg.close(); return; }
        if (this.openRuled(text)) { dlg.close(); return; }
        this.loadedKey = null;
        this.load(text, $('#load-position').value.trim());
        dlg.close();
        if (address() !== './analysis') history.replaceState(null, '', './analysis');
      } catch (err) {
        const box = $('#load-error');
        box.textContent = err.message;
        box.classList.remove('hidden');
      }
    };
    $('#variant-list').replaceChildren(...this.variants.map((v) => el('option', { value: v.name })));
    this.bindVariantPicker();
    // Export dialog.
    $('#btn-export').onclick = () => this.openExport();
    $('#btn-save').onclick = () => this.openSave();
    // Here, not in editor.js: the editor starts only when it is first opened.
    // In a study you can write in, the position becomes a chapter without leaving it.
    $('#btn-edit').onclick = () => {
      if (this.inStudy && this.study.canWrite) this.study.newChapter(null, 'edit');
      else goTo('./editor#position=' + encodeURIComponent(this.view ? this.view.position : ''));
    };
    $('#btn-study').onclick = () => import('./study-forms.js').then((m) => m.saveToStudy(this.app)).catch((e) => toast(e.message, { error: true }));
    $('#btn-clear').onclick = () => { const t = this.hosted(); if (t) t.resetAnalysis(); };
    $('#btn-play-position').onclick = () => {
      const t = this.hosted();
      if (t) { t.continueHere(); return; }
      this.stopAutoplay();
      // Use the selected node, including its complete move history and timelines.
      const position = positionFromView(this.rules.call({ cmd: 'view', node: this.cur, draft: [] }).view);
      continueFrom(this.app, position);
    };
    const actions = $('#analysis-actions');
    actions.addEventListener('click', (event) => { if (event.target.closest('button')) actions.open = false; });
    document.addEventListener('click', (event) => { if (!actions.contains(event.target)) actions.open = false; });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && actions.open) { actions.open = false; actions.querySelector('summary').focus(); }
    });
    window.addEventListener(ROUTE, () => { actions.open = false; });
    $('#save-go').onclick = (e) => { e.preventDefault(); this.saveAnalysis(false); };
    $('#save-copy').onclick = (e) => { e.preventDefault(); this.saveAnalysis(true); };
    $$('#export-kind button').forEach((b) => (b.onclick = () => this.fillExport(b.dataset.v)));
    $('#export-copy').onclick = async () => {
      try { await navigator.clipboard.writeText($('#export-text').value); toast('Copied'); }
      catch (e) { $('#export-text').select(); document.execCommand('copy'); toast('Copied'); }
    };
    // Ctrl+V anywhere on the analysis page loads a game or position from the clipboard;
    // Ctrl+C (with no text selected) copies the position and moves as a 5DUCI line.
    const typing = (e) => e.target.closest && e.target.closest('input, textarea, select, dialog');
    document.addEventListener('paste', (e) => {
      if (this.app.route !== 'analysis' || typing(e) || document.querySelector('dialog[open]')) return;
      const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
      if (!text.trim()) return;
      if (this.study && this.study.on) { e.preventDefault(); if (this.inStudy) this.study.newChapter(text); return; }
      if (this.rulesId) {
        const t = this.hosted();
        if (!t) return;
        e.preventDefault();
        t.loadText(text).catch((err) => toast(err.message, { error: true, ms: 4000 }));
        return;
      }
      e.preventDefault();
      if (this.openRuled(text)) return;
      try {
        this.loadedKey = null;
        this.load(text);
        if (address() !== './analysis') history.replaceState(null, '', './analysis');
      } catch (err) {
        console.warn('paste:', err.message);
        toast('The clipboard holds no game or position Kairos can read', { error: true, ms: 4000 });
      }
    });
    document.addEventListener('copy', (e) => {
      if (this.app.route !== 'analysis' || this.rulesId || typing(e) || String(getSelection()).length) return;
      try {
        // Up to the position shown (not the rest of the line).
        const pos = this.rules.call({ cmd: 'view', node: this.cur, draft: [] }).view.position;
        e.clipboardData.setData('text/plain', 'position ' + pos);
        e.preventDefault();
        toast('Copied the position (5DUCI)');
      } catch (err) {
        toast(err.message, { error: true });
      }
    });
    // Drop a file on the board.
    const area = $('#board-area');
    area.addEventListener('dragover', (e) => { e.preventDefault(); });
    area.addEventListener('drop', async (e) => {
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      const text = f ? await f.text() : e.dataTransfer.getData('text');
      if (!text) return;
      if (this.app.route !== 'analysis') goTo('./analysis');
      this.openLoad(text);
    });
  }

  isInSubtree(id, root) {
    for (let n = id; n != null; n = this.node(n).parent) if (n === root) return true;
    return false;
  }

  // ---------------------------------------------------------------- Your games
  /**
   * The whole tree as saved: per action its LAN, comment, whether it is a forced variation,
   * and its continuations in order (`k`; the first is the main one).
   */
  snapshot(id = 0) {
    const n = this.node(id);
    const out = { lan: n.lan || '', k: n.children.map((c) => this.snapshot(c)) };
    if (n.comments.length) out.c = n.comments.join(' ');
    if (this.forced.has(id)) out.f = 1;
    return out;
  }

  /** The LANs from the start to node `id`. */
  pathTo(id) {
    const out = [];
    for (let c = id; this.node(c).parent != null; c = this.node(c).parent) out.unshift(this.node(c).lan);
    return out;
  }

  /** The Save dialog: a name and the players (a game opened from Your games can be updated). */
  async openSave() {
    const t = this.hosted();
    if (t) { t.openSave(); return; }
    $('#dlg-save .field-row').classList.remove('hidden');
    const m = this.meta || {};
    const existing = m.source && m.source.game != null ? await getGame(m.source.game).catch(() => null) : null;
    this.saveTarget = existing;
    const date = new Date().toLocaleDateString(undefined, { dateStyle: 'medium' });
    const players = m.white && m.black && !(m.white === 'White' && m.black === 'Black') ? `${m.white} vs ${m.black}` : m.variant || 'Analysis';
    $('#save-name').value = (existing && existing.name) || m.name || `${players} · ${date}`;
    $('#save-white').value = m.white && m.white !== 'White' ? m.white : (existing && existing.white) || '';
    $('#save-black').value = m.black && m.black !== 'Black' ? m.black : (existing && existing.black) || '';
    $('#save-copy').classList.toggle('hidden', !existing);
    $('#save-go').textContent = existing ? 'Update' : 'Save';
    $('#dlg-save').showModal();
    $('#save-name').select();
  }

  /** Save this game and its analysis to Your games (`copy`: as a new one even if opened from there). */
  async saveAnalysis(copy) {
    const t = this.hosted();
    if (t) { t.saveToGames(copy); return; }
    const name = $('#save-name').value.trim();
    if (!name) { $('#save-name').focus(); return; }
    const m = this.meta || {};
    const existing = copy ? null : this.saveTarget;
    const rec = {
      kind: existing ? existing.kind || 'analysis' : 'analysis',
      name,
      white: $('#save-white').value.trim() || 'White',
      black: $('#save-black').value.trim() || 'Black',
      variant: m.variant || null,
      opening: openingAt(this.rules, this.mainline().at(-1))?.name || null,
      position: this.rules.call({ cmd: 'view', node: 0, draft: [] }).view.position,
      moves: this.mainline().slice(1).map((id) => this.node(id).lan),
      result: m.result || (existing && existing.result) || null,
      reason: m.reason || (existing && existing.reason) || null,
      tree: this.snapshot(),
      cur: this.pathTo(this.cur),
      base: this.loadedText || null,
      basePosition: this.loadedPosition || null,
      saved: Date.now(),
      skillLevel: this.saveTarget?.skillLevel,
    };
    // A game you played keeps its record (what was played, how it ended); the analysis goes on top.
    if (existing && existing.kind === 'played') {
      for (const k of ['variant', 'position', 'moves', 'result', 'reason', 'base', 'basePosition', 'opening']) delete rec[k];
    }
    try {
      let id;
      if (existing) {
        id = existing.id;
        await putGame({ ...existing, ...rec, id });
      } else {
        id = await saveGame({ ...rec, started: Date.now(), ended: Date.now() });
      }
      this.meta.source = { game: id };
      this.meta.name = name;
      this.meta.white = rec.white;
      this.meta.black = rec.black;
      this.loadedKey = 'game:' + id;
      history.replaceState(null, '', `./analysis?game=${id}`);
      $('#dlg-save').close();
      this.renderGameCard();
      toast(existing ? 'Updated in Your games' : 'Saved to Your games');
    } catch (e) {
      toast('Could not save: ' + e.message, { error: true });
    }
  }

  /**
   * Open a game from Your games: its record (as loaded or played), then a saved analysis's
   * tree on top (variations added, their order, comments and forced variations restored,
   * removed actions removed), at the position it was saved at.
   */
  async loadSaved(id) {
    let g;
    try { g = await getGame(id); } catch (e) { g = null; }
    if (!g) {
      toast('That game is no longer in Your games', { error: true });
      return this.newGame('Standard - Turn Zero', { quiet: true });
    }
    // A rule variant's game: on its own board, here.
    if (g.rules) { goTo(`./analysis?rules=${encodeURIComponent(g.rules)}&game=${id}`, { replace: true }); return; }
    const prepare = (r) => {
      if (g.tree) this.applyTree(0, g.tree);
      Object.assign(this.meta, { name: g.name || null, white: g.white || this.meta.white, black: g.black || this.meta.black });
      if (g.result) this.meta.result = g.result;
      if (g.reason) this.meta.reason = g.reason;
      if (g.moves) this.meta.actions = g.moves.length;
      this.renderGameCard();
      if (!g.cur) return r.mainline[r.mainline.length - 1];
      let cur = 0;
      for (const lan of g.cur) {
        const next = this.node(cur).children.find((c) => this.node(c).lan === lan);
        if (next == null) break;
        cur = next;
      }
      return cur;
    };
    try {
      this.load(g.base || recordLine(g), g.basePosition || null, { quiet: true, source: { game: id }, prepare });
    } catch (e) {
      toast('Could not open the game: ' + e.message, { error: true });
    }
  }

  /** Make node `id`'s subtree match the saved `snap` (see `snapshot`). */
  applyTree(id, snap) {
    const comment = snap.c || '';
    if ((this.node(id).comments.join(' ')) !== comment) this.tree = this.rules.call({ cmd: 'comment', node: id, text: comment }).tree;
    const want = snap.k || [];
    const ids = want.map((c) => {
      let child = this.node(id).children.find((k) => this.node(k).lan === c.lan);
      if (child == null) {
        const r = this.rules.call({ cmd: 'play', node: id, lan: c.lan });
        this.tree = r.tree;
        child = r.node;
      }
      if (c.f) this.forced.add(child);
      this.applyTree(child, c);
      return child;
    });
    // Actions removed before saving are removed again; then the saved order.
    for (const k of [...this.node(id).children]) {
      if (!ids.includes(k)) this.tree = this.rules.call({ cmd: 'delete', node: k }).tree;
    }
    for (const k of [...ids].reverse()) this.tree = this.rules.call({ cmd: 'promote', node: k, fork: true }).tree;
  }

  /**
   * The move list's menu for action `id` (as infinitechess.org's analysis board): Promote
   * variation (first among its siblings), Make main line (first at every level), Force
   * variation (show the first continuation as a variation) and Delete from here. Each of the
   * first three then shows the action on the board.
   */
  openMoveMenu(id, x, y) {
    closeMoveMenu();
    const n = this.node(id);
    if (n.parent == null) return;
    const parent = this.node(n.parent);
    const { num, black } = this.moveNumber(n);
    openMoveMenu(`${num}${black ? '…' : '.'} ${moveText(n) || n.lan}`, {
      promote: parent.children[0] !== id ? () => this.promoteNode(id, true) : null,
      mainLine: !this.isMainLine(id) ? () => this.promoteNode(id, false) : null,
      force: parent.children[0] === id && !this.forced.has(id) ? () => { this.forced.add(id); this.afterTreeEdit(id); } : null,
      extra: this.inStudy ? this.study.menuItems(id) : [],
      remove: () => this.deleteNode(id),
    }, x, y);
  }

  /** Promote `id` among its siblings (`fork`) or to the main line, and show it. */
  promoteNode(id, fork) {
    this.tree = this.rules.call({ cmd: 'promote', node: id, fork }).tree;
    // Promoting undoes a forced variation on the way.
    for (let c = id; c != null; c = this.node(c).parent) {
      this.forced.delete(c);
      if (fork) break;
    }
    this.afterTreeEdit(id);
  }

  /** After the tree's order changed: show action `id` on the board and redraw the list. */
  afterTreeEdit(id) {
    if (id !== this.cur) this.goto(id);
    else this.show({ follow: false });
  }

  /**
   * Delete action `id` and everything after it. Viewing a position inside it moves the view to
   * the position before it, and the action being built there (it belonged to the deleted
   * position) is cleared.
   */
  deleteNode(id) {
    const r = this.rules.call({ cmd: 'delete', node: id });
    this.tree = r.tree;
    const moved = this.isInSubtree(this.cur, id);
    if (moved) {
      this.stopAutoplay();
      this.cur = r.node;
      this.input.reset();
    }
    if (this.deeperNode != null && this.isInSubtree(this.deeperNode, id)) this.deeperNode = null;
    this.show({ follow: false });
    if (moved) this.restartEngine();
  }

  openLoad(text) {
    if (this.study && this.study.on) { if (this.inStudy) this.study.newChapter(text || null); return; }
    $('#load-error').classList.add('hidden');
    if (text != null) $('#load-text').value = text;
    this.updatePick();
    $('#dlg-load').showModal();
    if (text == null) $('#load-text').focus();
  }

  /** Several JSON lines: let the user pick one. */
  updatePick() {
    const text = $('#load-text').value;
    const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
    const box = $('#load-pick');
    this.pickLines = lines;
    if (lines.length < 2) { box.classList.add('hidden'); this.picked = 0; return; }
    box.classList.remove('hidden');
    this.picked = 0;
    box.replaceChildren(...lines.map((l, i) => {
      let j = {};
      try { j = JSON.parse(l); } catch (e) { /* shown as unparsable */ }
      const acts = (j.moves || '').split(/\s+/).filter((t) => t === 'submit').length;
      const res = j.score == null ? '?' : (j.new_first ? j.score : 1 - j.score) === 1 ? '1-0' : (j.new_first ? j.score : 1 - j.score) === 0 ? '0-1' : '½-½';
      const row = el('div', { class: 'pick' + (i === 0 ? ' on' : '') }, el('b', { text: `#${j.game ?? i}` }), el('span', { text: res }), el('span', { class: 'muted', text: j.reason || '' }), el('span', { class: 'muted', text: `${acts} actions` }));
      row.onclick = () => { this.picked = i; $$('.pick', box).forEach((p, k) => p.classList.toggle('on', k === i)); };
      row.ondblclick = () => { this.picked = i; $('#load-go').click(); };
      return row;
    }));
  }
  pickedText() {
    if (this.pickLines && this.pickLines.length > 1) return this.pickLines[this.picked || 0];
    return $('#load-text').value;
  }

  openExport() {
    if (this.inStudy) { this.study.openPane('share'); return; }
    this.fillExport(this.exportKind || 'pgn');
    $('#dlg-export').showModal();
  }
  fillExport(kind) {
    this.exportKind = kind;
    $$('#export-kind button').forEach((b) => b.classList.toggle('on', b.dataset.v === kind));
    let text = '';
    const t = this.hosted();
    if (t) { $('#export-text').value = t.exportText(kind); return; }
    try {
      const headers = [];
      if (this.meta.white && this.meta.white !== 'White') headers.push(['White', this.meta.white]);
      if (this.meta.black && this.meta.black !== 'Black') headers.push(['Black', this.meta.black]);
      if (this.meta.result) headers.push(['Result', this.meta.result]);
      const opening = openingAt(this.rules, this.cur);
      if (opening) headers.push(['Opening', opening.name]);
      const r = this.rules.call({ cmd: 'export', node: this.cur, headers });
      if (kind === 'pgn') text = r.pgn;
      else if (kind === 'uci') text = 'position ' + r.uci;
      else text = shareUrl(`./analysis#uci=${encodeURIComponent(r.uci)}`);
    } catch (e) { text = e.message; }
    $('#export-text').value = text;
  }

  /** Keyboard shortcuts (the app routes keys here while the analysis tab is shown). */
  key(e) {
    const k = e.key;
    if (k === 'ArrowRight') this.next();
    else if (k === 'ArrowLeft') this.prev();
    else if (k === 'ArrowUp') this.sibling(-1);
    else if (k === 'ArrowDown') this.sibling(1);
    else if (k === 'Home') this.first();
    else if (k === 'End') this.last();
    else if (k === ' ') this.toggleAutoplay();
    else if (k === 'e' || k === 'E') this.setEngine(!(this.engineOn && !this.suppressed));
    else if (k === 'l' || k === 'L') this.openLoad();
    else if (k === 'Enter' || k === 'f' || k === 'F') this.input.submit();
    else if (k === 'Backspace') this.input.undo();
    else if (k === 'Escape') this.input.clear();
    else return false;
    return true;
  }
}
