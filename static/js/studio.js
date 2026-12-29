// The control panel's studio board (broadcast.html): the live game, playable and movable.
//
// - Camera: dragging or scrolling it puts the stream's camera in Free mode, and the overlay's
//   camera then follows this board's (the board is shaped as the overlay's, so both frame the
//   same part of the multiverse).
// - Variations: an action played here starts a variation from the live position (as on
//   chess.com's broadcasts): the stream shows it with its board greyed out and an Analysis
//   badge, and Kairos analyses it here, until "Back to live". The live game keeps coming in
//   meanwhile.
// It works the same for either board source (an online game followed by the panel, or the
// Analysis board's cast): it only needs the source's position packets.
import { MultiverseView } from './board.js';
import { MoveInput } from './input.js';
import { Rules, parseInfo } from './kairos.js';
import { positionPacket, enginePacket } from './cast.js';
import { $ } from './util.js';

const CAMERA_MS = 80; // the most often the camera is sent while it moves

export class Studio {
  /**
   * `hooks`: {send(type, data), camera() (the cast state's camera), goFree() (the user moved
   * the camera), engine() (a promise of the shared Engine), onAnalysis(on) (a variation is
   * shown or left), report(view) (fair play, for a position analysed here)}.
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.board = new MultiverseView($('#board'));
    this.input = new MoveInput(this.board);
    // The arrows and squares drawn here (right click) show on the stream.
    this.board.onMarks = (m) => this.hooks.send('marks', { src: 'studio', ...m });
    this.rules = null;
    this.tree = null;
    this.node = 0;
    this.liveNode = 0;
    this.root = null; // the position the variation starts from
    this.live = null; // the source's latest position packet
    this.analysing = false;
    this.searchId = null;
    this.pvSet = null;
    this.engPacket = null;
    this.sendTimer = 0;
    this.camAt = 0;
    this.camera = null; // the camera last sent: {x, y, s, w, h, src}
    this.bindCamera();
  }

  async init() {
    this.rules = await Rules.create();
    this.input.attach({
      mode: 'analysis',
      rules: this.rules,
      node: () => this.node,
      canMove: () => !!this.tree,
      submit: async (moves) => this.play(moves),
    });
    if (this.live) this.setLive(this.live);
  }

  // ---------------------------------------------------------------- the live game
  /** A new packet from the board source (or none). */
  setLive(pkt) {
    const prev = this.live;
    this.live = pkt;
    if (!this.rules) return;
    if (!pkt) return this.renderStatus();
    if (this.analysing) return this.renderStatus();
    if (prev && prev.key === pkt.key && this.tree) return this.renderStatus();
    this.rebuild(pkt.view.position);
    this.showNew(!prev);
  }

  /** Rebuild the studio's tree as the live game: its start, then its actions (a position is
   * "<start> moves <action> submit …"). The variation grows from `liveNode`. */
  rebuild(position) {
    this.root = position;
    const at = position.indexOf(' moves ');
    let r = this.rules.call({ cmd: 'new', position: at < 0 ? position : position.slice(0, at) });
    let node = 0;
    const line = at < 0 ? '' : position.slice(at + 7).trim();
    if (line) {
      r = this.rules.call({ cmd: 'play_line', node: 0, line });
      node = r.node;
    }
    this.tree = r.tree;
    this.node = this.liveNode = node;
    this.input.reset();
  }

  /** Draw the current node, moving the camera as the stream's mode says (not in Free mode). */
  showNew(fresh) {
    const mode = this.hooks.camera().mode;
    const v = this.input.refresh(mode === 'follow');
    if (mode === 'fit') this.board.fit(!fresh, true);
    else if (mode === 'present' || (mode === 'free' && fresh)) this.board.goPresent(!fresh);
    this.renderStatus();
    return v;
  }

