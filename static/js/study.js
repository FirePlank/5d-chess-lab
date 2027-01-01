// A study on the analysis board (./study/<id>[/<chapter>]), after lichess's: chapters, members,
// comments, glyphs, drawings and variations, kept on the server as they are made and shown to
// everyone who has the study open (docs/STUDIES.md).
//
// The analysis page (analysis.js) stays what it is; it calls this while a study is open. The
// chapter's tree as the server has it is `server` (study-tree.js); the rules core holds the
// tree on the board, whose actions `ids` and `nodes` match to the server's. After every change
// of the board's tree the difference is what is sent, so every way of adding, deleting and
// ordering actions is saved by the same code. SYNC and REC are lichess's: in sync, everyone is
// on the same position; recording, what a contributor does is saved.
import { live, query, report, rpc, tab } from './net.js';
import { account, openSignIn, profileHref } from './account.js';
import { moveText } from './notation.js';
import { $, el, svg, toast, confirmDialog, store, debounce } from './util.js';
import { GLYPHS, actionId, applyOps, below, buildTree, diffTrees, glyphName, glyphSymbol, toggleGlyph, withNotes, writePgn } from './study-tree.js';
import { openStudyForm, openChapterForm, rich, spareRules } from './study-forms.js';
import { Lesson } from './study-lesson.js';
import { address, goTo, shareUrl } from './nav.js';

/** Everyone in sync follows this soon after the last step (a held arrow key is one jump). */
const GOTO_MS = 200;
const COMMENT_MS = 500;
const RETRY_MS = 3000;
const VISIBILITY = { public: ['i-globe', 'Public'], unlisted: ['i-link', 'Unlisted'], private: ['i-lock', 'Invite only'] };

/** 5dpgn of `chapter` ({start, tree, tags}) of study `name`; `notes` false: the main line alone. */
export async function chapterPgn(name, chapter, notes = true) {
  const rules = await spareRules();
  rules.call({ cmd: 'new', position: chapter.start });
  const { tree, ids } = buildTree(rules, chapter.tree);
  const head = rules.call({ cmd: 'export', node: 0, headers: [] }).pgn.split('\n').filter((l) => l.startsWith('[')).join('\n');
  const t = chapter.tags || {};
  const own = ['Event', 'Result'];
  const result = ['1-0', '0-1', '1/2-1/2'].includes(t.Result) ? t.Result : '';
  return writePgn({ nodes: tree.nodes, noteOf: (n) => chapter.tree[ids.get(n)], head, notes, result,
    tags: [['Event', t.Event || `${name}: ${chapter.name}`], ...Object.entries(t).filter(([k]) => !own.includes(k)), ['Result', result]] });
}

export class Study {
  constructor(analysis) {
    this.a = analysis;
    this.host = $('#study-side');
    this.tools = $('#study-tools');
    this.queue = [];
    this.pane = 'comments';
    this.tab = 'chapters';
    this.sri = `${tab}${Math.random().toString(36).slice(2, 8)}`;
    this.watchers = new Map();
    this.sendGoto = debounce(() => this.pushPosition(), GOTO_MS);
    this.saveComment = debounce(() => this.flushComment(), COMMENT_MS);
    this.narrow = matchMedia('(max-width: 1180px)');
    this.place = () => {
      // Its own column left of the board where there is room, else the end of the analysis panel.
      if (this.narrow.matches) $('#side-analysis').append(this.host);
      else $('#workspace').prepend(this.host);
      this.a.board.resize();
    };
    this.narrow.addEventListener('change', () => { if (this.on) this.place(); });
    addEventListener('beforeunload', (e) => { if (this.on && (this.queue.length || this.sending)) e.preventDefault(); });
    this.a.board.onDrawn = () => this.drawn();
    account.onChange(() => { if (this.on && this.s && (account.profile?.user_id || null) !== this.s.me) this.reload(); });
  }

  // ---------------------------------------------------------------- who may do what
  get isOwner() { return this.s?.role === 'owner'; }
  get canWrite() { return this.s?.role === 'owner' || this.s?.role === 'w'; }
  get writing() { return this.canWrite && this.rec && !this.lesson.playing; }
  get me() { return { id: this.s.me, name: account.profile?.name || '' }; }
  /** Whether the engine may run here (the study's setting; never in a lesson being played). */
  get engineOff() { return !this.ready || !this.s.can.computer || this.lesson.playing; }
  get bookOff() { return !this.ready || !this.s.can.book || this.lesson.playing; }

