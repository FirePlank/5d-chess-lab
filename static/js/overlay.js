// The stream overlay (overlay.html?room=...): OBS shows it as a Browser source of 1920x1080.
// It only displays: the control panel (broadcast.html) sends the scene, players and toggles,
// a source (the Analysis board's Cast, or the panel following an online game) sends the board
// and the engine's evaluation. Nothing here runs the engine.
import { MultiverseView } from './board.js';
import { preview } from './mini-boards.js';
import { CastLink, validRoom, defaultCastState, mergeState } from './cast.js';
import { fmtScore, winChance, fmtClock, el, $, $$ } from './util.js';
import { sounds } from './sound.js';

const params = new URLSearchParams(location.search);
const room = params.get('room');
// `&scene=game` (and so on) pins this overlay to one scene, whatever the panel shows: a mockup,
// or an OBS source per scene.
const pinnedScene = params.get('scene');
// The control panel's preview: silent (the stream's sound comes from OBS's overlay alone).
const isPreview = params.get('preview') === '1';
const stage = $('#stage');

let state = defaultCastState();
const positions = {}; // src -> latest position packet
const engines = {}; // src -> latest engine packet
let clock = null; // {w, b, running, delayLeft, show, at}
let shownKey = null;
let cameraNonce = null;
let cameraMode = null;
// Free mode's cameras by sender: 'studio' (the control panel's studio board, for an online
// game) and 'analysis' (the Analysis board casting): {x, y, s, w, h}.
const cams = {};
const freeCam = () => cams[state.source === 'analysis' ? 'analysis' : 'studio'] || null;
// The caster's arrows and squares, by the board they were drawn on: the Analysis board, or the
// control panel's studio board (over the followed game or its variation).
const marks = {};
const shownMarks = () => (state.show.marks ? marks[state.source === 'analysis' ? 'analysis' : 'studio'] : null) || null;

// ---------------------------------------------------------------- stage
function fitStage() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  const x = (innerWidth - 1920 * s) / 2, y = (innerHeight - 1080 * s) / 2;
  stage.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  board.resize();
  requestAnimationFrame(cutCamHoles);
}

const board = new MultiverseView($('#board'));
board.setOverlay({ readonly: true });
addEventListener('resize', fitStage);
fitStage();

// ---------------------------------------------------------------- helpers
const initials = (name) => (name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';

function flagImg(cc, cls) {
  cc = (cc || '').trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(cc)) return cc ? el('span', { class: 'pc-cc', text: cc.toUpperCase() }) : null;
  const img = el('img', { class: cls, src: `https://flagcdn.com/h60/${cc}.png`, alt: cc.toUpperCase(), crossorigin: 'anonymous' });
  img.onerror = () => img.replaceWith(el('span', { class: 'pc-cc', text: cc.toUpperCase() }));
  return img;
}

function photo(p, cls) {
  const box = el('div', { class: cls });
  box.append(el('div', { class: 'pc-initials', text: initials(p.name) }));
  if (p.avatar) {
    const img = el('img', { class: 'avatar', src: p.avatar, alt: '', crossorigin: 'anonymous', referrerpolicy: 'no-referrer' });
    img.onerror = () => img.remove();
    box.append(img);
  }
  return box;
}

function nameLine(p, cls) {
  return el('div', { class: cls }, p.title ? el('span', { class: 'pc-title', text: p.title }) : null, el('span', { class: 'pc-nm', text: p.name || '' }));
}

/** White's score as a short label for the eval bar (no sign; mates as M3). */
function barLabel(s) {
  if (!s) return '';
  if (s.mate != null) return `M${Math.abs(s.mate)}`;
  if (s.cp == null) return '';
  return (Math.abs(s.cp) / 100).toFixed(1);
}

const whiteBetter = (s) => !!s && (s.mate != null ? s.mate > 0 : (s.cp || 0) >= 0);

