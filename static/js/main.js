// 5D Chess Lab's shell: routing between Analysis, Play, the board editor and Games, theme,
// shared board and engine.
import { MultiverseView } from './board.js';
import { MoveInput } from './input.js';
import { sounds } from './sound.js';
import { bindCameraKeys } from './camera-keys.js';
import { bindSiteNav } from './site-nav.js';
import { DownloadError, Engine, defaultEngineSettings } from './kairos.js';
import { EngineSwitch } from './external-engine.js';
import { Analysis } from './analysis.js';
import { Play } from './play.js';
import { Openings } from './openings.js';
import { Games } from './games.js';
import { Editor } from './editor.js';
import { Practice } from './practice.js';
import { Tutorial } from './tutorial.js';
import { initAccount, account } from './account.js';
import { PlayerPage, openProfileEditor } from './player.js';
import { AdminPage, refreshAdminBadge } from './admin.js';
import { initHeader } from './header.js';
import { CommunityPage } from './community.js';
import { StudiesPage } from './studies.js';
import { Home } from './home.js';
import { OnlineGame } from './online.js';
import { VariantsPage } from './variants/page.js';
import { reportCrash } from './crash.js';
import { setBuiltEngine } from './engine-version.js';
import { Puzzles, PuzzleThemes } from './puzzles.js';
import { setRules } from './static-api.js';
import { moveText, notationSettings, setNotation } from './notation.js';
import { prefs, setPref, togglePerspective, boardViewTitle } from './prefs.js';
import { $, toast, store, bindDialogDismiss } from './util.js';
import { address, cleanAddress, initNav, ROUTE } from './nav.js';

/** Saved analysis-engine settings over the defaults. */
export function engineSettings() {
  const s = { ...defaultEngineSettings(), ...(store('engineSettings') || {}) };
  // Never more threads than logical cores (a setting saved on another machine, say).
  s.threads = Math.max(1, Math.min(s.threads | 0, navigator.hardwareConcurrency || 2));
  return s;
}

const app = {
  route: null,
  board: null,
  input: null,
  engine: new Engine(engineSettings()),
  server: null,
};
app.engine.on((m) => { if (m.type === 'crash') reportCrash(m, { notify: !m.quiet }); });
// Games against Kairos: the desktop app's engine when it is on and running (the game options'
// Desktop engine switch), the browser's otherwise.
app.playEngine = new EngineSwitch(app.engine, { fallback: true, play: true });

async function serverInfo() {
  // GitHub Pages only serves static files. Avoid waiting for a 404 on every visit.
  if (location.hostname.endsWith('.github.io')) return null;
  try {
    const r = await fetch('api/info');
    if (r.ok) return await r.json();
  } catch (e) { /* static hosting: no server */ }
  return null;
}

/** Pages on the board workspace (the others are full-page sections). */
const BOARD_PAGES = KAIROS_BOARD_PAGES;

/** The tab's title for each page (home's is the one in index.html). */
const SITE_TITLE = '5D Chess Lab';
const PAGE_TITLES = {
  home: '5D Chess Lab: play, analyse and learn 5D chess online',
  game: `Online game · ${SITE_TITLE}`, analysis: `Analysis board · ${SITE_TITLE}`, editor: `Board editor · ${SITE_TITLE}`,
  games: `Games · ${SITE_TITLE}`, rules: `Rules of 5D chess · ${SITE_TITLE}`, openings: `Openings · ${SITE_TITLE}`,
  practice: `Checkmate practice · ${SITE_TITLE}`, tutorial: `Learn 5D chess · ${SITE_TITLE}`, puzzles: `Puzzles · ${SITE_TITLE}`,
  puzzlethemes: `Puzzles · ${SITE_TITLE}`, player: `Player · ${SITE_TITLE}`, community: `Community · ${SITE_TITLE}`,
  admin: `Admin · ${SITE_TITLE}`, variants: `Rule variants · ${SITE_TITLE}`,
  studies: `Studies · ${SITE_TITLE}`,
};

