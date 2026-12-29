// External engines: Kairos (or another 5DUCI engine) running natively on the user's own computer
// through the 5D Chess Lab Engine desktop app (github.com/FirePlank/5d-chess-lab-engine), as
// lichess's external engines work with its desktop app. Natively the engine uses every core and
// the CPU's own vector instructions, which the browser's WebAssembly build cannot.
//
// The page and the app meet on a Supabase Realtime channel, `xeng-<id>`. The id is a random
// secret the app made; the app hands it over in a pairing link (./analysis?engine=<id>&...), and
// this browser keeps its engines in localStorage. The app's presence on the channel says it is
// running; messages (broadcast event `m`) are, from a page:
//   {t: 'go', sid, id, position, depth, movetime, multiPv, threads, hash, newGame,
//    timeLeft?, otherTime?, increment?, delay?, delayPerTimeline?, skillLevel?, book?}   (a game: app proto 2)
//   {t: 'go', sid, id, variant: {vsearch request}, movetime, multiPv, threads, hash}
//                                      (a rule variant: app proto 3, `variants` in its status)
//   {t: 'stop', sid, id}
//   {t: 'hello', sid}                  (asks the app for its `status`)
//   {t: 'want', sid, id}               (every 5 s: the search this page wants running, id null
//                                       for none; app 1.2.2 stops any other of this page's, and
//                                       one whose page went quiet for 90 s)
// and from the app:
//   {t: 'status', name, engine, app, proto, maxThreads, maxHash, busy, variants?}
//   {t: 'info', sid, id, lines}        (5DUCI info lines, as the browser engine sends them)
//   {t: 'done', sid, id, bestmove}    (a rule variant: {t: 'done', sid, id, vresult})
//   {t: 'error', sid, id, message}
// `sid` is the page's session: the app searches for one page at a time, and a newer `go` from
// any page stops the search before it. docs/EXTERNAL_ENGINE.md has the whole protocol.
import { live } from './net.js';
import { gameElsewhere, enginePaused } from './fairplay.js';
import { store } from './util.js';

/**
 * The time a move of a game spends between the desktop app and this page (the relay both
 * ways): taken off the engine's clock, so it never loses on time to the network.
 */
const RELAY_MARGIN_MS = 400;

/** Play games against the desktop engine (the game options' Desktop engine switch). */
export function nativePlay() { return store('nativePlay') !== false; }
const nativeListeners = new Set();
export function setNativePlay(on) {
  store('nativePlay', !!on);
  for (const fn of nativeListeners) fn(!!on);
}
export function onNativePlay(fn) { nativeListeners.add(fn); return () => nativeListeners.delete(fn); }

/** Where people get the desktop app. */
export const APP_URL = 'https://github.com/FirePlank/5d-chess-lab-engine/releases/latest';

const ID_RE = /^[A-Za-z0-9]{20,64}$/;

/** The engines this browser was paired with: [{id, name, maxThreads, maxHash, added}]. */
export function externalEngines() {
  const list = store('externalEngines');
  return Array.isArray(list) ? list.filter((e) => e && ID_RE.test(e.id)) : [];
}

function saveEngines(list) { store('externalEngines', list); }

/**
 * An engine from a pairing link's query (`engine`, `name`, `threads`, `hash`), or null when it
 * is not one.
 */
export function engineFromParams(params) {
  const id = params.get('engine');
  if (!id || !ID_RE.test(id)) return null;
  const int = (k, def, max) => {
    const v = Number.parseInt(params.get(k) || '', 10);
    return Number.isFinite(v) && v > 0 ? Math.min(v, max) : def;
  };
  const name = (params.get('name') || 'Desktop engine').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Desktop engine';
  return { id, name, maxThreads: int('threads', 4, 1024), maxHash: int('hash', 1024, 1 << 20) };
}

/** Add (or update) engine `e` and make it the one the analysis board uses. */
export function addEngine(e) {
  const list = externalEngines().filter((x) => x.id !== e.id);
  list.push({ ...e, added: Date.now() });
  saveEngines(list);
  setEngineChoice(e.id);
}

export function removeEngine(id) {
  saveEngines(externalEngines().filter((x) => x.id !== id));
  if (engineChoice() === id) setEngineChoice('browser');
}

/** The analysis engine: 'browser' or an external engine's id. */
export function engineChoice() {
  const c = store('engineChoice');
  return c && c !== 'browser' && externalEngines().some((e) => e.id === c) ? c : 'browser';
}

export function setEngineChoice(c) {
  store('engineChoice', c);
  for (const fn of choiceListeners) fn(c);
}

