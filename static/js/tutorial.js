// The tutorial (Learn → Tutorial): short lessons that teach 5D chess by doing, after
// lichess.org/learn. Each step shows one short message and asks for one thing: a move on the
// board, a click on a board, an answer, or just reading. Marks on the board (gold rings, lit
// squares, arrows, red threats, the void) point at what the step is about. Try first: a wrong
// move is explained and stays on the board until the learner takes it back (Try again,
// Backspace), so they can see why it fails. Hints come only when asked for (after a miss, the
// Hint button; after a few, "Need a hint?"): a clue in words, then the piece, then the move
// (the "Automatic hints" option brings them after misses instead). Lessons give 1-3 stars by
// the help used (3: none; 2: a clue or the piece; 1: the move shown), kept in this browser. The
// lessons themselves are in lessons.js; nothing here is sent anywhere.
import { Rules } from './kairos.js';
import { sounds } from './sound.js';
import { LESSONS, LEVELS, CATEGORIES, parseMoves, marksOf, onTarget, moveLan } from './lessons.js';
import { $, el, toast, store } from './util.js';

const STORAGE_KEY = 'tutorial';
const STAR = 'M12 2.5l2.9 6 6.6.8-4.9 4.5 1.3 6.5L12 17l-5.9 3.3 1.3-6.5L2.5 9.3l6.6-.8z';
const PRAISE = ['Nice!', 'Well done!', 'Exactly!', 'Great!', 'Correct!', 'You got it!'];
/** Misses before "Need a hint?" is offered: more room to work it out in the tactics. */
const OFFER_AFTER = { tactics: 3 };
const OFFER_DEFAULT = 2;

/** Best stars per lesson in this browser: {id: 1..3}. */
export function tutorialStars() {
  const s = store(STORAGE_KEY);
  return s && typeof s === 'object' ? s : {};
}

function saveStars(id, stars) {
  const all = tutorialStars();
  if ((all[id] || 0) < stars) store(STORAGE_KEY, { ...all, [id]: stars });
}

/** A lesson's level (LEVELS), and the lessons of a level in order. */
const levelOf = (l) => CATEGORIES.find((c) => c.key === (l.category || 'multiverse')).level;
const lessonsOf = (level) => LESSONS.filter((l) => levelOf(l) === level);

/** `**bold**` in lesson text as <b> (the text is the lessons' own, never user input). */
function rich(text) {
  const out = [];
  String(text).split(/\*\*(.+?)\*\*/).forEach((part, i) => { if (part) out.push(i % 2 ? el('b', { text: part }) : part); });
  return out;
}

function stars(n, cls = '') {
  const svg = (on) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'tut-star' + (on ? ' on' : ''));
    s.innerHTML = `<path d="${STAR}"/>`;
    return s;
  };
  return el('span', { class: 'tut-stars ' + cls, title: n ? `${n} of 3 stars` : 'Not completed yet' }, svg(n >= 1), svg(n >= 2), svg(n >= 3));
}

/**
 * A reading step that is followed, on the same position, by a step that asks for a move would make
 * the learner press Continue before the move it already told them to make: the two become one
 * (the reading first in the text, the marks of both on the board).
 */
function mergeReads() {
  const join = (a, b) => {
    const out = { ...(a || {}) };
    for (const [k, v] of Object.entries(b || {})) out[k] = Array.isArray(v) ? [...(out[k] || []), ...v] : v;
    return out;
  };
  for (const l of LESSONS) {
    if (l.merged) continue;
    l.merged = true;
    const steps = [];
    for (let i = 0; i < l.steps.length; i++) {
      const a = l.steps[i], b = l.steps[i + 1];
      if (a.type === 'read' && b && b.type === 'play' && !b.at && !b.then && !a.then && !a.inactive) {
        steps.push({ ...a, ...b, type: 'play', say: `${a.say} ${b.say}`, mark: join(a.mark, b.mark), check: a.check || b.check });
        i++;
      } else steps.push(a);
    }
    l.steps = steps;
  }
}

