// Puzzles, after lichess's puzzle trainer. ./puzzles/themes (where the Puzzles tab goes) is the
// dashboard: your rating, the themes with what is left in each, the filters, and your latest
// puzzles. ./puzzles?new=1 opens a puzzle at once (around your puzzle rating, in the chosen
// theme and rating range, one you have not played); ./puzzles/<id> is that puzzle.
//
// The puzzles are Kairos's (puzzlegen's site export, in public.puzzles). Each solver step says
// how its answers are judged: "keys" (an action with all the key moves is right, if it still
// wins or holds: Kairos looks), "list" (only
// the line's action and the listed variants, or, when the list is incomplete, what Kairos finds
// keeps the result), "mates" (any mate). Off the stored line (after a variant that changes what
// follows, or an answer Kairos judged), Kairos in the browser judges the following answers and
// plays the replies. Any checkmate wins, and a puzzle
// that ends in one goes on until it: the key moves alone, when they mate only later, are right
// but not the end. A wrong action stays on the board with the reply that
// beats it until you try again, and stays in the move list; the first one loses the puzzle
// (rated once, as lichess), and you can still finish it. An action that keeps the result but is
// not the best (a slower mate) costs nothing: the player looks for the better one. The puzzles
// lost at first can be practised again (./puzzles?mistakes=1) until solved without a hint. A hint shows the
// square to move from (a second one the move) and makes the round unrated; the solution plays
// the line out on the board.
import { Rules } from './kairos.js';
import { sounds } from './sound.js';
import { moveText } from './notation.js';
import { lanText } from './input.js';
import { rpc, query, sb } from './net.js';
import { $, el, toast, store, parseLan, onWindow, scrollIntoBox } from './util.js';
import { showStatus } from './game-status.js';
import { account } from './account.js';
import { address } from './nav.js';

/** The themes (puzzlegen's tags): name, description, group. */
export const THEMES = {
  mate: ['Checkmate', 'Win the game with style.', 'goal'],
  matingAttack: ['Mating attack', 'Attack the king: a mate is coming, but the puzzle ends before it.', 'goal'],
  advantage: ['Advantage', 'Seize your chance to get a decisive advantage.', 'goal'],
  defensiveMove: ['Defensive move', 'A precise action that holds a worse position.', 'goal'],
  onlyMove: ['Only move', 'Exactly one idea holds; everything else loses.', 'goal'],
  mateIn1: ['Mate in 1', 'Deliver checkmate in one action.', 'mates'],
  mateIn2: ['Mate in 2', 'Deliver checkmate in two actions.', 'mates'],
  mateIn3: ['Mate in 3', 'Deliver checkmate in three actions.', 'mates'],
  mateIn4: ['Mate in 4', 'Deliver checkmate in four actions.', 'mates'],
  mateIn5plus: ['Mate in 5 or more', 'Work out a long mating sequence.', 'mates'],
  boardMate: ['Mate on the board', 'Checkmate by pieces on the king\'s own board.', 'mates'],
  crossBoardMate: ['Mate across boards', 'Checkmate by a piece on another board or timeline.', 'mates'],
  timeTravel: ['Time travel', 'A key move travels into the past.', '5d'],
  branchingTravel: ['Branching travel', 'A key move travels into the past and branches off a new timeline.', '5d'],
  timelineJump: ['Timeline jump', 'A key move jumps to another timeline at the same time.', '5d'],
  newTimeline: ['New timeline', 'The solution creates a new timeline.', '5d'],
  crossBoardCheck: ['Check across boards', 'A check from another board or timeline.', '5d'],
  multiBoard: ['Combination over boards', 'Two or more key moves in one action, on different boards.', '5d'],
  check: ['Check', 'A key action gives check.', 'tactics'],
  capture: ['Capture', 'A key move takes a piece.', 'tactics'],
  fork: ['Fork', 'One piece attacks two or more at once.', 'tactics'],
  hangingPiece: ['Hanging piece', 'An enemy piece is left undefended: take it.', 'tactics'],
  sacrifice: ['Sacrifice', 'Give up material now to gain more a few actions later.', 'tactics'],
  bigSacrifice: ['Big sacrifice', 'Give up a piece or more.', 'tactics'],
  quietMove: ['Quiet move', 'A key move that neither checks nor takes, but prepares a threat that cannot be stopped.', 'tactics'],
  promotion: ['Promotion', 'Promote a pawn.', 'tactics'],
  oneTimeline: ['One timeline', 'Everything happens on a single timeline.', 'timelines'],
  twoTimelines: ['Two timelines', 'Two active timelines to keep track of.', 'timelines'],
  manyTimelines: ['Many timelines', 'Three or more active timelines.', 'timelines'],
  oneMove: ['One-move puzzle', 'A single action to find.', 'length'],
  short: ['Short puzzle', 'Two actions to find.', 'length'],
  long: ['Long puzzle', 'Three or four actions to find.', 'length'],
  veryLong: ['Very long puzzle', 'Five actions or more.', 'length'],
};

export const GROUPS = [
  ['goal', 'Goals'],
  ['mates', 'Mates'],
  ['5d', 'Time and timelines'],
  ['tactics', 'Motifs'],
  ['timelines', 'Board count'],
  ['length', 'Length'],
];

export const DIFFICULTIES = [
  ['easiest', 'Easiest', -600],
  ['easier', 'Easier', -300],
  ['normal', 'Normal', 0],
  ['harder', 'Harder', 300],
  ['hardest', 'Hardest', 600],
];

export const themeName = (t) => (t ? (THEMES[t] || [t])[0] : 'Healthy mix');
export const themeDesc = (t) => (t ? (THEMES[t] || [t, ''])[1] : 'A bit of everything, near your rating.');

/** The trainer's filters, kept in this browser: theme (null: all), difficulty, rating range, replays. */
export function puzzleFilter() {
  const f = { theme: null, difficulty: 'normal', min: null, max: null, replay: false, ...(store('puzzleFilter') || {}) };
  if (f.theme && !THEMES[f.theme]) f.theme = null;
  if (!DIFFICULTIES.some((d) => d[0] === f.difficulty)) f.difficulty = 'normal';
  return f;
}

export function setPuzzleFilter(changes) {
  const f = { ...puzzleFilter(), ...changes };
  store('puzzleFilter', f);
  window.dispatchEvent(new Event('puzzle-filter-change'));
  return f;
}

/** The arguments of puzzle_next for the filter. */
function nextArgs(f, skip) {
  const offset = (DIFFICULTIES.find((d) => d[0] === f.difficulty) || DIFFICULTIES[2])[2];
  return { p_theme: f.theme, p_min: f.min, p_max: f.max, p_offset: offset, p_skip: skip, p_replay: !!f.replay };
}

/** This session's puzzles (lichess's round history): {id, win, diff}, newest last; an idle hour ends it. */
const SESSION_KEY = 'puzzleSession';
export function puzzleSession() {
  const s = store(SESSION_KEY);
  if (!s || !Array.isArray(s.rounds) || Date.now() - (s.at || 0) > 3600_000) return [];
  return s.rounds;
}
function pushSession(round) {
  const rounds = puzzleSession().filter((r) => r.id !== round.id);
  rounds.push(round);
  store(SESSION_KEY, { at: Date.now(), rounds: rounds.slice(-60) });
}