const choiceListeners = new Set();
/** Call `fn(choice)` whenever the choice changes in this page. */
export function onEngineChoice(fn) { choiceListeners.add(fn); return () => choiceListeners.delete(fn); }
// Another page of this browser (the Broadcast panel, another tab) changed it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key && e.key.endsWith('engineChoice')) for (const fn of choiceListeners) fn(engineChoice());
  });
}

function randomId(n) {
  const a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return [...crypto.getRandomValues(new Uint8Array(n))].map((b) => a[b % a.length]).join('');
}

/** Settings kept per external engine: {threads, hashMb}. */
function savedSettings(e) {
  const all = store('externalEngineSettings') || {};
  const s = all[e.id] || {};
  const threads = Math.max(1, Math.min(e.maxThreads, s.threads || Math.max(1, e.maxThreads - 1)));
  const hashMb = Math.max(16, Math.min(e.maxHash, s.hashMb || Math.min(1024, e.maxHash)));
  return { threads, hashMb };
}

/**
 * An engine on the desktop app, with the browser Engine's interface (kairos.js): `on`, `search`
 * (returns the request id, also `reqId`), `stop`, `configure`, and the same events (`info`,
 * `done`, `error`) plus `status` when the app comes or goes.
 */
/** How often a page tells the desktop app which search it wants running (the `want` heartbeat). */
const BEAT_MS = 5000;

