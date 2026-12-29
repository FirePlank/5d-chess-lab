// The broadcast control panel (broadcast.html): the producer's side of a stream, in two tabs: Live
// (what is used during the stream) and Setup (the players, the event, the texts). It holds the
// scene, the players, the texts and the toggles and sends them to every overlay in its room
// (cast.js), shows a live preview of the overlay, runs the clocks for games played elsewhere,
// and can follow an online game of 5D Chess Lab itself: it rebuilds the game from the database,
// runs Kairos on every new position (three lines) and sends the board, the engine and the clocks.
//
// Several panels may share a room. Each takes over the settings the others send, and one that opens
// asks for them before it sends its own. The followed game, the clocks and the free camera belong to
// the panel that used them last (`mine`).
import {
  CastLink, castRoom, newRoom, validRoom, overlayUrl, SCENES, defaultCastState, mergeState, positionPacket, enginePacket,
} from './cast.js';
import { Rules, Engine, parseInfo, defaultEngineSettings } from './kairos.js';
import { sb, live, syncClock, serverNow, query, rowById } from './net.js';
import * as fairplay from './fairplay.js';
import { Studio } from './studio.js';
import { EngineSwitch, externalEngines, engineChoice, setEngineChoice, onEngineChoice } from './external-engine.js';
import { $, $$, el, toast, store, fmtScore, fmtClock } from './util.js';
import { isOver } from './game-status.js';

// ---------------------------------------------------------------- room and state
let room = castRoom();
{
  const q = new URLSearchParams(location.search).get('room');
  if (validRoom(q) && q !== room) {
    room = q;
    store('castRoom', room);
  }
}
let state = mergeState(defaultCastState(), store('castState'));
state.studio = false; // a variation is never left showing from an earlier session
// The first version's default accent (purple) gives way to the current one.
if (state.event.accent === '#7c5cff') state.event.accent = defaultCastState().event.accent;
let link = null;

function get(path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), state);
}
function set(path, value) {
  const keys = path.split('.');
  let o = state;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = value;
  changed();
}

let sendTimer = 0;
function changed() {
  store('castState', state);
  renderControls();
  if (!sendTimer) sendTimer = setTimeout(() => { sendTimer = 0; sendState(); }, 40);
}
function sendState() { if (link && settled) link.send('state', state); }

/** Which of the shared things this panel runs (else another panel of the room does). */
const mine = { clock: true, camera: true };
/** Whether this panel knows what the room shows: it says nothing before. */
let settled = false;
let settleTimer = 0;
const SETTLE_MS = 1200;
let remoteFollow = null; // {id, pos}: the online game another panel follows

function connect() {
  if (link) link.close();
  settled = false;
  remoteFollow = null;
  renderRoom(false);
  link = new CastLink(room, 'producer', onMessage);
  link.onSync = () => {
    renderRoom(true);
    if (settled) return sendAll();
    link.send('hello', {});
    settleSoon(SETTLE_MS);
  };
  // The other panels of this browser answer at once, the others once the channel is connected.
  link.send('hello', {});
  settleSoon(4000);
  $('#room-code').textContent = room;
  const url = overlayUrl(room);
  $('#overlay-url').value = url;
  $('#open-overlay').href = url;
  // The Analysis board opened from here casts to this room at once (also on another computer:
  // copy the link).
  $('#open-analysis').href = `./analysis#cast=${encodeURIComponent(room)}`;
  $('#preview-frame').src = url + '&preview=1';
}

function renderRoom(on) {
  $('#room-dot').classList.toggle('on', on);
  $('#room-text').textContent = on ? 'Connected' : 'Connecting…';
}

function settleSoon(ms) {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => settle(false), ms);
}

/** The room's settings are known: another panel's (`joined`), or there is none and ours count. */
function settle(joined) {
  clearTimeout(settleTimer);
  if (settled) return;
  settled = true;
  mine.clock = mine.camera = !joined;
  sendAll();
  // A refresh of the page goes on following its game, unless another panel took it over (its
  // `follow` message comes with its settings, before this).
  const was = store('castFollowing');
  if (was && was.room === room && !follow.id) setTimeout(() => { if (!remoteFollow && !follow.id && state.source === 'online') startFollow(was.id); }, joined ? 300 : 0);
}

/** Everything an overlay or a panel that just opened needs. */
function sendAll() {
  if (!settled) return;
  if (follow.id) link.send('follow', { id: follow.id });
  sendState();
  sendClock();
  if (follow.posPacket && follow.id) link.send('position', follow.posPacket);
  if (follow.engPacket && follow.id) link.send('engine', follow.engPacket);
  if (studio) studio.resend();
}