/** The moves of an action as a set key, so that the order of its moves does not matter. */
const actionKey = (lan) => lan.trim().split(/\s+/).sort().join(' ');

const REPLY_MS = 500;      // the defender's reply comes this long after a right action
const JUDGE_MS = 1500;     // Kairos's think when it judges an answer off the stored line
const LONGER_MS = 5000;
const ENGINE_REPLY_MS = 1000;
const WON_CP = 300;        // puzzlegen's thresholds (reported scale): a win, and holding
const HOLD_FLOOR = -120;
const HELD_CP = 120;       // the win is gone at or under this, and a hold lost under the next
const LOST_CP = -300;
const SLOWER_MATE = 2;     // a mate this many actions longer than the puzzle's is a good move, not a mistake

const FEEDBACK = {
  play: (p) => ['Your turn', `Find the best move for ${p.side === 'white' ? 'White' : 'Black'}.`],
  good: () => ['Best move!', 'Keep going…'],
  fail: () => ['That\'s not the move!', 'Try something else.'],
  better: () => ['Good move, but there\'s better', 'Look for something even stronger.'],
  judge: () => ['Checking…', 'Kairos is looking at your move.'],
  reply: () => ['Best move!', 'Keep going…'],
  win: () => ['Puzzle success!', ''],
  done: () => ['Puzzle complete!', ''],
  view: () => ['Solution', 'Step through it with the arrows, or the moves below.'],
  idea: (p) => ['How it goes on', IDEA_TEXT[p.payoff] || IDEA_TEXT.none],
};

/** What the line past the solution shows, by its payoff (puzzlegen's `payoff`). */
const IDEA_TEXT = {
  mate: 'Kairos\'s line: the idea ends in checkmate.',
  material: 'Kairos\'s line: the idea wins material.',
  save: 'Kairos\'s line: the position holds.',
  none: 'Kairos\'s line: the advantage grows from here.',
};
/** The line past the solution plays one action this often. */
const IDEA_MS = 1100;

/** The pieces a reply can capture: name and worth. */
const CAPTURED = { P: ['pawn', 1], W: ['brawn', 1], N: ['knight', 3], B: ['bishop', 3], U: ['unicorn', 3], D: ['dragon', 3], C: ['common king', 3], R: ['rook', 5], S: ['princess', 7], Q: ['queen', 9], Y: ['royal queen', 20] };

/** The FEN letter on square [l, t, x, y] of seat `c`'s board in view `v`, or null. */
function pieceOn(v, [l, t, x, y], c) {
  const b = v.boards.find((q) => q[0] === l && q[1] === t && +q[2] === +c);
  if (!b) return null;
  const rows = b[3].split('/');
  let at = 0;
  for (const tok of (rows[rows.length - 1 - y] || '').match(/\d+|[A-Za-z]/g) || []) {
    if (/\d/.test(tok)) at += +tok;
    else if (at++ === x) return tok;
  }
  return null;
}

function svgUse(id) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#' + id);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

export class Puzzles {
  constructor(app) {
    this.app = app;
    this.board = app.board;
    this.input = app.input;
    this.engine = app.engine;
    this.s = null;        // the puzzle being solved (see load)
    this.prefetch = null; // {key, promise} of the next puzzle
    this.mistakes = null; // practising the lost puzzles: {seen: ids given, left}
    this.source = {
      mode: 'puzzle',
      rules: null,
      node: () => (this.s ? this.s.cur : 0),
      canMove: () => this.myTurn(),
      blocked: () => this.blockedHint(),
      submit: (moves) => this.submit(moves),
      onView: (v) => this.onView(v),
    };
    onWindow('notation-change', () => { if (this.s) this.renderMoves(); });
    onWindow('puzzle-filter-change', () => { this.prefetch = null; if (this.active) this.renderTop(); });
  }

  async init() {
    this.rules = await Rules.create();
    this.source.rules = this.rules;
    this.engine.on((m) => this.onEngine(m));
    $('#pz-hint').onclick = () => this.hint();
    $('#pz-solution').onclick = () => this.viewSolution();
    $('#pz-next').onclick = () => this.next();
    $('#pz-idea').onclick = () => this.playIdea();
    $('#pz-again').onclick = () => this.tryAgain();
    $('#pz-retry').onclick = () => this.retry();
    $('#pz-up').onclick = () => this.vote(1);
    $('#pz-down').onclick = () => this.vote(-1);
    $('#pz-empty-retry').onclick = () => this.next({ replace: true });
    $('#pz-difficulty').replaceChildren(...DIFFICULTIES.map(([id, name]) => el('option', { value: id, text: name })));
    $('#pz-difficulty').onchange = (e) => setPuzzleFilter({ difficulty: e.target.value });
    $('#pz-moves').addEventListener('click', (e) => {
      const c = e.target.closest('[data-id]');
      if (c) this.goto(+c.dataset.id);
    });
    $('#pz-session').addEventListener('click', (e) => {
      const a = e.target.closest('a[data-id]');
      if (a && this.s && a.dataset.id === this.s.p.id) e.preventDefault();
    });
  }

  // ---------------------------------------------------------------- page
  activate(params) {
    this.active = true;
    this.input.attach(this.source);
    const id = params.get('id');
    if (params.get('mistakes')) this.mistakes = { seen: [], left: null };
    else if (!id || !(this.s && this.s.p.id === id)) this.mistakes = null;
    this.renderTop();
    this.renderSession();
    if (id && this.s && this.s.p.id === id) {
      this.orient();
      this.show();
      return;
    }
    if (id) this.open(id);
    else this.next({ replace: true });
  }

  deactivate() {
    this.active = false;
    this.stopEngine();
    clearTimeout(this.ideaTimer);
    $('#board').classList.remove('pz-hidden');
    this.board.setOverlay({ hint: [], pv: [] });
  }

  /** Puzzle `id` (a link, the session list, the browser's back button). */
  async open(id) {
    this.loading(true);
    try {
      const p = await rpc('puzzle_get', { p_id: id });
      if (!p) {
        toast('That puzzle does not exist.', { error: true });
        return this.next({ replace: true });
      }
      this.load(p);
    } catch (e) {
      this.unavailable(e);
    }
  }

  /** The next puzzle for the filter (the one fetched ahead when it is still for this filter). */
  async next({ replace = false } = {}) {
    this.stopEngine();
    const f = puzzleFilter();
    this.loading(true);
    try {
      const p = await (this.mistakes ? this.nextMistake() : this.fetchNext(f));
      if (!p) return this.empty(f);
      this.load(p);
      const url = `./puzzles/${p.id}`;
      if (replace) history.replaceState(null, '', url);
      else if (address() !== url) history.pushState(null, '', url);
    } catch (e) {
      this.unavailable(e);
    }
  }

  /** The next of the player's lost puzzles, each once a visit; null after the last. */
  async nextMistake() {
    const m = this.mistakes;
    const { left, puzzle } = await rpc('puzzle_mistake', { p_skip: m.seen });
    m.left = left;
    if (puzzle) m.seen.push(puzzle.id);
    this.renderTop();
    return puzzle;
  }