export class Tutorial {
  constructor(app) {
    this.app = app;
    this.board = app.board;
    this.input = app.input;
    this.lesson = null; // index into LESSONS
    this.step = 0;
    this.node = 0;
    this.trail = []; // the steps left behind: {step, node it began at}, for Back
    this.phase = 'idle'; // 'doing' | 'done' | 'busy' | 'complete'
    this.source = {
      mode: 'tutorial',
      rules: null,
      node: () => this.node,
      canMove: () => this.canMove(),
      blocked: () => this.blocked(),
      submit: (moves) => this.submit(moves),
      onView: (v, draft) => this.onView(v, draft),
      onClick: (sq) => this.onClick(sq),
      onMove: (mv, draft) => this.onMove(mv, draft),
    };
  }

  async init() {
    this.rules = await Rules.create();
    this.source.rules = this.rules;
    this.rules.call({ cmd: 'new', position: 'Standard' });
    mergeReads();
    $('#tut-next').onclick = () => this.next();
    $('#tut-back').onclick = () => this.back();
    $('#tut-hint').onclick = () => this.hint();
    $('#tut-retry').onclick = () => this.enter(this.step, { retry: true });
    $('#tut-again').onclick = () => this.tryAgain();
    $('#tut-auto-hints').checked = !!store('tutorialAutoHints');
    $('#tut-auto-hints').onchange = (e) => store('tutorialAutoHints', e.target.checked);
    $('#tut-lessons').addEventListener('click', (e) => {
      const b = e.target.closest('[data-lesson]');
      if (b) location.hash = `#/tutorial/${b.dataset.lesson}`;
    });
    this.renderList();
  }

  get cur() { return LESSONS[this.lesson]; }
  get st() { return this.cur.steps[this.step]; }

  // ---------------------------------------------------------------- page
  activate(params) {
    this.active = true;
    this.input.attach(this.source);
    const id = params && params.get('lesson');
    const i = LESSONS.findIndex((l) => l.id === id);
    // A lesson played as Black (`flip`) shows the board from Black's side.
    this.board.setFlipped(i >= 0 && !!LESSONS[i].flip);
    if (i < 0) {
      this.openList();
      this.board.setView(this.rules.call({ cmd: 'view', node: 0, draft: [] }).view);
      this.board.setOverlay({ lesson: null, hint: [] });
      return;
    }
    $('#tutorial-select').classList.add('hidden');
    if (i !== this.lesson || this.phase === 'idle' || this.phase === 'complete') this.start(i);
    else this.enter(this.step, { retry: true });
  }

  deactivate() {
    this.active = false;
    clearTimeout(this.timer);
    $('#draft-submit').classList.remove('tut-pulse');
    this.board.setOverlay({ lesson: null, hint: [], readonly: false });
  }

  openList() {
    this.renderList();
    $('#tutorial-select').classList.remove('hidden');
  }

  renderList() {
    const got = tutorialStars();
    const next = LESSONS.find((l) => !got[l.id]);
    // Levels, each with its own progress, and their sections, as lichess.org/learn's: each lesson
    // a card with its number in the level (or its piece).
    const card = (l) => el('button', {
      type: 'button', class: 'tut-lesson' + (got[l.id] ? ' done' : '') + (l === next ? ' next' : ''), dataset: { lesson: l.id },
    },
    l.piece ? el('img', { class: 'tut-lesson-piece', src: `pieces/${l.piece}-white.svg`, alt: '', draggable: 'false' })
      : el('span', { class: 'tut-lesson-num', text: String(lessonsOf(levelOf(l)).indexOf(l) + 1) }),
    el('span', { class: 'tut-lesson-body' }, el('strong', { text: l.title }), el('span', { class: 'muted', text: l.blurb })),
    stars(got[l.id] || 0));
    const section = (c) => {
      const lessons = LESSONS.filter((l) => (l.category || 'multiverse') === c.key);
      const earned = lessons.reduce((n, l) => n + (got[l.id] || 0), 0);
      return el('section', { class: 'tut-categ' },
        el('header', { class: 'tut-categ-head' },
          el('h3', { text: c.name }), el('span', { class: 'muted', text: `${earned} / ${3 * lessons.length} stars` })),
        el('p', { class: 'muted tut-categ-blurb', text: c.blurb }),
        el('div', { class: 'tut-categ-lessons' }, ...lessons.map(card)));
    };
    $('#tut-lessons').replaceChildren(...LEVELS.map((lv) => {
      const lessons = lessonsOf(lv.key);
      const done = lessons.filter((l) => got[l.id]).length;
      return el('section', { class: 'tut-level' },
        el('header', { class: 'panel tut-level-head' },
          el('div', { class: 'tut-level-title' }, el('h2', { text: lv.name }), el('span', { class: 'muted', text: `${done} / ${lessons.length} lessons` })),
          el('p', { class: 'muted', text: lv.blurb }),
          el('div', { class: 'progress-track tut-track' }, el('div', { class: 'progress-fill', style: `width:${(100 * done) / lessons.length}%` }))),
        ...CATEGORIES.filter((c) => c.level === lv.key).map(section));
    }));
  }

