// Streaming (broadcast.html, overlay.html): a "room" links the producer's control panel, the
// pages that feed it a position (the Analysis board's Cast, or the control panel following an
// online game) and every overlay showing it (OBS's browser source, the panel's preview).
//
// Messages go two ways at once: a BroadcastChannel (pages of one browser, instant, works
// offline) and a Supabase Realtime broadcast channel (any browser on any machine: OBS's own
// browser, a co-caster's laptop). Each message carries its sender and a sequence number, so the
// copy that arrives second is dropped.
//
// Message types: `hello` (an overlay or panel opened: everyone answers with what they hold),
// `state` (the producer's settings: scene, players, toggles; whole each time), `position` (the
// board and the recent actions, from a source), `engine` (evaluation and the top lines, from a
// source), `clock` (both clocks and which one runs, from the producer or an online game),
// `marks` (the arrows and squares the caster drew: from the Analysis board, src 'analysis', or
// the control panel's studio board, src 'studio'), `follow` ({id}: the panel that follows an
// online game, to the other panels of the room).
import { live } from './net.js';
import { moveText } from './notation.js';
import { parseLan, store } from './util.js';

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A fresh room code: 10 characters, too many to guess (anyone with it can drive the overlay). */
export function newRoom() {
  const b = crypto.getRandomValues(new Uint8Array(10));
  return [...b].map((x) => ROOM_ALPHABET[x % ROOM_ALPHABET.length]).join('');
}

/** This browser's room (the control panel's), made on first use. */
export function castRoom() {
  let r = store('castRoom');
  if (typeof r !== 'string' || !/^[A-Za-z0-9]{6,32}$/.test(r)) {
    r = newRoom();
    store('castRoom', r);
  }
  return r;
}

export function validRoom(r) { return typeof r === 'string' && /^[A-Za-z0-9]{6,32}$/.test(r); }

/** The overlay's address for `room` (absolute, for OBS). */
export function overlayUrl(room) {
  return new URL(`overlay.html?room=${encodeURIComponent(room)}`, document.baseURI).href;
}