// ---------------------------------------------------------------- state
function applyState() {
  board.setMarks(shownMarks());
  const s = state;
  const root = document.documentElement;
  root.style.setProperty('--accent', s.event.accent || '#3692e7');
  // The stream has no theme of its own: "classic" is the 5D Chess app's original light look
  // and "classic-dark" its dark scene (data-classic tells board.js which).
  const b = s.event.board || 'brown';
  const [boardName, classic] = b === 'classic-dark' ? ['classic', 'dark'] : [b, b === 'classic' ? 'light' : ''];
  if (root.dataset.board !== boardName || (root.dataset.classic || '') !== classic) {
    root.dataset.board = boardName;
    if (classic) root.dataset.classic = classic;
    else delete root.dataset.classic;
    board.readColors();
  }
  // Scenes.
  const shown = $$('.scene').some((sc) => sc.dataset.scene === pinnedScene) ? pinnedScene : (isPreview && s.next) || s.scene;
  for (const sc of $$('.scene')) sc.classList.toggle('on', sc.dataset.scene === shown);
  $('#bg-canvas').classList.toggle('on', shown !== 'game');
  // Shared texts.
  for (const e of $$('.js-title')) e.textContent = s.event.title || '';
  for (const e of $$('.js-sub')) e.textContent = s.event.sub || '';
  for (const e of $$('.js-round')) e.textContent = s.event.round || '';
  for (const e of $$('.js-wname')) e.textContent = s.white.name || 'White';
  for (const e of $$('.js-bname')) e.textContent = s.black.name || 'Black';
  for (const e of $$('.js-wrating')) e.textContent = s.white.rating ? `${s.white.title ? s.white.title + ' · ' : ''}${s.white.rating}` : s.white.title || '';
  for (const e of $$('.js-brating')) e.textContent = s.black.rating ? `${s.black.title ? s.black.title + ' · ' : ''}${s.black.rating}` : s.black.title || '';
  for (const e of $$('.js-wscore')) e.textContent = s.white.score || '';
  for (const e of $$('.js-bscore')) e.textContent = s.black.score || '';
  const casters = s.casters.filter((c) => c.name);
  for (const e of $$('.js-casters')) {
    e.replaceChildren();
    if (casters.length) {
      e.append('With ');
      casters.forEach((c, i) => {
        if (i) e.append(i === casters.length - 1 ? ' & ' : ', ');
        e.append(el('b', { text: c.name }));
      });
    }
  }
  for (const e of $$('.js-fticker')) e.textContent = s.show.ticker ? s.ticker || '' : '';
  // Logos.
  for (const box of $$('.tb-logo, .brand-logo')) {
    box.replaceChildren();
    if (s.event.logo) {
      const img = el('img', { src: s.event.logo, alt: '', crossorigin: 'anonymous', referrerpolicy: 'no-referrer' });
      img.onerror = () => box.replaceChildren(el('span', { class: 'logo-5d', text: '5D' }));
      box.append(img);
    } else box.append(el('span', { class: 'logo-5d', text: '5D' }));
  }
  // Top bar.
  $('#g-title').textContent = s.event.title || '';
  $('#g-sub').textContent = s.event.sub || '';
  $('#g-round').textContent = s.event.round || '';
  // Starting soon, break, ending.
  $('#s-headline').textContent = s.starting.headline || 'Starting soon';
  $('#b-headline').textContent = s.brb.headline || 'Be right back';
  $('#b-sub').textContent = s.brb.sub || '';
  $('#e-headline').textContent = s.ending.headline || 'Thanks for watching';
  $('#e-sub').textContent = s.ending.sub || '';
  // Headlines are one line: a long one gets smaller until it fits 1600 px.
  for (const h of $$('.headline')) {
    h.style.fontSize = '';
    for (let px = 140; px > 48 && h.scrollWidth > 1600; px -= 6) h.style.fontSize = `${px}px`;
  }
  // Matchup.
  for (const side of ['white', 'black']) {
    const p = s[side];
    const card = $(`#mu-${side}`);
    const ph = photo(p, 'mu-photo');
    const f = flagImg(p.country, 'mu-flag');
    if (f) ph.append(f);
    const meta = [p.rating && `Rating ${p.rating}`, side === 'white' ? 'White' : 'Black'].filter(Boolean).join(' · ');
    card.replaceChildren(ph, el('div', { class: 'mu-plate' }, nameLine(p, 'mu-name'), el('div', { class: 'mu-meta', text: meta })));
  }
  $('#mu-score').textContent = s.white.score || s.black.score ? `${s.white.score || 0} – ${s.black.score || 0}` : '';
  // Game scene: players, cams, toggles.
  renderPlayers();
  const scene = $('#scene-game');
  scene.classList.toggle('no-engine', !s.show.engine);
  scene.classList.toggle('no-evalbar', !s.show.engine || !s.show.evalBar);
  scene.classList.toggle('no-ticker', !s.show.ticker || !s.ticker);
  // A frame with neither a caster nor a webcam behind it is left out.
  const framed = [0, 1].map((i) => !!s.show.camHoles || !!(s.casters[i] || {}).name);
  $('.side').classList.toggle('no-cams', !s.show.cams || !framed.some(Boolean));
  [1, 2].forEach((n) => {
    const c = s.casters[n - 1] || {};
    const cam = $(`#cam-${n}`);
    cam.classList.toggle('holes', !!s.show.camHoles);
    cam.classList.toggle('hidden', !framed[n - 1]);
    $('.cam-name', cam).textContent = c.name || '';
    $('.cam-handle', cam).textContent = c.handle || '';
  });
  renderTicker();
  // Result banner.
  const r = s.result;
  const won = r.outcome === '1-0' ? s.white.name || 'White' : r.outcome === '0-1' ? s.black.name || 'Black' : null;
  $('#rb-score').textContent = r.outcome === '1/2' ? '½–½' : r.outcome === '1-0' ? '1–0' : '0–1';
  $('#rb-head').textContent = won ? `${won} wins` : 'Draw';
  $('#rb-reason').textContent = r.reason || '';
  $('#result-banner').classList.toggle('on', !!r.show && !!r.outcome);
  // Board orientation and camera commands.
  if (board.flipped !== !!s.camera.flip) {
    board.setFlipped(!!s.camera.flip);
    if (board.view) board.fit(false, true);
  }
  $('#evalbar').classList.toggle('flipped', !!s.camera.flip);
  if (cameraNonce !== s.camera.nonce) {
    const first = cameraNonce === null;
    cameraNonce = s.camera.nonce;
    if (!first && s.camera.mode !== 'free') cameraAction(s.camera.action);
  }
  // (In Free mode the source's camera, also after the source changed.)
  if (cameraMode === s.camera.mode && cameraMode === 'free') freeCamera();
  if (cameraMode !== s.camera.mode) {
    const first = cameraMode === null;
    cameraMode = s.camera.mode;
    if (cameraMode === 'free') freeCamera();
    else if (!first && board.view) board[cameraMode === 'fit' ? 'fit' : 'goPresent'](true, true);
  }
  renderPosition();
  renderEngine();
  requestAnimationFrame(cutCamHoles);
}