function route() {
  cleanAddress();
  // The page and its sections: page.js (also run before the app loads, from the document).
  const { name, params } = kairosPage(address());
  if (name === 'puzzlethemes' && !address().startsWith('./puzzles/themes')) history.replaceState(null, '', './puzzles/themes');
  if (app.route !== name) {
    const prev = app.pages[app.route];
    if (prev && prev.deactivate && !failedPages.has(app.route) && activatedPages.has(app.route)) prev.deactivate();
    activatedPages.delete(app.route);
  }
  app.route = name;
  kairosShow(name);
  document.title = PAGE_TITLES[name] || PAGE_TITLES.home;
  delete document.documentElement.dataset.boot;
  if (BOARD_PAGES.includes(name)) app.board.resize();
  startPage(name).then((offline) => {
    if (app.route !== name) return; // the address changed while the page was starting
    if (offline) {
      toast('The board could not be downloaded. Check your connection, then reload the page.', { error: true, ms: 8000 });
      return;
    }
    if (failedPages.has(name)) {
      toast('This page could not start in this browser (not enough memory for its Kairos core). Reloading may help.', { error: true, ms: 8000 });
      return;
    }
    activatedPages.add(name);
    app.pages[name].activate(params);
    if (WARM_ENGINE.has(name)) app.engine.start().catch((e) => console.warn('engine:', e));
  });
}

/** Pages activated and not yet left (only those are deactivated). */
const activatedPages = new Set();

/**
 * Pages that start when first opened, not at startup: those of the board, whose Kairos core
 * (kairos.wasm, the site's largest file) the other pages do without; and seven cores at once ran
 * a phone's address space out.
 */
const LAZY_PAGES = new Set(['analysis', 'play', 'practice', 'tutorial', 'puzzles', 'game', 'editor']);
/** Those whose engine starts along with them, to answer at once. */
const WARM_ENGINE = new Set(['analysis', 'play']);
const startedPages = new Map();

/**
 * Start a page (once): resolves when it is ready to activate, or has failed (failedPages). True:
 * the engine's file could not be downloaded, and the page starts anew when it is next opened (each
 * page's init loads the file before anything else).
 */
function startPage(name) {
  if (!LAZY_PAGES.has(name)) return Promise.resolve();
  if (!startedPages.has(name)) {
    startedPages.set(name, (async () => {
      document.documentElement.dataset.loading = name; // app.css: a note, if it takes a while
      try {
        // The editor works with the analysis board's core.
        if (name === 'editor') {
          if (await startPage('analysis')) throw new DownloadError('kairos.wasm');
          if (failedPages.has('analysis')) throw new Error('no Kairos core');
        }
        await app.pages[name].init();
        if (name === 'analysis') setRules(app.pages.analysis.rules);
      } catch (e) {
        console.error(`${name}:`, e);
        if (e instanceof DownloadError) {
          startedPages.delete(name);
          return true;
        }
        failedPages.add(name);
        reportCrash({ message: `${name} page: ${e.message || e}`, stage: 'start' }, { notify: false });
      } finally {
        delete document.documentElement.dataset.loading;
      }
      return false;
    })());
  }
  return startedPages.get(name);
}

/** Pages whose init failed (main): they are not activated, so the others keep working. */
const failedPages = new Set();

/** The saved theme: 'system' (the device's), 'light' or 'dark' (the default). */
function themePref() {
  let t = null;
  try { t = localStorage.getItem('kairos.theme'); } catch (e) { /* private mode */ }
  return ['system', 'light', 'dark'].includes(t) ? t : 'dark';
}

const lightQuery = matchMedia('(prefers-color-scheme: light)');

/** Apply the theme preference `pref` (and save it). */
function setTheme(pref) {
  try { localStorage.setItem('kairos.theme', pref); } catch (e) { /* private mode */ }
  applyTheme();
}

function applyTheme() {
  const pref = themePref();
  const t = pref === 'system' ? (lightQuery.matches ? 'light' : 'dark') : pref;
  if (document.documentElement.dataset.theme === t) return;
  document.documentElement.dataset.theme = t;
  app.board.readColors();
  if (app.pages && app.pages.analysis.tree) app.pages.analysis.renderGraph();
}
lightQuery.addEventListener('change', () => applyTheme());

/** Board style: brown, blue or green (lichess's themes), or classic (the 5D Chess app's look, light or dark with the theme). */
function setBoard(name) {
  document.documentElement.dataset.board = name;
  store('boardTheme', name);
  app.board.readColors();
}

/** Rows that scroll sideways (the book actions, `.hscroll`) take the mouse wheel too: a mouse has no
 *  sideways wheel, so without this the actions past the edge were out of reach. */
function bindSideScroll() {
  document.addEventListener('wheel', (e) => {
    const row = e.target.closest && e.target.closest('.book-hint, .hscroll');
    if (!row || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || row.scrollWidth <= row.clientWidth) return;
    const before = row.scrollLeft;
    row.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (row.scrollLeft !== before) e.preventDefault();
  }, { passive: false });
}