export class CastLink {
  /** `role`: 'producer', 'overlay' or 'source'; `onMessage(msg)` for every message of the others. */
  constructor(room, role, onMessage) {
    this.room = room;
    this.role = role;
    this.onMessage = onMessage;
    this.id = newRoom();
    this.seq = 0;
    this.seen = new Set();
    this.seenOrder = [];
    this.bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`kairos-cast-${room}`) : null;
    if (this.bc) this.bc.onmessage = (e) => this.recv(e.data);
    this.remote = live(`cast-${room}`, { broadcast: { m: (p) => this.recv(p) }, onSync: () => this.onSync && this.onSync() });
  }

  send(type, data) {
    const msg = { from: this.id, role: this.role, seq: ++this.seq, type, data };
    if (this.bc) this.bc.postMessage(msg);
    this.remote.send('m', msg);
  }

  recv(msg) {
    if (!msg || msg.from === this.id) return;
    const key = `${msg.from}:${msg.seq}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.seenOrder.push(key);
    if (this.seenOrder.length > 400) this.seen.delete(this.seenOrder.shift());
    this.onMessage(msg);
  }

  close() {
    if (this.bc) this.bc.close();
    this.remote();
  }
}

// ---------------------------------------------------------------- the producer's state

/** Scenes, in the control panel's order (keys 1-5 there). */
export const SCENES = [
  ['starting', 'Starting soon'],
  ['matchup', 'Matchup'],
  ['game', 'Game'],
  ['break', 'Break'],
  ['ending', 'Ending'],
];

/** The producer's settings before anything is changed. */
export function defaultCastState() {
  const player = (name) => ({ name, title: '', rating: '', country: '', avatar: '', score: '' });
  return {
    scene: 'starting',
    next: '', // a scene shown in the panel's preview only, until it is put on stream
    // Where the board comes from: 'analysis' (the Analysis board's Cast) or 'online' (an
    // online game the control panel follows).
    source: 'online',
    event: { title: '5D Chess Tournament', sub: '', round: '', logo: '', accent: '#3692e7', board: 'brown' },
    white: player('White'),
    black: player('Black'),
    casters: [{ name: '', handle: '' }, { name: '', handle: '' }],
    show: { engine: true, evalBar: true, lines: 3, arrows: true, clocks: true, cams: true, camHoles: false, ticker: true, marks: true },
    // Board sounds the overlay plays (OBS hears them): 'auto' all but the Analysis board's (its
    // own page plays those, and OBS usually captures that browser), 'all', or 'off'.
    sound: 'auto',
    camera: { mode: 'present', flip: false, nonce: 0, action: null },
    ticker: '',
    starting: { headline: 'Starting soon', until: 0 },
    brb: { headline: 'Be right back', sub: '', until: 0 },
    ending: { headline: 'Thanks for watching', sub: '' },
    // `added`: the outcome that was added to the match score.
    result: { show: false, outcome: '', reason: '', added: '' },
    // The control panel's studio board shows a variation (its 'studio' packets) instead of
    // the source's game.
    studio: false,
  };
}

/** `saved` over `base`, key by key (objects merged, so settings added later get their defaults). */
export function mergeState(base, saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(saved)) {
    if (!(k in base)) continue;
    const b = base[k];
    if (b && typeof b === 'object' && !Array.isArray(b)) out[k] = mergeState(b, v);
    else if (Array.isArray(b) && Array.isArray(v)) out[k] = b.map((x, i) => (x && typeof x === 'object' ? mergeState(x, v[i]) : v[i] ?? x));
    else if (v === null || typeof v === typeof b || b === null) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------- packets from a game tree

/** Move number and side of a tree node (as the Analysis page's `moveNumber`). */
export function moveNumberOf(node, rootPlayer) {
  const k = node.ply - 1 + rootPlayer;
  return { num: Math.floor(k / 2) + 1, black: k % 2 === 1 };
}

/**
 * The `position` packet for node `id` of `tree` (from `rules`): the view the overlay draws and
 * the last actions (on the path from the root), written in this page's notation.
 */
export function positionPacket(rules, tree, id, { src, variant = null, recent = 10 } = {}) {
  const view = rules.call({ cmd: 'view', node: id, draft: [] }).view;
  const rootPlayer = rules.call({ cmd: 'view', node: 0, draft: [] }).view.player;
  const path = [];
  for (let c = id; c != null && c !== 0; c = tree.nodes[c].parent) path.push(c);
  path.reverse();
  const acts = path.slice(-recent).map((n) => {
    const node = tree.nodes[n];
    const { num, black } = moveNumberOf(node, rootPlayer);
    return { num, black, text: moveText(node) };
  });
  // Drop what the overlay never uses (the draft, the editor's fields) to keep the packet small.
  const slim = { ...view };
  for (const k of ['draft', 'draftSan', 'draftSanFull', 'promotions']) delete slim[k];
  const last = acts[acts.length - 1] || null;
  const ply = path.length;
  // The number of the next action (as the move list writes it: 9. for White, 9… for Black).
  const next = moveNumberOf({ ply: ply + 1 }, rootPlayer);
  return {
    src,
    key: view.position,
    view: slim,
    ply,
    next,
    toMove: view.player ? 'b' : 'w',
    turn: view.present,
    status: view.status || null,
    timelines: view.timelines.length,
    active: view.timelines.filter((t) => t.active).length,
    last,
    recent: acts,
    variant,
  };
}

/**
 * The `engine` packet from a MultiPV set (`info` as the Analysis page keeps it: `lines`, each a
 * parseInfo result in White's view). Lines whose first action repeats an earlier one's are
 * dropped; at most `max` lines.
 */
export function enginePacket(rules, id, info, { src, key, player, max = 3 } = {}) {
  if (!info) return { src, key, depth: 0, score: null, lines: [], arrows: [] };
  const firsts = new Set();
  const lines = (info.lines || [info]).filter((l) => {
    if (!l || !l.pv) return false;
    const first = l.pv.split('submit')[0].trim();
    if (firsts.has(first)) return false;
    firsts.add(first);
    return true;
  }).slice(0, max);
  const out = lines.map((l) => {
    let acts = [];
    try { acts = rules.call({ cmd: 'line_san', node: id, line: l.pv }).actions; } catch (e) { acts = []; }
    return { score: { cp: l.cp ?? null, mate: l.mate ?? null, wdl: l.wdl || null, bound: l.bound || null }, moves: acts.slice(0, 6).map((a) => moveText(a)) };
  });
  const arrows = lines.flatMap((l, r) => (l.pv.split('submit')[0] || '').trim().split(/\s+/).map(parseLan).filter(Boolean)
    .map((m) => ({ ...m, c: player, rank: r, alpha: r === 0 ? 1 : Math.max(0.25, 0.7 - 0.15 * (r - 1)) })));
  const best = lines[0] || info;
  return {
    src,
    key,
    depth: info.depth || 0,
    nps: info.nps || 0,
    score: { cp: best.cp ?? null, mate: best.mate ?? null, wdl: best.wdl || null, bound: best.bound || null },
    lines: out,
    arrows,
  };
}