/**
 * Free mode: the camera is the board the caster moves (the studio board, or the Analysis board
 * for that source), scaled so that all it shows is on the stream's board.
 */
function freeCamera() {
  const c = freeCam();
  if (!c || !board.w || state.camera.mode !== 'free') return;
  const k = c.w ? Math.min(board.w / c.w, board.h / c.h) : board.w; // (a camera with no size: s per pixel of width)
  // A board seen flipped on one side and not the other: its y is mirrored (setFlipped).
  const y = c.flipped != null && c.flipped !== board.flipped ? -c.y + board.bh : c.y;
  board.target = { x: c.x, y, s: c.s * k };
  board.targetMode = 'lerp';
  board.vel = { x: 0, y: 0, s: 0 };
  board.redraw();
}

function cameraAction(a) {
  if (!board.view) return;
  if (a === 'fit') board.fit(true, false);
  else if (a === 'present') board.goPresent(true);
  else if (a === 'zoom-in') board.zoomAt(1.25);
  else if (a === 'zoom-out') board.zoomAt(0.8);
}

function renderPlayers() {
  const s = state;
  const flip = !!s.camera.flip;
  const pos = position();
  const toMove = pos && !pos.status ? pos.toMove : null;
  for (const [slot, side] of [['top', flip ? 'white' : 'black'], ['bottom', flip ? 'black' : 'white']]) {
    const p = s[side];
    const card = $(`#pc-${slot}`);
    card.className = `pcard pc-${side}` + (toMove === side[0] ? ' to-move' : '');
    const ph = photo(p, 'pc-photo');
    const top = el('div', { class: 'pc-top' }, flagImg(p.country, 'pc-flag'),
      p.score !== '' && p.score != null ? el('div', { class: 'pc-score' }, el('div', { class: 'pc-score-k', text: 'PTS' }), el('div', { class: 'pc-score-v', text: p.score })) : null);
    ph.append(top);
    card.replaceChildren(ph, el('div', { class: 'pc-plate' }, nameLine(p, 'pc-name'), el('div', { class: 'pc-rating', text: p.rating ? `Rating ${p.rating}` : '' }), el('span', { class: 'pc-side' })));
    $(`#clock-${slot}`).dataset.side = side;
  }
}