  fetchNext(f, ahead = false) {
    const skip = puzzleSession().map((r) => r.id);
    if (this.s) skip.push(this.s.p.id);
    const key = JSON.stringify(nextArgs(f, []));
    if (!ahead && this.prefetch && this.prefetch.key === key) {
      const pre = this.prefetch.promise;
      this.prefetch = null;
      return pre.then((p) => (p && !skip.includes(p.id) ? p : rpc('puzzle_next', nextArgs(f, skip))));
    }
    const promise = rpc('puzzle_next', nextArgs(f, skip));
    if (ahead) {
      this.prefetch = { key, promise };
      promise.catch(() => { if (this.prefetch && this.prefetch.promise === promise) this.prefetch = null; });
    }
    return promise;
  }

  loading(on) {
    $('#side-puzzle').classList.toggle('loading', on);
    $('#board').classList.toggle('pz-hidden', on);
    if (on) $('#pz-empty').classList.add('hidden');
  }

  unavailable(e) {
    this.loading(false);
    this.s = null;
    this.showEmpty('Puzzles are not available right now', e && e.message ? e.message : 'Please try again in a moment.');
  }

  empty(f) {
    this.loading(false);
    this.s = null;
    if (this.mistakes) {
      return this.showEmpty(this.mistakes.seen.length ? 'That was the last one' : 'No mistakes to practise',
        this.mistakes.seen.length ? 'You have gone through all your mistakes. The ones you did not solve will be here next time.' : 'Puzzles you miss are kept here until you solve them.');
    }
    const range = f.min != null || f.max != null ? ` rated ${f.min ?? '…'}–${f.max ?? '…'}` : '';
    const which = f.theme ? `${themeName(f.theme).toLowerCase()} puzzle` : 'puzzle';
    this.showEmpty('No more puzzles here', `There is no new ${which}${range} for you. Try another theme or range, or include the puzzles you have played.`);
  }

  showEmpty(title, text) {
    $('#pz-empty-title').textContent = title;
    $('#pz-empty-text').textContent = text;
    $('#pz-empty-retry').classList.toggle('hidden', !!this.mistakes);
    $('#pz-empty').classList.remove('hidden');
    $('#pz-main').classList.add('hidden');
  }

  /**
   * Start puzzle `p`. State: the line shown (node ids, the root first) and the current node;
   * `step` solver actions done; `book`: the node where the stored line's solver action
   * `bookStep` is due (null once off the line) and whether play is still exactly on it; the
   * mode (play, try after a mistake, view once solved or shown); the result as sent.
   */
  load(p) {
    this.stopEngine();
    clearTimeout(this.ideaTimer);
    const r = this.rules.call({ cmd: 'new', position: p.position });
    this.tree = r.tree;
    this.s = {
      p, solver: p.side === 'white' ? 'w' : 'b', total: Math.ceil(p.solution.length / 2),
      line: [0], cur: 0, tries: [], step: 0, book: 0, bookStep: 0, exact: true, mode: 'play', failed: false,
      hint: 0, hinted: false, shown: false, sent: null, vote: p.vote || 0, busy: false, feedback: 'play', started: performance.now(),
    };
    this.input.reset();
    this.board.clearMarks();
    this.board.setOverlay({ hint: [], pv: [] });
    this.board.fitted = false;
    this.orient();
    $('#pz-main').classList.remove('hidden');
    $('#pz-empty').classList.add('hidden');
    this.loading(false);
    this.show();
    // The boards on the present, large (the past is a zoom or a pan away).
    this.board.goPresent(false);
    if (this.active) sounds.play('start');
    clearTimeout(this.solutionTimer);
    // As lichess: the solution is offered after a few seconds (sooner when unrated).
    this.solutionTimer = setTimeout(() => this.show(), 4000);
    // The next one, fetched meanwhile.
    if (!this.mistakes) this.fetchNext(puzzleFilter(), true);
  }

  orient() {
    if (!this.active || !this.s) return;
    this.board.setFlipped(this.s.solver === 'b');
  }

  view(node = this.s.cur) { return this.rules.call({ cmd: 'view', node, draft: [] }).view; }
  last() { return this.s.line[this.s.line.length - 1]; }
  toMove(node) { return this.view(node).player ? 'b' : 'w'; }

  /** The wrong action shown on the board, or null: {node, parent, why, reply}. */
  shownTry() {
    const s = this.s;
    return (s && s.tries.find((t) => t.node === s.cur)) || null;
  }

  myTurn() {
    const s = this.s;
    return !!s && s.mode !== 'view' && !s.busy && s.cur === this.last() && this.toMove(s.cur) === s.solver;
  }

  blockedHint() {
    const s = this.s;
    if (!s) return;
    if (this.shownTry() && s.mode !== 'view') toast('Press Try again to take the move back');
    else if (s.mode === 'view') toast('The puzzle is over: continue training, or open it on the analysis board');
    else if (s.cur !== this.last()) toast('Go to the latest position to move');
    else if (s.busy) toast('One moment…');
  }

  // ---------------------------------------------------------------- solving
  async submit(moves) {
    const s = this.s;
    if (!this.myTurn()) return;
    const lan = moves.map(lanText).join(' ');
    const r = this.rules.call({ cmd: 'play', node: s.cur, moves });
    this.tree = r.tree;
    s.line.push(r.node);
    s.cur = r.node;
    this.board.setOverlay({ hint: [], pv: [] });
    s.hint = 0;
    sounds.action(this.tree.nodes[r.node].san, { move: false });
    s.busy = true;
    s.feedback = 'judge';
    this.show();
    let verdict;
    try {
      verdict = await this.judge(lan, r.node);
      // Not the puzzle's action: Kairos looks whether it is a mistake, or good but not the best.
      if (!verdict.ok && !verdict.done && !verdict.res) verdict.res = await this.search(this.view(r.node).position, JUDGE_MS).catch((e) => { if (!this.active) throw e; return null; });
    } catch (e) {
      if (this.s !== s || s.mode === 'view') return;
      if (!this.active) {
        // The page was left while it was checked: the action is taken back, nothing is lost.
        s.line.pop();
        s.cur = this.last();
        s.busy = false;
        s.feedback = 'play';
        return;
      }
      toast('Could not check the move: ' + e.message, { error: true });
      verdict = { ok: false };
    }
    if (this.s !== s || s.mode === 'view') return;
    if (!verdict.ok) return this.wrong(r.node, verdict.res, verdict.good || this.stillGood(verdict.res));
    s.step++;
    if (verdict.offBook) s.book = null;
    if (verdict.done) return this.solved();
    if (!verdict.exact) s.exact = false;
    s.feedback = 'good';
    this.show();
    setTimeout(() => this.reply(s, r.node, verdict.reply), REPLY_MS);
  }