function bindKeys() {
  bindSideScroll();
  bindCameraKeys(app.board, () => (['analysis', 'play'].includes(app.route) && !(app.route === 'analysis' && app.pages.analysis.rulesId))
    || app.route === 'practice' || app.route === 'tutorial' || app.route === 'game' || app.route === 'puzzles' || (app.route === 'editor' && app.pages.editor.tool === 'move'));
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.target.closest('input, textarea, select, dialog, [contenteditable]') || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.documentElement.dataset.loading) return; // the page's board is not there yet
    // A rule variant's board on the Analysis page takes its own keys (variants/page.js).
    if (app.route === 'analysis' && app.pages.analysis.rulesId) return;
    const k = e.key;
    // A study's own keys (chapters, comments, glyphs) come before the board's.
    if (app.route === 'analysis' && app.pages.analysis.studyKey(e)) { e.preventDefault(); return; }
    // The editor's keys come first: its piece letters include P (pawn).
    if (app.route === 'editor' && app.pages.editor.key(e)) { e.preventDefault(); return; }
    let handled = true;
    // U flips the board (as in the game; F submits). In the editor U is the unicorn's piece
    // letter (the editor takes it above), so there F flips: nothing is submitted there.
    if (k === 'u' || k === 'U' || ((k === 'f' || k === 'F') && app.route === 'editor')) {
      app.board.setFlipped(!app.board.flipped);
    } else if (k === 'p' || k === 'P') app.board.goPresent();
    else if ((k === 'v' || k === 'V') && app.route !== 'editor') togglePerspective();
    else if (k === '0') app.board.fit();
    else if (k === '+' || k === '=') app.board.zoomAt(1.25);
    else if (k === '-' || k === '_') app.board.zoomAt(0.8);
    else if (k === '?') $('#dlg-help').showModal();
    else {
      const page = app.pages[app.route];
      handled = !!(page && page.key && page.key(e));
    }
    if (handled) e.preventDefault();
  });
}

/** The Settings dialog: how moves are written (see notation.js). */
function bindSettings() {
  const squares = $('#set-omit-squares'), boards = $('#set-omit-boards');
  const show = () => {
    const s = notationSettings();
    squares.checked = s.omitSourceSquares;
    boards.checked = s.omitSourceBoards;
    // The same move as the settings write it, where a board has one active board.
    const e = { san: '(0T2)Nf3', sanFull: '(0T2)Ng1f3', lone: true };
    $('#set-example').textContent = `Example: ${moveText(e)}`;
  };
  const anim = $('#set-animations'), drag = $('#set-drag'), flip = $('#set-autoflip'), linger = $('#set-linger'), coords = $('#set-coords');
  const showPrefs = () => {
    anim.checked = prefs.animations;
    flip.checked = prefs.autoFlip;
    linger.checked = prefs.lingeringMarks;
    coords.value = prefs.coords;
    drag.value = prefs.dragThreshold;
    $('#set-drag-value').textContent = `${prefs.dragThreshold} px`;
  };
  anim.onchange = () => setPref('animations', anim.checked);
  flip.onchange = () => setPref('autoFlip', flip.checked);
  linger.onchange = () => setPref('lingeringMarks', linger.checked);
  coords.onchange = () => setPref('coords', coords.value);
  drag.oninput = () => setPref('dragThreshold', drag.value);
  window.addEventListener('prefs-change', showPrefs);
  squares.onchange = () => setNotation('omitSourceSquares', squares.checked);
  boards.onchange = () => setNotation('omitSourceBoards', boards.checked);
  window.addEventListener('notation-change', show);
  return () => { show(); showPrefs(); $('#dlg-settings').showModal(); };
}

/** The published build (version.json, written by scripts/build_pages.sh): its commit, as a link. */
async function showBuild() {
  try {
    const r = await fetch('version.json', { cache: 'no-store' });
    if (!r.ok) return;
    const v = await r.json();
    app.build = v;
    setBuiltEngine(v.engine);
    const a = $('#build');
    a.textContent = v.sha.slice(0, 7);
    const when = v.date ? ' · ' + v.date.slice(0, 16).replace('T', ' ') : '';
    const engine = v.engine && v.engine.sha ? `\nEngine: Kairos ${[v.engine.version, v.engine.sha.slice(0, 7)].filter(Boolean).join(' · ')}` : '';
    a.title = `Build ${v.sha.slice(0, 7)}${when}${v.subject ? '\n' + v.subject : ''}${engine}`;
    if (v.url) a.href = v.url;
    a.classList.remove('hidden');
  } catch (e) { /* a local server has no build info */ }
}