function renderTicker() {
  const inner = $('#ticker-in');
  inner.textContent = state.ticker || '';
  inner.classList.remove('scroll');
  requestAnimationFrame(() => {
    const box = $('#ticker');
    if (inner.scrollWidth > box.clientWidth) {
      inner.style.setProperty('--tick-s', `${Math.max(10, inner.scrollWidth / 60)}s`);
      inner.classList.add('scroll');
    }
  });
}

/** Cut the camera frames out of the game scene's background (OBS sources under the overlay show there). */
function cutCamHoles() {
  const bg = $('#game-bg');
  if (!state.show.cams || !state.show.camHoles) { bg.style.clipPath = ''; return; }
  const sr = stage.getBoundingClientRect();
  const k = sr.width / 1920;
  let d = 'M0 0H1920V1080H0Z';
  for (const hole of $$('.cam:not(.hidden) .cam-hole')) {
    const r = hole.getBoundingClientRect();
    const x = (r.left - sr.left) / k, y = (r.top - sr.top) / k, w = r.width / k, h = r.height / k;
    d += ` M${x.toFixed(1)} ${y.toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}h${(-w).toFixed(1)}Z`;
  }
  bg.style.clipPath = `path(evenodd, "${d}")`;
}

// ---------------------------------------------------------------- position
/** Whose board the stream shows: the studio board's variation, or the source's game. */
function activeSrc() { return state.studio && positions.studio ? 'studio' : state.source; }
function position() { return positions[activeSrc()] || null; }
function engineInfo() {
  const e = engines[activeSrc()];
  const p = position();
  return e && p && e.key === p.key ? e : null;
}

function renderPosition() {
  const p = position();
  $('#board-empty').classList.toggle('hidden', !!p);
  $('#board').style.visibility = p ? '' : 'hidden';
  if (!p) {
    $('#g-turn').textContent = '–';
    $('#g-tomove').textContent = 'White';
    $('#g-last').textContent = '–';
    $('#moves').replaceChildren();
    $('#info-stats').textContent = '';
    $('#b-game').textContent = '';
    $('#board-frame').classList.remove('analysis');
    board.setMuted(false);
    $('#board-analysis').classList.add('hidden');
    renderLive(null);
    return;
  }
  if (shownKey !== p.key || board.view !== p.view) {
    const fresh = !board.view;
    board.setView(p.view, { follow: state.camera.mode === 'follow' });
    shownKey = p.key;
    if (state.camera.mode === 'fit') board.fit(!fresh, true);
    else if (state.camera.mode === 'present') board.goPresent(!fresh);
    else if (state.camera.mode === 'free' && fresh) { if (freeCam()) freeCamera(); else board.goPresent(false); }
  }
  // Not the game's position (a variation on the studio board, or a side line or earlier move on
  // the Analysis board): the board greys a little and says Analysis.
  $('#board-frame').classList.toggle('analysis', !!p.analysis);
  board.setMuted(!!p.analysis);
  $('#board-analysis').classList.toggle('hidden', !p.analysis);
  renderLive(p);
  $('#g-turn').textContent = p.next ? p.next.num : p.turn;
  $('#g-tomove').textContent = p.toMove === 'w' ? 'White' : 'Black';
  $('#g-last').textContent = p.last ? `${p.last.num}${p.last.black ? '…' : '.'} ${p.last.text}` : '–';
  $('#g-variant').textContent = p.variant || '';
  const status = { checkmate: 'Checkmate', stalemate: 'Stalemate', repetition: 'Draw: repetition', 'exiled-white': 'White exiled', 'exiled-black': 'Black exiled' }[p.status];
  $('#board-status').textContent = status || '';
  $('#board-status').classList.toggle('hidden', !status);
  $('#info-stats').textContent = `Present T${p.turn}` + (p.timelines > 1 ? ` · ${p.active}/${p.timelines} timelines` : '');
  const list = $('#moves');
  const rows = p.recent.map((a, i) => el('li', { class: (i === p.recent.length - 1 ? 'latest' : '') + (a.var ? ' var' : '') },
    el('span', { class: 'mv-num', text: `${a.num}${a.black ? '…' : '.'}` }),
    el('span', { class: 'mv-text' }, el('span', { class: `mv-side ${a.black ? 'b' : 'w'}` }), a.text)));
  list.replaceChildren(...rows);
  // The list fills from the top; once it is full the oldest rows go, so the latest stays shown.
  requestAnimationFrame(() => {
    while (list.children.length > 1 && list.scrollHeight > list.clientHeight + 0.5) list.firstChild.remove();
  });
  const e = engineInfo();
  const b = $('#b-game');
  b.replaceChildren(p.analysis ? 'Analysis · not the game position · ' : 'Game in progress · ', el('b', { text: `Move ${p.next ? p.next.num : p.turn}` }), ` · ${p.toMove === 'w' ? 'White' : 'Black'} to move`,
    p.timelines > 1 ? ` · ${p.timelines} timelines` : '', e && e.score && state.show.engine ? ` · Eval ${fmtScore(e.score)}` : '');
  renderPlayers();
}