  /**
   * Whether action `lan` (played to `node`) is right: {ok, reply (the defender's, null for
   * Kairos's), offBook, exact, done}.
   */
  async judge(lan, node) {
    const s = this.s, p = s.p;
    const v = this.view(node);
    const last = s.step + 1 >= s.total;
    if (v.status === 'checkmate') return { ok: true, done: true };
    if (v.status === 'stalemate') return { ok: p.outcome === 'hold', done: true };
    const st = s.book != null ? p.steps[s.step] : null;
    if (!st) return this.engineJudge(node, last);
    const k = actionKey(lan);
    if (actionKey(st.canonical) === k) return { ok: true, reply: st.reply, exact: s.exact, done: last || !st.reply };
    const variant = (st.variants || []).find((x) => actionKey(x.action) === k);
    if (variant) return { ok: true, reply: variant.reply, exact: false, offBook: variant.same_next === false, done: last || !variant.reply };
    const moves = new Set(k.split(' '));
    if (!st.keys.length || !st.keys.every((m) => moves.has(m))) return { ok: false };
    if (last && p.ends_in_mate) return this.mateLater(node);
    if (st.accept === 'keys') return this.keysJudge(node, st, last);
    if (st.complete && s.exact) return { ok: false };
    return this.engineJudge(node, last);
  }

  /**
   * The key moves of a mating step, played without the mate: right when they force it soon, and
   * the puzzle goes on until the mate. Short of that they are the only winning idea all the
   * same, so never a mistake while they win.
   */
  async mateLater(node) {
    const s = this.s;
    let res = await this.search(this.view(node).position, JUDGE_MS);
    // Better, but no clear win: a longer look for the mate.
    if (res.cp != null && -res.cp > 0 && -res.cp < WON_CP) res = await this.search(this.view(node).position, LONGER_MS);
    const n = res.mate != null && res.mate < 0 ? -res.mate : null; // the solver mates in
    if (n != null && n <= SLOWER_MATE) {
      s.total = s.step + 1 + n;
      return { ok: true, res, reply: res.bestmove, offBook: true, exact: false, done: false };
    }
    return { ok: false, res, good: n != null || (res.cp != null && -res.cp >= WON_CP) };
  }

  /**
   * An action with the step's key moves and other moves on the other boards than the puzzle's:
   * right unless one of those spoils it. The stored line's searches were far deeper than this
   * one, so only a clear loss of the result counts.
   */
  async keysJudge(node, st, last) {
    const s = this.s, p = s.p;
    const res = await this.search(this.view(node).position, JUDGE_MS);
    const mate = res.mate != null ? -res.mate : null, cp = res.cp != null ? -res.cp : null;
    const left = s.total - s.step - 1;
    let ok = mate != null ? mate > 0 : cp == null || cp >= (p.outcome === 'hold' ? LOST_CP : HELD_CP);
    if (ok && p.ends_in_mate && mate != null && mate > left) ok = false; // a slower mate (stillGood)
    return { ok, res, reply: st.reply, exact: false, done: last };
  }

  /** Kairos judges the action played to `node`: it keeps the puzzle's result. */
  async engineJudge(node, last) {
    const s = this.s, p = s.p;
    if (last && p.ends_in_mate) return { ok: false };
    const res = await this.search(this.view(node).position, JUDGE_MS);
    // The score is the defender's (to move): the solver's is its negation.
    const left = s.total - s.step - 1;
    let ok;
    if (p.outcome === 'hold') ok = res.mate != null ? res.mate < 0 : res.cp != null && -res.cp >= HOLD_FLOOR;
    else if (p.ends_in_mate) ok = res.mate != null && res.mate < 0 && -res.mate <= left;
    else ok = (res.mate != null && res.mate < 0) || (res.cp != null && -res.cp >= WON_CP);
    return { ok, res, reply: res.bestmove, offBook: true, exact: false, done: last };
  }

  /**
   * Whether an action that is not the puzzle's still keeps its result by Kairos's search `res`
   * of it: a mate at most SLOWER_MATE actions longer where the puzzle is to mate, else a win, or
   * a hold. Such an action costs nothing.
   */
  stillGood(res) {
    const s = this.s, p = s.p;
    if (!res) return false;
    const mate = res.mate != null && res.mate < 0 ? -res.mate : null; // the solver mates in
    if (p.ends_in_mate) return mate != null && mate <= s.total - s.step - 1 + SLOWER_MATE;
    return mate != null || (res.cp != null && -res.cp >= (p.outcome === 'hold' ? HOLD_FLOOR : WON_CP));
  }

  /** The defender's reply `lan` after the solver's action (Kairos's own when none, or it fails). */
  async reply(s, node, lan) {
    if (this.s !== s || s.line[s.line.length - 1] !== node) return;
    let r = null;
    if (lan) {
      try { r = this.rules.call({ cmd: 'play', node, lan }); } catch (e) { r = null; }
    }
    if (!r) {
      s.book = null;
      try {
        const res = await this.search(this.view(node).position, ENGINE_REPLY_MS);
        if (this.s !== s) return;
        if (res.bestmove) r = this.rules.call({ cmd: 'play', node, lan: res.bestmove });
      } catch (e) {
        toast('Kairos could not reply: ' + e.message, { error: true });
      }
    }
    if (this.s !== s) return;
    if (!r) {
      // No reply at all: the defender has nothing left, the puzzle is solved.
      s.busy = false;
      return this.solved();
    }
    this.tree = r.tree;
    const atEnd = s.cur === node;
    s.line.push(r.node);
    if (atEnd) s.cur = r.node;
    if (s.book != null) {
      s.book = r.node;
      s.bookStep = s.step;
    }
    s.busy = false;
    if (this.active && atEnd) sounds.action(this.tree.nodes[r.node].san);
    this.show();
  }

  /**
   * A wrong action: lost (once). It stays on the board, with why it is wrong, until the player
   * tries again (tryAgain), and in the move list. `res` is Kairos's search of it, if there was
   * one. `good`: it keeps the result (stillGood), so nothing is lost by it.
   */
  wrong(node, res = null, good = false) {
    const s = this.s;
    s.feedback = good ? 'better' : 'fail';
    s.busy = false;
    if (s.mode === 'play' && !good) {
      s.mode = 'try';
      s.failed = true;
      this.send(false);
    }
    s.line.pop();
    let t = s.tries.find((x) => x.node === node);
    if (!t) s.tries.push(t = { node, good, parent: this.last(), last: s.step + 1 >= s.total, why: '', reply: [] });
    s.cur = node;
    this.input.reset();
    this.explain(t, res);
    this.showFeedback();
  }

  /** Show wrong action `t`, looking up what it allows the first time. */
  async explain(t, res = null) {
    const s = this.s;
    this.show();
    if (!t.why) {
      const v = this.view(t.node);
      try {
        if (v.status === 'stalemate') t.why = 'It is stalemate: a draw.';
        else {
          const r = res || await this.search(v.position, JUDGE_MS);
          Object.assign(t, this.reason(t, v, r));
        }
      } catch (e) { /* stopped, or no engine: asked again when it is shown again */ }
      if (this.s !== s || s.cur !== t.node) return;
      if (!t.why) t.noWhy = true;
      this.show();
    }
    this.board.setOverlay({ hint: [], pv: t.reply });
    if (!t.reply.length) return;
    // Both ends of the reply in view, however far it travels.
    const on = t.reply.flatMap((m) => [m.from, m.to].map((q) => [q[0], this.board.n * q[1] + m.c]));
    if (!this.board.showBoards(on)) this.board.frame(...this.board.boardsRect(on));
  }

  /** On a phone the panel scrolls under the board: back to what it says. */
  showFeedback() {
    const box = $('#pz-fb').closest('.side');
    if (box) scrollIntoBox(box, $('#pz-fb'));
  }