/** The Rules page is static text; its contents links scroll to a section. */
function rulesPage() {
  document.querySelector('.rules-toc').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-sec]');
    if (!a) return;
    e.preventDefault();
    const el = document.getElementById('rules-' + a.dataset.sec);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  return { activate() { $('#rules').scrollTop = 0; } };
}

async function main() {
  bindSiteNav();
  bindDialogDismiss();
  sounds.init();
  app.board = new MultiverseView($('#board'));
  app.input = new MoveInput(app.board);
  app.board.onHover = (sq) => {
    const v = app.board.view;
    if (!sq || !v) { $('#coord-chip').textContent = ''; return; }
    const tl = v.timelines.find((t) => t.l === sq.l);
    $('#coord-chip').textContent = `L${tl ? tl.label : sq.l} T${sq.t}${sq.c ? 'b' : 'w'} · ${'abcdefgh'[sq.x]}${sq.y + 1}`;
  };
  $('#tool-fit').onclick = () => app.board.fit();
  $('#tool-present').onclick = () => app.board.goPresent();
  $('#tool-zoom-in').onclick = () => app.board.zoomAt(1.25);
  $('#tool-zoom-out').onclick = () => app.board.zoomAt(0.8);
  $('#tool-flip').onclick = () => {
    app.board.setFlipped(!app.board.flipped);
  };
  $('#tool-persp').onclick = () => togglePerspective();
  const showPersp = () => {
    const b = $('#tool-persp');
    b.setAttribute('aria-pressed', String(!!prefs.perspective));
    b.classList.toggle('on', !!prefs.perspective);
    b.title = boardViewTitle();
    b.setAttribute('aria-label', boardViewTitle());
  };
  window.addEventListener('prefs-change', showPersp);
  showPersp();
  initHeader({ themePref, setTheme, setBoard, openSettings: bindSettings(), openHelp: () => $('#dlg-help').showModal(),
    editProfile: () => openProfileEditor() });
  bindKeys();
  showBuild();
  // The Analysis tab, clicked while already on Analysis, starts over with a new board too.
  document.querySelector('.site-nav a[data-route="analysis"]').addEventListener('click', (e) => {
    // From a study the link just leaves it, and Back returns to it.
    if (!activatedPages.has('analysis') || (app.pages.analysis.study && app.pages.analysis.study.on)) return;
    e.preventDefault();
    app.pages.analysis.fresh();
    toast('New board');
    const rules = app.pages.analysis.rulesId;
    history.replaceState(null, '', rules ? `./analysis?rules=${encodeURIComponent(rules)}` : './analysis');
  });

  // The account first: back from a sign-in, it puts the address back (at once) before the
  // first route; the profile arrives when the server answers.
  initAccount().catch((e) => console.warn('account:', e));
  // Admins: the header's fair-play link and its count of open cases.
  account.onChange(() => refreshAdminBadge());
  setInterval(() => { if (!document.hidden) refreshAdminBadge(); }, 5 * 60 * 1000);
  app.server = await serverInfo();
  if (app.server) setBuiltEngine({ version: app.server.version, sha: app.server.engine, url: `https://github.com/FirePlank/5d-chess-engine/commit/${app.server.engine}` });
  app.pages = { studies: new StudiesPage(app), analysis: new Analysis(app), play: new Play(app), editor: new Editor(app), games: new Games(app), openings: new Openings(app), practice: new Practice(app), tutorial: new Tutorial(app), player: new PlayerPage(app), admin: new AdminPage(app), community: new CommunityPage(app), home: new Home(app), game: new OnlineGame(app), puzzles: new Puzzles(app), puzzlethemes: new PuzzleThemes(app), variants: new VariantsPage(app), rules: rulesPage() };
  // One page that fails to start must not take the others with it: the routing below is what
  // makes every link and button that changes the address work.
  for (const name of ['games', 'puzzlethemes', 'home']) {
    try {
      await app.pages[name].init();
    } catch (e) {
      console.error(`${name}:`, e);
      failedPages.add(name);
      reportCrash({ message: `${name} page: ${e.message || e}`, stage: 'start' }, { notify: false });
    }
  }
  initNav();
  window.addEventListener(ROUTE, route);
  route();
}

main();
window.kairosApp = app;
