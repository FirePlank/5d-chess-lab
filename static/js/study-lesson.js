// A study chapter as an interactive lesson (lichess's): the reader plays one side, the main line
// is the right answer, and the comments speak at each step. Another action gets the comment it
// has in the study (a variation the author wrote for it), else the position's own answer, and is
// taken back. The other side's actions play themselves, unless there is something to read first.
// Once it is finished, or its solution was looked at, the chapter's moves, comments and 5dpgn are
// open to the reader (Analyse), then and whenever they come back (study.js `lessons`).
import { $, el, svg, parseLan, toast } from './util.js';
import { sounds } from './sound.js';
import { rich } from './study-forms.js';

const REPLY_MS = 900;

export class Lesson {
  constructor(study) {
    this.study = study;
    this.a = study.a;
    this.box = $('#study-lesson');
    this.playing = false;
  }

  start() {
    this.playing = true;
    this.hinted = false;
    document.body.classList.add('study-lesson');
  }

  stop() {
    clearTimeout(this.timer);
    this.playing = false;
    this.box.classList.add('hidden');
    document.body.classList.remove('study-lesson');
  }

  get side() { return this.study.chapter.black ? 1 : 0; }
  /** 'play' (your action), 'bad' (another one was played), 'next' (their action comes), 'end'. */
  get state() {
    const a = this.a, n = a.node(a.cur);
    if (n.parent != null && a.node(n.parent).children[0] !== a.cur) return 'bad';
    if (!n.children.length) return 'end';
    return (a.view ? a.view.player : 0) === this.side ? 'play' : 'next';
  }
  canMove() { return !this.playing || this.state === 'play'; }

  /** The reader's action. */
  async play(moves) {
    const a = this.a;
    const r = a.rules.call({ cmd: 'play', node: a.cur, moves });
    a.tree = r.tree;
    a.cur = r.node;
    a.input.reset();
    a.show();
    sounds.action(a.node(r.node).san, { move: false });
  }

  retry() {
    const a = this.a, n = a.cur, parent = a.node(n).parent;
    a.goto(parent);
    if (!this.study.server[this.study.idOf(n)]) a.deleteNode(n);
  }

  next() {
    clearTimeout(this.timer);
    if (this.state === 'next') this.a.next();
    else if (this.state === 'bad') this.retry();
    else if (this.state === 'end' && this.study.hasNext) this.study.step(1);
  }

  /** The chapter as any other: its moves, comments and exports, with a way back into the lesson. */
  analyse() {
    const a = this.a;
    if (this.state === 'bad') this.retry();
    this.stop();
    a.show({ follow: false });
    this.study.render();
    a.restartEngine();
    this.box.classList.remove('hidden');
    this.box.dataset.state = 'open';
    this.box.replaceChildren(el('div', { class: 'sl-open' }, el('span', { class: 'muted', text: 'Interactive chapter' }),
      el('button', { type: 'button', class: 'btn sm', onclick: () => this.begin() }, svg('i-play'), 'Solve it again')));
  }

  /** Play the lesson from its first action. */
  begin() {
    const st = this.study, a = this.a;
    st.flushComment();
    this.start();
    st.following = true;
    if (a.cur) a.goto(0); else { a.show({ follow: false }); this.moved(); }
    st.following = false;
    a.restartEngine();
    st.render();
  }

  solution() {
    const a = this.a;
    this.study.lessonDone(false);
    this.render();
    const lan = a.node(a.node(a.cur).children[0]).lan;
    a.board.setOverlay({ best: lan.split(/\s+/).map(parseLan).filter(Boolean).map((m) => ({ ...m, c: a.view.player })) });
  }

  /** The step shown changed. */
  moved() {
    clearTimeout(this.timer);
    this.hinted = false;
    if (this.a.cur && this.state === 'end') this.study.lessonDone(true);
    this.render();
    const o = this.study.noteAt(this.a.cur);
    if (this.state === 'next' && !(o && o.c)) this.timer = setTimeout(() => { if (this.playing) this.next(); }, REPLY_MS);
  }