  // ---------------------------------------------------------------- lessons and steps
  start(i) {
    this.lesson = i;
    this.trail = [];
    this.guess = null; // the answer to a `predict` question: { step, right }
    this.help = 0; // the most help a step of this lesson took: 0 none, 1 a clue or the piece, 2 the move
    this.board.fitted = false;
    $('#tut-title').textContent = this.cur.title;
    const level = levelOf(this.cur), inLevel = lessonsOf(level);
    $('#tut-count').textContent = `${LEVELS.find((x) => x.key === level).name}: ${inLevel.indexOf(this.cur) + 1} of ${inLevel.length}`;
    $('#tut-done').classList.add('hidden');
    $('#tut-coach').classList.remove('hidden');
    this.enter(0);
  }

  /**
   * Open step `k`: its own position (`at`), or where the step before left the game (or, when
   * the step is retried, where it began); then the opponent's opening action (`then`).
   */
  enter(k, { retry = false } = {}) {
    clearTimeout(this.timer);
    this.step = k;
    this.stepMisses = 0;
    this.found = new Set();
    this.nudgeLen = null;
    this.hinted = 0; // hint levels shown (hintLevels())
    this.wrong = null; // a wrong move left in the action, or 'played' (a wrong action on the board)
    const st = this.st;
    if (st.at) {
      this.rules.call({ cmd: 'new', position: st.at[0] });
      this.node = st.at[1] ? this.rules.call({ cmd: 'play_line', node: 0, line: st.at[1] }).node : 0;
      if (!retry) this.board.fitted = false;
    } else if (retry && this.entryNode != null) {
      this.node = this.entryNode;
    }
    this.entryNode = this.node;
    this.stepNode = this.node;
    this.input.reset();
    $('#draft-submit').classList.remove('tut-pulse');
    $('#tut-options').dataset.step = '';
    this.phase = st.then ? 'busy' : 'doing';
    this.render();
    this.show();
    if (st.then) {
      this.timer = setTimeout(() => {
        this.playOpponent(st.then);
        this.stepNode = this.node;
        this.phase = 'doing';
        this.render();
        this.show();
      }, 700);
    }
  }

  next() {
    if (this.phase === 'complete') return this.graduates() ? (location.hash = '#/tutorial') : this.nextLesson();
    if (this.phase !== 'done' && !(this.st.type === 'read' && this.phase === 'doing')) return;
    this.trail.push({ step: this.step, node: this.entryNode });
    if (this.step + 1 < this.cur.steps.length) this.enter(this.step + 1);
    else this.complete();
  }

  /** The step before: as it began (the position it left, and the opponent's opening action again). */
  back() {
    if (this.phase === 'busy' || this.phase === 'complete') return;
    const t = this.trail.pop();
    if (!t) return;
    this.entryNode = t.node;
    this.enter(t.step, { retry: true });
  }