function onMessage(m) {
  const other = m.role === 'producer';
  if (m.type === 'hello') sendAll();
  else if (m.type === 'state' && other) adopt(m.data);
  else if (m.type === 'follow' && other) {
    const id = m.data && m.data.id;
    if (id) {
      remoteFollow = { id, pos: remoteFollow && remoteFollow.id === id ? remoteFollow.pos : null };
      if (follow.id) stopFollow();
    } else remoteFollow = null;
    renderFollow();
  } else if (m.type === 'clock' && other) {
    mine.clock = false;
    if (m.data && state.source === 'analysis') Object.assign(mc, { w: m.data.w, b: m.data.b, running: m.data.running, at: performance.now() });
  } else if (m.type === 'position' && other && m.data && m.data.src === 'online' && remoteFollow) {
    remoteFollow.pos = m.data;
    if (state.source === 'online') feedStudio();
    renderFollow();
  } else if (m.type === 'position' && m.data && m.data.src === 'analysis') {
    analysis.pos = m.data;
    analysis.at = Date.now();
    renderSourceStatus();
  } else if (m.type === 'camera' && m.data && m.data.src === 'analysis') {
    // The Analysis board moved by hand: the stream's camera follows it (Free).
    if (m.data.user && state.source === 'analysis' && state.camera.mode !== 'free') set('camera.mode', 'free');
  } else if (m.type === 'engine' && m.data && m.data.src === 'analysis') {
    analysis.eng = m.data;
    renderEngineLine();
  }
}

/** Another panel's settings. A change made here in the same moment goes out after it, and wins. */
function adopt(data) {
  if (sendTimer) return;
  const was = state;
  state = mergeState(defaultCastState(), data);
  if (state.camera.mode !== 'free' || was.camera.mode !== 'free') mine.camera = false;
  store('castState', state);
  if (was.studio && !state.studio && studio && studio.analysing) studio.backToLive();
  renderControls();
  if (was.source !== state.source) { feedStudio(); renderFollow(); }
  if (!settled) settle(true);
}

// ---------------------------------------------------------------- controls
function renderScenes() {
  const box = $('#scenes');
  box.replaceChildren(...SCENES.map(([key, label], i) => el('button', {
    class: 'scene-btn', type: 'button', dataset: { scene: key }, title: `Key ${i + 1} previews it`, onclick: () => ($('#prepare').checked ? prepareScene(key) : takeScene(key)),
  }, el('span', { text: label }), el('span', { class: 'k', text: String(i + 1) }))));
}

/** Show a scene in the panel's preview only. */
function prepareScene(key) { set('next', key === state.scene ? '' : key); }
/** Put a scene on stream. */
function takeScene(key) {
  if (!key) return;
  state.next = '';
  set('scene', key);
}

const PLAYER_FIELDS = [
  ['name', 'Name', ''],
  ['title', 'Title', 'GM, IM, …'],
  ['rating', 'Rating', '2100'],
  ['country', 'Country code', 'fi, us, …'],
  ['score', 'Match score', '2.5'],
  ['avatar', 'Photo URL', 'https://…'],
];
function renderPlayerForms() {
  for (const side of ['white', 'black']) {
    const fs = $(`#pf-${side}`);
    const legend = fs.querySelector('legend');
    const fields = PLAYER_FIELDS.map(([k, label, ph]) => el('label', {}, label, el('input', { dataset: { k: `${side}.${k}` }, placeholder: ph, spellcheck: 'false' })));
    fs.replaceChildren(legend, fields[0], el('div', { class: 'pair' }, fields[1], fields[2]), el('div', { class: 'pair' }, fields[3], fields[4]), fields[5]);
  }
}

function bindInputs() {
  for (const input of $$('[data-k]')) {
    const k = input.dataset.k;
    // Text goes on stream when it is finished (Enter, or leaving the field), never half typed.
    input.addEventListener('change', () => { input.classList.remove('unsent'); set(k, input.type === 'checkbox' ? input.checked : input.value); });
    if (input.tagName === 'INPUT' && !['checkbox', 'color'].includes(input.type)) {
      input.addEventListener('input', () => input.classList.toggle('unsent', input.value !== String(get(k) ?? '')));
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        input.value = get(k) ?? '';
        input.classList.remove('unsent');
      });
    }
    if (input.type === 'color') input.addEventListener('input', () => set(k, input.value));
  }
}

let countdownFor = null; // 'starting' or 'brb'

/** Show the state in the controls (not the field being typed in). */
function renderControls() {
  for (const input of $$('[data-k]')) {
    if (input.classList.contains('unsent')) continue; // being typed
    const v = get(input.dataset.k);
    if (input.type === 'checkbox') input.checked = !!v;
    else if (input.value !== String(v ?? '')) input.value = v ?? '';
  }
  for (const b of $$('.scene-btn')) {
    b.classList.toggle('on', b.dataset.scene === state.scene);
    b.classList.toggle('next', b.dataset.scene === state.next);
  }
  $('#next-bar').classList.toggle('hidden', !state.next);
  $('.preview-card').classList.toggle('previewing', !!state.next);
  $('#next-name').textContent = (SCENES.find(([k]) => k === state.next) || ['', ''])[1];
  // Starting soon and Break count down: beside the scenes while one of them shows.
  countdownFor = [state.next, state.scene].map((x) => ({ starting: 'starting', break: 'brb' }[x])).find(Boolean) || null;
  $('#countdown').classList.toggle('hidden', !countdownFor);
  segOn('#source-seg', state.source);
  segOn('#lines-seg', String(state.show.lines));
  segOn('#cam-seg', state.camera.mode);
  if (studio) studio.board.setFlipped(!!state.camera.flip);
  if (state.studio) $('#studio-live').disabled = false; // also another panel's variation
  segOn('#outcome-seg', state.result.outcome);
  $('#src-online').classList.toggle('hidden', state.source !== 'online');
  $('#src-analysis').classList.toggle('hidden', state.source !== 'analysis');
  // The studio board is for an online game; the Analysis board is its own studio.
  $('#studio-card').classList.toggle('hidden', state.source !== 'online');
  // In Free mode the camera is the board the caster moves: on the Analysis board, these
  // buttons have nothing to move here.
  for (const b of $$('[data-cam]')) b.disabled = state.camera.mode === 'free' && state.source === 'analysis';
  const rt = $('#result-toggle');
  rt.textContent = state.result.show ? 'Hide result' : 'Show result';
  rt.classList.toggle('live', state.result.show);
  rt.disabled = !state.result.outcome;
  const { outcome, added } = state.result, rs = $('#result-score');
  rs.textContent = added && added === outcome ? 'Take back from score' : added ? 'Correct the score' : 'Add to match score';
  rs.disabled = !outcome;
  renderVersus();
  document.documentElement.style.setProperty('--accent', state.event.accent || '#3692e7');
  applyBoardLook();
  renderEngineLine();
}