  /** Why wrong action `t` fails, from the defender's best answer (search `res` of its view `v`). */
  reason(t, v, res) {
    const p = this.s.p, foe = p.side === 'white' ? 'Black' : 'White';
    if (t.good) {
      const what = p.ends_in_mate || res.mate < 0 ? 'It still forces checkmate, but there is a faster one.'
        : p.outcome === 'hold' ? 'It holds too, but there is a stronger move.' : 'You are still winning, but there is a stronger move.';
      return { why: what + (this.s.mode === 'play' ? ' It doesn\'t count as a mistake.' : ''), reply: [] };
    }
    if (!res.bestmove) return {};
    const reply = res.bestmove.split(/\s+/).map(parseLan).filter(Boolean).map((m) => ({ ...m, c: v.player }));
    let text = '';
    try { text = moveText(this.rules.call({ cmd: 'line_san', node: t.node, line: res.bestmove + ' submit' }).actions[0]); } catch (e) { /* the LAN */ }
    text = text || res.bestmove;
    // The most valuable of the player's pieces it captures.
    let best = null;
    for (const m of reply) {
      const c = pieceOn(v, m.to, m.c);
      if (c && (c === c.toUpperCase()) === (p.side === 'white')) {
        const q = CAPTURED[c.toUpperCase()];
        if (q && q[1] >= 3 && (!best || q[1] > best[1])) best = q;
      }
    }
    const answer = text + (best ? `, capturing your ${best[0]}` : '');
    const cp = res.cp != null ? -res.cp : null; // the player's score
    let why;
    if (res.mate > 0) why = res.mate === 1 ? `It lets ${foe} checkmate with ${text}.` : `It lets ${foe} force checkmate, starting with ${answer}.`;
    else if (p.ends_in_mate && t.last) why = `It isn't checkmate: ${foe} still has ${answer}.`;
    else if (res.mate < 0) why = `You still win, but there is a much faster checkmate. ${foe}'s best answer is ${answer}.`;
    else if (cp >= WON_CP) why = `You are still winning, but there is better. ${foe}'s best answer is ${answer}.`;
    else if (cp <= -WON_CP) why = `It loses: ${foe} answers ${answer}.`;
    else if (p.outcome === 'hold') why = `It doesn't hold: ${foe} answers ${answer}.`;
    else why = `It lets the win slip: ${foe} answers ${answer}.`;
    // A travel in words: the notation is hard to read for a beginner.
    const go = reply.find((m) => m.from[0] !== m.to[0] || m.from[1] !== m.to[1]);
    const what = go && CAPTURED[(pieceOn(v, go.from, go.c) || 'K').toUpperCase()];
    if (go) {
      const to = [go.from[1] !== go.to[1] ? `${go.to[1] < go.from[1] ? 'back ' : ''}to turn ${go.to[1]}` : '', go.from[0] !== go.to[0] ? `to timeline ${go.to[0] > 0 ? '+' : ''}${go.to[0]}` : ''].filter(Boolean).join(', ');
      why += ` The ${what ? what[0] : 'king'} travels ${to}.`;
    }
    return { why, reply };
  }

  /** Take the wrong action shown back. */
  tryAgain() {
    const t = this.shownTry();
    if (!t) return false;
    if (this.pending) this.stopEngine();
    this.goto(this.s.mode === 'view' ? t.parent : this.last());
    return true;
  }

  solved() {
    const s = this.s;
    s.busy = false;
    s.feedback = s.mode === 'play' ? 'win' : 'done';
    if (s.mode === 'play') this.send(true);
    s.mode = 'view';
    if (this.active) sounds.play(s.feedback === 'win' ? 'win' : 'end');
    this.show();
  }

  /**
   * Report the round, once: lost at the first mistake or on viewing the solution, won on
   * solving it without one. As lichess, it is rated unless a hint was shown.
   */
  async send(win) {
    const s = this.s;
    if (s.sent) return;
    const rated = !s.hinted;
    s.sent = { win, rated, pending: true };
    pushSession({ id: s.p.id, win, diff: null });
    this.renderSession();
    try {
      const r = await rpc('puzzle_round', { p_id: s.p.id, p_win: win, p_rated: rated });
      s.sent = { win, rated, ...r };
      pushSession({ id: s.p.id, win, diff: r.diff });
      this.myRating = r.rating;
      if (this.s === s) {
        // The rating shown stays the one the puzzle was given at (as lichess): the range and the
        // difficulty picked it by that, and the round's own effect on it would only confuse.
        if (r.puzzle_plays != null) s.p.plays = r.puzzle_plays;
      }
    } catch (e) {
      s.sent.pending = false;
      toast('Could not save the result: ' + e.message, { error: true });
    }
    this.renderSession();
    if (this.s === s) this.show();
  }

  // ---------------------------------------------------------------- help
  /** A hint (lichess's): the square to move from; asked again, the move. The round is then unrated. */
  async hint() {
    const s = this.s;
    if (!s || s.mode === 'view' || s.busy) return;
    if (s.cur !== this.last()) this.goto(this.last());
    s.hinted = true;
    let move = null;
    const st = s.book != null ? s.p.steps[s.step] : null;
    if (st) move = st.keys && st.keys.length ? st.keys[0] : st.canonical.split(/\s+/)[0];
    else {
      s.busy = true;
      this.show();
      const res = await this.search(this.view(s.cur).position, ENGINE_REPLY_MS).catch(() => ({}));
      if (this.s !== s) return;
      s.busy = false;
      move = res.bestmove ? res.bestmove.split(/\s+/)[0] : null;
    }
    const m = move && parseLan(move);
    if (!m) return this.show();
    s.hint = Math.min(2, s.hint + 1);
    const c = s.solver === 'b' ? 1 : 0;
    this.board.setOverlay({
      hint: [{ l: m.from[0], t: m.from[1], c, x: m.from[2], y: m.from[3] }],
      pv: s.hint > 1 ? [{ from: m.from, to: m.to, c }] : [],
    });
    this.show();
  }

  /** The solution: the stored line played out from where play left it (lichess's "View the solution"). */
  viewSolution() {
    const s = this.s;
    if (!s || s.mode === 'view') return;
    this.stopEngine();
    s.shown = true;
    if (s.mode === 'play') this.send(false);
    s.mode = 'view';
    s.busy = false;
    s.feedback = 'view';
    // From the node where the line's next action is due (a reply on its way is dropped), or
    // from the start when play has left the line.
    const exact = s.book != null && s.exact;
    const from = exact ? s.book : 0;
    let k = exact ? 2 * s.bookStep : 0;
    const at = s.line.indexOf(from);
    s.line = s.line.slice(0, at + 1);
    let node = from;
    try {
      for (; k < s.p.solution.length; k++) {
        const r = this.rules.call({ cmd: 'play', node, lan: s.p.solution[k] });
        this.tree = r.tree;
        node = r.node;
        s.line.push(node);
      }
    } catch (e) {
      toast('Could not play the solution: ' + e.message, { error: true });
    }
    s.cur = s.line[Math.min(s.line.length - 1, at + 1)];
    this.board.setOverlay({ hint: [], pv: [] });
    this.input.reset();
    this.show();
    if (this.active) sounds.action(this.tree.nodes[s.cur].san);
  }