export class ExternalEngine {
  constructor(info) {
    this.info = info;
    this.external = true;
    const s = savedSettings(info);
    this.threads = s.threads;
    this.hashMb = s.hashMb;
    this.reqId = 0;
    this.runningId = null;
    this.busy = false;
    this.shared = true; // searches stop at once (`resume` is meaningful)
    this.ready = null;
    this.online = false;
    this.provider = null; // the app's last status
    this.sid = randomId(12);
    this.listeners = new Set();
    this.pending = null; // a search asked for while the app was away
    this.channel = null;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of this.listeners) fn(ev); }
  get threadsActive() { return this.threads; }
  /** The app plays games (a clock, strength levels and the book): version 1.1 on. */
  get canPlay() { return Number(this.provider && this.provider.proto) >= 2; }

  /** Join the engine's channel. Resolves at once; `online` says whether the app is there. */
  start() {
    if (this.ready) return this.ready;
    this.channel = live(`xeng-${this.info.id}`, {
      broadcast: { m: (p) => this.recv(p) },
      presence: { key: `page-${this.sid}`, state: { role: 'page' } },
      onPresence: (state) => this.onPresence(state),
      onSync: () => this.send({ t: 'hello', sid: this.sid }),
    });
    this.ready = Promise.resolve();
    // The heartbeat: a lost `stop` (a dropped message, a reconnect) must not leave the app
    // searching the day a search asks for.
    this.beat = setInterval(() => {
      if (this.online) this.send({ t: 'want', sid: this.sid, id: this.busy ? this.runningId : null });
    }, BEAT_MS);
    // Leaving or closing the page stops its search at once (the app also sees the page leave).
    this.onHide = () => { if (this.busy && this.runningId != null) this.send({ t: 'stop', sid: this.sid, id: this.runningId }); };
    addEventListener('pagehide', this.onHide);
    this.emit({ type: 'ready', threads: this.threads });
    return this.ready;
  }

  onPresence(state) {
    const provider = Object.values(state).flat().find((p) => p && p.role === 'provider');
    const online = !!provider;
    if (provider) this.provider = { ...this.provider, ...provider };
    if (online === this.online) return;
    this.online = online;
    this.emit({ type: 'status', online });
    if (online && this.pending) {
      const p = this.pending;
      this.pending = null;
      if (p.id === this.reqId) this.send(p);
    }
    if (!online && this.busy) {
      // The app went away mid-search: the search waits for it to come back.
      this.pending = this.lastGo;
    }
  }

  send(msg) { if (this.channel) this.channel.send('m', msg); }

  recv(p) {
    if (!p || typeof p !== 'object') return;
    if (p.t === 'status') {
      this.provider = { ...this.provider, ...p };
      const max = Number(p.maxThreads), hash = Number(p.maxHash);
      // The app's machine may have changed (more cores, a new hash limit): keep the saved
      // record in step.
      if (Number.isFinite(max) && Number.isFinite(hash) && (max !== this.info.maxThreads || hash !== this.info.maxHash)) {
        this.info = { ...this.info, maxThreads: max, maxHash: hash };
        saveEngines(externalEngines().map((e) => (e.id === this.info.id ? { ...e, maxThreads: max, maxHash: hash } : e)));
        this.threads = Math.min(this.threads, max);
        this.hashMb = Math.min(this.hashMb, hash);
      }
      if (!this.online) {
        this.online = true;
        this.emit({ type: 'status', online: true });
        if (this.pending && this.pending.id === this.reqId) { const g = this.pending; this.pending = null; this.send(g); }
      }
      return;
    }
    if (p.sid !== this.sid || p.id !== this.runningId) return;
    if (p.t === 'info') {
      for (const line of Array.isArray(p.lines) ? p.lines : []) {
        if (typeof line === 'string') this.emit({ type: 'info', id: p.id, line });
      }
    } else if (p.t === 'done') {
      this.busy = false;
      if (p.vresult) this.emit({ type: 'vdone', id: p.id, result: p.vresult });
      else this.emit({ type: 'done', id: p.id, bestmove: p.bestmove || null });
    } else if (p.t === 'error') {
      this.busy = false;
      this.emit({ type: 'error', id: p.id, message: String(p.message || 'The desktop engine failed') });
    }
  }

  configure({ threads, hashMb }) {
    const t = Math.max(1, Math.min(this.info.maxThreads, threads | 0 || this.threads));
    const h = Math.max(16, Math.min(this.info.maxHash, hashMb | 0 || this.hashMb));
    this.threads = t;
    this.hashMb = h;
    const all = store('externalEngineSettings') || {};
    all[this.info.id] = { threads: t, hashMb: h };
    store('externalEngineSettings', all);
  }

  async search({ position, movetime = 86_400_000, depth, nodes, newGame = false, multiPV, timeLeft, otherTime, increment, delay, delayPerTimeline, book, skillLevel }) {
    const id = ++this.reqId;
    await this.start();
    if (id !== this.reqId) return id;
    // As the browser engine: no analysis while this browser plays a person online.
    if (gameElsewhere()) {
      enginePaused();
      this.emit({ type: 'error', id, message: 'The engine is off while you play an online game in another tab.' });
      return id;
    }
    this.busy = true;
    this.runningId = id;
    this.lastPosition = position;
    const go = { t: 'go', sid: this.sid, id, position, depth: depth ?? null, movetime, nodes: nodes ?? null,
      multiPv: multiPV || 1, threads: this.threads, hash: this.hashMb, newGame: !!newGame };
    if (timeLeft != null) {
      Object.assign(go, { movetime: null, timeLeft: Math.max(50, Math.round(timeLeft) - RELAY_MARGIN_MS),
        otherTime: otherTime ?? null, increment: increment || 0, delay: delay || 0, delayPerTimeline: delayPerTimeline || 0 });
    } else if (movetime == null) go.movetime = 86_400_000;
    if (skillLevel != null) go.skillLevel = skillLevel;
    if (book != null) go.book = !!book;
    this.lastGo = go;
    if (this.online) { this.pending = null; this.send(go); } else this.pending = go;
    return id;
  }

  /** Whether the app's engine searches rule variant `id` (app proto 3, `variants` in its status). */
  playsVariant(id) {
    const p = this.provider;
    return !!(this.online && p && Number(p.proto) >= 3 && Array.isArray(p.variants) && p.variants.includes(id));
  }

  /**
   * A rule variant's search on the desktop engine (as the browser engine's `vsearch`): resolves
   * to its result, or null if it failed or another search took the engine.
   */
  async vsearch(req, onInfo = null) {
    const id = ++this.reqId;
    await this.start();
    if (id !== this.reqId) return null;
    if (gameElsewhere()) { enginePaused(); return null; }
    this.busy = true;
    this.runningId = id;
    const go = { t: 'go', sid: this.sid, id, variant: { ...req, hashMb: this.hashMb }, movetime: req.movetime || 86_400_000,
      multiPv: req.multiPV || 1, threads: this.threads, hash: this.hashMb, newGame: false };
    this.lastGo = go;
    return new Promise((resolve) => {
      let watch = null;
      const off = this.on((m) => {
        if (m.id !== id) return;
        if (m.type === 'vdone') finish(m.result);
        else if (m.type === 'error') finish(null);
        else if (m.type === 'info' && onInfo && m.line && m.line.startsWith('vinfo ')) onInfo(m.line);
      });
      const finish = (r) => { off(); clearInterval(watch); resolve(r); };
      watch = setInterval(() => { if (this.reqId !== id) finish(null); }, 250);
      if (this.online) { this.pending = null; this.send(go); } else this.pending = go;
    });
  }

  stop() {
    if (this.busy && this.runningId != null) this.send({ t: 'stop', sid: this.sid, id: this.runningId });
    this.busy = false;
    this.pending = null;
    this.reqId++;
  }

  restart() { this.stop(); }

  close() {
    this.stop();
    clearInterval(this.beat);
    if (this.onHide) removeEventListener('pagehide', this.onHide);
    if (this.channel) this.channel();
    this.channel = null;
    this.ready = null;
    this.online = false;
  }
}