  /** The last lesson of the basics: the learner can play now, and the tactics can wait. */
  graduates() { return this.cur === lessonsOf('basics').at(-1); }

  complete() {
    this.phase = 'complete';
    const n = 3 - this.help;
    saveStars(this.cur.id, n);
    sounds.play('win');
    $('#tut-coach').classList.add('hidden');
    const last = this.lesson === LESSONS.length - 1;
    const grad = this.graduates();
    const box = $('#tut-done');
    box.replaceChildren(
      el('div', { class: 'tut-done-head' }, el('strong', { text: last ? 'You finished the last lesson!' : grad ? 'You’re ready to play!' : 'Lesson complete!' }), stars(n, 'big')),
      el('ul', { class: 'tut-recap' }, ...this.cur.recap.map((r) => el('li', { text: r }))),
      last ? el('div', { class: 'tut-grad' },
        el('p', { class: 'muted', text: 'Where to next:' }),
        el('a', { class: 'btn block', href: '#/practice', text: 'Checkmate practice' }),
        el('a', { class: 'btn block', href: '#/puzzles/themes', text: 'Puzzles' }),
        el('a', { class: 'btn primary block', href: '#/play', text: 'Play the computer' }))
        : grad ? el('div', { class: 'tut-grad' },
          el('p', { class: 'muted', text: 'Those were the basics. The intermediate lessons can wait until you’ve played some games.' }),
          el('a', { class: 'btn primary block', href: '#/play', text: 'Play the computer' }),
          el('a', { class: 'btn block', href: '#/practice', text: 'Checkmate practice' }),
          el('button', { type: 'button', class: 'btn block', onclick: () => this.nextLesson(), text: `Intermediate: ${LESSONS[this.lesson + 1].title}` }))
        : el('button', { type: 'button', class: 'btn primary block', onclick: () => this.nextLesson(), text: `Next: ${LESSONS[this.lesson + 1].title}` }),
      el('a', { class: 'btn block', href: '#/tutorial', text: 'All lessons' }),
    );
    box.classList.remove('hidden');
    this.board.setOverlay({ lesson: null, hint: [] });
    this.renderDots();
  }

  nextLesson() {
    if (this.lesson + 1 < LESSONS.length) location.hash = `#/tutorial/${LESSONS[this.lesson + 1].id}`;
    else location.hash = '#/tutorial';
  }

  // ---------------------------------------------------------------- the board
  view() { return this.rules.call({ cmd: 'view', node: this.node, draft: [] }).view; }

  canMove() {
    return this.active && this.phase === 'doing' && this.st && this.st.type === 'play' && this.wrong !== 'played';
  }

  blocked() {
    if (this.phase === 'busy') return;
    if (this.wrong === 'played') toast('Press Try again (or Backspace) to take it back');
    else if (this.phase === 'done') toast('Press Continue for the next step');
    else if (this.st && this.st.type === 'click') return;
    else if (this.st && this.st.type !== 'play') toast(this.st.type === 'choose' ? 'Pick an answer on the right' : 'Press Continue');
  }

  /** The step's marks, the hint ring (after misses) and the move input, on the board. */
  show() {
    if (!this.active) return;
    const st = this.st;
    let v;
    try { v = this.view(); } catch (e) { toast(e.message, { error: true }); return; }
    const marks = this.phase === 'complete' ? null : marksOf(st.mark, v.player);
    let lesson = marks;
    // Hints asked for: the piece(s) to move, then the arrows.
    const sol = st.type === 'play' && st.solution ? parseMoves(this.solutionNow()) : [];
    const shown = this.hintLevels().slice(0, this.hinted);
    const hint = shown.includes('piece') ? sol.map((m) => ({ l: m.from[0], t: m.from[1], c: v.player, x: m.from[2], y: m.from[3] })) : [];
    if (shown.includes('move') && sol.length) {
      lesson = { ...(marks || {}), arrows: [...((marks && marks.arrows) || []), ...sol.map((m) => ({ from: m.from, to: m.to, c: v.player }))] };
    }
    // Click steps: the boards already found, ringed.
    if (st.type === 'click' && this.found.size) {
      lesson = { ...(lesson || {}), boards: [...((lesson && lesson.boards) || []), ...[...this.found].map((t) => marksOf({ boards: [t] }, v.player).boards[0])] };
    }
    // A move made: the marks and hints that led to it give way to its result.
    const played = st.type === 'play' && (this.phase !== 'doing' || this.wrong === 'played');
    this.board.setOverlay({ lesson: played ? null : lesson, hint: played ? [] : hint, readonly: !this.canMove(), pv: [] });
    try { this.input.refresh(true); } catch (e) { toast(e.message, { error: true }); }
    // Lessons are small: the whole multiverse stays in view (except while an action is built).
    if (!this.input.draft.length) this.frameStep(v, marks);
    $('#eval-bar').classList.add('hidden');
  }

