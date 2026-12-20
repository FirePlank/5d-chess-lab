// The broadcast control panel (broadcast.html): the producer's side of a stream. It holds the
// scene, the players, the texts and the toggles and sends them to every overlay in its room
// (cast.js), shows a live preview of the overlay, runs the clocks for games played elsewhere,
// and can follow an online game of 5D Chess Lab itself: it rebuilds the game from the database,
// runs Kairos on every new position (three lines) and sends the board, the engine and the clocks.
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
function sendState() { if (link) link.send('state', state); }

function connect() {
  if (link) link.close();
  $('#room-dot').classList.remove('on');
  link = new CastLink(room, 'producer', onMessage);
  link.onSync = () => {
    $('#room-dot').classList.add('on');
    $('#room-dot').title = 'Connected: overlays on any machine get your changes';
    sendAll();
  };
  $('#room-code').textContent = room;
  const url = overlayUrl(room);
  $('#overlay-url').value = url;
  $('#open-overlay').href = url;
  // The Analysis board opened from here casts to this room at once (also on another computer:
  // copy the link).
  $('#open-analysis').href = `./#/analysis?cast=${encodeURIComponent(room)}`;
  $('#preview-frame').src = url + '&preview=1';
  sendAll();
}

/** Everything an overlay that just opened needs. */
function sendAll() {
  sendState();
  sendClock();
  if (follow.posPacket) link.send('position', follow.posPacket);
  if (follow.engPacket && !suppressLiveAnalysis()) link.send('engine', follow.engPacket);
  if (studio) studio.resend();
}

function onMessage(m) {
  if (m.type === 'hello') sendAll();
  else if (m.type === 'position' && m.data && m.data.src === 'analysis') {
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

// ---------------------------------------------------------------- controls
function renderScenes() {
  const box = $('#scenes');
  box.replaceChildren(...SCENES.map(([key, label], i) => el('button', {
    class: 'scene-btn', type: 'button', dataset: { scene: key }, onclick: () => set('scene', key),
  }, el('span', { text: label }), el('span', { class: 'k', text: String(i + 1) }))));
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
    const ev = input.type === 'checkbox' || input.tagName === 'SELECT' || input.type === 'color' ? 'change' : 'input';
    input.addEventListener(ev, () => set(k, input.type === 'checkbox' ? input.checked : input.value));
    if (input.type === 'color') input.addEventListener('input', () => set(k, input.value));
  }
}

/** Show the state in the controls (not the field being typed in). */
function renderControls() {
  for (const input of $$('[data-k]')) {
    if (input === document.activeElement && input.type !== 'checkbox') continue;
    const v = get(input.dataset.k);
    if (input.type === 'checkbox') input.checked = !!v;
    else if (input.value !== String(v ?? '')) input.value = v ?? '';
  }
  for (const b of $$('.scene-btn')) b.classList.toggle('on', b.dataset.scene === state.scene);
  segOn('#source-seg', state.source);
  segOn('#lines-seg', String(state.show.lines));
  segOn('#cam-seg', state.camera.mode);
  if (studio) studio.board.setFlipped(!!state.camera.flip);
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
  });
  bindSeg('#lines-seg', (v) => set('show.lines', +v));
  bindSeg('#cam-seg', (v) => { set('camera.mode', v); if (studio) studio.modeChanged(v); });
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
    const add = { '1-0': [1, 0], '0-1': [0, 1], '1/2': [0.5, 0.5] }[state.result.outcome];
    const num = (s) => { const v = parseFloat(String(s || '0').replace('½', '.5').replace(',', '.')); return Number.isFinite(v) ? v : 0; };
    const fmt = (v) => String(Math.round(v * 2) / 2);
    state.white.score = fmt(num(state.white.score) + add[0]);
    state.black.score = fmt(num(state.black.score) + add[1]);
    changed();
    toast(`Match score ${state.white.score} – ${state.black.score}`);
  };
  $('#swap').onclick = () => {
    [state.white, state.black] = [state.black, state.white];
    changed();
  };
  $('#copy-url').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('#overlay-url').value);
      toast('Overlay URL copied: paste it into an OBS Browser source (1920 × 1080)');
    } catch (e) {
      $('#overlay-url').select();
      toast('Press Ctrl+C to copy the URL');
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
  const countdown = (key, inputSel) => () => set(`${key}.until`, Date.now() + Math.max(0, +$(inputSel).value || 0) * 60000);
  $('#cd-start').onclick = countdown('starting', '#cd-start-min');
  $('#cd-brb').onclick = countdown('brb', '#cd-brb-min');
  $('#cd-start-clear').onclick = () => set('starting.until', 0);
  $('#cd-brb-clear').onclick = () => set('brb.until', 0);
  $('#studio-back').onclick = () => studio && studio.back();
  $('#studio-live').onclick = () => studio && studio.backToLive();
  // Keys: 1-5 scenes, E the engine, L back to live; on the studio board F or Enter submits,
  // Escape clears and Backspace takes back a move (or, with none, the last action).
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const n = Number(e.key);
    if (n >= 1 && n <= SCENES.length) { set('scene', SCENES[n - 1][0]); e.preventDefault(); }
    else if (e.key === 'e' || e.key === 'E') { set('show.engine', !state.show.engine); e.preventDefault(); }
    else if ((e.key === 'l' || e.key === 'L') && studio) { studio.backToLive(); e.preventDefault(); }
    else if (!studio) return;
    else if ((e.key === 'Enter' || e.key === 'f' || e.key === 'F') && studio.input.active) { studio.input.submit(); e.preventDefault(); }
    else if (e.key === 'Escape' && studio.input.active) { studio.input.clear(); e.preventDefault(); }
    else if (e.key === 'Backspace' && studio.input.active) { studio.input.undo(); e.preventDefault(); }
    else if (e.key === 'Backspace' && studio.analysing) { studio.back(); e.preventDefault(); }
  });
}