  render() {
    if (!this.playing) return;
    const a = this.a, st = this.study, state = this.state, o = st.noteAt(a.cur) || {}, n = a.node(a.cur);
    const at = state === 'bad' ? st.noteAt(n.parent) || {} : o;
    let text = (o.c || []).map((c) => c.t).join('\n\n');
    if (state === 'bad' && !text) text = at.d || 'That\'s not the action here. Try another one.';
    if (!text) text = state === 'play' ? 'What would you play here?' : state === 'end' ? 'You finished this lesson.' : 'Good move!';
    const btn = (label, onclick, primary = false, icon = null) => el('button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, onclick }, icon ? svg(icon) : null, label);
    const acts = state === 'bad' ? [btn('Try again', () => this.retry(), true, 'i-undo'), btn('View the solution', () => { this.retry(); this.solution(); })]
      : state === 'next' ? [btn('Next', () => this.next(), true)]
        : state === 'end' ? [st.hasNext ? btn('Next chapter', () => st.step(1), true) : null, btn('Play again', () => { a.goto(0); this.moved(); })]
          : [o.h && !this.hinted ? btn('Get a hint', () => { this.hinted = true; this.render(); }) : null, btn('View the solution', () => this.solution())];
    if (state === 'end' || st.chapter.id in st.lessons) acts.push(btn('Analyse', () => this.analyse(), false, 'i-search'));
    const head = { play: ['Your turn', this.side ? 'Find the best action for Black.' : 'Find the best action for White.'], bad: ['Not this one', ''], next: ['', ''], end: ['Lesson completed', ''] }[state];
    this.box.classList.remove('hidden');
    this.box.dataset.state = state;
    this.box.replaceChildren(el('div', { class: 'sl-chapter muted', text: st.chapter.name }),
      ...(head[0] ? [el('div', { class: 'sl-head' }, el('strong', { text: head[0] }), head[1] ? el('span', { class: 'muted', text: head[1] }) : null)] : []),
      el('div', { class: 'sl-text' }, ...rich(text)),
      this.hinted && o.h ? el('div', { class: 'sl-hint' }, el('b', { text: 'Hint: ' }), ...rich(o.h)) : '',
      el('div', { class: 'sl-acts' }, ...acts.filter(Boolean)),
      st.canWrite ? el('button', { type: 'button', class: 'link-btn', onclick: () => { this.stop(); a.show({ follow: false }); st.render(); a.restartEngine(); } }, svg('i-edit'), 'Back to editing') : '');
  }

  /** In the comments pane, what a contributor writes for the lesson at the position shown. */
  editor(n) {
    const st = this.study, a = this.a;
    if (st.chapter.mode !== 'lesson') return [];
    const mine = (a.view ? a.view.player : 0) === this.side, o = st.noteAt(n) || {};
    const out = [];
    if (mine && a.node(n).children.length) {
      const field = (label, key, ph) => el('label', { class: 'field st-lfield' }, el('span', { text: label }), el('textarea', { class: 'input', rows: 2, maxlength: 1000, placeholder: ph, dataset: { key },
        onchange: () => { const v = (k) => this.study.body.querySelector(`[data-key="${k}"]`).value.trim(); st.note({ t: 'lesson', h: v('h'), d: v('d') }, n); } }));
      const h = field('Hint, shown on demand', 'h', 'Look at the king on the other timeline'), d = field('When any other action is played', 'd', 'That\'s not the action here. Try another one.');
      h.lastChild.value = o.h || '';
      d.lastChild.value = o.d || '';
      out.push(h, d);
    } else if (mine) out.push(el('p', { class: 'muted st-why', text: 'Play the right action here to go on with the lesson.' }));
    else out.push(el('p', { class: 'muted st-why', text: `The reader plays ${this.side ? 'Black' : 'White'}. This side's actions are played for them.` }));
    out.push(el('button', { type: 'button', class: 'btn sm', onclick: () => {
      if (!a.node(0).children.length) { toast('Make a move first: the main line is the lesson.', { error: true }); return; }
      this.begin();
    } }, svg('i-play'), 'Preview the lesson'));
    return out;
  }

  /** Keys while a lesson is played: only these. */
  key(e) {
    const k = e.key, a = this.a;
    if (k === 'Enter' || k === 'f' || k === 'F') { if (a.input.active) a.input.submit(); else this.next(); }
    else if (k === ' ') this.next();
    else if (k === 'Backspace') a.input.undo();
    else if (k === 'Escape') a.input.clear();
    else return false;
    return true;
  }
}