  /**
   * The present in view, as in a game, with the boards the step needs: what it points at and where
   * its move goes. The first lessons, which teach the multiverse itself, and steps that ask for a
   * click on any board show all of it. On a phone a long game's boards would be too small to read
   * or tap that way, so there the board the step is about (what it points at when it asks a question, else
   * the present) comes in at a size to tap, and the learner swipes to the others.
   */
  frameStep(v, marks) {
    const board = this.board;
    const phone = board.w < 560;
    if (phone ? board.wholeScale() >= 4.5 : !this.cur.category || this.st.type === 'click') { board.fit(true); return; }
    if (!phone) {
      const need = [];
      if (marks) {
        need.push(...marks.boards, ...marks.squares, ...marks.voids);
        for (const a of [...marks.arrows, ...marks.threats]) for (const p of [a.from, a.to]) need.push({ l: p[0], t: p[1], c: a.c });
      }
      // Once the move is made its result is on the present: nothing else is needed.
      const doing = this.phase === 'doing' && !this.wrong;
      if (doing && this.st.type === 'play' && this.st.solution) {
        for (const m of parseMoves(this.solutionNow())) for (const p of [m.from, m.to]) need.push({ l: p[0], t: p[1], c: v.player });
      }
      const played = this.st.type === 'play' && !doing;
      board.goPresent(true, played ? [] : need.map((b) => ({ l: b.l, v: 2 * b.t + b.c })));
      return;
    }
    const asked = this.st.type !== 'play' && this.phase !== 'complete' && marks && (marks.squares[0] || marks.boards[0]);
    const due = v.timelines.find((tl) => tl.status === 'mandatory') || v.timelines[0];
    const at = asked || { l: due.l, t: v.present, c: v.player };
    board.lookAt(at.l, 2 * at.t + at.c, 12);
    if (this.swipeTold !== this.lesson) {
      this.swipeTold = this.lesson;
      toast('Swipe the board to see the other turns');
    }
  }

  onView(v, draft) {
    const st = this.st;
    if (!st || st.type !== 'play' || this.phase !== 'doing') return;
    // The wrong move taken back (Backspace, Undo): carry on.
    if (this.wrong && this.wrong !== 'played' && !draft.map(moveLan).includes(this.wrong)) {
      this.wrong = null;
      this.renderHint();
    }
    // The action taken back (or cleared) below what the nudge was for: it goes with it.
    if (this.nudgeLen != null && draft.length < this.nudgeLen) this.clearNudge();
    if (!draft.length) return;
    // A goal step's action, complete: Submit is asked for.
    if (st.goal) this.askSubmit(v.canSubmit, draft.length);
  }

  /**
   * The solution to hint at here: the step's, or the first of its `alts` that is legal in this
   * position (a step after a choice of moves, as either knight taking in Stall checks).
   */
  solutionNow() {
    const st = this.st;
    for (const s of [st.solution, ...(st.alts || [])]) {
      try {
        const draft = [];
        for (const m of parseMoves(s)) { this.rules.call({ cmd: 'check_move', node: this.node, draft, move: m }); draft.push(m); }
        return s;
      } catch (e) { /* not here: the next */ }
    }
    return st.solution;
  }

