// The board editor inside a study's "New chapter" window (lichess's Editor tab): the editor's
// tools, on a board of its own. Left to the full editor: 5DFEN (the window's next tab reads it),
// copying boards, piece-letter keys, and the ways out of it (Analyse, Play).
import { $, el } from './util.js';
import { MultiverseView } from './board.js';
import { Editor, Model, key, unkey } from './editor.js';

const HINT = {
  move: 'Drag pieces, on any board. Off the boards removes them.',
  piece: 'Click squares to place the piece; click it again to remove it.',
  erase: 'Click or drag over pieces to remove them.',
  unmoved: 'A filled dot can still castle or move two squares; a ring cannot. Click to change it.',
  boards: 'Click a + to add a board. Click a board to select it, drag it to move it.',
};

class ChapterEditor extends Editor {
  constructor() {
    super(null, new MultiverseView($('#ce-board')));
    this.board.editor = this;
    this.position = null;
  }

  get root() { return $('#chapter-edit'); }
  ctl(name) { return $(`#ce-${name}`); }
  keep() { /* the editor page's own position stays as it was */ }
  /** Toasts would be behind the window: a line under the tools instead. */
  say(text) { this.note = text; this.renderStatus(); }
  hint() { return HINT[this.tool]; }
  /** The small board leaves room for the "+" slots only while boards are being added. */
  get snug() { return this.tool !== 'boards'; }
  setTool(tool, piece) {
    const was = this.snug;
    super.setTool(tool, piece);
    if (this.snug !== was) this.frame();
  }
  /** The boards a turn is played on when placing pieces; every one, with their slots, for the Boards tool. */
  frame(animate = true) {
    this.board.fit(animate);
    if (this.snug && this.m.boards.size > 1) this.board.goPresent();
  }
  renderText() { /* no 5DFEN box */ }
  renderLeave() { /* "Create chapter" is the way out */ }

  bind(variants) {
    this.bindTools(variants);
    const from = this.ctl('preset');
    from.prepend(el('option', { value: '', text: 'Start from…' }), el('option', { value: 'board', text: 'The position on the board' }));
    from.onchange = () => {
      const name = from.value;
      from.value = ''; // the same one can be picked again
      if (name === 'board') this.load(this.position); else if (name) this.loadPreset(name);
    };
    for (const b of this.ctl('player').children) b.onclick = () => this.setPlayer(+b.dataset.c);
    this.ctl('fairy').onclick = () => { const on = this.root.classList.toggle('fairy'); this.ctl('fairy').textContent = on ? 'Fewer pieces' : 'More pieces'; };
    this.ctl('fit').onclick = () => this.board.fit();
    this.ctl('zoom-in').onclick = () => this.board.zoomAt(1.25);
    this.ctl('zoom-out').onclick = () => this.board.zoomAt(0.8);
    $('#dlg-chapter').addEventListener('keydown', (e) => this.windowKey(e));
  }

  /** Start on `position` (the study's board), or the standard one. */
  open(rules, { position, variants, black }) {
    this.rules = rules;
    if (!this.variants) this.bind(variants);
    this.position = position;
    this.ctl('preset').querySelector('[value=board]').hidden = !position;
    this.ctl('preset').value = '';
    this.active = true;
    this.tool = 'move';
    this.picked = this.gesture = this.note = null;
    this.selection.clear();
    this.m = (position && this.modelOf(position)) || this.modelOf('Standard') || new Model();
    this.history = [this.m.snapshot()];
    this.at = 0;
    this.board.readColors(); // the theme may have changed since
    this.board.setFlipped(black);
    this.render();
    this.board.resize();
    this.frame(false);
  }

  close() { this.active = false; this.gesture = null; }
  flip(black) { if (this.board.flipped !== black) this.board.setFlipped(black); }
  get changed() { return this.at > 0; }
  text() {
    if (!this.result || !this.result.valid) throw new Error('This is not a position yet: see the note beside the board.');
    return this.m.text();
  }

  load(position) {
    const m = position && this.modelOf(position);
    if (!m) return;
    this.m = m;
    this.selection.clear();
    this.commit();
    this.render();
    this.board.fit();
  }

  /** Whose move it is follows from the boards: all of them go half a turn on (or back). */
  setPlayer(c) {
    const r = this.result;
    if (!r.valid || r.view.player === c) return;
    const first = Math.min(...[...this.m.boards.keys()].map((k) => unkey(k)[1]));
    const d = c === 0 && first > 0 ? -1 : 1;
    const moved = ([k, sq]) => { const [l, v] = unkey(k); return [key(l, v + d), sq]; };
    this.selection.clear();
    this.picked = null;
    this.change((m) => { m.boards = new Map([...m.boards].map(moved)); }, { fit: true });
  }

  commit() { this.note = null; super.commit(); }

  renderStatus() {
    super.renderStatus();
    const r = this.result;
    for (const b of this.ctl('player').children) { b.disabled = !r.valid; b.classList.toggle('on', r.valid && r.view.player === +b.dataset.c); }
    if (this.note) this.ctl('status').append(el('div', { class: 'ed-st note', text: this.note }));
  }

  windowKey(e) {
    if (!this.active || this.root.classList.contains('hidden') || e.target.closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) { if (k === 'y' || e.shiftKey) this.redo(); else this.undo(); } else if (!((k === 'delete' || k === 'backspace') && this.key(e))) return;
    e.preventDefault();
  }
}

let one = null;
/** The window's editor: one for the page's life (its board draws on one canvas). */
export const chapterEditor = () => {
  if (!one) { one = new ChapterEditor(); }
  return one;
};