  /**
   * The idea: Kairos's line past the solution (puzzlegen's `continuation`), up to where it pays
   * off (a checkmate, or material won), played after the end. A one-action puzzle often stops
   * where its point has not shown yet; this shows it. Only from the stored line's end.
   */
  ideaReady() {
    const s = this.s;
    const cont = s && s.p.continuation;
    return !!(s && s.mode === 'view' && Array.isArray(cont) && cont.length && !s.ideaShown && (s.feedback === 'view' || s.exact));
  }

  playIdea() {
    const s = this.s;
    if (!this.ideaReady()) return;
    s.ideaShown = true;
    const end = s.line.indexOf(this.last());
    let node = this.last();
    try {
      for (const lan of s.p.continuation) {
        const r = this.rules.call({ cmd: 'play', node, lan });
        this.tree = r.tree;
        node = r.node;
        s.line.push(node);
      }
    } catch (e) { /* the line so far */ }
    s.ideaFrom = end + 1;
    s.feedback = 'idea';
    const step = (i) => {
      if (this.s !== s || !this.active || i >= s.line.length) return;
      s.cur = s.line[i];
      this.input.reset();
      this.show();
      sounds.action(this.tree.nodes[s.cur].san);
      this.ideaTimer = setTimeout(() => step(i + 1), IDEA_MS);
    };
    s.cur = s.line[end];
    step(end + 1);
  }

  /** Play the puzzle again (unrated: it has been played). */
  retry() {
    if (this.s) this.load(this.s.p);
  }

  /** Like or dislike the puzzle, once it is over; pressing the same again takes it back. */
  async vote(v) {
    const s = this.s;
    if (!s || s.mode !== 'view') return;
    const old = s.vote;
    s.vote = old === v ? 0 : v;
    this.show();
    try {
      await rpc('puzzle_vote', { p_id: s.p.id, p_vote: s.vote });
      s.p.vote = s.vote;
    } catch (e) {
      s.vote = old;
      if (this.s === s) this.show();
      toast('Could not save your vote: ' + e.message, { error: true });
    }
  }