  /**
   * A move of the action being built: an exact step takes only its solution's moves, or those
   * of an equally good action in `also` ({action: the opponent's reply to it}).
   */
  onMove(mv, draft) {
    const st = this.st;
    if (!st || st.type !== 'play' || st.goal) return true;
    if (this.wrong) {
      toast('Take the wrong move back first (Try again or Backspace)');
      return false;
    }
    const lan = moveLan(mv);
    const played = draft.map(moveLan);
    const fits = [st.solution, ...Object.keys(st.also || {})].map((s) => parseMoves(s).map(moveLan))
      .filter((w) => w.includes(lan) && !played.includes(lan) && played.every((p) => w.includes(p)));
    if (!fits.length) {
      // It stays on the board, to see why it fails, until taken back.
      this.wrong = lan;
      // Its reason if the lesson explains it; the step's `wrong` (often the answer in words) is the first hint.
      this.miss((st.why && st.why[lan]) || 'Not that move. Look at the marks on the board.');
      return true;
    }
    if (played.length + 1 === fits[0].length) this.askSubmit(true, played.length + 1);
    return true;
  }

  /**
   * An action ready (`ready`) or not: the tutorial never submits for the learner, as in a game
   * nothing is played until Submit, so it asks for it and makes the button pulse.
   */
  askSubmit(ready, len = null) {
    $('#draft-submit').classList.toggle('tut-pulse', ready);
    if (!ready) { this.clearNudge(); return; }
    this.nudgeLen = len;
    const first = this.lesson === 0;
    this.say(first ? 'Good. Now press **Submit** (or F) to end your turn.' : 'Now press **Submit** (or F).', 'nudge');
  }

  /** Take the "press Submit" message down (the action it was for is gone). */
  clearNudge() {
    this.nudgeLen = null;
    $('#draft-submit').classList.remove('tut-pulse');
    if ($('#tut-feedback').classList.contains('nudge')) this.say('', '');
  }

  async submit(moves) {
    const st = this.st;
    if (!st || st.type !== 'play' || this.phase !== 'doing') throw new Error('Not now');
    if (this.wrong) throw new Error('Take the wrong move back first (Try again or Backspace)');
    $('#draft-submit').classList.remove('tut-pulse');
    const before = this.view();
    const r = this.rules.call({ cmd: 'play', node: this.node, moves });
    const tree = r.tree;
    this.node = r.node;
    sounds.action(tree.nodes[r.node].san, { move: true });
    if (st.goal) {
      const verdict = st.goal({ moves, before, after: this.view() });
      if (verdict !== true) {
        // The action stays on the board, to see why it fails, until taken back.
        this.wrong = 'played';
        this.wrongNode = this.node;
        // Not checkmate: the opponent plays its way out, which is the explanation.
        if (st.goal.mate && this.view().status === 'playing') {
          const escape = this.escapeMove();
          if (escape) {
            this.phase = 'busy';
            this.render(true);
            this.show();
            this.timer = setTimeout(() => {
              this.playOpponent(escape);
              this.phase = 'doing';
              this.render(true);
              this.miss(verdict || 'Not quite.');
              this.show();
            }, 650);
            return;
          }
        }
        this.miss(verdict || 'Not quite.');
        this.show();
        return;
      }
    }
    const reply = (st.also && st.also[moves.map(moveLan).join(' ')]) || st.reply;
    if (reply) {
      this.phase = 'busy';
      this.render(true);
      this.show();
      this.timer = setTimeout(() => {
        this.playOpponent(reply);
        this.success();
      }, 650);
      return;
    }
    this.success();
  }

  /** The opponent's best reply here (a quick search), or null. */
  escapeMove() {
    try {
      const r = this.rules.call({ cmd: 'search', position: this.view().position, depth: 4, movetime: 400 });
      return r.bestmove || null;
    } catch (e) { return null; }
  }

  playOpponent(lan) {
    const r = this.rules.call({ cmd: 'play', node: this.node, moves: parseMoves(lan) });
    this.node = r.node;
    if (this.active) sounds.action(r.tree.nodes[r.node].san);
    this.show();
  }