/**
 * While the board shows analysis, the live game in the right column: its latest boards. The
 * game is the source's packet (a studio variation's), or the packet's own `live` view (a side
 * line on the Analysis board).
 */
let liveKey = null;
function renderLive(p) {
  const card = $('#live-card');
  const live = p && p.analysis ? (p.src === 'studio' ? positions[state.source] : p.live) : null;
  card.classList.toggle('hidden', !live);
  $('.side').classList.toggle('live', !!live);
  if (!live) { liveKey = null; return; }
  const last = live.last;
  $('#live-last').textContent = last ? `${last.num}${last.black ? '…' : '.'} ${last.text}` : '';
  if (liveKey === live.key) return;
  liveKey = live.key;
  const body = $('#live-body');
  body.replaceChildren(preview(live.view));
  requestAnimationFrame(() => layoutLive(live.view));
}

/** The largest boards that all fit in the Live card (at most LIVE_H high), and the card's height. */
const LIVE_H = 236;
function layoutLive(view) {
  const body = $('#live-body');
  const wraps = [...body.querySelectorAll('.opening-mini-wrap')];
  if (!wraps.length) return;
  const [bw, bh] = view.size;
  const W = body.clientWidth - 16, gap = 6, label = 16;
  let best = 0, bestRows = 1;
  for (let cols = 1; cols <= wraps.length; cols++) {
    const rows = Math.ceil(wraps.length / cols);
    const w = Math.min((W - gap * (cols - 1)) / cols, ((LIVE_H - gap * (rows - 1)) / rows - label) * bw / bh);
    if (w > best) { best = w; bestRows = rows; }
  }
  best = Math.floor(best);
  for (const w of wraps) w.style.width = `${best}px`;
  body.style.height = `${Math.ceil(bestRows * (best * bh / bw + label) + gap * (bestRows - 1) + 16)}px`;
}

// ---------------------------------------------------------------- engine
const OVER = ['checkmate', 'stalemate', 'exiled-white', 'exiled-black', 'repetition'];