  // ---------------------------------------------------------------- Kairos
  /** A search of `position` for `ms`: {cp|mate (the side to move's), bestmove}. */
  search(position, ms) {
    this.stopEngine();
    // Off the Puzzles page nothing searches for it (a reply awaited when the page was left).
    if (!this.active) return Promise.reject(new Error('stopped'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject, info: {} };
      this.engine.search({ position, movetime: ms, skillLevel: 8, book: false, newGame: false }).catch(reject);
      this.pendingId = this.engine.reqId;
    });
  }

  onEngine(m) {
    const p = this.pending;
    if (!p || m.id !== this.pendingId) return;
    if (m.type === 'info') {
      const t = m.line.trim().split(/\s+/);
      const i = t.indexOf('score');
      if (i >= 0 && t.indexOf('multipv') < 0) {
        p.info = t[i + 1] === 'mate' ? { mate: +t[i + 2] } : { cp: +t[i + 2] };
      }
    } else if (m.type === 'done') {
      this.pending = null;
      p.resolve({ ...p.info, bestmove: m.bestmove || null });
    } else if (m.type === 'error') {
      this.pending = null;
      p.reject(new Error(m.message));
    }
  }

  stopEngine() {
    if (this.pending) {
      this.engine.stop();
      this.pending.reject(new Error('stopped'));
      this.pending = null;
    }
  }

  // ---------------------------------------------------------------- moving around
  goto(id) {
    const s = this.s;
    const t = s && s.tries.find((x) => x.node === id);
    if (!s || (!t && !s.line.includes(id)) || id === s.cur || (t && s.busy)) return;
    if (t) {
      s.cur = id;
      this.input.reset();
      sounds.action(this.tree.nodes[id].san, { check: false });
      this.showFeedback();
      return this.explain(t);
    }
    if (this.shownTry()) this.board.setOverlay({ hint: [], pv: [] });
    const forward = s.line.indexOf(id) > s.line.indexOf(s.cur);
    s.cur = id;
    this.input.reset();
    this.show();
    if (forward) sounds.action(this.tree.nodes[id].san, { check: false });
  }

  key(e) {
    const s = this.s;
    const k = e.key;
    if (['Enter', ' ', 'Backspace', 'Escape', 'ArrowLeft'].includes(k) && this.tryAgain()) return true;
    if (k === 'Enter' || k === 'f' || k === 'F') this.input.submit();
    else if (k === 'Backspace') this.input.undo();
    else if (k === 'Escape') this.input.clear();
    else if (!s) return false;
    else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const i = s.line.indexOf(s.cur) + (k === 'ArrowLeft' ? -1 : 1);
      if (i >= 0 && i < s.line.length) this.goto(s.line[i]);
    } else if (k === 'ArrowUp' || k === 'Home') this.goto(s.line[0]);
    else if (k === 'ArrowDown' || k === 'End') this.goto(this.last());
    else if (k === 'h' || k === 'H') this.hint();
    else if (k === 'n' || k === 'N') { if (s.mode === 'view') this.next(); }
    else if (k === 'i' || k === 'I') this.playIdea();
    else return false;
    return true;
  }

  // ---------------------------------------------------------------- drawing
  renderTop() {
    const f = puzzleFilter(), m = this.mistakes;
    $('.pz-difficulty').classList.toggle('hidden', !!m);
    $('#pz-next').textContent = m ? 'Next mistake' : 'Continue training';
    if (m) {
      $('#pz-theme-name').textContent = m.left ? `Your mistakes (${m.left} left)` : 'Your mistakes';
      $('#pz-theme-desc').textContent = 'Puzzles you missed. Solve one without a hint and it leaves the list. Your rating doesn\'t change.';
      return;
    }
    $('#pz-theme-name').textContent = themeName(f.theme);
    const range = f.min != null || f.max != null ? `Rated ${f.min ?? 'any'}–${f.max ?? 'any'}` : '';
    $('#pz-theme-desc').textContent = [themeDesc(f.theme), range].filter(Boolean).join(' · ');
    $('#pz-difficulty').value = f.difficulty;
    $('#pz-difficulty').disabled = f.min != null || f.max != null;
    $('#pz-difficulty').title = f.min != null || f.max != null ? 'A rating range is set (on Puzzle themes): it takes the place of the difficulty.' : 'How hard, against your puzzle rating';
  }

  renderSession() {
    const rounds = puzzleSession();
    const cur = this.s && this.s.p.id;
    $('#pz-session').replaceChildren(...rounds.map((r) => el('a', {
      class: 'pz-chip ' + (r.win ? 'win' : 'loss') + (r.id === cur ? ' cur' : ''), href: `./puzzles/${r.id}`, dataset: { id: r.id },
      title: `Puzzle ${r.id}: ${r.win ? 'solved' : 'failed'}`,
      text: r.diff == null ? (r.win ? '✓' : '✗') : `${r.diff > 0 ? '+' : ''}${r.diff}`,
    })));
    $('#pz-session-box').classList.toggle('hidden', !rounds.length);
    const rating = this.myRating;
    $('#pz-my-rating').textContent = rating != null ? String(rating) : '…';
    if (rating == null && !this.ratingAsked) {
      this.ratingAsked = true;
      rpc('puzzle_dashboard', {}).then((d) => { this.myRating = d.rating; this.renderSession(); }).catch(() => { this.ratingAsked = false; });
    }
  }

  show() {
    if (!this.active || !this.s) return;
    const s = this.s, p = s.p;
    // Feedback.
    const t = this.shownTry(), feedback = t ? (t.good ? 'better' : 'fail') : s.feedback;
    const [title, text] = t ? [FEEDBACK[feedback](p)[0], t.why || (t.noWhy ? '' : 'Kairos is looking for the reply…')] : FEEDBACK[feedback](p);
    const fb = $('#pz-fb');
    fb.className = 'pz-fb ' + feedback;
    $('#pz-fb-title').textContent = title;
    $('#pz-fb-text').textContent = text;
    const turn = $('#pz-fb-turn');
    turn.src = `pieces/king-${p.side}.svg`;
    const over = s.mode === 'view';
    $('#pz-again-row').classList.toggle('hidden', over || !this.shownTry());
    $('#pz-play-tools').classList.toggle('hidden', over);
    $('#pz-after').classList.toggle('hidden', !over);
    $('#pz-idea').classList.toggle('hidden', !this.ideaReady());
    const waited = performance.now() - s.started >= (s.hinted || s.failed ? 0 : 4000);
    $('#pz-solution').classList.toggle('invisible', !(waited || s.failed || s.hinted));
    $('#pz-hint').disabled = s.busy || s.hint >= 2;
    $('#pz-hint-text').textContent = s.hint ? 'Show the move' : 'Get a hint';
    // After: how it went.
    const sent = s.sent;
    const res = $('#pz-result');
    if (over && sent && sent.diff != null) {
      res.textContent = `Your rating ${sent.rating} (${sent.diff > 0 ? '+' : ''}${sent.diff})`;
      res.className = 'pz-result ' + (sent.diff >= 0 ? 'up' : 'down');
    } else if (over && sent && !sent.pending && sent.first === false) {
      res.textContent = sent.fixed ? 'Mistake fixed: it leaves your list.' : 'Played before: not rated again.';
      res.className = 'pz-result' + (sent.fixed ? ' up' : '');
    } else if (over && sent && !sent.rated) {
      res.textContent = 'Hint used: not rated.';
      res.className = 'pz-result';
    } else {
      res.textContent = '';
      res.className = 'pz-result';
    }
    // Votes: once the round is saved.
    $('#pz-vote').classList.toggle('hidden', !(over && sent && sent.first != null));
    for (const [id, v] of [['#pz-up', 1], ['#pz-down', -1]]) $(id).setAttribute('aria-pressed', String(s.vote === v));
    $('#pz-analyse').href = `./analysis/puzzle/${p.id}${p.side === 'black' ? '/b' : ''}`;
    // The puzzle: its rating and themes once it is over (as lichess hides them while solving).
    const a = $('#pz-id');
    a.textContent = `#${p.id}`;
    a.href = `./puzzles/${p.id}`;
    $('#pz-rating').textContent = over ? String(Math.round(p.rating)) : 'hidden';
    $('#pz-plays').textContent = `Played ${p.plays} time${p.plays === 1 ? '' : 's'}`;
    $('#pz-themes').replaceChildren(...(over ? p.themes.filter((t) => THEMES[t]).map((t) => el('a', {
      class: 'pz-theme-chip', href: './puzzles?new=1', title: themeDesc(t), text: themeName(t),
      onclick: () => setPuzzleFilter({ theme: t, min: null, max: null }),
    })) : [el('span', { class: 'muted', text: 'Themes are shown once the puzzle is over.' })]));
    this.board.setOverlay({ readonly: !this.myTurn() });
    this.renderMoves();
    this.renderSession();
    try { this.input.refresh(s.cur === this.last()); } catch (e) { toast(e.message, { error: true }); }
    $('#eval-bar').classList.add('hidden');
  }

  onView(v) {
    showStatus(v);
  }

  renderMoves() {
    const s = this.s;
    const box = $('#pz-moves');
    // The wrong tries at each position, under the action that was right there.
    const triesAt = (id) => {
      const list = s.tries.filter((t) => t.parent === id);
      return list.length ? [el('div', { class: 'pz-tries' }, ...list.map((t) => {
        const n = this.tree.nodes[t.node];
        return el('button', { type: 'button', class: 'pz-try' + (t.good ? ' good' : '') + (t.node === s.cur ? ' cur' : ''), dataset: { id: t.node }, title: t.good ? 'Good, but there is better' : 'Not the move: show why' }, svgUse(t.good ? 'i-check' : 'i-x'), moveText(n) || n.lan);
      }))] : [];
    };
    if (s.line.length < 2) {
      box.replaceChildren(el('div', { class: 'moves-empty', text: `${s.p.side === 'white' ? 'White' : 'Black'} to play.` }), ...triesAt(s.line[0]));
      return;
    }
    const rows = [];
    let under = [];
    let row = null;
    const rootBlack = this.view(0).player;
    const present = this.view(0).present;
    s.line.slice(1).forEach((c, i) => {
      const n = this.tree.nodes[c];
      const k = i + rootBlack;
      const black = k % 2 === 1;
      if (!row || !black) {
        row = el('div', { class: 'mv-row' }, el('div', { class: 'mv-num', text: present + Math.floor(k / 2) + '.' }));
        rows.push(row);
        if (black) row.append(el('div', { class: 'mv empty', text: '…' }));
      }
      // The solver's actions: right (green) or, while being judged, plain.
      const mine = (k % 2 === 1) === (s.solver === 'b');
      const idea = s.ideaFrom != null && i + 1 >= s.ideaFrom;
      row.append(el('div', { class: 'mv' + (c === s.cur ? ' cur' : '') + (mine && !idea ? ' pz-mine' : '') + (idea ? ' pz-idea' : ''), dataset: { id: c }, title: idea ? `${n.lan} (Kairos's line)` : n.lan }, moveText(n) || n.lan));
      under.push(...triesAt(s.line[i]));
      if (black) { row = null; rows.push(...under); under = []; }
    });
    rows.push(...under, ...triesAt(this.last()));
    box.replaceChildren(...rows);
    const cur = box.querySelector('.cur');
    scrollIntoBox(box, cur);
  }
}

/** The dashboard (./puzzles/themes): rating, filters, themes with what is left, history. */
export class PuzzleThemes {
  constructor(app) {
    this.app = app;
    this.data = null;
  }

  init() {
    const seg = $('#pzh-difficulty');
    seg.replaceChildren(...DIFFICULTIES.map(([id, name]) => el('button', { type: 'button', dataset: { id }, text: name })));
    seg.onclick = (e) => {
      const b = e.target.closest('button[data-id]');
      if (b) { setPuzzleFilter({ difficulty: b.dataset.id }); this.renderFilters(); }
    };
    const read = (input) => (input.value.trim() === '' ? null : Math.max(0, Math.round(+input.value)));
    const applyRange = () => {
      let min = read($('#pzh-min')), max = read($('#pzh-max'));
      if (min != null && max != null && min > max) [min, max] = [max, min];
      setPuzzleFilter({ min, max });
      this.load();
    };
    $('#pzh-min').onchange = applyRange;
    $('#pzh-max').onchange = applyRange;
    $('#pzh-range-clear').onclick = () => { setPuzzleFilter({ min: null, max: null }); this.load(); };
    $('#pzh-presets').onclick = (e) => {
      const b = e.target.closest('button[data-min]');
      if (!b) return;
      setPuzzleFilter({ min: b.dataset.min === '' ? null : +b.dataset.min, max: b.dataset.max === '' ? null : +b.dataset.max });
      this.load();
    };
    $('#pzh-replay').onchange = (e) => { setPuzzleFilter({ replay: e.target.checked }); this.render(); };
    account.onChange(() => { if (!$('#puzzles').classList.contains('hidden')) this.loadVotes(); });
    $('#pzh-groups').addEventListener('click', (e) => {
      const a = e.target.closest('a[data-theme]');
      if (a) setPuzzleFilter({ theme: a.dataset.theme || null });
    });
  }