  onClick(sq) {
    const st = this.st;
    if (!st || this.phase !== 'doing' || st.type !== 'click') return false;
    if (!sq) return true;
    const hit = st.targets.find((t) => onTarget(sq, t));
    if (hit) {
      this.found.add(hit);
      if (!st.all || this.found.size === st.targets.length) this.success();
      else { this.say(`Good: ${this.found.size} of ${st.targets.length}.`, 'good'); this.show(); }
      return true;
    }
    const board = `(${sq.l}T${sq.t}${sq.c ? 'b' : 'w'})`;
    if (st.all && [...this.found].some((t) => onTarget(sq, t))) return true;
    this.miss((st.why && st.why[board]) || st.wrong || 'Not that one.');
    return true;
  }

  choose(i) {
    const st = this.st;
    if (this.phase !== 'doing') return;
    const buttons = [...document.querySelectorAll('#tut-options button')];
    if (st.predict) {
      // A guess: it stays as picked, and the next step's move shows the answer (success()).
      this.guess = { step: this.step, right: i === st.answer };
      buttons[i].classList.add('picked');
      buttons.forEach((b) => { b.disabled = true; });
      this.success();
      return;
    }
    if (i === st.answer) {
      buttons[i].classList.add('right');
      buttons.forEach((b) => { b.disabled = true; });
      this.success();
    } else {
      buttons[i].classList.add('wrong');
      buttons[i].disabled = true;
      this.miss('Not quite. Try again.');
    }
  }

  /** Take a wrong move or action back: the step as it was, its hints kept. */
  tryAgain() {
    if (!this.wrong) return;
    if (this.wrong === 'played') {
      // The wrong action, and the reply that showed why it fails, with it.
      this.rules.call({ cmd: 'delete', node: this.wrongNode != null ? this.wrongNode : this.node });
      this.node = this.stepNode;
    }
    this.wrong = null;
    this.input.reset();
    this.render(true);
    this.say('', '');
    this.show();
  }

  /** The hints a step has, in order: a clue in words (its own, if it has one), the piece, the move. */
  hintLevels() {
    const st = this.st;
    if (!st || st.type !== 'play' || !st.solution) return [];
    return [...(st.clue || st.wrong ? ['clue'] : []), 'piece', 'move'];
  }

  /**
   * A miss: the reason. Hints wait to be asked for; after a few misses the panel offers one
   * (or, with automatic hints on, shows the next).
   */
  miss(text) {
    this.stepMisses++;
    const levels = this.hintLevels();
    const auto = store('tutorialAutoHints') && levels.length && this.stepMisses >= 2 && this.hinted < levels.length;
    if (auto) return this.hint(text);
    this.say(text, 'bad');
    const offer = OFFER_AFTER[this.cur.category] || OFFER_DEFAULT;
    if (levels.length && this.hinted < levels.length && this.stepMisses >= offer) {
      $('#tut-feedback').append(el('div', { class: 'tut-offer' }, 'Need a hint? ',
        el('button', { type: 'button', class: 'tut-offer-btn', text: 'Show one', onclick: () => this.hint() })));
    }
    this.renderHint();
  }

  /** The next hint: the clue, then the piece ringed, then the move's arrow (`lead`: the miss it follows). */
  hint(lead = '') {
    const levels = this.hintLevels();
    if (this.phase !== 'doing' || !levels.length || this.hinted >= levels.length) return;
    const level = levels[this.hinted++];
    this.help = Math.max(this.help, level === 'move' ? 2 : 1);
    const st = this.st;
    const text = level === 'clue' ? (st.clue || st.wrong) : level === 'piece' ? 'The piece to move is ringed in green.' : 'Follow the gold arrow.';
    this.say((lead ? lead + ' ' : '') + text, 'hint', lead ? '' : 'Hint:');
    this.renderHint();
    this.show();
  }