  // ---------------------------------------------------------------- variations
  play(moves) {
    const r = this.rules.call({ cmd: 'play', node: this.node, moves });
    this.tree = r.tree;
    this.node = r.node;
    this.analysing = true;
    this.showNew(false);
    this.publish();
  }

  /** One action back; from the first one, back to the live game. */
  back() {
    if (!this.analysing) return;
    const parent = this.tree.nodes[this.node].parent;
    if (parent == null || parent === this.liveNode) return this.backToLive();
    this.node = parent;
    this.input.reset();
    this.showNew(false);
    this.publish();
  }

  backToLive() {
    if (!this.analysing && !this.input.active) return;
    this.analysing = false;
    this.stopSearch();
    this.hooks.onAnalysis(false);
    if (this.live) {
      this.rebuild(this.live.view.position);
      this.showNew(false);
    } else this.renderStatus();
  }

  /** The variation's packet: the game's actions, then the variation's (marked `var`). */
  packet() {
    const live = this.live;
    const p = positionPacket(this.rules, this.tree, this.node, { src: 'studio', variant: live ? live.variant : null, recent: 16 });
    const acts = Math.min(this.depth(), p.recent.length);
    const recent = p.recent.map((a, i) => (i >= p.recent.length - acts ? { ...a, var: true } : a));
    return { ...p, recent, analysis: true, liveLast: live ? live.last : null };
  }

  publish() {
    const pkt = this.packet();
    this.hooks.send('position', pkt);
    this.hooks.onAnalysis(true);
    this.renderStatus();
    this.search(pkt.view);
  }

  /** For an overlay that just opened: the variation, its analysis and the free camera. */
  resend() {
    if (this.analysing && this.tree) {
      this.hooks.send('position', this.packet());
      if (this.engPacket) this.hooks.send('engine', this.engPacket);
    }
    if (this.camera && this.hooks.camera().mode === 'free') this.hooks.send('camera', this.camera);
    // (An empty board says nothing: another panel's drawings may be the ones shown.)
    const marks = this.board.getMarks();
    if (marks.squares.length || marks.arrows.length) this.hooks.send('marks', { src: 'studio', ...marks });
  }

  // ---------------------------------------------------------------- Kairos on the variation
  async search(view) {
    this.pvSet = null;
    this.engPacket = { src: 'studio', key: view.position, depth: 0, score: null, lines: [], arrows: [] };
    this.hooks.send('engine', this.engPacket);
    if (['checkmate', 'stalemate', 'exiled-white', 'exiled-black', 'repetition'].includes(view.status)) return this.stopSearch();
    if (this.hooks.allowSearch?.() === false) return this.stopSearch();
    const engine = await this.hooks.engine();
    if (!this.analysing || this.hooks.allowSearch?.() === false) return;
    this.hooks.report(view);
    this.searchView = view;
    this.searchNode = this.node;
    engine.search({ position: view.position, depth: 64, movetime: 86_400_000, multiPV: 3 }).catch(() => {});
    this.searchId = engine.reqId;
  }

  stopSearch() {
    this.searchId = null;
    this.searchView = null;
  }

  /** An engine message; true when it was this board's search. */
  onEngine(m) {
    if (m.id == null || m.id !== this.searchId) return false;
    if (m.type !== 'info') return true;
    const info = parseInfo(m.line, !!this.searchView.player);
    if (info.depth == null || (info.cp == null && info.mate == null) || !info.pv) return true;
    const k = info.multipv || 1;
    if (k === 1) {
      if (this.pvSet) this.publishEngine(this.pvSet);
      this.pvSet = { ...info, lines: [info] };
    } else if (this.pvSet && this.pvSet.depth === info.depth && k <= 3) {
      this.pvSet.lines[k - 1] = info;
    }
    if (this.pvSet && (this.pvSet.lines.filter(Boolean).length >= 3 || !this.engPacket.score)) this.publishEngine(this.pvSet);
    return true;
  }