  // ---------------------------------------------------------------- opening
  async open(id, chapter = null) {
    if (this.on && this.s && this.s.id === id) {
      if (!chapter || chapter === this.chapter.id) { this.a.show({ follow: false }); return; }
      return this.openChapter(chapter);
    }
    if (this.on) this.close();
    this.on = true;
    const run = this.run = {};
    this.ready = false;
    this.s = null;
    this.lessons = {}; // interactive chapters finished (true) or seen the solution of (false), by id
    this.lesson = new Lesson(this);
    document.body.classList.add('in-study');
    this.host.classList.remove('hidden');
    this.host.replaceChildren(el('div', { class: 'panel st-loading muted', text: 'Loading the study…' }));
    this.tools.classList.add('hidden');
    this.place();
    let s;
    try { s = await query('study_load', { p_id: id, p_chapter: chapter }); }
    catch (e) {
      if (this.run !== run) return;
      this.host.replaceChildren(el('div', { class: 'panel st-loading' }, el('p', { text: e.network ? 'You are disconnected.' : e.message }),
        el('div', { class: 'row' }, account.profile ? null : el('button', { class: 'btn primary', type: 'button', text: 'Sign in', onclick: openSignIn }),
          el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => { this.close(); this.open(id, chapter); } }),
          el('a', { class: 'btn', href: './study', text: 'All studies' }))));
      return;
    }
    if (this.run !== run) return;
    this.s = s;
    this.rec = (store('studyRec') || {})[id] !== false;
    // A link to another chapter than the one everyone is on: look at it without pulling them along.
    this.sync = s.settings.sticky && (!chapter || chapter === s.at.chapter);
    this.behind = 0;
    this.show(s.chapter, this.sync ? s.at.node : 'r');
    this.connect();
    this.loadChat();
    this.loadLessons();
    window.dispatchEvent(new Event('study-opened')); // an invitation read (header.js)
  }

  close() {
    if (!this.on) return;
    this.flushComment();
    this.pushPosition();
    this.flush();
    this.on = false;
    this.ready = false;
    this.run = null;
    this.disconnect();
    this.lesson.stop();
    this.a.board.keepMarks = this.a.board.onMarksCleared = null;
    this.a.board.setMarks(null);
    document.body.classList.remove('in-study', 'study-lesson', 'study-no-engine', 'study-conceal', 'study-no-players');
    this.host.classList.add('hidden');
    this.tools.classList.add('hidden');
    $('#study-pinned').classList.add('hidden');
    $('#study-lesson').classList.add('hidden');
    this.a.board.resize();
  }

  /** Put chapter `c` (as study_load gives it) on the board, at its action `at`. */
  show(c, at = 'r') {
    const a = this.a;
    this.ready = false;
    this.lesson.stop();
    this.chapter = c;
    this.server = c.tree;
    this.rev = c.rev;
    let r;
    try { r = a.rules.call({ cmd: 'new', position: c.start }); }
    catch (e) {
      toast(`This chapter's start position could not be read: ${e.message}`, { error: true, ms: 6000 });
      r = a.rules.call({ cmd: 'new', position: 'Standard - Turn Zero' });
    }
    a.setGame(r.tree, { ...r.meta, variant: c.variant || r.meta.variant, white: c.tags.White, black: c.tags.Black, result: c.tags.Result }, null);
    a.loadedText = a.loadedPosition = null;
    const built = buildTree(a.rules, c.tree);
    if (built.dropped) toast(`${built.dropped} action${built.dropped === 1 ? '' : 's'} of this chapter can't be played by the rules and ${built.dropped === 1 ? 'is' : 'are'} not shown.`, { error: true, ms: 6000 });
    a.tree = built.tree;
    this.ids = built.ids;
    this.built = new Set(built.ids.values());
    this.index();
    a.forced = new Set([...this.nodes].filter(([sid]) => c.tree[sid].f).map(([, n]) => n));
    this.seenTree = a.tree;
    this.seenForced = a.forced.size;
    this.seenCur = null;
    this.reached = 0;
    a.cur = this.nodes.get(at) ?? 0;
    a.flipped = !!c.black;
    a.applyFlip();
    // Drawings being recorded stay through clicks; anyone else's go as the setting says, back with
    // the move they belong to. In a lesson the author's stay, and the reader's own go.
    a.board.keepMarks = () => this.writing || (this.lesson.playing && !this.drewOver());
    a.board.onMarksCleared = () => { if (this.lesson.playing) a.board.setMarks(this.noteAt(a.cur)?.s || null); };
    a.board.fitted = false;
    this.ready = true;
    this.following = true;
    if (c.mode === 'lesson' && !this.canWrite) { a.cur = 0; this.lesson.start(); }
    a.show({ follow: false });
    this.following = false;
    a.board.fit(false, true);
    a.restartEngine();
    this.address();
    this.render();
  }

  /** The address and the title follow the chapter shown. */
  address() {
    const href = `./study/${this.s.id}/${this.chapter.id}`;
    if (address() !== href) history.replaceState(null, '', href);
    document.title = `${this.s.name}: ${this.chapter.name} · 5D Chess Lab`;
  }

  /** Open chapter `id` (at action `at`); `follow`: because everyone in sync went there. */
  async openChapter(id, { at = null, follow = false } = {}) {
    if (!this.s || (id === this.chapter.id && at == null)) return;
    this.flushComment();
    await this.drain();
    const run = this.run, want = this.wanted = {};
    let s;
    try { s = await query('study_load', { p_id: this.s.id, p_chapter: id }); }
    catch (e) { report(e); return; }
    if (this.run !== run || this.wanted !== want) return;
    this.take(s);
    if (!follow && !this.writing) this.unsync();
    this.show(s.chapter, follow ? at || s.at.node : 'r');
    if (!follow) { this.leading = true; this.sendGoto(); }
  }

  /** What study_load says of the study itself (not the chapter's tree). */
  take(s) {
    const feed = this.s && this.s.feed;
    this.s = s;
    if (!s.settings.sticky) this.sync = false;
    if (feed && feed !== s.feed) this.connect();
  }

  // ---------------------------------------------------------------- live
  connect() {
    this.disconnect();
    let joined = 0;
    const p = account.profile;
    this.off = live(`study:${this.s.feed}`, {
      table: 'study', topic: `live:study-${this.s.feed}`,
      onChange: (m) => this.heard(m),
      // Twice at the start (the changes' channel and the presence one), then after each reconnection.
      onSync: () => { if (++joined > 2) this.resync(); },
      presence: { key: p ? p.user_id : `guest-${this.sri}`, state: { name: p ? p.name : null } },
      onPresence: (st) => { this.watchers = new Map(Object.entries(st).map(([k, v]) => [k, v[0]?.name || null])); this.renderMembers(); },
    });
  }
  disconnect() {
    if (this.off) this.off();
    this.off = null;
    this.watchers = new Map();
  }

  heard(m) {
    if (!this.on || !this.s || !m) return;
    const own = m.sri === this.sri;
    if (m.k === 'op') {
      if (m.ch !== this.chapter.id) return;
      if (own) {
        if (!this.queue.length && m.notes) this.takeNotes(m.notes);
        return;
      }
      if (m.rev <= this.rev) return;
      // Missed one, or something of ours is on its way: the two are put in the server's order.
      if (m.big || m.rev !== this.rev + 1 || this.queue.length || this.sending) { this.rev = Math.max(this.rev, m.rev); this.resync(); return; }
      this.rev = m.rev;
      this.applyRemote(m.ops.filter((o) => !['comment', 'uncomment', 'glyphs', 'marks', 'lesson'].includes(o.t)), m.notes);
      if (!this.sync && this.s.settings.sticky) { this.behind++; this.renderTools(); }
    } else if (m.k === 'at') {
      this.s.at = { chapter: m.ch, node: m.i };
      if (own) return;
      if (this.sync) this.follow();
      else if (this.s.settings.sticky) { this.behind++; this.renderTools(); }
    } else if (m.k === 'reload') this.reload();
    else if (m.k === 'likes') { this.s.likes = m.n; this.renderHead(); }
    else if (m.k === 'members') {
      this.s.members = m.members;
      const mine = m.members.find((x) => x.id === this.s.me);
      if (this.s.me && (mine ? mine.role : null) !== this.s.role) this.reload();
      else this.renderMembers();
    } else if (m.k === 'chapters') {
      this.s.chapters = m.chapters;
      if (!m.chapters.some((c) => c.id === this.chapter.id)) { this.openChapter(m.chapters[0].id, { follow: true, at: 'r' }); return; }
      if (m.edited === this.chapter.id) this.resync();
      this.renderChapters();
    } else if (m.k === 'chat') this.loadChat();
    else if (m.k === 'gone') {
      this.queue = [];
      toast('This study was deleted.', { error: true, ms: 5000 });
      goTo('./study');
    }
  }

  /** Go where everyone in sync is. */
  follow() {
    const at = this.s.at;
    this.behind = 0;
    if (at.chapter !== this.chapter.id) { this.openChapter(at.chapter, { at: at.node, follow: true }); return; }
    if (this.lesson.playing) return;
    const n = this.nodes.get(at.node);
    if (n == null) return;
    this.following = true;
    this.a.goto(n);
    this.following = false;
  }

  /** The study changed as a whole (its settings, a member's part): read it again, stay where we are. */
  async reload() {
    const run = this.run;
    await this.drain();
    let s;
    try { s = await query('study_load', { p_id: this.s.id, p_chapter: this.chapter.id }); }
    catch (e) {
      if (this.run !== run || e.network) return;
      // No longer for us: the page says why, and what can be done.
      const { id } = this.s;
      this.close();
      this.open(id);
      return;
    }
    if (this.run !== run) return;
    const could = this.canWrite, mode = this.chapter.mode;
    this.take(s);
    if (s.chapter.id !== this.chapter.id || could !== this.canWrite || mode !== s.chapter.mode) this.show(s.chapter, this.idOf(this.a.cur) || 'r');
    else { this.adopt(s.chapter); this.render(); this.a.restartEngine(); }
  }

  /** The chapter as the server has it now, over what is on the board. */
  async resync() {
    if (this.resyncing) { this.again = true; return; }
    const run = this.run, ch = this.chapter.id;
    this.resyncing = true;
    try {
      do {
        this.again = false;
        await this.drain();
        const s = await query('study_load', { p_id: this.s.id, p_chapter: ch });
        if (this.run !== run || this.chapter.id !== ch) return;
        if (this.queue.length || this.sending) { this.again = true; continue; }
        const at = this.s.at;
        this.take(s);
        this.adopt(s.chapter);
        this.render();
        // Someone moved on meanwhile; not when a step of ours is still to be told.
        if (this.sync && !this.leading && (at.chapter !== s.at.chapter || at.node !== s.at.node)) this.follow();
      } while (this.again);
    } catch (e) {
      if (this.run === run && e.network) setTimeout(() => { if (this.run === run) this.resync(); }, RETRY_MS);
      else if (this.run === run) report(e);
    } finally { this.resyncing = false; }
  }

  adopt(c) {
    const mode = this.chapter.mode, black = this.chapter.black;
    const ops = diffTrees(this.known(), c.tree);
    this.chapter = c;
    this.server = c.tree;
    this.rev = c.rev;
    this.applyCore(ops);
    if (c.mode !== mode) { this.show(c, this.idOf(this.a.cur) || 'r'); return; }
    if (c.black !== black) { this.a.flipped = c.black; this.a.applyFlip(); }
    Object.assign(this.a.meta, { white: c.tags.White, black: c.tags.Black, result: c.tags.Result });
    this.a.renderGameCard();
    this.refresh();
  }

  // ---------------------------------------------------------------- the tree
  /** Match the board's actions to the server's: `ids` (node -> id) and `nodes` (id -> node). */
  index() {
    const { nodes } = this.a.tree, ids = new Map([[0, 'r']]), todo = [0];
    while (todo.length) {
      const n = todo.pop();
      for (const c of nodes[n].children) {
        ids.set(c, this.ids.get(c) || actionId(ids.get(n), nodes[c].lan));
        todo.push(c);
      }
    }
    this.ids = ids;
    this.nodes = new Map([...ids].map(([n, id]) => [id, n]));
  }
  idOf(n) { return this.ids.get(n); }

  /** The board's tree as a flat one, without notes. */
  local() {
    const out = {};
    for (const [n, id] of this.ids) {
      const node = this.a.tree.nodes[n];
      out[id] = { l: node.lan, k: node.children.map((c) => this.ids.get(c)), p: n ? this.ids.get(node.parent) : undefined };
      if (this.a.forced.has(n)) out[id].f = 1;
    }
    return out;
  }
  /** The server's tree without the actions this page could not play (they are left alone). */
  known() {
    return Object.fromEntries(Object.entries(this.server).filter(([id]) => this.built.has(id)).map(([id, o]) => [id, { ...o, k: o.k.filter((k) => this.built.has(k)) }]));
  }

  /** After each redraw of the analysis page: what changed is saved, and shown. */
  shown() {
    if (!this.ready) return;
    const a = this.a;
    if (a.tree !== this.seenTree || a.forced.size !== this.seenForced) {
      this.seenTree = a.tree;
      this.seenForced = a.forced.size;
      this.index();
      if (this.writing) {
        const ops = diffTrees(this.known(), this.local());
        for (const op of ops) if (op.t === 'add') for (const n of op.n) this.built.add(n.i);
        if (ops.length) this.push(ops);
      }
    }
    if (a.cur !== this.seenCur) {
      this.seenCur = a.cur;
      this.moved();
    }
  }

  moved() {
    const a = this.a;
    this.flushComment();
    a.board.setMarks(this.noteAt(a.cur)?.s || null);
    a.board.marksChanged(); // a stream shows them too
    if (!this.following && !this.lesson.playing) {
      if (this.writing) { if (this.sync) { this.leading = true; this.sendGoto(); } }
      else this.unsync();
    }
    this.renderPinned();
    this.renderTools();
    if (this.lesson.playing) this.lesson.moved();
  }

  unsync() {
    if (!this.sync) return;
    this.sync = false;
    this.renderTools();
  }

  async pushPosition() {
    this.leading = false;
    if (!this.on || !this.ready || !this.sync || !this.writing) return;
    const at = { chapter: this.chapter.id, node: this.idOf(this.a.cur) };
    if (!at.node || (at.chapter === this.s.at.chapter && at.node === this.s.at.node)) return;
    this.s.at = at;
    const id = this.s.id;
    await this.drain(); // the others must have the action before they are sent to it
    query('study_goto', { p_id: id, p_chapter: at.chapter, p_node: at.node, p_sri: this.sri }).catch(() => {});
  }

  /** Changes made elsewhere, on the board (its rules core): the actions, their order, the notes. */
  applyRemote(ops, notes) {
    this.server = applyOps(this.server, ops);
    this.applyCore(ops);
    this.takeNotes(notes || {});
    this.refresh();
  }

  takeNotes(notes) {
    for (const [id, o] of Object.entries(notes)) if (this.server[id]) this.server[id] = withNotes(this.server[id], o);
    this.a.renderMoves();
    this.renderPinned();
    this.renderTools();
    const cur = notes[this.idOf(this.a.cur)];
    if (cur && !this.a.input.active) this.a.board.setMarks(cur.s || null);
  }

  applyCore(ops) {
    const a = this.a;
    const call = (req) => { const r = a.rules.call(req); a.tree = r.tree; return r; };
    let lost = false;
    for (const op of ops) {
      try {
        if (op.t === 'add') {
          for (const n of op.n) {
            const parent = this.nodes.get(n.p);
            if (parent == null) continue;
            let r;
            try { r = call({ cmd: 'play', node: parent, lan: n.l }); } catch (e) { continue; } // not playable here: left alone
            this.ids.set(r.node, n.i);
            this.nodes.set(n.i, r.node);
            this.built.add(n.i);
          }
        } else if (op.t === 'del') { if (this.nodes.has(op.i)) lost = this.drop(this.nodes.get(op.i), call) || lost; }
        else if (op.t === 'order') {
          for (const k of [...op.k].reverse()) if (this.nodes.has(k)) call({ cmd: 'promote', node: this.nodes.get(k), fork: true });
        } else if (op.t === 'force') { const n = this.nodes.get(op.i); if (n != null) { if (op.on) a.forced.add(n); else a.forced.delete(n); } }
        else if (op.t === 'clear' && op.what === 'lines') {
          for (const [id, n] of [...this.nodes]) if (!this.server[id] && this.built.has(id) && this.nodes.has(id)) lost = this.drop(n, call) || lost;
          a.forced.clear();
        }
      } catch (e) { console.warn('study:', op.t, e.message); }
    }
    this.seenTree = a.tree;
    this.seenForced = a.forced.size;
    this.index();
    if (lost) { a.stopAutoplay(); a.input.reset(); a.restartEngine(); }
  }

  /** Take node `n` off the board; true when the position shown went with it. */
  drop(n, call) {
    const a = this.a, gone = below(Object.fromEntries([...this.nodes].map(([id, x]) => [id, { k: a.tree.nodes[x].children.map((c) => this.ids.get(c)) }])), this.ids.get(n));
    const inside = a.isInSubtree(a.cur, n);
    const r = call({ cmd: 'delete', node: n });
    for (const id of gone) { this.ids.delete(this.nodes.get(id)); this.nodes.delete(id); this.built.delete(id); }
    if (inside) a.cur = r.node;
    return inside;
  }

  /** Redraw the board page without taking the viewer elsewhere. */
  refresh() {
    this.following = true;
    this.a.show({ follow: false });
    this.following = false;
  }

  // ---------------------------------------------------------------- saving
  push(ops) {
    this.server = applyOps(this.server, ops, this.me);
    for (const op of ops) if (op.t === 'del') this.built.delete(op.i);
    this.queue.push({ ch: this.chapter.id, ops });
    this.flush();
  }

  async flush() {
    if (this.sending || !this.queue.length || !this.s) return;
    this.sending = true;
    const run = this.run, id = this.s.id, ch = this.queue[0].ch;
    const batch = [];
    while (this.queue.length && this.queue[0].ch === ch && batch.length + this.queue[0].ops.length <= 200) batch.push(...this.queue.shift().ops);
    if (!batch.length) batch.push(...this.queue.shift().ops);
    this.renderSaved();
    let wait = 0, behind = false;
    try {
      const rev = await query('study_op', { p_id: id, p_chapter: ch, p_ops: batch, p_sri: this.sri });
      if (this.run === run && ch === this.chapter.id) { behind = rev !== this.rev + 1; this.rev = Math.max(rev, this.rev); }
      this.offline = false;
    } catch (e) {
      if (e.network) {
        // Kept, and tried again (sending the same change twice changes nothing).
        this.queue.unshift({ ch, ops: batch });
        this.offline = true;
        wait = RETRY_MS;
      } else {
        this.queue = [];
        if (this.run === run) {
          if (e.message !== 'study changed') report(e);
          behind = true;
        }
      }
    }
    this.sending = false;
    this.renderSaved();
    if (wait) setTimeout(() => this.flush(), wait);
    else if (this.queue.length) this.flush();
    else for (const f of (this.drained || []).splice(0)) f();
    if (behind && this.run === run) this.resync();
  }

  /** When everything made here is with the server. */
  drain() {
    if (!this.queue.length && !this.sending) return Promise.resolve();
    return new Promise((ok) => (this.drained ||= []).push(ok));
  }

  /** Change the notes of the action shown (or `n`): one op, saved at once. */
  note(op, n = this.a.cur) {
    const i = this.idOf(n);
    if (!this.writing || !this.server[i]) return;
    this.push([{ ...op, i }]);
    // A lesson's text saves as its field is left for the next one, which has to stay.
    if (op.t === 'lesson') return;
    this.a.renderMoves();
    this.renderTools();
  }

  drawn() {
    if (!this.on || !this.ready || this.a.app.route !== 'analysis') return;
    if (!this.writing || !this.server[this.idOf(this.a.cur)] || this.a.input.active) return;
    const m = this.a.board.getMarks();
    this.note({ t: 'marks', s: m.squares.length || m.arrows.length ? m : null });
  }

  /** Whether the board's drawings are not just the author's for this move. */
  drewOver() {
    const m = this.a.board.getMarks(), s = this.noteAt(this.a.cur)?.s || {};
    return m.squares.length !== (s.squares || []).length || m.arrows.length !== (s.arrows || []).length;
  }

  toggleGlyph(id) { this.note({ t: 'glyphs', g: toggleGlyph(this.noteAt(this.a.cur)?.g, id) }); }

  flushComment() {
    const d = this.draft;
    if (!d) return;
    this.draft = null;
    if (!this.writing || d.ch !== this.chapter.id || !this.server[d.i]) return;
    const cur = (this.server[d.i].c || []).find((c) => c.u === this.s.me);
    if ((cur ? cur.t : '') === d.text.trim()) return;
    this.push([{ t: 'comment', i: d.i, text: d.text }]);
    this.a.renderMoves();
    this.renderPinned();
    this.renderCounts();
  }

  // ---------------------------------------------------------------- what the move list asks
  noteAt(n) { return this.ready ? this.server[this.idOf(n)] || null : null; }
  /** With "Hide next moves", the main line past the furthest action seen: 'hide', or 'dim' for contributors. */
  concealed(n) {
    if (!this.ready || this.chapter.mode !== 'conceal') return null;
    // As far as the reader has stepped; asked here, as the list is drawn with the step itself.
    const a = this.a;
    if (a.isMainLine(a.cur)) this.reached = Math.max(this.reached, a.node(a.cur).ply);
    if (a.node(n).ply <= this.reached) return null;
    return this.canWrite ? 'dim' : 'hide';
  }
  glyphsEl(n) {
    const o = this.noteAt(n);
    return o && o.g ? o.g.map((g) => el('span', { class: `glyph g${g}`, title: glyphName(g), text: glyphSymbol(g) })) : [];
  }
  /** The comments of node `n`, each in an element of its own. */
  commentsEl(n, cls = 'mv-comment') {
    const c = this.noteAt(n)?.c || [];
    return c.map((x) => el(cls === 'mv-comment' ? 'div' : 'span', { class: `${cls} st-comment` },
      c.length > 1 ? el('span', { class: 'st-by', text: x.n }) : null, ...rich(x.t)));
  }

  menuItems(n) {
    if (!this.writing) return [];
    const go = (pane) => () => { this.a.goto(n); this.openPane(pane); };
    return [['Comment on this move', go('comments')], ['Annotate with glyphs', go('glyphs')]];
  }

  // ---------------------------------------------------------------- drawing: the study's column
  render() {
    if (!this.on || !this.s) return;
    document.body.classList.toggle('study-no-engine', !this.s.can.computer);
    document.body.classList.toggle('study-conceal', this.chapter.mode === 'conceal' && !this.canWrite);
    document.body.classList.toggle('study-lesson', !!this.lesson.playing);
    this.head = el('div', { class: 'panel st-head' });
    this.list = el('div', { class: 'st-list' });
    this.people = el('div', { class: 'st-list' });
    const seg = (id, label) => el('button', { type: 'button', class: `st-tab${this.tab === id ? ' on' : ''}`, role: 'tab', 'aria-selected': String(this.tab === id), dataset: { tab: id },
      onclick: () => { this.tab = id; this.renderTabs(); } }, label);
    this.tabs = el('div', { class: 'st-tabs', role: 'tablist' }, seg('chapters'), seg('members'));
    const old = this.host.querySelector('.st-chat');
    this.host.replaceChildren(this.head, el('div', { class: 'panel st-box' }, this.tabs, this.list, this.people));
    if (this.s.can.chat) this.host.append(old || this.chatEl());
    const t = this.chapter.tags;
    document.body.classList.toggle('study-no-players', !t.White && !t.Black && !t.Result);
    this.renderHead();
    this.renderChapters();
    this.renderMembers();
    this.renderTabs();
    this.renderPinned();
    this.renderTools(true);
  }

  renderTabs() {
    const n = { chapters: `${this.s.chapters.length} Chapter${this.s.chapters.length === 1 ? '' : 's'}`, members: `${this.s.members.length} Member${this.s.members.length === 1 ? '' : 's'}` };
    for (const b of this.tabs.children) {
      b.textContent = n[b.dataset.tab];
      b.classList.toggle('on', b.dataset.tab === this.tab);
      b.setAttribute('aria-selected', String(b.dataset.tab === this.tab));
    }
    this.list.classList.toggle('hidden', this.tab !== 'chapters');
    this.people.classList.toggle('hidden', this.tab !== 'members');
  }

  renderHead() {
    if (!this.head) return;
    const s = this.s, [icon, label] = VISIBILITY[s.visibility];
    const like = el('button', { type: 'button', class: `st-like${s.liked ? ' on' : ''}`, title: s.look ? 'Likes' : s.liked ? 'Unlike' : 'Like', disabled: !!s.look, 'aria-pressed': String(!!s.liked), onclick: () => this.like() }, svg('i-heart'), String(s.likes));
    this.head.replaceChildren(
      el('div', { class: 'st-title' }, el('a', { class: 'icon-btn sm', href: './study', title: 'All studies', 'aria-label': 'All studies' }, svg('i-chevron-left')), el('h1', { text: s.name }),
        this.isOwner ? el('button', { type: 'button', class: 'icon-btn sm', title: 'Edit study (Shift+H)', 'aria-label': 'Edit study', onclick: () => this.editStudy() }, svg('i-gear')) : null),
      el('div', { class: 'st-meta' }, like, el('span', { class: 'st-vis', title: label }, svg(icon), label), el('a', { href: profileHref(s.owner.id), text: s.owner.name }), s.look ? el('span', { class: 'st-look', text: 'Admin view · read only' }) : ''),
      s.source ? el('div', { class: 'st-meta' }, 'Cloned from ', el('a', { href: `./study/${s.source.id}`, text: s.source.name })) : '');
  }

  async like() {
    if (!account.profile) { openSignIn(); return; }
    const on = !this.s.liked;
    try { this.s.likes = await query('study_like', { p_id: this.s.id, p_on: on }); this.s.liked = on; this.renderHead(); }
    catch (e) { report(e); }
  }

  renderChapters() {
    if (!this.list || this.sorting) return;
    const box = this.list, w = this.canWrite;
    const rows = this.s.chapters.map((c, i) => {
      const row = el('div', { class: `st-ch${c.id === this.chapter.id ? ' on' : ''}`, dataset: { id: c.id } },
        el('span', { class: 'st-n', text: String(i + 1) }),
        el('a', { class: 'st-name', href: `./study/${this.s.id}/${c.id}`, title: c.name, text: c.name, draggable: 'false' }),
        c.result && c.result !== '*' ? el('span', { class: 'st-res', text: c.result.replace('1/2-1/2', '½-½') }) : null,
        c.mode !== 'lesson' ? null : this.lessons[c.id] ? el('span', { class: 'st-solved', title: 'Solved' }, svg('i-check')) : svg('i-puzzle', 'st-mode'),
        w ? el('button', { type: 'button', class: 'icon-btn sm', title: 'Edit chapter', 'aria-label': `Edit ${c.name}`, onclick: () => this.editChapter(c.id) }, svg('i-gear')) : null);
      if (w) this.sortable(row);
      return row;
    });
    box.replaceChildren(...rows, w && this.s.chapters.length < 64
      ? el('button', { type: 'button', class: 'st-add', title: 'Shift+N', onclick: () => this.newChapter() }, svg('i-plus'), 'Add a new chapter') : '');
    const on = box.querySelector('.on');
    if (on && box.scrollHeight > box.clientHeight) box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - box.clientHeight / 2);
    this.renderTabs();
  }

  /** Which interactive chapters this player has been through: the browser's as a guest, else the account's. */
  async loadLessons() {
    if (!this.s.chapters.some((c) => c.mode === 'lesson')) return;
    const run = this.run;
    let had;
    try { had = await rpc('study_lessons', { p_id: this.s.id }); } catch (e) { return; }
    if (this.run !== run || !had) return;
    // One finished meanwhile stays so.
    for (const [id, solved] of Object.entries(had)) this.lessons[id] = solved || !!this.lessons[id];
    this.renderChapters();
    this.lesson.render();
  }

  /** The reader finished the interactive chapter shown (`solved`), or looked at its solution. */
  lessonDone(solved) {
    const id = this.chapter.id, had = this.lessons[id];
    if (this.canWrite || had || (had === false && !solved)) return;
    this.lessons[id] = solved;
    if (solved) this.renderChapters();
    rpc('study_lesson', { p_id: this.s.id, p_chapter: id, p_solved: solved }).catch((e) => console.warn('study lesson:', e.message));
  }

  /** Chapters are put in order by dragging their number (touch and mouse alike). */
  sortable(row) {
    const grip = row.querySelector('.st-n');
    grip.title = 'Drag to reorder';
    grip.classList.add('grip');
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      // On the window: the row moves in the list under the pointer, which would end a capture.
      this.sorting = true;
      row.classList.add('dragging');
      const before = [...this.list.querySelectorAll('.st-ch')].map((r) => r.dataset.id).join();
      const move = (ev) => {
        for (const r of this.list.querySelectorAll('.st-ch')) {
          if (r === row) continue;
          const b = r.getBoundingClientRect();
          if (ev.clientY < b.top || ev.clientY > b.bottom) continue;
          if (ev.clientY < b.top + b.height / 2) r.before(row); else r.after(row);
          break;
        }
      };
      const up = async () => {
        this.sorting = false;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        row.classList.remove('dragging');
        const ids = [...this.list.querySelectorAll('.st-ch')].map((r) => r.dataset.id);
        if (ids.join() === before) { this.renderChapters(); return; }
        try { this.s.chapters = await query('study_chapter_sort', { p_id: this.s.id, p_ids: ids }); } catch (err) { report(err); }
        this.renderChapters();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  }

  renderMembers() {
    if (!this.people || !this.s) return;
    const s = this.s, here = this.watchers;
    const was = this.people.querySelector('.st-invite input'), typed = was ? was.value : '', focused = !!was && document.activeElement === was;
    const rows = s.members.map((m) => {
      const w = m.role !== 'r';
      const role = m.role === 'owner' ? 'Owner' : w ? 'Contributor' : 'Spectator';
      return el('div', { class: 'st-mem' },
        el('span', { class: `st-role${here.has(m.id) ? ' online' : ''}`, title: `${role}${here.has(m.id) ? ', here now' : ''}` }, svg(w ? 'i-user' : 'i-eye')),
        el('a', { class: 'st-name', href: profileHref(m.id), text: m.name }),
        this.isOwner && m.role !== 'owner' ? el('label', { class: 'st-write' }, el('input', { type: 'checkbox', checked: w, onchange: (e) => this.setRole(m, e.target.checked ? 'w' : 'r') }), 'Contributor') : m.role === 'owner' ? el('small', { class: 'muted', text: 'Owner' }) : null,
        this.isOwner && m.role !== 'owner' ? el('button', { type: 'button', class: 'icon-btn sm', title: `Kick ${m.name}`, 'aria-label': `Kick ${m.name}`, onclick: () => this.kick(m) }, svg('i-x')) : null,
        m.id === s.me && m.role !== 'owner' ? el('button', { type: 'button', class: 'btn sm', text: 'Leave', onclick: () => this.kick(m) }) : null);
    });
    const others = [...here].filter(([k]) => !s.members.some((m) => m.id === k));
    const named = others.filter(([, n]) => n).map(([, n]) => n), guests = others.length - named.length;
    const watching = [...named, guests ? `${guests} guest${guests === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
    const input = this.isOwner && s.members.length < 30 ? el('form', { class: 'st-invite', onsubmit: (e) => { e.preventDefault(); this.invite(input.querySelector('input')); } },
      el('input', { class: 'input', placeholder: 'Invite a player by name', maxlength: 40, autocomplete: 'off', 'aria-label': 'Invite a player by name', list: 'study-players' }),
      el('button', { class: 'btn sm primary', text: 'Invite' })) : null;
    this.people.replaceChildren(...rows, input || '', watching ? el('p', { class: 'st-watch muted', text: `Watching: ${watching}` }) : '');
    if (input) {
      const i = input.querySelector('input');
      i.value = typed;
      if (focused) i.focus();
      i.addEventListener('focus', () => this.playerNames(), { once: true });
    }
    this.renderTabs();
  }

  /** The names the invite field completes. */
  async playerNames() {
    const list = $('#study-players');
    if (list.children.length) return;
    try { list.replaceChildren(...((await query('community')) || []).map((p) => el('option', { value: p.name }))); } catch (e) { /* typed by hand then */ }
  }
  async invite(input) {
    const name = input.value.trim();
    if (!name) return;
    try { this.s.members = await query('study_invite', { p_id: this.s.id, p_name: name }); input.value = ''; toast(`${name} was invited`); }
    catch (e) { report(e); }
    this.renderMembers();
  }
  async setRole(m, role) {
    try { this.s.members = await query('study_set_role', { p_id: this.s.id, p_user: m.id, p_role: role }); } catch (e) { report(e); }
    this.renderMembers();
  }
  async kick(m) {
    const me = m.id === this.s.me;
    if (!await confirmDialog(me ? 'Leave this study?' : `Take ${m.name} out of the study?`, { ok: me ? 'Leave' : 'Kick', danger: true })) return;
    try { await query('study_kick', { p_id: this.s.id, p_user: m.id }); if (me) goTo('./study'); } catch (e) { report(e); }
  }

  // ---------------------------------------------------------------- chat
  chatEl() {
    this.log = el('div', { class: 'chat-log', 'aria-live': 'polite' });
    const input = el('input', { class: 'input', maxlength: 140, autocomplete: 'off', placeholder: 'Please be nice!', 'aria-label': 'Chat message' });
    return el('div', { class: 'panel og-chat st-chat' },
      el('div', { class: 'og-chat-head' }, el('span', { class: 'st-chat-title', text: 'Chat' }), this.isOwner ? el('button', { type: 'button', class: 'link-btn', text: 'Clear', onclick: async () => {
        if (await confirmDialog('Clear the chat?', { text: 'Every message of this study\'s chat is deleted.', ok: 'Clear', danger: true })) query('study_chat_clear', { p_id: this.s.id }).catch(report);
      } }) : null),
      this.log,
      el('form', { class: 'chat-form', onsubmit: async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        try { await query('study_say', { p_id: this.s.id, p_text: text }); input.value = ''; this.loadChat(); } catch (err) { report(err); }
      } }, input));
  }
  async loadChat() {
    if (!this.s.can.chat) return;
    const run = this.run;
    let lines;
    try { lines = await query('study_chat', { p_id: this.s.id }); } catch (e) { return; }
    if (this.run !== run || !this.log) return;
    this.log.replaceChildren(...(lines.length ? lines.map((l) => el('div', { class: 'chat-line' }, el('a', { class: 'chat-name', href: profileHref(l.by), text: l.name }), ' ', ...rich(l.text)))
      : [el('div', { class: 'chat-empty', text: 'No messages yet.' })]));
    this.log.scrollTop = this.log.scrollHeight;
  }

  // ---------------------------------------------------------------- drawing: under the moves
  renderPinned() {
    if (!this.on || !this.s) return;
    const box = $('#study-pinned'), s = this.s, c = this.chapter;
    const pin = (text, title) => (text ? el('div', { class: 'st-pin', title }, svg('i-pin'), el('div', {}, ...rich(text))) : null);
    const kids = [pin(s.description, 'About this study'), pin(c.description, 'About this chapter')].filter(Boolean);
    box.classList.toggle('hidden', !kids.length || this.lesson.playing);
    box.replaceChildren(...kids);
  }

  openPane(p) {
    this.pane = p;
    this.renderTools(true);
    if (p === 'comments') this.tools.querySelector('textarea')?.focus();
  }

  /** The tool panel: SYNC, REC, and the open one of comments, glyphs, tags and share. */
  renderTools(whole = false) {
    if (!this.on || !this.s || !this.ready) return;
    this.tools.classList.toggle('hidden', this.lesson.playing);
    if (this.lesson.playing) return;
    const tabs = [['comments', 'i-comment', 'Comment (C)'], ['glyphs', null, 'Annotate with glyphs (G)'], ['tags', 'i-tag', 'Tags'], ['share', 'i-link', 'Share and export']];
    if (whole || !this.bar) {
      this.bar = el('div', { class: 'st-bar' });
      this.body = el('div', { class: 'st-pane' });
      this.tools.replaceChildren(this.bar, this.body);
    }
    const s = this.s, t = (on, label, title, onclick, n = 0) => el('button', { type: 'button', class: `st-toggle${on ? ' on' : ''}`, 'aria-pressed': String(on), title, onclick }, el('i'), label, n && !on ? el('span', { class: 'st-badge', text: n > 99 ? '99+' : String(n) }) : null);
    this.bar.replaceChildren(...[
      s.settings.sticky ? t(this.sync, 'SYNC', this.sync ? 'Everyone in sync is on the same position' : 'Go back to the shared position', () => this.toggleSync(), this.behind) : null,
      this.canWrite ? t(this.rec, 'REC', this.rec ? 'What you do is saved to the study' : 'What you do stays in this page', () => this.toggleRec()) : null,
      el('span', { class: 'st-saved', 'aria-live': 'polite' }),
      ...tabs.map(([id, icon, title]) => el('button', { type: 'button', class: `st-tool${this.pane === id ? ' on' : ''}`, title, 'aria-label': title, 'aria-pressed': String(this.pane === id), dataset: { pane: id }, onclick: () => this.openPane(id) },
        icon ? svg(icon) : el('b', { text: '!?' }), el('span', { class: 'st-badge hidden' })))].filter(Boolean));
    this.renderCounts();
    this.renderSaved();
    const key = `${this.pane}|${this.chapter.id}|${this.idOf(this.a.cur)}|${this.rec}|${this.canWrite}`;
    // Not while it is being typed in: what others write shows on the next step.
    if (!whole && key === this.paneKey && this.body.contains(document.activeElement) && this.pane !== 'glyphs') return;
    this.paneKey = key;
    this.body.replaceChildren(...this[`${this.pane}Pane`]());
  }

  renderCounts() {
    const o = this.noteAt(this.a.cur) || {}, n = { comments: (o.c || []).length, glyphs: (o.g || []).length };
    for (const b of this.bar.querySelectorAll('.st-tool')) {
      const c = b.querySelector('.st-badge'), k = n[b.dataset.pane] || 0;
      c.textContent = String(k);
      c.classList.toggle('hidden', !k);
    }
  }

  renderSaved() {
    const s = this.bar && this.bar.querySelector('.st-saved');
    if (!s) return;
    s.textContent = this.offline ? 'Not saved: reconnecting…' : '';
    s.classList.toggle('bad', !!this.offline);
  }

  toggleSync() {
    this.sync = !this.sync;
    if (this.sync) this.follow();
    this.renderTools();
  }
  async toggleRec() {
    this.flushComment();
    this.rec = !this.rec;
    store('studyRec', { ...(store('studyRec') || {}), [this.s.id]: this.rec });
    // Recording again: what was tried meanwhile goes, the chapter is the server's.
    if (this.rec) { await this.reload(); this.show(this.chapter, this.server[this.idOf(this.a.cur)] ? this.idOf(this.a.cur) : 'r'); }
    this.renderTools(true);
  }

  /** Why notes can't be written now, or null. */
  noWriting(what) {
    if (!this.canWrite) return `Only the study's contributors can ${what}.`;
    if (!this.rec) return `Press REC to ${what}.`;
    if (!this.server[this.idOf(this.a.cur)]) return 'This action is not in the study.';
    return null;
  }

  commentsPane() {
    const n = this.a.cur, i = this.idOf(n), c = this.noteAt(n)?.c || [], me = this.s.me;
    const on = n ? `on ${this.moveName(n)}` : 'on the start position';
    const why = this.noWriting('comment on moves');
    const others = c.filter((x) => why || x.u !== me).map((x) => el('div', { class: 'st-other' },
      el('div', { class: 'st-other-head' }, el('a', { href: profileHref(x.u), text: x.n }), el('span', { class: 'muted', text: on }),
        !why && x.i ? el('button', { type: 'button', class: 'icon-btn sm', title: 'Delete', 'aria-label': `Delete ${x.n}'s comment`, onclick: async () => {
          if (await confirmDialog(`Delete ${x.n}'s comment?`, { ok: 'Delete', danger: true })) { this.push([{ t: 'uncomment', i, c: x.i }]); this.a.renderMoves(); this.renderTools(true); }
        } }, svg('i-trash')) : null),
      el('div', {}, ...rich(x.t))));
    if (why) return [...others, el('p', { class: 'muted st-why', text: why })];
    const area = el('textarea', { class: 'input', rows: 3, maxlength: 4000, placeholder: `Comment ${on}`, 'aria-label': `Comment ${on}` });
    area.value = (c.find((x) => x.u === me) || {}).t || '';
    area.oninput = () => { this.draft = { ch: this.chapter.id, i, text: area.value }; this.saveComment(); };
    area.onblur = () => this.flushComment();
    area.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); area.blur(); } };
    return [...others, area, ...this.lesson.editor(n)];
  }

  glyphsPane() {
    const why = this.noWriting('annotate moves') || (this.a.cur ? null : 'Select a move to annotate.');
    if (why) return [el('p', { class: 'muted st-why', text: why })];
    const has = this.noteAt(this.a.cur)?.g || [];
    return [el('div', { class: 'st-glyphs' }, ...Object.values(GLYPHS).map((list) => el('div', {}, ...list.map(([id, symbol, name]) =>
      el('button', { type: 'button', class: has.includes(id) ? 'on' : '', title: name, 'aria-pressed': String(has.includes(id)), onclick: () => this.toggleGlyph(id) }, el('b', { class: `glyph g${id}`, text: symbol }), name.replace(/ (move|position)$/, '').replace(/ is /, ' ').replace('Only', 'Only move').replace('Good', 'Good move').replace('With comp', 'Comp'))))))];
  }

  tagsPane() {
    const c = this.chapter, w = this.canWrite;
    const usual = ['White', 'Black', 'Result', 'Date', 'Event', 'Site', 'Annotator'];
    const save = async (name, value) => {
      const tags = { ...c.tags, [name]: value.trim() };
      if ((c.tags[name] || '') === tags[name]) return;
      if (!tags[name]) delete tags[name];
      c.tags = tags;
      Object.assign(this.a.meta, { white: tags.White, black: tags.Black, result: tags.Result });
      this.a.renderGameCard();
      document.body.classList.toggle('study-no-players', !tags.White && !tags.Black && !tags.Result);
      this.editFields({ tags });
    };
    const rows = [...new Set([...(w ? usual : []), ...Object.keys(c.tags)])].map((k) => el('label', { class: 'st-tag' }, el('span', { text: k }),
      w ? k === 'Result' ? el('select', { class: 'input sm', onchange: (e) => save(k, e.target.value) }, ...['', '1-0', '0-1', '1/2-1/2', '*'].map((r) => el('option', { value: r, text: r || '–', selected: (c.tags.Result || '') === r })))
        : el('input', { class: 'input sm', maxlength: 140, value: c.tags[k] || '', onchange: (e) => save(k, e.target.value) }) : el('span', { text: c.tags[k] })));
    const topics = this.s.topics.map((t) => el('a', { class: 'st-topic', href: `./study?topic=${encodeURIComponent(t)}`, text: t }));
    const edit = w ? el('input', { class: 'input sm', value: this.s.topics.join(', '), maxlength: 600, placeholder: 'Openings, Branching, Checkmates', 'aria-label': 'Topics, separated by commas',
      onchange: async (e) => { try { await query('study_describe', { p_id: this.s.id, p_topics: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) }); } catch (err) { report(err); } } }) : null;
    return [...rows, w || topics.length ? el('div', { class: 'st-tag' }, el('span', { text: 'Topics' }), edit || el('div', { class: 'st-topics' }, ...topics)) : null,
      !rows.length && !topics.length ? el('p', { class: 'muted st-why', text: 'No tags.' }) : null].filter(Boolean);
  }

  sharePane() {
    const s = this.s, link = `./study/${s.id}`;
    const field = (label, value) => {
      const i = el('input', { class: 'input sm', readonly: true, value, onclick: (e) => e.target.select() });
      return el('label', { class: 'st-tag' }, el('span', { text: label }), el('span', { class: 'st-copy' }, i, el('button', { type: 'button', class: 'icon-btn sm', title: 'Copy', 'aria-label': `Copy the ${label.toLowerCase()} link`, onclick: () => this.copy(value) }, svg('i-copy'))));
    };
    const btn = (icon, text, onclick) => el('button', { type: 'button', class: 'btn sm', onclick }, svg(icon), text);
    const out = [field('Study', shareUrl(link)), field('Chapter', shareUrl(`${link}/${this.chapter.id}`))];
    if (s.visibility === 'private') out.push(el('p', { class: 'muted st-why', text: 'Invite only: the links work for the study\'s members.' }));
    out.push(el('div', { class: 'st-btns' },
      s.can.clone ? btn('i-copy', 'Clone', () => this.clone()) : null,
      s.can.share ? btn('i-download', 'Study 5dpgn', () => this.exportStudy()) : null,
      s.can.share ? btn('i-download', 'Chapter 5dpgn', async () => this.download(this.chapter.name, await this.pgn())) : null,
      s.can.share ? btn('i-copy', 'Copy 5dpgn', async () => this.copy(await this.pgn())) : null,
      s.can.share ? btn('i-copy', 'Copy without notes', async () => this.copy(await this.pgn(false))) : null));
    return out;
  }

  pgn(notes = true) { this.flushComment(); return chapterPgn(this.s.name, { ...this.chapter, tree: this.server }, notes); }
  async exportStudy() {
    try {
      await this.drain();
      const s = await query('study_export', { p_id: this.s.id });
      const all = [];
      for (const c of s.chapters) all.push(await chapterPgn(s.name, c));
      this.download(s.name, all.join('\n'));
    } catch (e) { report(e); }
  }
  download(name, text) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: `${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'study'}.5dpgn` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  async copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch (e) { toast('Could not copy', { error: true }); }
  }
  async clone() {
    if (!account.profile) { openSignIn(); return; }
    if (!await confirmDialog('Clone this study?', { text: 'You get a private copy of it, which you own.', ok: 'Clone' })) return;
    try { const r = await query('study_clone', { p_id: this.s.id }); goTo(`./study/${r.id}`); toast('The study was cloned'); } catch (e) { report(e); }
  }

  moveName(n) {
    const a = this.a, node = a.node(n), { num, black } = a.moveNumber(node);
    return `${num}${black ? '…' : '.'} ${moveText(node) || node.lan}`;
  }

  // ---------------------------------------------------------------- forms
  editStudy() {
    openStudyForm({ study: this.s, save: async (v) => { await query('study_edit', { p_id: this.s.id, p_study: v }); if (v.description !== (this.s.description || '')) await query('study_describe', { p_id: this.s.id, p_text: v.description }); },
      remove: async () => { await query('study_delete', { p_id: this.s.id }); goTo('./study'); } });
  }

  /** The new chapter form; `tab` 'edit' opens it on the editor, with the position on the board. */
  newChapter(text = null, tab = null) {
    if (!this.canWrite) return;
    openChapterForm({ n: this.s.chapters.length + 1, black: this.a.board.flipped, variants: this.a.variants, text, tab, position: this.a.view && this.a.view.position,
      save: async (chapters) => {
        const r = await query('study_chapter_add', { p_id: this.s.id, p_chapters: chapters, p_sri: this.sri });
        this.s.chapters = r.chapters;
        this.renderChapters();
        this.openChapter(r.id);
      } });
  }

  async editFields(fields, id = this.chapter.id) {
    try {
      this.s.chapters = await query('study_chapter_edit', { p_id: this.s.id, p_chapter: id, p_fields: fields, p_sri: this.sri });
      if (id === this.chapter.id && fields.name) { this.chapter.name = fields.name; this.address(); }
      this.renderChapters();
      if (id === this.chapter.id) this.resync();
    } catch (e) { report(e); }
  }

  async editChapter(id = this.chapter.id) {
    let c = this.chapter;
    if (id !== c.id) { try { c = (await query('study_load', { p_id: this.s.id, p_chapter: id })).chapter; } catch (e) { report(e); return; } }
    const clear = (what) => async () => {
      if (id === this.chapter.id) { this.flushComment(); await this.drain(); }
      await query('study_op', { p_id: this.s.id, p_chapter: id, p_ops: [{ t: 'clear', what }], p_sri: this.sri });
      if (id === this.chapter.id) this.resync();
    };
    openChapterForm({ chapter: c, save: (v) => this.editFields(v, id), clearNotes: clear('notes'), clearLines: clear('lines'),
      remove: async () => {
        const list = this.s.chapters, i = list.findIndex((x) => x.id === id);
        await this.drain();
        this.s.chapters = await query('study_chapter_delete', { p_id: this.s.id, p_chapter: id });
        if (id === this.chapter.id) this.openChapter((this.s.chapters[i] || this.s.chapters.at(-1)).id);
        else this.renderChapters();
      } });
  }

  step(d) {
    const i = this.s.chapters.findIndex((c) => c.id === this.chapter.id), c = this.s.chapters[i + d];
    if (c) this.openChapter(c.id);
    return !!c;
  }
  get hasNext() { return this.s.chapters.at(-1).id !== this.chapter.id; }

  /** The study's keys (lichess's); true when one was taken. */
  key(e) {
    if (!this.ready) return false;
    const k = e.key;
    const digit = /^Digit([1-8])$/.exec(e.code || '');
    if (digit && this.writing && this.a.cur) { this.toggleGlyph(GLYPHS[e.shiftKey ? 'position' : 'move'][+digit[1] - 1][0]); return true; }
    if (e.shiftKey && k === 'N') { this.newChapter(); return this.canWrite; }
    if (e.shiftKey && k === 'E') { if (this.canWrite) this.editChapter(); return true; }
    if (e.shiftKey && k === 'H') { if (this.isOwner) this.editStudy(); return true; }
    if (k === 'c') { this.openPane('comments'); return true; }
    if (k === 'g') { this.openPane('glyphs'); return true; }
    if (k === 'n') { this.step(1); return true; }
    if (k === 'b') { this.step(-1); return true; }
    return false;
  }
}