  success(lead) {
    this.phase = 'done';
    const st = this.st;
    // The move after a guess shows whether it was right.
    const guess = this.guess && this.guess.step === this.step - 1 ? this.guess : null;
    const praise = lead || (guess ? (guess.right ? 'You guessed right!' : 'Not what you guessed.')
      : st.type === 'read' || st.predict ? '' : PRAISE[Math.floor(Math.random() * PRAISE.length)]);
    this.render();
    this.say(st.ok || '', st.predict ? '' : 'good', praise);
    this.show();
  }

  // ---------------------------------------------------------------- the panel
  render(keepFeedback = false) {
    const st = this.st;
    $('#tut-say').replaceChildren(...rich(st.say));
    const opts = $('#tut-options');
    if (st.type === 'choose') {
      if (this.phase !== 'done' && opts.dataset.step !== `${this.lesson}:${this.step}`) {
        opts.replaceChildren(...st.options.map((o, i) => el('button', { type: 'button', class: 'tut-option', onclick: () => this.choose(i) }, ...rich(o))));
        opts.dataset.step = `${this.lesson}:${this.step}`;
      }
      opts.classList.remove('hidden');
    } else {
      opts.replaceChildren();
      opts.dataset.step = '';
      opts.classList.add('hidden');
    }
    if (!keepFeedback && this.phase === 'doing') this.say('', '');
    const next = $('#tut-next');
    const ready = this.phase === 'done' || (st.type === 'read' && this.phase === 'doing');
    next.classList.toggle('hidden', !ready);
    next.textContent = this.step + 1 < this.cur.steps.length ? 'Continue' : 'Finish lesson';
    $('#tut-task').textContent = { play: 'Your move', click: 'Click on the board', choose: 'Pick an answer', read: '' }[st.type] || '';
    $('#tut-task').classList.toggle('hidden', ready || st.type === 'read');
    this.renderHint();
    this.renderDots();
    if (ready) setTimeout(() => next.focus({ preventScroll: true }), 0);
  }

  renderHint() {
    const st = this.st;
    const doing = this.phase === 'doing' && st.type === 'play';
    const left = this.hintLevels().length - this.hinted;
    $('#tut-hint').classList.toggle('hidden', !(doing && this.stepMisses > 0 && left > 0));
    $('#tut-again').classList.toggle('hidden', !(doing && this.wrong));
    // Try again takes Back's place while a wrong move is on the board.
    $('#tut-back').classList.toggle('hidden', !this.trail.length || !!(doing && this.wrong));
    $('#tut-retry').classList.toggle('hidden', !(doing && this.stepMisses > 0 && !this.wrong));
  }

  renderDots() {
    const n = this.cur.steps.length;
    const dots = [];
    for (let i = 0; i < n; i++) {
      const cls = i < this.step || (i === this.step && (this.phase === 'done' || this.phase === 'complete')) ? 'done' : i === this.step ? 'cur' : '';
      dots.push(el('span', { class: 'tut-dot ' + cls }));
    }
    $('#tut-dots').replaceChildren(...dots);
  }

  /** The feedback line: `kind` good, bad, hint or nudge (empty clears it). */
  say(text, kind, lead = '') {
    const fb = $('#tut-feedback');
    fb.className = 'tut-feedback ' + (kind || '');
    fb.classList.toggle('hidden', !text && !lead);
    fb.replaceChildren(...(lead ? [el('strong', { text: lead + ' ' })] : []), ...rich(text));
  }

  key(e) {
    const k = e.key;
    if ((k === 'Enter' || k === ' ') && (this.phase === 'done' || this.phase === 'complete' || (this.st && this.st.type === 'read'))) {
      this.next();
      return true;
    }
    if (!this.st || this.st.type !== 'play') return false;
    if (this.wrong && (k === 'Backspace' || k === 'Escape')) this.tryAgain();
    else if (k === 'Enter' || k === 'f' || k === 'F') this.input.submit();
    else if (k === 'Backspace') this.input.undo();
    else if (k === 'Escape') this.input.clear();
    else return false;
    return true;
  }
}