  activate() {
    $('#puzzles').scrollTop = 0;
    this.renderFilters();
    this.load();
  }

  async load() {
    this.renderFilters();
    const f = puzzleFilter();
    try {
      this.data = await rpc('puzzle_dashboard', { p_min: f.min, p_max: f.max });
      $('#pzh-error').classList.add('hidden');
    } catch (e) {
      $('#pzh-error').textContent = 'Puzzles are not available right now: ' + e.message;
      $('#pzh-error').classList.remove('hidden');
    }
    this.render();
    this.loadVotes();
  }

  /** For admins: the puzzles players dislike, the worst first. */
  async loadVotes() {
    const admin = !!(account.profile && account.profile.admin);
    let list = [];
    if (admin) try { list = await query('admin_puzzle_votes'); } catch (e) { /* not shown */ }
    $('#pzh-votes-box').classList.toggle('hidden', !list.length);
    $('#pzh-votes').replaceChildren(...list.map((v) => el('a', {
      class: 'pzh-vote', href: `./puzzles/${v.id}`, title: `Rated ${v.rating}, played ${v.plays} time${v.plays === 1 ? '' : 's'}`,
    }, el('span', { text: `#${v.id}` }), el('span', { class: 'down' }, svgUse('i-thumb-down'), String(v.down)), el('span', { class: 'up' }, svgUse('i-thumb-up'), String(v.up)))));
  }

  renderFilters() {
    const f = puzzleFilter();
    const ranged = f.min != null || f.max != null;
    for (const b of $('#pzh-difficulty').children) b.classList.toggle('on', !ranged && b.dataset.id === f.difficulty);
    $('#pzh-difficulty').classList.toggle('dim', ranged);
    $('#pzh-min').value = f.min ?? '';
    $('#pzh-max').value = f.max ?? '';
    $('#pzh-range-clear').classList.toggle('hidden', !ranged);
    for (const b of $('#pzh-presets').children) {
      b.classList.toggle('on', String(f.min ?? '') === b.dataset.min && String(f.max ?? '') === b.dataset.max);
    }
    $('#pzh-replay').checked = !!f.replay;
    $('#pzh-filter-note').textContent = ranged
      ? `Puzzles rated ${f.min ?? 'any'}–${f.max ?? 'any'} (the range takes the place of the difficulty).`
      : `Puzzles near your rating${f.difficulty === 'normal' ? '' : `, ${DIFFICULTIES.find((d) => d[0] === f.difficulty)[1].toLowerCase()}`}.`;
  }

  render() {
    const d = this.data;
    const f = puzzleFilter();
    if (d) {
      // Provisional while the deviation is wide (lichess's 110).
      $('#pzh-rating').textContent = d.rd <= 110 ? String(d.rating) : `${d.rating}?`;
      $('#pzh-rating').title = d.rd <= 110 ? `Glicko-2, deviation ${d.rd}` : `Provisional (deviation ${d.rd}): play more rated puzzles`;
      $('#pzh-solved').textContent = String(d.solved);
      $('#pzh-played').textContent = String(d.played);
      $('#pzh-left').textContent = String(d.left);
      $('#pzh-mistakes').classList.toggle('hidden', !d.mistakes);
      $('#pzh-mistakes-n').textContent = String(d.mistakes || 0);
      $('#pzh-range-hint').textContent = d.range ? `Puzzles are rated ${d.range.min}–${d.range.max}.` : '';
    }
    const by = new Map((d ? d.themes : []).map((t) => [t.theme, t]));
    const ranged = f.min != null || f.max != null;
    const tile = (theme) => {
      const t = theme ? by.get(theme) : null;
      const total = theme ? (t ? (ranged ? t.in_range : t.total) : 0) : d ? (ranged ? d.left + 0 : d.total) : 0;
      const left = theme ? (t ? t.left : 0) : d ? d.left : 0;
      const played = theme ? (t ? t.played : 0) : d ? d.played : 0;
      const all = theme ? (t ? t.total : 0) : d ? d.total : 0;
      const count = f.replay ? `${total} puzzle${total === 1 ? '' : 's'}` : `${left} new`;
      return el('a', {
        class: 'pzh-theme' + ((f.theme || null) === (theme || null) ? ' on' : '') + (!f.replay && left === 0 && d ? ' done' : ''),
        href: './puzzles?new=1', dataset: { theme: theme || '' },
      },
      el('span', { class: 'pzh-theme-name', text: themeName(theme) }),
      el('span', { class: 'pzh-theme-desc', text: themeDesc(theme) }),
      el('span', { class: 'pzh-theme-foot' },
        el('span', { class: 'pzh-count', text: d ? count : '' }),
        el('span', { class: 'pzh-bar', title: d ? `${played} of ${all} played` : '' }, el('i', { style: `width:${all ? (100 * played) / all : 0}%` }))));
    };
    const groups = [el('section', { class: 'pzh-group' }, el('h2', { text: 'Recommended' }), el('div', { class: 'pzh-grid' }, tile(null)))];
    for (const [id, name] of GROUPS) {
      const themes = Object.keys(THEMES).filter((t) => THEMES[t][2] === id && (!d || by.has(t)));
      if (themes.length) groups.push(el('section', { class: 'pzh-group' }, el('h2', { text: name }), el('div', { class: 'pzh-grid' }, ...themes.map(tile))));
    }
    $('#pzh-groups').replaceChildren(...groups);
    const recent = d ? d.recent : [];
    $('#pzh-history-box').classList.toggle('hidden', !recent.length);
    $('#pzh-history').replaceChildren(...recent.map((r) => el('a', {
      class: 'pz-chip ' + (r.win ? 'win' : 'loss'), href: `./puzzles/${r.id}`,
      title: `Puzzle ${r.id} (rated ${r.rating}): ${r.win ? 'solved' : 'failed'}${r.rated ? '' : ', unrated'} · ${new Date(r.at).toLocaleString()}`,
      text: r.diff == null ? (r.win ? '✓' : '✗') : `${r.diff > 0 ? '+' : ''}${r.diff}`,
    })));
  }
}

/** For the analysis board: a puzzle's start and line as a record it loads. */
export async function puzzleRecord(id) {
  const c = sb();
  if (!c) throw new Error('Puzzles are not available right now.');
  const { data, error } = await c.from('puzzles').select('position, solution, side').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('That puzzle does not exist.');
  return { text: JSON.stringify({ position: data.position, moves: data.solution.join(' submit ') }), black: data.side === 2 };
}