function renderEngine() {
  const e = engineInfo();
  const p = position();
  // No lines yet: the game is over, the source turned its engine off, or Kairos is thinking.
  const idle = p && OVER.includes(p.status) ? 'Game over' : e && e.off ? 'Engine off' : 'Kairos is thinking…';
  const on = state.show.engine;
  const score = e && e.score && (e.score.cp != null || e.score.mate != null) ? e.score : null;
  // Eval bar (White's share from the bottom; flipped boards put Black at the bottom).
  const w = score ? winChance(score) : 0;
  $('#eb-black').style.height = `${50 - w * 50}%`;
  const label = barLabel(score);
  const wb = whiteBetter(score);
  const flip = !!state.camera.flip;
  // The label sits at the end of the side that is better.
  $('#eb-top').textContent = score && (wb === flip) ? label : '';
  $('#eb-bottom').textContent = score && (wb !== flip) ? label : '';
  // Badge.
  const sc = $('#eng-score');
  sc.textContent = score ? fmtScore(score) : e && e.off ? '–' : '0.0';
  sc.classList.toggle('black', !!score && !wb);
  $('#eng-depth').textContent = e && e.depth ? `depth ${e.depth}` + (e.nps ? ` · ${fmtNps(e.nps)}/s` : '') : idle.replace('Kairos is ', '').toLowerCase();
  // Top moves.
  $('#tm-head').textContent = `Top engine moves for ${p && p.toMove === 'b' ? 'Black' : 'White'}`;
  const list = $('#tm-list');
  const n = Math.max(1, Math.min(3, state.show.lines | 0 || 3));
  const lines = e ? e.lines.slice(0, n) : [];
  const key = JSON.stringify([n, idle, lines.map((l) => [l.moves.slice(0, 4), fmtScore(l.score)])]);
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    if (!lines.length) {
      list.replaceChildren(el('div', { class: 'tm-empty', text: idle }));
    } else {
      list.replaceChildren(...lines.map((l, i) => el('div', { class: 'tm' + (i === 0 ? ' best' : '') },
        el('div', { class: 'tm-row' },
          el('span', { class: 'tm-move', text: `${p ? moveNo(p) : ''}${l.moves[0] || ''}` }),
          el('span', { class: 'tm-eval' + (whiteBetter(l.score) ? '' : ' black'), text: fmtScore(l.score) })),
        el('div', { class: 'tm-cont', text: l.moves.slice(1, 5).join('  ') }))));
    }
  }
  // Arrows for the best actions.
  board.setOverlay({ pv: on && state.show.arrows && e ? e.arrows.filter((a) => (a.rank ?? 0) < n) : [] });
}

function moveNo(p) {
  // The next action's number: the turn of the present, "…" for Black.
  const n = p.next ? p.next.num : p.turn;
  return p.toMove === 'w' ? `${n}. ` : `${n}… `;
}

function fmtNps(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'k';
  return String(n);
}

// ---------------------------------------------------------------- clocks and countdowns
function clockMs(side) {
  if (!clock) return null;
  let ms = clock[side];
  if (ms == null) return null;
  if (clock.running === side) {
    const elapsed = performance.now() - clock.at;
    ms -= Math.max(0, elapsed - (clock.delayLeft || 0));
  }
  return Math.max(0, ms);
}

function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
}

function tick() {
  const showClocks = state.show.clocks && clock && clock.show !== false && (clock.w != null || clock.b != null);
  $('#clocks').classList.toggle('hidden', !showClocks);
  if (showClocks) {
    for (const slot of ['top', 'bottom']) {
      const box = $(`#clock-${slot}`);
      const side = box.dataset.side === 'black' ? 'b' : 'w';
      const ms = clockMs(side);
      $('.clock-t', box).textContent = fmtClock(ms);
      const running = clock.running === side;
      box.className = `clock ${side === 'w' ? 'white' : 'black'}` + (running ? ' running' : '') + (ms != null && ms < 30000 ? ' low' : '');
      let d = '';
      if (running && clock.delayLeft) {
        const left = clock.delayLeft - (performance.now() - clock.at);
        if (left > 0) d = `+${Math.ceil(left / 1000)}s`;
      }
      $('.clock-d', box).textContent = d;
    }
  }
  const now = Date.now();
  const cd = (until) => (until && until > now - 1000 ? fmtCountdown(until - now) : '');
  $('#s-countdown').textContent = state.starting.until ? (state.starting.until > now ? cd(state.starting.until) : 'Any moment now') : '';
  $('#b-countdown').textContent = state.brb.until && state.brb.until > now ? cd(state.brb.until) : '';
}
setInterval(tick, 100);