const engines = new Map();
function sharedEngine(info) {
  let e = engines.get(info.id);
  if (!e) { e = new ExternalEngine(info); engines.set(info.id, e); }
  return e;
}

/**
 * The engine a page analyses with: the browser's own (`browser`, shared with Play) or the
 * external engine chosen in the engine settings, switched under the same interface. Events
 * come from the engine in use only. With `fallback` (the Broadcast panel, whose stream should
 * never lose its evaluation) the browser's engine runs while the chosen desktop app is not
 * running, and the desktop engine takes over as soon as it is.
 */
export class EngineSwitch {
  constructor(browser, { fallback = false, play = false } = {}) {
    this.browser = browser;
    this.fallback = fallback;
    // Games: the desktop engine plays only while it is on (nativePlay), running and new enough;
    // the browser's otherwise, and a switch back to the desktop waits for the next search.
    this.play = play;
    this.listeners = new Set();
    this.externals = new Map();
    this.chosen = null; // the external engine chosen, if any
    this.browser.on((m) => { if (this.cur === this.browser) this.emit(m); });
    if (play) onNativePlay(() => this.select(engineChoice()));
    this.cur = this.browser;
    this.select(engineChoice());
    onEngineChoice((c) => this.select(c));
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of this.listeners) fn(ev); }

  /** Use engine `choice` ('browser' or an external engine's id). */
  select(choice) {
    const all = externalEngines();
    // Games use the paired desktop app even when the analysis board is set to the browser's.
    const info = all.find((e) => e.id === choice) || (this.play ? all[0] : null);
    let ext = null;
    if (info) {
      ext = this.externals.get(info.id);
      if (!ext) {
        // One connection per desktop app in this page (a realtime channel's name is unique),
        // shared as the browser's engine is between the analysis board and games.
        const e = sharedEngine(info);
        e.on((m) => {
          if (m.type === 'status') {
            if (this.chosen === e) { this.route(); this.emit(m); }
            return;
          }
          if (this.cur === e) this.emit(m);
        });
        this.externals.set(info.id, e);
        ext = e;
      }
      if (!this.play || nativePlay()) ext.start();
    }
    this.chosen = ext;
    this.route();
  }

  /** The desktop engine may take over now (games: it is on, running and plays games). */
  usable(e) {
    if (!e) return false;
    if (this.play) return nativePlay() && e.online && e.canPlay;
    return !this.fallback || e.online;
  }

  /** Point at the engine to use now. */
  route(searching = false) {
    const next = this.usable(this.chosen) ? this.chosen : this.browser;
    if (next === this.cur) return;
    // A game's search on the browser engine finishes there; the desktop takes the next one.
    if (this.play && !searching && next.external && this.cur.busy) return;
    this.cur.stop();
    this.cur = next;
    this.emit({ type: 'switch', external: !!next.external });
  }

  /** The external engine in use (null when the browser's runs). */
  get external() { return this.cur.external ? this.cur : null; }
  get reqId() { return this.cur.reqId; }
  get ready() { return this.cur.ready; }
  get busy() { return this.cur.busy; }
  get shared() { return this.cur.shared; }
  get threads() { return this.cur.threads; }
  get hashMb() { return this.cur.hashMb; }
  get threadsActive() { return this.cur.threadsActive; }
  get lastPosition() { return this.cur.lastPosition; }
  start() { return this.cur.start(); }
  search(opts) {
    if (this.play) this.route(true);
    return this.cur.search(opts);
  }
  /** A rule variant's search: on the desktop engine when it plays the variant, else the browser's. */
  vsearch(req, onInfo) {
    if (this.play) this.route(true);
    const ext = this.external;
    const e = ext && ext.playsVariant(req.variant) ? ext : this.browser;
    this.vcur = e;
    return e.vsearch(req, onInfo);
  }
  /** The engine running the last variant search. */
  get vengine() { return this.vcur || this.cur; }
  stop() { this.cur.stop(); }
  configure(s) { this.cur.configure(s); }
  restart() { this.cur.restart(); }
}