  publishEngine(set) {
    if (!set || !this.searchView || this.hooks.allowSearch?.() === false) return;
    if (!this.engPacket?.depth) this.hooks.report(this.searchView, true);
    this.engPacket = enginePacket(this.rules, this.searchNode, set, { src: 'studio', key: this.searchView.position, player: this.searchView.player });
    if (!this.sendTimer) {
      this.sendTimer = setTimeout(() => {
        this.sendTimer = 0;
        if (this.engPacket && this.analysing) this.hooks.send('engine', this.engPacket);
      }, 300);
    }
  }

  // ---------------------------------------------------------------- camera
  bindCamera() {
    const canvas = $('#board');
    let down = null;
    // A drag (past a few pixels) or the wheel is the user moving the camera: Free mode. A
    // click (selecting a piece) is not.
    canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointermove', (e) => {
      if (down && e.buttons && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
        down = null;
        this.hooks.goFree();
      }
    });
    addEventListener('pointerup', () => { down = null; });
    canvas.addEventListener('wheel', () => this.hooks.goFree(), { passive: true });
    const tick = (now) => {
      this.sendCamera(now);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /** This board's camera, for the overlay: centre, scale and the board's size in pixels. */
  cameraNow() {
    const b = this.board;
    return b.w ? { x: b.cam.x, y: b.cam.y, s: b.cam.s, w: b.w, h: b.h, src: 'studio' } : null;
  }

  sendCamera(now, force = false) {
    if (this.hooks.camera().mode !== 'free') return;
    const c = this.cameraNow();
    if (!c) return;
    const l = this.camera;
    const same = l && Math.abs(l.x - c.x) < 1e-3 && Math.abs(l.y - c.y) < 1e-3 && Math.abs(l.s / c.s - 1) < 1e-3 && l.w === c.w && l.h === c.h;
    if (!force && (same || now - this.camAt < CAMERA_MS)) return;
    this.camAt = now;
    this.camera = c;
    this.hooks.send('camera', c);
  }

  /** The panel's camera buttons, on this board too (in Free mode they move the stream). */
  cameraAction(a) {
    const b = this.board;
    if (!b.view) return;
    if (a === 'fit') b.fit(true, false);
    else if (a === 'present') b.goPresent(true);
    else if (a === 'zoom-in') b.zoomAt(1.25);
    else if (a === 'zoom-out') b.zoomAt(0.8);
  }

  /** The stream's camera mode changed: show what the stream now shows. */
  modeChanged(mode) {
    const b = this.board;
    if (!b.view) return;
    if (mode === 'fit') b.fit(true, true);
    else if (mode === 'present' || mode === 'follow') b.goPresent(true);
    else this.sendCamera(performance.now(), true);
  }

  // ---------------------------------------------------------------- status
  renderStatus() {
    const badge = $('#studio-mode');
    badge.textContent = this.analysing ? 'Analysis' : 'Live';
    badge.classList.toggle('analysis', this.analysing);
    $('#studio-area').classList.toggle('analysis', this.analysing);
    this.board.setMuted(this.analysing);
    $('#studio-back').disabled = !this.analysing;
    $('#studio-live').disabled = !this.analysing;
    const s = $('#studio-status');
    const live = this.live;
    if (!live) {
      s.textContent = 'No game yet.';
      return;
    }
    const last = live.last ? `${live.last.num}${live.last.black ? '…' : '.'} ${live.last.text}` : 'the start';
    if (!this.analysing) {
      s.textContent = `After ${last}. Play a move here to show a variation.`;
      return;
    }
    const acts = this.tree ? this.depth() : 0;
    const moved = this.root !== live.view.position;
    s.textContent = `Variation, ${acts} action${acts === 1 ? '' : 's'} from the live position.` + (moved ? ` The game went on meanwhile (last ${last}).` : '');
  }

  depth() {
    let n = 0;
    for (let c = this.node; c != null && c !== this.liveNode && c !== 0; c = this.tree.nodes[c].parent) n++;
    return n;
  }
}