// ---------------------------------------------------------------- background (full-screen scenes)
// A quiet backdrop: the charcoal stage with rows of faint board outlines (timelines) drifting
// slowly, monochrome, so the text stays the subject.
const bg = $('#bg-canvas');
const bgx = bg.getContext('2d');
bg.width = 1920;
bg.height = 1080;
const lanes = Array.from({ length: 8 }, (_, i) => ({ y: 60 + i * 132, speed: 6 + ((i * 5) % 7), off: (i * 97) % 210 }));
function drawBg(now) {
  requestAnimationFrame(drawBg);
  if (!bg.classList.contains('on')) return;
  const t = now / 1000;
  bgx.fillStyle = '#151618';
  bgx.fillRect(0, 0, 1920, 1080);
  const size = 72, gap = 210, q = size / 8;
  for (const [i, ln] of lanes.entries()) {
    const dir = i % 2 ? -1 : 1;
    const shift = ((t * ln.speed * dir + ln.off) % gap + gap) % gap;
    bgx.fillStyle = 'rgba(255,255,255,0.025)';
    bgx.fillRect(0, ln.y + size / 2, 1920, 1);
    for (let x = -gap + shift; x < 1920 + gap; x += gap) {
      bgx.fillStyle = 'rgba(255,255,255,0.035)';
      for (let r = 0; r < 8; r++) for (let c = (r % 2); c < 8; c += 2) bgx.fillRect(x + c * q, ln.y + r * q, q, q);
      bgx.strokeStyle = 'rgba(255,255,255,0.07)';
      bgx.lineWidth = 1;
      bgx.strokeRect(x + 0.5, ln.y + 0.5, size, size);
    }
  }
  // Darker toward the edges, so the middle (the text) reads first.
  const v = bgx.createRadialGradient(960, 520, 260, 960, 540, 1150);
  v.addColorStop(0, 'rgba(21,22,24,0.55)');
  v.addColorStop(1, 'rgba(14,15,16,0.95)');
  bgx.fillStyle = v;
  bgx.fillRect(0, 0, 1920, 1080);
}
requestAnimationFrame(drawBg);

// ---------------------------------------------------------------- the room
// ---------------------------------------------------------------- sound
/**
 * The board's sounds for the stream: an action played forward on the board the stream shows (a
 * move, a capture; the game's end after it). Jumps (back, to another line, a source switch) and
 * packets sent again are silent. The Analysis board's own page plays its sounds, so by default
 * ('auto') they are left to it; the control panel's studio board and a followed online game
 * play none, so the overlay plays theirs.
 */
function soundOn(src) {
  if (isPreview || state.sound === 'off') return false;
  return state.sound === 'all' || src !== 'analysis';
}

function playSounds(prev, p) {
  if (!prev || !p.last || p.ply !== prev.ply + 1 || p.key === prev.key) return;
  const before = p.recent.length >= 2 ? p.recent[p.recent.length - 2] : null;
  const same = (a, b) => (!a && !b) || (a && b && a.num === b.num && a.black === b.black && a.text === b.text);
  // One step forward along the same line (not a jump to a sibling of the same length).
  if (prev.ply > 0 && !same(before, prev.last)) return;
  sounds.action(p.last.text, { check: false });
  if (p.status && !prev.status) sounds.play('end', { delay: 0.18, volume: 0.8 });
}

if (!isPreview) {
  sounds.init();
  // OBS's browser plays sound without a click; elsewhere the first click unlocks it.
  sounds.unlock();
}

function onMessage(m) {
  if (m.type === 'state') {
    state = mergeState(defaultCastState(), m.data);
    applyState();
  } else if (m.type === 'marks' && m.data && m.data.src) {
    marks[m.data.src === 'analysis' ? 'analysis' : 'studio'] = m.data;
    board.setMarks(shownMarks());
  } else if (m.type === 'position' && m.data && m.data.src) {
    const was = activeSrc();
    const prev = positions[m.data.src];
    positions[m.data.src] = m.data;
    if (m.data.src === was && activeSrc() === was && soundOn(m.data.src)) playSounds(prev, m.data);
    if (activeSrc() !== was) applyState();
    else if (m.data.src === activeSrc()) { renderPosition(); renderEngine(); }
    else if (m.data.src === state.source) renderLive(position()); // the game went on under a variation
  } else if (m.type === 'engine' && m.data && m.data.src) {
    engines[m.data.src] = m.data;
    if (m.data.src === activeSrc()) renderEngine();
  } else if (m.type === 'camera' && m.data) {
    cams[m.data.src === 'analysis' ? 'analysis' : 'studio'] = m.data;
    freeCamera();
  } else if (m.type === 'clock') {
    clock = m.data ? { ...m.data, at: performance.now() } : null;
  }
}

if (!validRoom(room)) {
  $('#conn').classList.remove('hidden');
} else {
  const link = new CastLink(room, 'overlay', onMessage);
  // Ask for everything now (the local channel answers at once) and again once the remote
  // channel is connected (a control panel on another machine).
  link.send('hello', {});
  link.onSync = () => link.send('hello', {});
}
applyState();
document.fonts.ready.then(() => applyState());