function segOn(sel, v) {
  for (const b of $$(`${sel} button`)) b.classList.toggle('on', b.dataset.v === v);
}
function bindSeg(sel, fn) {
  for (const b of $$(`${sel} button`)) b.addEventListener('click', () => fn(b.dataset.v));
}

function bindControls() {
  bindSeg('#source-seg', (v) => {
    if (v === state.source) return;
    if (studio) studio.backToLive();
    set('source', v);
    sendClock();
    feedStudio();
    renderFollow();
  });
  bindSeg('#lines-seg', (v) => set('show.lines', +v));
  bindSeg('#cam-seg', (v) => { mine.camera = true; set('camera.mode', v); if (studio) studio.modeChanged(v); });
  bindSeg('#outcome-seg', (v) => set('result.outcome', v));
  for (const b of $$('[data-cam]')) {
    b.addEventListener('click', () => {
      // In Free mode the studio board moves and the stream's camera follows it.
      if (studio) studio.cameraAction(b.dataset.cam);
      if (state.camera.mode === 'free') return;
      state.camera.action = b.dataset.cam;
      state.camera.nonce = (state.camera.nonce | 0) + 1;
      changed();
    });
  }
  $('#result-toggle').onclick = () => set('result.show', !state.result.show);
  $('#result-score').onclick = () => {
    const { outcome, added } = state.result;
    if (added) addScore(added, -1);
    if (added !== outcome) addScore(outcome, 1);
    state.result.added = added === outcome ? '' : outcome;
    changed();
  };
  $('#swap').onclick = () => { swapPlayers(); changed(); };
  $('#next-game').onclick = nextGame;
  $('#next-take').onclick = () => takeScene(state.next);
  $('#next-cancel').onclick = () => set('next', '');
  $('#prepare').checked = !!store('castPrepare');
  $('#prepare').onchange = () => store('castPrepare', $('#prepare').checked);
  for (const b of $$('#tabs button')) b.onclick = () => showTab(b.dataset.v);
  showTab(store('castTab') === 'setup' ? 'setup' : 'live');
  $('#copy-url').onclick = $('#copy-url2').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('#overlay-url').value);
      toast('Copied. Paste it into a Browser source in OBS (1920 × 1080)');
    } catch (e) {
      showTab('setup');
      $('#overlay-url').select();
      toast('Press Ctrl+C to copy the link');
    }
  };
  $('#room-menu').onclick = () => {
    const v = prompt('Join another room: paste its code (for a second producer on another computer).\nLeave empty for a brand-new room.\n\nChanging the room changes the overlay URL: update OBS afterwards.', '');
    if (v === null) return;
    const code = v.trim();
    if (code && !validRoom(code)) return toast('A room code is 6 to 32 letters and digits', { error: true });
    room = code || newRoom();
    store('castRoom', room);
    connect();
  };
  $('#cd-go').onclick = () => countdownFor && set(`${countdownFor}.until`, Date.now() + Math.max(0, +$('#cd-min').value || 0) * 60000);
  $('#cd-clear').onclick = () => countdownFor && set(`${countdownFor}.until`, 0);
  $('#studio-back').onclick = () => studio && studio.back();
  $('#studio-live').onclick = backToLive;
  // Keys: 1-5 preview a scene and Enter puts it on stream, E the engine, L back to live; on the studio board F or Enter submits,
  // Escape clears and Backspace takes back a move (or, with none, the last action).
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const n = Number(e.key);
    if (n >= 1 && n <= SCENES.length) { prepareScene(SCENES[n - 1][0]); e.preventDefault(); }
    else if (e.key === 'e' || e.key === 'E') { set('show.engine', !state.show.engine); e.preventDefault(); }
    else if (state.next && e.key === 'Enter' && !(studio && studio.input.active)) { takeScene(state.next); e.preventDefault(); }
    else if (state.next && e.key === 'Escape') { set('next', ''); e.preventDefault(); }
    else if (e.key === 'l' || e.key === 'L') { backToLive(); e.preventDefault(); }
    else if (!studio) return;
    else if ((e.key === 'Enter' || e.key === 'f' || e.key === 'F') && studio.input.active) { studio.input.submit(); e.preventDefault(); }
    else if (e.key === 'Escape' && studio.input.active) { studio.input.clear(); e.preventDefault(); }
    else if (e.key === 'Backspace' && studio.input.active) { studio.input.undo(); e.preventDefault(); }
    else if (e.key === 'Backspace' && studio.analysing) { studio.back(); e.preventDefault(); }
  });
}

