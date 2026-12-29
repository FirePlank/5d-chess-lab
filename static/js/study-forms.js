// The studies' dialogs, after lichess's: a study's name, visibility and settings; a new chapter
// (empty, or from games and positions) and an existing one's settings; and "add to a study" for
// what is on the analysis board.
import { query, report, rowById } from './net.js';
import { account, openSignIn } from './account.js';
import { Rules } from './kairos.js';
import { VariantPicker } from './variant-picker.js';
import { textVariant } from './variants/notation.js';
import { listGames, recordLine } from './history.js';
import { $, $$, el, svg, toast, confirmDialog } from './util.js';
import { flatten } from './study-tree.js';
import { goTo } from './nav.js';
import { START_POSITIONS } from './start-positions.js';

let shared = null;
/** A rules core of the studies' own, to read and write games beside the one on the board. */
export const spareRules = () => (shared ||= Rules.create().catch((e) => { shared = null; throw e; }));

/** Text as page nodes: its line breaks kept, web addresses as links. Never read as markup. */
export function rich(text) {
  const out = [];
  let at = 0;
  for (const m of String(text).matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(el('a', { href: url, target: '_blank', rel: 'nofollow ugc noopener noreferrer', text: url.replace(/^https?:\/\//, '') }));
    at = m.index + url.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Run a dialog's action with its button busy; an error stays in the dialog. */
async function act(dlg, btn, fn) {
  const err = $('.st-error', dlg);
  err.classList.add('hidden');
  btn.disabled = true;
  try { await fn(); dlg.close(); }
  catch (e) { err.textContent = e.network ? 'You are disconnected.' : e.message; err.classList.remove('hidden'); }
  finally { btn.disabled = false; }
}

// ---------------------------------------------------------------- a study
const WHO = [['nobody', 'Nobody'], ['owner', 'Only you'], ['contributor', 'Contributors'], ['member', 'Members'], ['everyone', 'Everyone']];
const SETTINGS = { cloneable: 'everyone', shareable: 'everyone', computer: 'everyone', book: 'everyone', chat: 'member' };

/** The study form: a new study (no `study`), or its settings. `save(values)`, `remove()`. */
export function openStudyForm({ study = null, save, remove = null, ok = null }) {
  const dlg = $('#dlg-study'), s = study ? study.settings : SETTINGS;
  $('#study-form-title').textContent = study ? 'Edit study' : 'Create a study';
  $('#study-name').value = study ? study.name : `${account.profile.name}'s study`;
  for (const r of $$('input[name="study-visibility"]', dlg)) r.checked = r.value === (study ? study.visibility : 'unlisted');
  $('#study-description').value = (study && study.description) || '';
  $('#study-description').closest('.field').classList.toggle('hidden', !study);
  for (const k of Object.keys(SETTINGS)) $(`#study-${k}`).replaceChildren(...WHO.map(([v, label]) => el('option', { value: v, text: label, selected: v === s[k] })));
  $('#study-sticky').value = study && !study.settings.sticky ? 'no' : 'yes';
  $('.st-error', dlg).classList.add('hidden');
  const go = $('#study-go'), del = $('#study-delete');
  go.textContent = ok || (study ? 'Save' : 'Next');
  del.classList.toggle('hidden', !remove);
  $('#study-more').open = false;
  // Deleting asks for the study's name, as lichess does.
  const sure = $('#study-sure'), sureName = $('#study-sure-name');
  sure.classList.add('hidden');
  sureName.value = '';
  del.onclick = (e) => {
    e.preventDefault();
    if (sure.classList.contains('hidden')) { sure.classList.remove('hidden'); $('#study-sure-text').textContent = `This deletes the study and all its chapters for good. Type its name to confirm: ${study.name}`; sureName.focus(); return; }
    if (sureName.value.trim() !== study.name) { sureName.focus(); toast('That is not the study\'s name', { error: true }); return; }
    act(dlg, del, remove);
  };
  go.onclick = (e) => {
    e.preventDefault();
    const name = $('#study-name').value.trim();
    if (!name) { $('#study-name').focus(); return; }
    act(dlg, go, () => save({
      name, visibility: $$('input[name="study-visibility"]', dlg).find((r) => r.checked).value, description: $('#study-description').value.trim(),
      settings: { ...Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, $(`#study-${k}`).value])), sticky: $('#study-sticky').value === 'yes' },
    }));
  };
  dlg.showModal();
  $('#study-name').select();
}

/** Create a study: its form, then its first chapter (or the `chapters` given); then open it. */
export function createStudy(app, chapters = null) {
  if (!account.profile) { openSignIn(); return; }
  const make = async (study, list) => {
    const r = await query('study_create', { p_study: study, p_chapters: list });
    goTo(`./study/${r.id}/${r.chapter}`);
  };
  openStudyForm({
    ok: chapters ? 'Create' : null,
    save: async (study) => {
      if (chapters) return make(study, chapters);
      // The next dialog opens once this one has closed.
      setTimeout(() => openChapterForm({ n: 1, variants: START_POSITIONS, save: (list) => make(study, list) }));
    },
  });
}

// ---------------------------------------------------------------- games and positions read
/** Several games in one text: 5dpgn ones (a blank line, then headers), or JSON lines. */
function splitGames(text) {
  const t = text.replace(/\r/g, '').trim();
  if (t.startsWith('{') && t.split('\n').length > 1 && t.split('\n').every((l) => !l.trim() || l.trim().startsWith('{"'))) return t.split('\n').filter((l) => l.trim());
  const parts = [];
  for (const block of t.split(/\n\s*\n(?=\s*\[[A-Z]\w* ")/)) parts.push(block);
  return parts;
}

/** The chapters in `text`: 5dpgn (with its variations, comments and glyphs), 5DUCI, records, or a link to a game here. */
export async function readChapters(text, n = 1) {
  let t = text.trim();
  if (!t) throw new Error('Paste a game or a position first.');
  const link = /\/(?:game|analysis)(?:\?|\/)+([0-9A-Za-z]{6})\b/.exec(t);
  if (link && !/\s/.test(t)) {
    const { data, error } = await rowById('games', link[1]);
    if (error || !data) throw new Error(error ? 'You are disconnected.' : 'That game does not exist (or has not finished).');
    t = data.record;
  }
  const uci = /[?&]uci=([^&\s]+)/.exec(t);
  if (uci && !/\s/.test(t)) t = decodeURIComponent(uci[1]);
  const games = splitGames(t);
  if (games.length > 64) throw new Error('A study holds at most 64 chapters.');
  const rules = await spareRules(), out = [];
  for (const g of games) {
    if (textVariant(g)) throw new Error('Studies are for standard 5D chess for now, not the rule variants.');
    const clean = g.replace(/ ?\{\s*\[%clk [^\]]*\]\s*\}/g, '');
    const r = rules.call({ cmd: 'load', text: clean });
    const tags = {};
    for (const m of clean.matchAll(/^\s*\[([A-Za-z]\w*) "([^"]*)"\]/gm)) if (!['Board', 'Mode', 'Size', 'Variant'].includes(m[1]) && m[2] && m[2] !== '?') tags[m[1]] = m[2];
    const m = r.meta;
    if (!tags.White && m.white && m.white !== 'White') tags.White = m.white;
    if (!tags.Black && m.black && m.black !== 'Black') tags.Black = m.black;
    if (!tags.Result && m.result) tags.Result = m.result;
    // Its own export says "study: chapter" in Event.
    const event = (tags.Event || '').split(': ').slice(1).join(': ');
    if (event) delete tags.Event;
    out.push({ name: (event || (tags.White && tags.Black ? `${tags.White} - ${tags.Black}` : `Chapter ${n + out.length}`)).slice(0, 80),
      start: rules.call({ cmd: 'view', node: 0, draft: [] }).view.position, variant: m.variant || null, tags, tree: flatten(r.tree.nodes) });
  }
  return out;
}

/** What is on the analysis board, as a chapter. */
export function boardChapter(a) {
  const m = a.meta || {}, tags = {};
  if (m.white && m.white !== 'White') tags.White = m.white;
  if (m.black && m.black !== 'Black') tags.Black = m.black;
  if (m.result) tags.Result = m.result;
  return { name: (m.name || (tags.White && tags.Black ? `${tags.White} - ${tags.Black}` : 'Chapter 1')).slice(0, 80), start: a.startPosition(), variant: m.variant || null,
    black: !!a.board.flipped, tags, tree: flatten(a.tree.nodes, a.forced) };
}

// ---------------------------------------------------------------- a chapter
let picker = null;

/** The chapter form: new chapters (`save(list)`), or `chapter`'s settings (`save(fields)`). */
export function openChapterForm({ chapter = null, n = 1, black = false, variants = null, text = null, tab: first = null, position = null, save, clearNotes = null, clearLines = null, remove = null }) {
  const dlg = $('#dlg-chapter'), name = $('#chapter-name');
  $('#chapter-title').textContent = chapter ? 'Edit chapter' : 'New chapter';
  name.value = chapter ? chapter.name : `Chapter ${n}`;
  $('#chapter-new').classList.toggle('hidden', !!chapter);
  $('#chapter-old').classList.toggle('hidden', !chapter);
  $('#chapter-side').value = (chapter ? chapter.black : black) ? 'b' : 'w';
  $('#chapter-mode').value = chapter ? chapter.mode : 'normal';
  $('#chapter-description').value = (chapter && chapter.description) || '';
  $('.st-error', dlg).classList.add('hidden');
  let tab = 'empty', start = 'Standard - Turn Zero';
  const show = (t) => {
    tab = t;
    for (const b of $$('#chapter-tabs button')) { b.classList.toggle('on', b.dataset.v === t); b.setAttribute('aria-selected', String(b.dataset.v === t)); }
    $('#chapter-empty').classList.toggle('hidden', t !== 'empty');
    $('#chapter-game').classList.toggle('hidden', t !== 'game');
    $('#chapter-edit').classList.toggle('hidden', t !== 'edit');
    dlg.classList.toggle('editing', !chapter && t === 'edit');
    if (t === 'edit') openEditor();
  };
  // The editor starts when its tab is first opened: it needs the rules core.
  let editor = null, opening = null;
  const openEditor = () => {
    opening ||= Promise.all([import('./editor-embed.js'), spareRules()]).then(([m, rules]) => {
      if (!dlg.open) return;
      editor = m.chapterEditor();
      editor.open(rules, { position, variants: variants || START_POSITIONS, black: $('#chapter-side').value === 'b' });
    }).catch((e) => { opening = null; const err = $('.st-error', dlg); err.textContent = `The editor could not start: ${e.message}`; err.classList.remove('hidden'); });
  };
  $('#chapter-side').onchange = () => { if (editor) editor.flip($('#chapter-side').value === 'b'); };
  // Escape does not throw away a position that was worked on.
  dlg.oncancel = async (e) => {
    if (e.target !== dlg || tab !== 'edit' || !editor || !editor.changed) return;
    e.preventDefault();
    if (await confirmDialog('Discard the position you set up?', { ok: 'Discard', danger: true })) dlg.close();
  };
  dlg.onclose = () => { if (editor) editor.close(); };
  if (!chapter) {
    picker = new VariantPicker($('#chapter-variant'), { variants, value: start, onChange: (v) => { start = v; picker.setValue(v); } });
    for (const b of $$('#chapter-tabs button')) b.onclick = () => show(b.dataset.v);
    $('#chapter-text').value = text || '';
    $('#chapter-file').value = '';
    $('#chapter-file').onchange = async (e) => { const f = e.target.files[0]; if (f) $('#chapter-text').value = await f.text(); };
    show(text ? 'game' : first === 'edit' ? 'empty' : first || 'empty');
    const pick = $('#chapter-games');
    pick.closest('.field').classList.add('hidden');
    listGames().then((all) => {
      const games = all.filter((g) => !g.rules).slice(0, 100);
      pick.closest('.field').classList.toggle('hidden', !games.length);
      pick.replaceChildren(el('option', { value: '', text: 'Pick a game…' }), ...games.map((g) => el('option', { value: g.id, text: g.name || `${g.white || 'White'} vs ${g.black || 'Black'} · ${new Date(g.ended || g.started).toLocaleDateString()}` })));
      pick.onchange = () => { const g = games.find((x) => String(x.id) === pick.value); if (g) $('#chapter-text').value = g.base || recordLine(g); };
    }).catch(() => {});
  }
  const go = $('#chapter-go');
  go.textContent = chapter ? 'Save chapter' : 'Create chapter';
  go.onclick = (e) => {
    e.preventDefault();
    act(dlg, go, async () => {
      const own = { name: name.value.trim() || `Chapter ${n}`, black: $('#chapter-side').value === 'b', mode: $('#chapter-mode').value };
      if (chapter) return save({ ...own, description: $('#chapter-description').value.trim() });
      if (tab === 'empty') return save([{ ...own, start, variant: start }]);
      if (tab === 'edit') {
        if (!editor) throw new Error('The editor is still starting.');
        const [c] = await readChapters(editor.text(), n);
        return save([{ ...c, ...own }]);
      }
      const list = await readChapters($('#chapter-text').value, n);
      // One game takes the name typed; several keep theirs.
      return save(list.map((c) => ({ ...c, black: own.black, mode: own.mode, name: list.length === 1 && name.value.trim() && name.value.trim() !== `Chapter ${n}` ? own.name : c.name })));
    });
  };
  const danger = (id, title, fn) => {
    $(id).onclick = async (e) => {
      e.preventDefault();
      if (await confirmDialog(title, { ok: 'Yes', danger: true })) act(dlg, $(id), fn);
    };
  };
  danger('#chapter-clear-notes', 'Clear every comment, glyph and drawing of this chapter?', clearNotes);
  danger('#chapter-clear-lines', 'Clear every variation of this chapter?', clearLines);
  danger('#chapter-delete', 'Delete this chapter? There is no going back.', remove);
  if (chapter) dlg.classList.remove('editing');
  dlg.showModal();
  if (first === 'edit' && !chapter) show('edit');
  if (text) go.focus(); else name.select();
}

// ---------------------------------------------------------------- the analysis board into a study
/** "Study" on the analysis page: a new study of what is on the board, or a chapter of one you have. */
export async function saveToStudy(app) {
  if (!account.profile) { openSignIn(); return; }
  const a = app.pages.analysis;
  if (a.rulesId) { toast('Studies are for standard 5D chess for now, not the rule variants.', { error: true }); return; }
  const chapter = boardChapter(a);
  let list;
  try { list = await query('study_writable'); } catch (e) { report(e); return; }
  if (!list.length) { createStudy(app, [chapter]); return; }
  const dlg = $('#dlg-study-pick');
  $('.st-error', dlg).classList.add('hidden');
  $('#study-pick-new').onclick = () => { dlg.close(); createStudy(app, [chapter]); };
  $('#study-pick-list').replaceChildren(...list.map((s) => {
    const b = el('button', { type: 'button', class: 'st-pick' }, svg('i-book'), el('span', { text: s.name }), s.owner ? el('small', { class: 'muted', text: s.owner }) : null);
    b.onclick = () => act(dlg, b, async () => {
      const r = await query('study_chapter_add', { p_id: s.id, p_chapters: [chapter.name === 'Chapter 1' ? { ...chapter, name: null } : chapter] });
      goTo(`./study/${s.id}/${r.id}`);
    });
    return b;
  }));
  dlg.showModal();
}