// ---------------------------------------------------------------- the Analysis board's cast
const analysis = { pos: null, eng: null, at: 0 };

function renderSourceStatus() {
  const s = $('#analysis-status');
  const p = analysis.pos;
  if (!p) return;
  const t = new Date(analysis.at).toLocaleTimeString();
  s.className = 'status ok';
  s.textContent = `Receiving the Analysis board · move ${p.next ? p.next.num : p.turn},${p.toMove === 'w' ? 'White' : 'Black'} to move` + (p.last ? ` · last ${p.last.text}` : '') + ` · ${t}`;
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
  const m = /#\/(?:game|analysis)\/([A-Za-z0-9_-]+)/.exec(t) || /^([A-Za-z0-9_-]{4,64})$/.exec(t);
  return m ? m[1] : null;
}

function followStatus(text, cls = '') {
  const s = $('#follow-status');
  s.className = 'status' + (cls ? ' ' + cls : '');
  s.textContent = text;
}

async function startFollow() {
  const id = parseGameId($('#follow-id').value);
  if (!id) return toast('Paste a game link (…#/game/<id>) or its id', { error: true });
  stopFollow();
  follow.id = id;
  store('castFollow', $('#follow-id').value.trim());
  $('#follow-btn').textContent = 'Stop';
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
  $('#follow-btn').textContent = 'Follow';
  followStatus('Not following a game.');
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
    let dirty = false;
    for (const [side, key] of [[1, 'white'], [2, 'black']]) {
      const n = name(side), r = rating(side);
      if (state[key].name !== n) { state[key].name = n; dirty = true; }
      if (r && state[key].rating !== r) { state[key].rating = r; dirty = true; }
    }
    if (dirty) changed();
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
    if (!state.studio || suppressLiveAnalysis()) startSearch();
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
  followStatus(`Following ${follow.id}${over} · move ${p && p.next ? p.next.num : 1},${p && p.toMove === 'b' ? 'Black' : 'White'} to move`, 'ok');
}

function suppressLiveAnalysis() {
  const row = follow.row;
  return !!(row && !row.result && row.engine_color == null && fairplay.fairplayStart(row.variant) && !$('#rated-delay').checked);
}

$('#rated-delay').onchange = () => {
  if (suppressLiveAnalysis() && studio?.analysing) {
    studio.stopSearch();
    studio.engPacket = null;
    link.send('engine', {src:'studio',key:studio.packet().view.position,depth:0,score:null,lines:[],arrows:[]});
  }
  if (follow.engine && follow.view) startSearch();
};

function startSearch() {
  const v = follow.view;
  follow.pvSet = null;
  follow.engPacket = null;
  if (!v || isOver(v) || suppressLiveAnalysis()) {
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
  if (suppressLiveAnalysis()) return;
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
  if (!link) return;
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
  if (studio) studio.setLive(state.source === 'online' ? follow.posPacket : null);
}

function startStudio() {
  studio = new Studio({
    send: (type, data) => {
      if(type==='engine' && state.source==='online' && suppressLiveAnalysis() && data.depth) return;
      if(link) link.send(type,data);
    },
    allowSearch: () => state.source!=='online' || !suppressLiveAnalysis(),
    camera: () => state.camera,
    goFree: () => {
      if (state.camera.mode === 'free') return;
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
$('#follow-btn').onclick = () => (follow.id ? stopFollow() : startFollow());
$('#follow-id').addEventListener('keydown', (e) => { if (e.key === 'Enter') startFollow(); });
$('#follow-id').value = store('castFollow') || '';
startStudio();
renderControls();
connect();

initEnginePick();