function showTab(v) {
  store('castTab', v);
  for (const b of $$('#tabs button')) { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-selected', String(b.dataset.v === v)); }
  $('#tab-live').classList.toggle('hidden', v !== 'live');
  $('#tab-setup').classList.toggle('hidden', v !== 'setup');
  if (v === 'live' && link && !follow.id && !remoteFollow) loadGames();
}

/** Leave the variation shown, this panel's or another's. */
function backToLive() {
  if (studio && (studio.analysing || studio.input.active)) studio.backToLive();
  else if (state.studio) set('studio', false);
}

// ---------------------------------------------------------------- the match: players, score, next game
const scoreOf = (s) => { const v = parseFloat(String(s || '0').replace('½', '.5').replace(',', '.')); return Number.isFinite(v) ? v : 0; };
function addScore(outcome, sign) {
  const add = { '1-0': [1, 0], '0-1': [0, 1], '1/2': [0.5, 0.5] }[outcome];
  if (!add) return;
  ['white', 'black'].forEach((side, i) => { state[side].score = String(Math.max(0, Math.round((scoreOf(state[side].score) + sign * add[i]) * 2) / 2)); });
}

/** The players change colours with all that is theirs; the last result was by colour, so it is done with. */
function swapPlayers() {
  [state.white, state.black] = [state.black, state.white];
  Object.assign(state.result, { show: false, outcome: '', reason: '', added: '' });
}

const sameName = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
const unnamed = (p, side) => !p.name || sameName(p.name, side);

/**
 * The followed game's players: whoever was here already keeps the flag, title, photo and score,
 * on whichever side they play now; someone new starts without the last player's.
 */
function seatPlayers(names, ratings) {
  const before = JSON.stringify([state.white, state.black]);
  const [w, b] = [state.white, state.black];
  const known = store('castPlayers') || {};
  const seat = (name, own, other, side) => {
    if (sameName(own.name, name)) return own;
    if (sameName(other.name, name)) return other;
    if (unnamed(own, side)) return { ...own, name };
    const k = known[name.toLowerCase()] || {};
    return { ...defaultCastState().white, name, title: k.title || '', country: k.country || '', avatar: k.avatar || '' };
  };
  const next = [seat(names[0], w, b, 'White'), seat(names[1], b, w, 'Black')];
  // Both the same person on paper (two anonymous players): each keeps a card.
  if (next[0] === next[1]) next[1] = { ...next[1] };
  next.forEach((p, i) => { if (ratings[i]) p.rating = ratings[i]; });
  [state.white, state.black] = next;
  if (JSON.stringify(next) !== before) changed();
}

/** Remember each player's details, for when they are back in a later round. */
function rememberPlayers() {
  const known = store('castPlayers') || {};
  for (const side of ['white', 'black']) {
    const { name, title, country, avatar } = state[side];
    if (!unnamed(state[side], side) && (title || country || avatar)) { delete known[name.toLowerCase()]; known[name.toLowerCase()] = { title, country, avatar }; }
  }
  store('castPlayers', Object.fromEntries(Object.entries(known).slice(-200)));
}

/** Ready for the next game: no result on stream, and the colours change (an online game brings its own). */
function nextGame() {
  rememberPlayers();
  backToLive();
  if (state.source === 'online') {
    endFollow();
    Object.assign(state.result, { show: false, outcome: '', reason: '', added: '' });
    loadGames();
    toast('Pick the next game: the players keep their details and score');
  } else {
    swapPlayers();
    mine.clock = true;
    mc.w = parseTime($('#mc-w').value) ?? 600000;
    mc.b = parseTime($('#mc-b').value) ?? 600000;
    mc.running = null;
    sendClock();
    toast('Colours swapped, result cleared, clocks reset');
  }
  changed();
}

function renderVersus() {
  const side = (k) => el('div', { class: 'vs-side' }, el('span', { class: `pside ${k[0]}` }), el('span', { class: 'vs-name', text: state[k].name || (k === 'white' ? 'White' : 'Black') }), el('b', { text: state[k].score || '' }));
  $('#versus').replaceChildren(side('white'), side('black'));
}

// ---------------------------------------------------------------- the games being played
let gamesTimer = 0;
async function loadGames() {
  clearTimeout(gamesTimer);
  // The list is only shown while no game is followed; it stays fresh while it is on screen.
  gamesTimer = setTimeout(() => { if (!document.hidden && $('#games').offsetParent) loadGames(); else gamesTimer = setTimeout(loadGames, 20000); }, 20000);
  const c = sb();
  if (!c || !$('#games').offsetParent) return;
  const { data, error } = await c.from('live_games')
    .select('id,white_name,black_name,white_rating,black_rating,engine_color,engine_level,private,result,ply')
    .is('result', null).order('updated_at', { ascending: false }).limit(50);
  const box = $('#games');
  if (error) return box.replaceChildren(el('p', { class: 'muted', text: 'The games could not be loaded.' }));
  const who = (g, side) => (g.engine_color === side ? 'Kairos' : (side === 1 ? g.white_name : g.black_name) || 'Anonymous');
  const rating = (r) => (r == null ? '' : ` ${Math.trunc(r)}`);
  // A game between the players on the cards first, then people against people.
  const here = [state.white.name, state.black.name];
  const rank = (g) => (here.filter((n) => sameName(n, who(g, 1)) || sameName(n, who(g, 2))).length * -2) + (g.engine_color == null ? 0 : 1);
  const games = (data || []).filter((g) => !g.private && !g.result).sort((a, b) => rank(a) - rank(b));
  box.replaceChildren(...(games.length ? games.slice(0, 20).map((g) => el('button', { type: 'button', class: 'game-row', onclick: () => startFollow(g.id) },
    el('span', { class: 'gr-names' }, el('b', { text: who(g, 1) }), el('i', { text: rating(g.white_rating) }), ' – ', el('b', { text: who(g, 2) }), el('i', { text: rating(g.black_rating) })),
    el('span', { class: 'gr-ply', text: `move ${Math.floor(g.ply / 2) + 1}` }))) : [el('p', { class: 'muted', text: 'No public games right now.' })]));
}

// ---------------------------------------------------------------- the Analysis board's cast
const analysis = { pos: null, eng: null, at: 0 };

function renderSourceStatus() {
  const s = $('#analysis-status');
  const p = analysis.pos;
  if (!p) return;
  const t = new Date(analysis.at).toLocaleTimeString();
  s.className = 'status ok';
  s.textContent = `Connected · move ${p.next ? p.next.num : p.turn}, ${p.toMove === 'w' ? 'White' : 'Black'} to move` + (p.last ? ` · last ${p.last.text}` : '') + ` · ${t}`;
}

// ---------------------------------------------------------------- the engine choice
let shared = null;

function renderEnginePick() {
  const pick = $('#engine-pick');
  const choice = engineChoice();
  pick.replaceChildren(
    el('option', { value: 'browser', text: 'Kairos in the browser' }),
    ...externalEngines().map((e) => el('option', { value: e.id, text: e.name })),
  );
  pick.value = choice;
  const chosen = shared && shared.chosen;
  const st = $('#engine-state');
  if (choice === 'browser' || !chosen) {
    st.replaceChildren();
    st.className = 'engine-state';
  } else if (chosen.online) {
    st.replaceChildren(el('i', { class: 'native-tag', text: 'Native' }), ` ${chosen.threads} threads`);
    st.className = 'engine-state ok';
    st.title = 'Kairos runs natively on the desktop app: every core and the CPU\'s own instructions';
  } else {
    st.textContent = 'App not running · browser engine meanwhile';
    st.className = 'engine-state warn';
    st.title = 'Open the 5D Chess Lab Engine app; the panel switches to it as soon as it connects';
  }
  $('#engine-help').classList.toggle('hidden', externalEngines().length > 0);
}

/** The engine changed: the followed game's position is searched again with it. */
function engineSwitched() {
  follow.pvSet = null;
  if (follow.id && follow.view && follow.engine && !follow.finished) startSearch();
}

function initEnginePick() {
  $('#engine-pick').onchange = () => setEngineChoice($('#engine-pick').value);
  onEngineChoice(() => { renderEnginePick(); if (!shared) sharedEngine(); });
  renderEnginePick();
  // An external engine joins its channel now, so the panel shows whether the app is running.
  if (engineChoice() !== 'browser') sharedEngine().then((e) => e.start());
}

function engineName() {
  const ext = shared && shared.external;
  return ext ? ext.info.name : 'Kairos in the browser';
}

function renderEngineLine() {
  const e = state.source === 'online' ? follow.engPacket : analysis.eng;
  const box = $('#engine-line');
  if (!e || !e.score) { box.textContent = ''; return; }
  const native = state.source === 'online' ? !!(shared && shared.external) : !!e.native;
  box.replaceChildren(...(native ? [el('i', { class: 'native-tag', text: 'Native' }), ' '] : []),
    state.source === 'online' ? engineName() + ' ' : 'Analysis board ', el('b', { text: fmtScore(e.score) }), ` · depth ${e.depth}`,
    e.lines[0] ? ` · best ${e.lines[0].moves[0] || ''}` : '', state.show.engine ? '' : ' · hidden on stream');
}

// ---------------------------------------------------------------- following an online game
const TERMINATION = {
  checkmate: 'by checkmate', time: 'on time', resignation: 'by resignation', disconnect: 'by abandonment',
  abandonment: 'by abandonment', stalemate: 'by stalemate', repetition: 'by repetition', agreement: 'by agreement', exiled: 'by exile',
};

const follow = {
  id: null, rules: null, engine: null, row: null, finished: false,
  start: null, lans: [], tree: null, node: 0, view: null,
  posPacket: null, engPacket: null, searchId: null, pvSet: null, off: null, resultShown: false, sendTimer: 0,
};

function parseGameId(text) {
  const t = (text || '').trim();
  const m = /\/(?:game|analysis)(?:\?|%2F|\/)+([A-Za-z0-9_-]+)/i.exec(t) || /^([A-Za-z0-9_-]{4,64})$/.exec(t);
  return m ? m[1] : null;
}

function followStatus(text, cls = '') {
  const s = $('#follow-status');
  s.className = 'status' + (cls ? ' ' + cls : '');
  s.textContent = text;
}

/** What this panel follows, or another one of the room. */
function renderFollow() {
  const other = !follow.id && remoteFollow;
  $('#follow-btn').textContent = follow.id ? 'Stop' : 'Follow';
  $('#game-picker').classList.toggle('hidden', !!follow.id || !!other);
  if (other) {
    const p = other.pos;
    followStatus(`Another panel follows ${other.id}` + (p ? ` · move ${p.next.num}, ${p.toMove === 'b' ? 'Black' : 'White'} to move` : ''), 'ok');
  } else if (!follow.id) followStatus('Not following a game.');
  if (!follow.id && !other) loadGames();
}

/** Stop following for good: also after a refresh, and in the other panels. */
function endFollow() {
  store('castFollowing', null);
  stopFollow();
  remoteFollow = null;
  link.send('follow', { id: null });
  renderFollow();
}

async function startFollow(gameId = null) {
  const id = gameId || parseGameId($('#follow-id').value);
  if (!id) return toast('Paste a game link (…/game/<id>) or its id', { error: true });
  rememberPlayers();
  stopFollow();
  // Another game than the last: its result is not up yet.
  const last = store('castLastGame');
  if (last !== id) Object.assign(state.result, { show: false, outcome: '', reason: '', added: '' });
  store('castLastGame', id);
  store('castFollowing', { id, room });
  $('#follow-id').value = id;
  remoteFollow = null;
  mine.clock = true;
  if (state.source !== 'online') state.source = 'online';
  changed();
  link.send('follow', { id });
  follow.id = id;
  renderFollow();
  followStatus('Connecting…');
  try {
    if (!follow.rules) follow.rules = await Rules.create();
    follow.engine = await sharedEngine();
  } catch (e) {
    followStatus('The engine could not start: ' + e.message, 'err');
    return;
  }
  if (follow.id !== id) return;
  syncClock();
  const c = sb();
  if (!c) return followStatus('Could not reach 5D Chess Lab’s server.', 'err');
  const { data } = await rowById('live_games', id);
  if (follow.id !== id) return;
  if (data) {
    applyRow(data);
    follow.off = live(`castgame-${id}-${room}`, {
      table: 'live_games', filter: `id=eq.${id}`, topic: data.private ? undefined : `live:${id}`,
      onChange: (p) => { if (follow.id === id) (p.eventType === 'DELETE' ? loadRecord(id) : applyRow(p.new)); },
      onSync: () => refetch(id),
    });
  } else {
    await loadRecord(id);
  }
}

async function refetch(id) {
  const { data } = await rowById('live_games', id);
  if (follow.id !== id) return;
  if (data) {
    if (follow.row && ((follow.row.result && !data.result) || data.ply < follow.row.ply)) return;
    applyRow(data);
  } else loadRecord(id);
}

/** The finished game's record (the live row goes once both players leave). */
async function loadRecord(id) {
  const { data } = await rowById('games', id);
  if (follow.id !== id) return;
  if (!data) return followStatus('No game with that id.', 'err');
  follow.finished = true;
  applyRow({ ...data, color_ticking: null });
}

function stopFollow() {
  if (follow.off) follow.off();
  follow.off = null;
  follow.id = null;
  follow.row = null;
  follow.finished = false;
  follow.start = null;
  follow.lans = [];
  follow.resultShown = false;
  if (follow.engine && !(studio && studio.analysing)) follow.engine.stop(); // (the studio's search goes on)
  follow.searchId = null;
  follow.posPacket = null;
  follow.engPacket = null;
  renderFollow();
}

function applyRow(row) {
  const prevRow = follow.row;
  follow.row = row;
  const rules = follow.rules;
  const lans = (row.moves || []).map((m) => m.lan);
  const prefix = follow.start === row.position && follow.lans.length <= lans.length && follow.lans.every((m, i) => m === lans[i]);
  let moved = false;
  try {
    if (!prefix || !follow.tree) {
      const r = rules.call({ cmd: 'new', position: row.position });
      follow.tree = r.tree;
      follow.start = row.position;
      follow.lans = [];
      follow.node = 0;
      moved = true;
    }
    for (let i = follow.lans.length; i < lans.length; i++) {
      const p = rules.call({ cmd: 'play', node: follow.node, lan: lans[i] });
      follow.tree = p.tree;
      follow.node = p.node;
      follow.lans.push(lans[i]);
      moved = true;
    }
  } catch (e) {
    followStatus('Could not read the game: ' + e.message, 'err');
    return;
  }
  // Names and ratings.
  if ($('#auto-names').checked) {
    const name = (side) => {
      if (row.engine_color === side) return `Kairos${row.engine_level && row.engine_level < 8 ? ` L${row.engine_level}` : ''}`;
      return (side === 1 ? row.white_name : row.black_name) || (side === 1 ? 'White' : 'Black');
    };
    const rating = (side) => { const r = side === 1 ? row.white_rating : row.black_rating; return r == null ? '' : String(Math.trunc(r)); };
    seatPlayers([name(1), name(2)], [rating(1), rating(2)]);
  }
  if (moved) {
    let variant = null;
    try { variant = rules.call({ cmd: 'variant', position: row.position }).variant; } catch (e) { /* custom */ }
    if (variant === 'Standard - Turn Zero') variant = 'Turn Zero';
    follow.posPacket = positionPacket(rules, follow.tree, follow.node, { src: 'online', variant, recent: 16 });
    follow.view = follow.posPacket.view;
    // Board views and available engine output are distinct client reports.
    if (!row.result && row.engine_color == null && fairplay.fairplayStart(row.variant)) {
      fairplay.analysing(follow.view);
      fairplay.reportAnalysis(follow.view, (key, fp) => query('fairplay_seen', { p_key: key, p_fp: fp }));
    }
    link.send('position', follow.posPacket);
    if (state.source === 'online') feedStudio();
    // While a variation is shown, Kairos analyses it (the game's search resumes after).
    if (!state.studio) startSearch();
  }
  // The result.
  if (row.result && row.result !== '*' && (!prevRow || !prevRow.result || !follow.resultShown)) {
    if ($('#auto-result').checked && !follow.resultShown && (prevRow || !follow.finished)) {
      state.result.outcome = row.result === '1/2-1/2' ? '1/2' : row.result;
      state.result.reason = TERMINATION[row.termination] || row.termination || '';
      state.result.show = true;
      changed();
    }
    follow.resultShown = true;
  }
  sendClock();
  const p = follow.posPacket;
  const over = row.result ? ` · finished ${row.result.replace('1/2-1/2', '½–½')}` : ' · live';
  followStatus(`Following ${follow.id}${over} · move ${p && p.next ? p.next.num : 1}, ${p && p.toMove === 'b' ? 'Black' : 'White'} to move`, 'ok');
}

function startSearch() {
  const v = follow.view;
  follow.pvSet = null;
  follow.engPacket = null;
  if (!v || isOver(v)) {
    follow.engine.stop();
    follow.searchId = null;
    follow.engPacket = { src: 'online', key: v ? v.position : null, depth: 0, score: null, lines: [], arrows: [] };
    link.send('engine', follow.engPacket);
    renderEngineLine();
    return;
  }
  follow.engine.search({ position: v.position, depth: 64, movetime: 86_400_000, multiPV: 3 }).catch((e) => followStatus('Engine: ' + e.message, 'err'));
  follow.searchId = follow.engine.reqId;
}

function onEngine(m) {
  if (m.id == null || m.id !== follow.searchId) return;
  if (m.type === 'error') { followStatus('Engine: ' + m.message, 'err'); return; }
  if (m.type !== 'info') return;
  const blackToMove = !!follow.view.player;
  const info = parseInfo(m.line, blackToMove);
  if (info.depth == null || (info.cp == null && info.mate == null) || !info.pv) return;
  const k = info.multipv || 1;
  if (k === 1) {
    if (follow.pvSet) publishEngine(follow.pvSet);
    follow.pvSet = { ...info, lines: [info] };
  } else if (follow.pvSet && follow.pvSet.depth === info.depth && k <= 3) {
    follow.pvSet.lines[k - 1] = info;
  }
  if (follow.pvSet && follow.pvSet.lines.filter(Boolean).length >= 3) publishEngine(follow.pvSet);
  else if (!follow.engPacket) publishEngine(follow.pvSet);
}

function publishEngine(set) {
  if (!set || !follow.view) return;
  if (!follow.engPacket && !follow.row?.result) {
    fairplay.reportAnalysis(follow.view, (key, fp) => query('fairplay_seen', {p_key:key,p_fp:fp,p_result:true}), true);
  }
  follow.engPacket = enginePacket(follow.rules, follow.node, set, { src: 'online', key: follow.view.position, player: follow.view.player });
  if (!follow.sendTimer) {
    follow.sendTimer = setTimeout(() => {
      follow.sendTimer = 0;
      if (follow.engPacket) link.send('engine', follow.engPacket);
      renderEngineLine();
    }, 300);
  }
}

/** A side's time on the online game's clock now: {ms, delayLeft}. */
function onlineTime(side) {
  const r = follow.row;
  let ms = side === 1 ? r.white_ms : r.black_ms;
  let delayLeft = 0;
  if (ms == null) return { ms: null, delayLeft };
  if (r.color_ticking === side && !r.result && r.turn_started_at) {
    const elapsed = serverNow() - Date.parse(r.turn_started_at);
    delayLeft = Math.max(0, (r.turn_delay_ms || 0) - elapsed);
    ms -= Math.max(0, elapsed - (r.turn_delay_ms || 0));
  }
  return { ms: Math.max(0, ms), delayLeft };
}

// ---------------------------------------------------------------- clocks
// The manual clocks (games played elsewhere): each side's time when it last stopped, and the
// side running since `at`.
const mc = { w: 600000, b: 600000, running: null, at: 0, ...(store('castClock') || {}), running: null };

function mcNow(side) {
  const ms = mc[side];
  return mc.running === side ? Math.max(0, ms - (performance.now() - mc.at)) : ms;
}
function mcCommit() {
  if (mc.running) mc[mc.running] = mcNow(mc.running);
  mc.at = performance.now();
}
function mcRun(side) {
  mine.clock = true;
  mcCommit();
  mc.running = side;
  store('castClock', { w: mc.w, b: mc.b });
  sendClock();
}
function parseTime(s) {
  const parts = String(s).trim().split(':').map(Number);
  if (!parts.length || parts.some((x) => !Number.isFinite(x))) return null;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  if (parts.length === 1) sec *= 60; // a bare number is minutes
  return Math.round(sec * 1000);
}

function sendClock() {
  if (!link || !settled || !mine.clock) return;
  let data;
  if (state.source === 'online' && follow.row) {
    const r = follow.row;
    if (r.white_ms == null && r.black_ms == null) data = null;
    else {
      const w = onlineTime(1), b = onlineTime(2);
      const running = r.result ? null : r.color_ticking === 1 ? 'w' : r.color_ticking === 2 ? 'b' : null;
      data = { w: w.ms, b: b.ms, running, delayLeft: running === 'w' ? w.delayLeft : running === 'b' ? b.delayLeft : 0 };
    }
  } else if (state.source === 'analysis') {
    data = { w: mcNow('w'), b: mcNow('b'), running: mc.running, delayLeft: 0 };
  } else data = null;
  link.send('clock', data);
}

function bindClock() {
  $('#mc-set').onclick = () => {
    const w = parseTime($('#mc-w').value), b = parseTime($('#mc-b').value);
    if (w == null || b == null) return toast('Times like 10:00 or 1:30:00', { error: true });
    mine.clock = true;
    mc.w = w; mc.b = b; mc.at = performance.now();
    store('castClock', { w, b });
    sendClock();
  };
  $('#mc-white').onclick = () => mcRun('w');
  $('#mc-black').onclick = () => mcRun('b');
  $('#mc-pause').onclick = () => mcRun(null);
  $('#mc-w').value = fmtClock(mc.w);
  $('#mc-b').value = fmtClock(mc.b);
  setInterval(() => {
    const st = $('#mc-status');
    st.textContent = state.source === 'online' && follow.row
      ? 'Showing the online game’s clocks.'
      : `White ${fmtClock(mcNow('w'))} · Black ${fmtClock(mcNow('b'))}` + (mc.running ? ` · ${mc.running === 'w' ? 'White' : 'Black'}’s clock runs` : ' · paused');
    $('#manual-clock').querySelectorAll('button, input').forEach((x) => { x.disabled = state.source === 'online' && !!follow.row; });
  }, 250);
  // Overlays run the clocks themselves between updates; a fresh reading every few seconds keeps them true.
  setInterval(sendClock, 3000);
}

// ---------------------------------------------------------------- one engine for the panel
// The online game and the studio's variations share one Kairos (a search stops the other's).
let engineP = null;
function sharedEngine() {
  if (!engineP) {
    engineP = Promise.resolve().then(() => {
      const def = defaultEngineSettings();
      // The browser's engine, or the external engine chosen here or on the Analysis board.
      const e = new EngineSwitch(new Engine({ threads: def.threads, hashMb: 128 }), { fallback: true });
      e.on((m) => {
        if (m.type === 'status' || m.type === 'switch') {
          renderEnginePick();
          if (m.type === 'switch') engineSwitched();
          return;
        }
        if (!(studio && studio.onEngine(m))) onEngine(m);
      });
      shared = e;
      return e;
    });
  }
  return engineP;
}

// ---------------------------------------------------------------- the studio board
let studio = null;

/** The board look the stream shows, also on the studio board. */
function applyBoardLook() {
  const root = document.documentElement;
  const b = state.event.board || 'brown';
  const [boardName, classic] = b === 'classic-dark' ? ['classic', 'dark'] : [b, b === 'classic' ? 'light' : ''];
  if (root.dataset.board === boardName && (root.dataset.classic || '') === classic) return;
  root.dataset.board = boardName;
  if (classic) root.dataset.classic = classic;
  else delete root.dataset.classic;
  if (studio) studio.board.readColors();
}

/** The active source's game, to the studio board. */
function feedStudio() {
  if (studio) studio.setLive(state.source === 'online' ? follow.posPacket || (remoteFollow && remoteFollow.pos) || null : null);
}

function startStudio() {
  studio = new Studio({
    send: (type, data) => {
      if(link) link.send(type,data);
    },
    // (Another panel's free camera is not this board's to move.)
    camera: () => (mine.camera || state.camera.mode !== 'free' ? state.camera : { ...state.camera, mode: 'other' }),
    goFree: () => {
      if (state.camera.mode === 'free' && mine.camera) return;
      mine.camera = true;
      set('camera.mode', 'free');
      studio.modeChanged('free');
    },
    engine: sharedEngine,
    onAnalysis: (on) => {
      if (state.studio === on) return;
      set('studio', on);
      // Back to the game: Kairos analyses it again.
      if (!on && state.source === 'online' && follow.id && follow.view && follow.engine) startSearch();
    },
    // Fair play, as for the followed game (applyRow): a position analysed here is reported.
    report: (view, result = false) => {
      fairplay.analysing(view);
      fairplay.reportAnalysis(view, (key, fp) => query('fairplay_seen', { p_key: key, p_fp: fp, p_result: result }), result);
    },
  });
  studio.board.setFlipped(!!state.camera.flip);
  studio.init().then(feedStudio).catch((e) => { $('#studio-status').textContent = 'The studio board could not start: ' + e.message; });
}

// ---------------------------------------------------------------- start
renderScenes();
renderPlayerForms();
bindInputs();
bindControls();
bindClock();
$('#follow-btn').onclick = () => (follow.id ? endFollow() : startFollow());
$('#games-refresh').onclick = () => loadGames();
$('#follow-id').addEventListener('keydown', (e) => { if (e.key === 'Enter') startFollow(); });
startStudio();
renderControls();
connect();
renderFollow();

initEnginePick();
