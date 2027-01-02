// An online game's page, ./game/<id> (after infinitechess.org's game and challenge pages). The
// same link is first a private challenge (its owner shares it; a friend accepts), then the game:
// two people, or one against Kairos running in their browser (this page plays its actions); and
// anyone else watches. The server keeps the clocks and decides every result; this page shows the
// game live, sends actions, and follows the server: a player who leaves (the opponent may claim
// the game after 10 s if they closed the page, else after 30 s to 5 min by the time control, never
// in an untimed game; shown by the opponent's name, not in the chat), draw offers, the
// rematch handshake, and the players' and spectators' chats.
import { Rules } from './kairos.js';
import { sounds } from './sound.js';
import { moveText } from './notation.js';
import { preview } from './openings.js';
import { gameView, setGameView } from './prefs.js';
import { sb, rowById, rpc, query, edge, pid, tab, live, setPresence, serverNow, syncClock, onConnection, onPing, intent, isOutstanding, report } from './net.js';
import { tcLabel, tcText, speed, clockText, sideClock, gameLabel, gameText, gameSpeed } from './tc.js';
import { account, ratingText, profileHref, refreshAccount } from './account.js';
import { refreshChallenges } from './header.js';
import * as fairplay from './fairplay.js';
import { reportCrash } from './crash.js';
import * as movesign from './movesign.js';
import { $, el, toast, onWindow, store, confirmDialog, scrollIntoBox } from './util.js';
import { showStatus } from './game-status.js';
import { goTo, shareUrl } from './nav.js';

/** An action block that appears ignores clicks this long (one meant for the block it replaced). */
const GRACE_MS = 667;
/** Draw offers and resignation need a second click within this long. */
const CONFIRM_MS = 3000;
/**
 * Kairos's time in a game without a clock: this clock every turn, never running down, so that it
 * decides for itself as on a real one: about 3 s for a simple position, longer for a hard one or
 * while its best action changes, and never past a third of `timeLeft` (10 s, about as long as a
 * wait holds a person's attention). The levels below 8 take a fixed time.
 */
const UNTIMED_CLOCK = { movetime: null, timeLeft: 30000, increment: 3900 };
const UNTIMED_MOVETIME = 3000;
/** Kairos's search is tried this many times (the engine restarted between) before the game is aborted. */
const ENGINE_TRIES = 3;
/** Positions the rules end: Kairos has no action there, and the server ends the game. */
const OVER = new Set(['checkmate', 'stalemate', 'exiled-white', 'exiled-black', 'repetition']);
/** A Kairos turn in a position that is over reads the game again this often (ms), this many times, until the end shows. */
const OVER_POLL_MS = 1500;
// Below this on Kairos's clock, this much of its delay is kept back: the time its action takes to
// the server comes off the clock once the delay is used up.
const LOW_CLOCK_MS = 5000;
const DELAY_MARGIN_MS = 250;
/** A move request with no answer this long (ms) is sent again (online.js send). */
const MOVE_TIMEOUT_MS = 10000;
/** An opponent's action shown from its broadcast and not in the database this long (ms) is taken back (its page gives up on it after three tries of MOVE_TIMEOUT_MS). */
const AHEAD_WAIT_MS = 35000;
const OVER_POLLS = 10;

/** Notices no longer shown in the chat. */
/** The quick messages (lichess's), all a guest's public game allows. */
export const CHAT_PRESETS = ['Hello', 'Good luck', 'Have fun!', 'You too!', 'Good game', 'Well played', 'Thank you', "I've got to go", 'Bye!'];
const QUIET_NOTICES = new Set(['disconnect-voluntary', 'disconnect-involuntary', 'reconnected']);
/** The chat's notices, in words: [the player's own, the opponent's] (the variant games' chat too). */
export const NOTICES = {
  'draw-offered': ['You offered a draw.', 'Opponent offered a draw.'],
  'draw-declined': ['Draw offer declined.', 'Draw offer declined.'],
  'draw-accepted': ['Draw offer accepted.', 'Draw offer accepted.'],
  'takeback-offered': ['You asked for a takeback.', 'Opponent asked for a takeback.'],
  'takeback-accepted': ['Takeback accepted.', 'Takeback accepted.'],
  'takeback-declined': ['Takeback declined.', 'Takeback declined.'],
  'takeback-cancelled': ['Takeback cancelled.', 'Takeback cancelled.'],
  'rematch-offered': ['You offered a rematch.', 'Opponent offered a rematch.'],
  'rematch-accepted': ['Rematch accepted.', 'Rematch accepted.'],
  'disconnect-voluntary': ['You disconnected.', 'Opponent disconnected.'],
  'disconnect-involuntary': ['You lost connection.', 'Opponent lost connection.'],
  reconnected: ['You reconnected.', 'Opponent reconnected.'],
  'postgame-left': ['You left.', 'Opponent left.'],
  'postgame-returned': ['You returned.', 'Opponent returned.'],
  'drawback-revealed': ['You revealed your drawback.', 'Opponent revealed their drawback.'],
};

/**
 * Ms until side or seat `who` may ask for a takeback again in game `row`, after those declined or
 * withdrawn (lichess's: 10 s, 40 s, 90 s...; the database's private.takeback_ready).
 */
export function takebackWait(row, who) {
  const no = (row.takeback_no || {})[who];
  return no ? Math.max(0, Date.parse(no.at) + 10000 * Math.min(no.n, 10) ** 2 - serverNow()) : 0;
}

/** Seconds the + beside the opponent's clock gives (the database's, and lichess's). */
const GIVEN_S = 15;
/** A notice of chat entry `c` in words (`mine`: the player's own). */
export function noticeText(c, mine) {
  if (c.notice === 'more-time') return mine ? `You gave your opponent ${c.times * GIVEN_S} seconds.` : `Opponent gave you ${c.times * GIVEN_S} seconds.`;
  const words = NOTICES[c.notice];
  return words ? words[mine ? 0 : 1] : c.notice;
}
/** Chat entries with time given several times in a row as one; `who(c)`: whose entry it is. */
export function mergeGiven(chat, who) {
  const out = [];
  for (const c of chat) {
    const last = out[out.length - 1];
    if (c.notice !== 'more-time') out.push(c);
    else if (last && last.notice === 'more-time' && who(last) === who(c)) last.times++;
    else out.push({ ...c, times: 1 });
  }
  return out;
}

/** "White wins by checkmate." and the like, for a finished game. */
export function resultText(result, termination) {
  if (result === '*' || termination === 'aborted') return 'Game aborted';
  const winner = result === '1-0' ? 'White' : result === '0-1' ? 'Black' : null;
  // Exiled kings: the loser, stalemated, has no king on an active timeline (the winner exiles
  // nothing).
  if (termination === 'exiled' && winner) return `${winner} wins: ${winner === 'White' ? 'Black' : 'White'} is stalemated, with no king on an active timeline.`;
  const label = {
    checkmate: 'checkmate', time: 'time forfeit', resignation: 'resignation',
    disconnect: 'abandonment', stalemate: 'stalemate', repetition: 'seven-fold repetition', agreement: 'agreement', abandonment: 'abandonment',
  }[termination] || termination;
  return winner ? `${winner} wins by ${label}.` : `Draw by ${label}.`;
}

export class OnlineGame {
  constructor(app) {
    this.app = app;
    this.board = app.board;
    this.input = app.input;
    this.engine = app.playEngine;
    this.source = {
      mode: 'play',
      rules: null,
      node: () => this.cur,
      canMove: () => this.myTurn(),
      blocked: () => this.blockedHint(),
      submit: (moves) => this.submit(moves),
      onView: (v, draft) => {
        if (draft && draft.length) fairplay.boardTouched();
        this.onView(v);
      },
      onClick: (sq) => {
        if (sq && this.myTurn()) fairplay.boardTouched();
        return false;
      },
    };
    onWindow('notation-change', () => { if (this.tree) this.renderMoves(); });
  }

  async init() {
    this.rules = await Rules.create();
    this.source.rules = this.rules;
    this.engine.on((m) => this.onEngine(m));
    $('#og-moves').addEventListener('click', (e) => {
      const c = e.target.closest('[data-id]');
      if (c) { if (+c.dataset.id === this.cur) this.board.focusAction(); else this.goto(+c.dataset.id); } // again: to its boards
    });
    $('#og-nav-first').onclick = () => this.step('first');
    $('#og-nav-prev').onclick = () => this.step('prev');
    $('#og-nav-next').onclick = () => this.step('next');
    $('#og-nav-last').onclick = () => this.step('last');
    this.confirmable($('#og-draw'), () => this.act('draw', 'game_offer_draw', {}, () => this.canOfferDraw()));
    this.confirmable($('#og-resign'), () => this.act('resign', 'game_resign', {}, () => this.live() && this.row.ply > 1));
    $('#og-takeback').onclick = () => this.act('takeback', 'game_takeback', { p_yes: this.row.takeback_by !== this.role }, () => this.canTakeback() || this.takebackAsked());
    $('#og-takeback-yes').onclick = (e) => this.graced(e) || this.act('takeback', 'game_takeback', { p_yes: true }, () => this.takebackOffered());
    $('#og-takeback-no').onclick = (e) => this.graced(e) || this.act('takeback', 'game_takeback', { p_yes: false }, () => this.takebackOffered());
    $('#og-give').onclick = () => this.act('give', 'game_give_time', {}, () => this.canGiveTime());
    $('#og-abort').onclick = () => this.act('abort', 'game_abort', {}, () => this.live() && this.row.ply <= 2);
    $('#og-draw-yes').onclick = (e) => this.graced(e) || this.act('draw-answer', 'game_answer_draw', { p_accept: true }, () => this.drawOffered());
    $('#og-draw-no').onclick = (e) => this.graced(e) || this.act('draw-answer', 'game_answer_draw', { p_accept: false }, () => this.drawOffered());
    $('#og-claim-win').onclick = () => this.act('claim', 'game_claim', { p_draw: false }, () => this.live());
    $('#og-claim-draw').onclick = () => this.act('claim', 'game_claim', { p_draw: true }, () => this.live());
    $('#og-rematch').onclick = (e) => this.graced(e) || this.rematch();
    // Blindfold's Peek: the pieces show while the button is held; each press is counted.
    const peek = $('#og-peek');
    peek.addEventListener('pointerdown', (e) => { e.preventDefault(); this.peek(true); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) peek.addEventListener(ev, () => this.peek(false));
    peek.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); this.peek(true); } });
    peek.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') this.peek(false); });
    window.addEventListener('blur', () => this.peek(false));
    $('#og-chat-form').onsubmit = (e) => { e.preventDefault(); this.say(); };
    $('#og-chat-input').oninput = () => $('#og-chat-error').classList.add('hidden');
    $('#og-chat-tab-players').onclick = () => { this.chatRoom = 'players'; this.renderChat(); };
    $('#og-chat-tab-spectators').onclick = () => { this.chatRoom = 'spectators'; this.renderChat(); };
    $('#og-chat-on').onchange = (e) => { store('chatOn', e.target.checked); this.renderChat(); };
    $('#og-chat-presets').replaceChildren(...CHAT_PRESETS.map((t) =>
      el('button', { type: 'button', text: t, onclick: () => this.say(t) })));
    account.onChange(() => { if (this.active && this.row) this.renderChat(); });
    $('#challenge-copy').onclick = () => this.copyLink();
    $('#challenge-cancel').onclick = () => this.cancelChallenge();
    $('#challenge-accept').onclick = () => this.acceptChallenge();
    $('#challenge-decline').onclick = () => this.declineChallenge();
    $('#challenge-retry').onclick = () => this.open(this.id);
    onPing((r) => {
      if (this.active && r.superseded && this.role && this.row && !this.superseded) {
        this.superseded = true;
        toast('Another window connected to the game.');
        goTo('./');
      }
    });
    onConnection((on) => this.onConnection(on));
    document.addEventListener('visibilitychange', () => {
      this.flashTitle();
      // A phone's paused tab hears nothing: the challenge may have been accepted, or gone, meanwhile.
      if (!document.hidden && this.active) this.challengeGone(true);
    });
    window.addEventListener('beforeunload', (e) => {
      // Leaving a game in progress: the browser asks first.
      if (this.active && this.role && this.live() && !this.leaving) e.preventDefault();
    });
    this.scheduleTick(100);
    setInterval(() => this.renderMeta(), 30000);
  }

  // ---------------------------------------------------------------- page life
  async activate(params) {
    this.active = true;
    const id = params && params.get('id');
    if (!id || !/^[0-9A-Za-z]{4,16}$/.test(id)) {
      this.reset();
      this.id = null;
      this.showEnded('This link is not complete', 'Part of the address is missing or mistyped. Ask your friend to send the link again.');
      return;
    }
    // Accept from the header's challenges: the challenge opens and is accepted at once.
    this.autoAccept = params.get('accept') === '1';
    if (this.autoAccept) history.replaceState(null, '', `./game/${id}`);
    // Always (re)open: coming back to a game is a reconnect (the server closes our absence).
    await this.open(id);
    // Replay a completed game at the requested position, including the initial board.
    const ply = Number(params.get('ply'));
    if (params.has('ply') && this.id === id && this.active && (this.finished || this.row?.result)
        && this.tree && Number.isInteger(ply) && ply >= 0 && ply <= this.lans.length) {
      this.goto(this.nodeAtPly(ply));
    }
  }

  deactivate() {
    this.active = false;
    fairplay.gameOver();
    this.turnOn = false;
    this.peeking = false;
    // The board is shared with the other pages: they show everything.
    this.board.setVisibility({ mode: 'normal' });
    this.loading(false);
    this.close();
    $('#challenge').classList.add('hidden');
  }

  close() {
    if (this.offs) for (const off of this.offs) off();
    this.offs = null;
    setPresence(null);
    this.stopEngine();
    this.restoreTitle();
  }

  reset() {
    this.close();
    Object.assign(this, {
      row: null, role: null, finished: null, tree: null, cur: 0, lans: [], start: null, pending: null,
      chat: [], chatSince: 0, specChat: [], specSince: 0, chatRoom: null, shownRoom: null, searchFor: null, flagFor: null, lowtimePlayed: false, superseded: false,
      detached: false, spectators: 0, me: null, prevRow: null, revealAt: 0,
      // Broadcast actions (movesign.js): our signing key (not `key`, the page's keyboard handler,
      // which a field of that name would hide), the channel's sender, the opponent's action shown
      // before the database confirmed it ({ply, lan, at}), and our reply to it held until then.
      signKey: null, channelSend: null, ahead: null, queued: null,
      // When this page saw the turn it is now ours to play ({ply, at}): the think time sent for lag compensation.
      turnSeen: null,
      // Blindfold's Peek held down.
      peeking: false,
    });
    this.board.setVisibility({ mode: 'normal' });
  }

  async open(id) {
    this.reset();
    this.id = id;
    this.engineTries = 0;
    // Nothing is shown until the game is drawn from our side: the board still holds the page
    // shown before (as infinitechess.org keeps its canvas hidden until the game has loaded).
    $('#challenge').classList.add('hidden');
    $('#workspace').classList.remove('hidden');
    this.loading(true);
    this.me = await pid;
    if (!sb()) {
      toast('Online play is not available right now.', { error: true });
      return;
    }
    const st = await this.reach('challenge_open', id);
    if (!st) return;
    if (st.kind === 'open') {
      this.showChallenge(st);
      if (this.autoAccept && !st.owner && !st.ingame) this.acceptChallenge();
      this.autoAccept = false;
      return;
    }
    await this.openGame();
  }

  /**
   * Ask the server for what is at `id` (`fn`: challenge_open or game_open). A connection that fails
   * is tried again, then the page says so. Null if there is no answer or the page was left meanwhile.
   */
  async reach(fn, id) {
    const here = () => this.active && this.id === id;
    for (let n = 1; ; n++) {
      try {
        const r = await rpc(fn, { p_tab: tab, p_id: id });
        return here() ? r : null;
      } catch (e) {
        if (!here()) return null;
        if (!e.network || n === 3) {
          this.showEnded('Could not open this link', e.network ? 'The server could not be reached. Check your connection and try again.' : e.message, { retry: true });
          return null;
        }
        await new Promise((f) => setTimeout(f, n * 1000));
        if (!here()) return null;
      }
    }
  }

  // ---------------------------------------------------------------- the challenge page
  /** Nothing to play at this link: say why, and stay (a trip to the lobby looked like a broken site). */
  showEnded(title, text, { retry = false } = {}) {
    this.challenge = null;
    $('#workspace').classList.add('hidden');
    $('#challenge').classList.remove('hidden');
    for (const s of ['#challenge-preview', '#challenge-props', '#challenge-owner', '#challenge-visitor']) $(s).classList.add('hidden');
    $('#challenge-ended').classList.remove('hidden');
    $('#challenge-title').textContent = title;
    $('#challenge-ended-text').textContent = text;
    $('#challenge-retry').classList.toggle('hidden', !retry);
  }

  showChallenge(st) {
    this.challenge = st;
    this.lastChallenge = st;
    $('#workspace').classList.add('hidden');
    $('#challenge').classList.remove('hidden');
    $('#challenge-ended').classList.add('hidden');
    for (const q of ['#challenge-preview', '#challenge-props']) $(q).classList.remove('hidden');
    const s = st.seek;
    const tc = { base_ms: s.base_ms, inc_ms: s.inc_ms, delay_ms: s.delay_ms, tl_delay_ms: s.tl_delay_ms };
    // Different clocks: the owner's is in the seek's own fields, the opponent's in opp_*.
    const oppTc = s.opp_base_ms != null ? { base_ms: s.opp_base_ms, inc_ms: s.opp_inc_ms, delay_ms: s.opp_delay_ms, tl_delay_ms: s.opp_tl_delay_ms } : null;
    const [myTc, theirTc] = oppTc ? (st.owner ? [tc, oppTc] : [oppTc, tc]) : [tc, tc];
    const clockSpan = oppTc
      ? el('span', { title: `You: ${tcText(myTc)}. ${st.owner ? 'Your opponent' : s.owner_name || 'Your opponent'}: ${tcText(theirTc)}`, text: `You ${tcLabel(myTc)} · ${st.owner ? 'Opponent' : s.owner_name || 'Opponent'} ${tcLabel(theirTc)}` })
      : el('span', { title: tcText(tc), text: `${speed(tc)} ${tcLabel(tc)}` });
    const to = s.to_user ? s.to_name : null;
    $('#challenge-title').textContent = to ? (st.owner ? `Challenge to ${to}` : `Challenge from ${s.owner_name}`)
      : st.owner ? 'Challenge a friend' : 'Open challenge';
    $('#challenge-wait').textContent = to ? `Waiting for ${to} to accept. They see your challenge at the top of every page; you can also send them this link:`
      : 'Send this link to your friend to play, and keep this page open until they join:';
    const side = s.color ? (st.owner ? (s.color === 1 ? 'You play White' : 'You play Black') : (s.color === 1 ? 'You play Black' : 'You play White')) : 'Sides drawn at random';
    $('#challenge-props').replaceChildren(...[
      el('span', { text: s.variant }), ' · ', clockSpan, ' · ',
      el('span', { text: s.rated ? 'Rated' : 'Casual' }), ' · ', el('span', { text: side }),
      !st.owner && s.owner_name ? el('span', { text: ` · from ${s.owner_name}${s.owner_rating != null ? ` (${ratingText(s.owner_rating, s.owner_provisional)})` : ''}` }) : null,
    ].filter((x) => x != null));
    try {
      this.rules.call({ cmd: 'new', position: s.position });
      $('#challenge-preview').replaceChildren(preview(this.rules.call({ cmd: 'view', node: 0, draft: [] }).view));
    } catch (e) { $('#challenge-preview').replaceChildren(); }
    $('#challenge-owner').classList.toggle('hidden', !st.owner);
    $('#challenge-visitor').classList.toggle('hidden', st.owner);
    $('#challenge-link').textContent = this.link();
    $('#challenge-ingame').classList.toggle('hidden', !st.ingame);
    if (st.ingame) $('#challenge-rejoin').href = `./game/${st.ingame.id}`;
    const mine = !s.to_user || (account.profile && account.profile.user_id === s.to_user);
    $('#challenge-accept').disabled = !!st.ingame || !mine;
    // A challenge to you can be declined here too.
    $('#challenge-decline').classList.toggle('hidden', !(s.to_user && mine));
    $('#challenge-decline').disabled = false;
    $('#challenge-notyours').classList.toggle('hidden', mine);
    if (!mine) $('#challenge-notyours').textContent = `This challenge is for ${s.to_name}.`;
    // The owner's page keeps the challenge alive (it expires 10 minutes after the owner leaves).
    if (st.owner) setPresence('challenge', this.id);
    const id = this.id;
    this.offs = [
      // Accepted or cancelled: its seek goes.
      live(`challenge-${id}`, {
        table: 'seeks', filter: `id=eq.${id}`,
        onChange: (p) => { if (p.eventType === 'DELETE') this.challengeGone(); },
      }),
      live(`challenge-active-${this.me}`, {
        table: 'active_players', filter: `player=eq.${this.me}`,
        onChange: (p) => {
          if (p.eventType !== 'DELETE' && p.new.game_id === id) this.challengeGone();
          else if (p.eventType !== 'DELETE') this.setChallengeIngame(p.new);
          else this.setChallengeIngame(null);
        },
      }),
    ];
  }

  setChallengeIngame(a) {
    $('#challenge-ingame').classList.toggle('hidden', !a);
    if (a) $('#challenge-rejoin').href = `./game/${a.game_id}`;
    $('#challenge-accept').disabled = !!a;
  }

  /**
   * The challenge became a game (go and play it, or watch), or was cancelled (say so). `late`: only
   * a look on coming back to the page, so a challenge that is gone may also have expired.
   */
  async challengeGone(late = false) {
    // Both of the acceptance's events (the seek gone, our active game) call this: one look at a time
    // (two opened the game twice, and the second subscription to its channel failed).
    if (!this.challenge || this.challengeLook) return;
    const id = this.id;
    this.challengeLook = true;
    const st = await rpc('challenge_open', { p_tab: tab, p_id: id }).catch(() => null);
    this.challengeLook = false;
    if (!st || this.id !== id || st.kind === 'open') return;
    this.challenge = null;
    if (st.kind === 'game') {
      if (st.role) sounds.play('start');
      if (this.offs) for (const off of this.offs) off();
      this.offs = null;
      setPresence(null);
      await this.openGame();
    } else {
      // The owner's page only sees it go when it wasn't them: declined (or expired).
      const { owner, seek } = this.lastChallenge;
      this.close();
      if (!owner) this.showEnded('Challenge ended', 'It was cancelled, or its sender was away too long. Ask them for a new link.');
      else if (seek.to_name && !late) this.showEnded('Challenge declined', `${seek.to_name} declined your challenge.`);
      else this.showEnded('Your challenge has ended', `${seek.to_name ? `${seek.to_name} declined it, or it` : 'It'} expired while you were away from this page. Create a new one in the lobby.`);
    }
  }

  link() {
    return shareUrl(`./game/${this.id}`);
  }

  async copyLink() {
    try {
      await navigator.clipboard.writeText(this.link());
    } catch (e) {
      const r = document.createRange();
      r.selectNodeContents($('#challenge-link'));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      document.execCommand('copy');
    }
    const label = $('#challenge-link');
    label.textContent = '✓ Copied';
    setTimeout(() => { if (this.challenge) label.textContent = this.link(); }, 1500);
  }

  async cancelChallenge() {
    this.challenge = null; // our own cancel: no "declined" when its seek goes
    try {
      await rpc('seek_cancel', { p_id: this.id });
      goTo('./');
    } catch (e) { report(e); }
  }

  async declineChallenge() {
    const btn = $('#challenge-decline');
    btn.disabled = true;
    const id = this.id, prev = this.challenge;
    this.challenge = null; // our own decline: no "cancelled" when its seek goes
    try {
      await query('challenge_decline', { p_id: id });
      refreshChallenges();
      toast('Challenge declined.');
      goTo('./');
    } catch (e) {
      report(e);
      this.challenge = prev;
      btn.disabled = false;
    }
  }

  async acceptChallenge() {
    const btn = $('#challenge-accept');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const r = await rpc('seek_accept', { p_tab: tab, p_id: this.id });
      if (r && r.id) {
        refreshChallenges();
        sounds.play('start');
        this.challenge = null;
        if (this.offs) for (const off of this.offs) off();
        this.offs = null;
        await this.openGame();
      }
    } catch (e) {
      report(e);
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- the game
  async openGame() {
    const id = this.id;
    const r = await this.reach('game_open', id);
    if (!r) return;
    if (!r.game) {
      if (r.private) this.showEnded('This game is private', 'Only its players can open it.');
      else this.showEnded('Nothing at this link any more', 'The challenge was cancelled, or its sender was away too long. Ask your friend for a new link.');
      return;
    }
    $('#challenge').classList.add('hidden');
    $('#workspace').classList.remove('hidden');
    syncClock();
    // Our side first, so the board is never drawn from the wrong one.
    this.role = r.role || null;
    this.orient();
    if (!r.live) {
      this.finished = r.game;
      this.loadMoves(r.game.position, r.game.moves.map((m) => m.lan));
      this.showGame();
      return;
    }
    if (this.role) setPresence('game', id);
    const channel = live(`game-${id}`, {
      table: 'live_games', filter: `id=eq.${id}`, feed: r.game.feed || undefined, topic: r.game.private ? undefined : `live:${id}`,
      onChange: (p) => {
        if (p.eventType === 'DELETE') this.evicted();
        else this.applyRow(p.new);
      },
      onSync: () => this.refetch(),
      presence: { key: tab, state: { role: this.role } },
      onPresence: (s) => {
        // Spectators: the people on this page that are not playing.
        this.spectators = Object.values(s).flat().filter((m) => !m.role).length;
        this.renderMeta();
      },
      broadcast: { move: (m) => this.onBroadcast(m) },
    });
    this.offs = [channel];
    this.channelSend = channel.send;
    this.applyRow(r.game, { initial: true });
    // Our key for the actions we broadcast (a game between people: Kairos's actions come from the database only).
    if (this.role && !r.game.engine_color && !r.game.result) {
      movesign.newKey().then((key) => {
        if (this.id !== id) return;
        this.signKey = key;
        rpc('game_key', { p_id: id, p_key: key.pub }).catch(() => {});
      }).catch(() => {});
    }
    if (this.role) this.loadChat();
    this.loadSpecChat();
    this.showGame();
  }

  async refetch() {
    if (!this.row) return;
    const { data } = await rowById('live_games', this.id);
    if (!data) return this.evicted();
    // A read from before what realtime has told us since (it answered late) never takes the game back.
    const held = this.row;
    if (held && ((held.result && !data.result) || (data.ply < held.ply && (data.takebacks || 0) <= (held.takebacks || 0)))) return;
    this.applyRow(data, { resync: true });
  }

  /** The live row went (both players left after the game): it stays on screen, from the record. */
  async evicted() {
    if (this.detached) return;
    this.detached = true;
    const { data } = await rowById('games', this.id);
    if (data) {
      this.finished = data;
      // The row we hold may predate the end (the update never reached us, or the row went
      // right after it): it takes the record's result, so the clocks stop and the result shows.
      if (this.row && !this.row.result) this.endWith(data);
    }
    this.render();
  }

  /** The held live row, ended as the finished game's record says (and its last actions played). */
  endWith(game) {
    const lans = game.moves.map((m) => m.lan);
    this.row = { ...this.row, result: game.result, termination: game.termination, color_ticking: null, draw_offer: null, white_claim_at: null, black_claim_at: null, moves: game.moves, ply: lans.length,
      white_diff: game.white_diff, black_diff: game.black_diff };
    this.applyRow(this.row, { resync: true });
    this.revealAt = performance.now();
    if (this.active) sounds.end(game.result, this.role === 1 ? 'w' : this.role === 2 ? 'b' : null);
  }

  /** The board from our side (White's for a spectator), framed afresh. */
  orient() {
    // This page's game drives the shared board from here on (not the page shown before).
    this.input.attach(this.source);
    this.board.setFlipped(this.role === 2);
    this.board.fitted = false;
  }

  showGame() {
    if (!this.active) return;
    this.input.attach(this.source);
    this.render();
    this.loading(false);
  }

  loading(on) {
    $('#board').style.visibility = on ? 'hidden' : '';
    $('#side-game').classList.toggle('loading', on);
  }

  /** Rebuild the local game from a start and its actions. */
  loadMoves(start, lans) {
    const r = this.rules.call({ cmd: 'new', position: start });
    this.tree = r.tree;
    this.start = start;
    this.lans = [];
    let node = 0;
    for (const lan of lans) {
      const p = this.rules.call({ cmd: 'play', node, lan });
      this.tree = p.tree;
      node = p.node;
      this.lans.push(lan);
    }
    this.cur = node;
  }

  lastNode() {
    if (!this.tree) return 0;
    let c = 0;
    while (this.tree.nodes[c].children.length) c = this.tree.nodes[c].children[this.tree.nodes[c].children.length - 1];
    return c;
  }

  /** A new state of the game from the server (realtime, a refetch, or the page opening). */
  applyRow(row, { initial = false, resync = false } = {}) {
    const prev = this.row;
    const back = prev && prev.id === row.id ? (row.takebacks || 0) - (prev.takebacks || 0) : 0;
    if (back < 0) return; // from before a takeback, come late
    this.row = row;
    const lans = row.moves.map((m) => m.lan);
    if (back) {
      // A takeback: nothing on its way belongs to the game any more, and Kairos's search neither.
      this.pending = this.ahead = this.queued = this.retryMove = this.turnSeen = null;
      this.stopEngine();
      this.input.reset();
      resync = true;
    }
    const atEnd = this.cur === this.lastNode();
    // Stepping back through the game: the ply being looked at (kept when the game is read afresh).
    const lookPly = atEnd || !this.tree ? null : this.tree.nodes[this.cur].ply;
    // The opponent's broadcast action, now in the database: confirmed, unless another action came
    // in its place (its page showed one action and sent another): then the game is read afresh.
    let changed = false;
    if (this.ahead && lans.length > this.ahead.ply) {
      changed = lans[this.ahead.ply] !== this.ahead.lan;
      this.ahead = null;
      if (changed && this.role) toast('Your opponent’s page showed one action and played another: the game was read again.', { error: true });
    }
    // Our own action, sent and shown at once, until the server has it.
    if (this.pending && lans.length > this.pending.ply) this.pending = null;
    // What this page shows that the database doesn't have yet: from the first unconfirmed action on.
    const unconfirmed = Math.min(this.pending ? this.pending.ply : Infinity, this.ahead ? this.ahead.ply : Infinity);
    const local = unconfirmed < Infinity ? this.lans.slice(0, unconfirmed) : this.lans;
    const prefix = !changed && this.start === row.position && local.length <= lans.length && local.every((m, i) => m === lans[i]);
    if (unconfirmed < Infinity && !resync && prefix && lans.length === unconfirmed) {
      // Still on its way: keep showing it.
    } else if (!prefix) {
      this.loadMoves(row.position, lans);
      this.pending = null;
      this.ahead = null;
      this.queued = null;
    } else {
      let node = unconfirmed < Infinity ? this.nodeAtPly(unconfirmed) : this.lastNode();
      if (unconfirmed < Infinity) {
        // Truncate the unconfirmed actions before replaying the server's.
        this.loadMoves(row.position, lans);
        this.pending = null;
        this.ahead = null;
        this.queued = null;
        node = this.lastNode();
      } else {
        for (let i = this.lans.length; i < lans.length; i++) {
          const p = this.rules.call({ cmd: 'play', node, lan: lans[i] });
          this.tree = p.tree;
          node = p.node;
          this.lans.push(lans[i]);
          if (!initial && this.active && (atEnd || i === lans.length - 1)) sounds.action(this.tree.nodes[node].san, { check: !row.result });
        }
      }
      if (atEnd) {
        if (this.cur !== node) this.input.reset();
        this.cur = node;
      }
    }
    // A game read afresh (loadMoves) puts the view on the latest position: not for one looking back.
    if (lookPly != null && lookPly < this.lans.length && this.cur === this.lastNode()) {
      this.input.reset();
      this.cur = this.nodeAtPly(lookPly);
    }
    // Our reply to the opponent's broadcast action goes once the database has that action.
    if (this.queued) {
      const qd = this.queued;
      if (this.pending && this.live() && row.ply === qd.ply) {
        this.queued = null;
        this.send(qd.ply, qd.lan, qd.signals, qd.think);
      } else if (!this.pending || row.ply > qd.ply) this.queued = null;
    }
    // Our turn began on this page now (or when the broadcast showed the opponent's action).
    if (this.role && row.to_move === this.role && !row.result && !(this.turnSeen && this.turnSeen.ply >= row.ply)) {
      this.turnSeen = { ply: row.ply, at: performance.now() };
    }
    // Events.
    if (!initial && prev) {
      if (row.result && !prev.result && this.active) sounds.end(row.result, this.role === 1 ? 'w' : this.role === 2 ? 'b' : null);
      // A rated game of ours ended: the header shows the new rating.
      if (row.result && !prev.result && row.rated && this.role) refreshAccount();
      const opp = this.role ? 3 - this.role : null;
      if (opp && ((row.draw_offer === opp && prev.draw_offer !== opp) || (row.takeback_by === opp && prev.takeback_by !== opp))) {
        this.revealAt = performance.now();
        sounds.play('start', { volume: 0.6 });
      }
      if (row.result && !prev.result) this.revealAt = performance.now();
      if (back && this.active) sounds.play('move');
    }
    if (row.rematch_id && (!prev || !prev.rematch_id)) {
      sounds.play('start');
      goTo(`./game/${row.rematch_id}`);
      return;
    }
    if (this.role && row.chat_count > this.chatSince) this.loadChat();
    // The spectators' chat: the players read it once the game is over.
    if ((!this.role || row.result) && row.spec_chat_count > this.specSince) this.loadSpecChat();
    if (row.result) this.stopEngine();
    if (changed || resync) this.turnOn = false;
    this.fairplayTrack(initial || changed || resync);
    this.liveTick = !initial;
    this.render();
    this.liveTick = false;
    this.maybeThink();
  }

  /**
   * Fair play (fairplay.js): time our turns, in every game we play (against Kairos too), and
   * announce a live game against a person to this browser's other tabs.
   */
  fairplayTrack(partial = false) {
    const r = this.row;
    if (!r || !this.role || !this.live() || !this.active || !fairplay.fairplayStart(r.variant)) {
      fairplay.gameOver();
      this.turnOn = false;
      return;
    }
    const ply = this.ahead ? this.ahead.ply + 1 : r.ply;
    if (!r.engine_color) {
      const position = this.lans.length === ply ? this.lastNode() : this.nodeAtPly(ply);
      fairplay.gameLive(this.id, this.rules.call({ cmd: 'view', node: position, draft: [] }).view, ply);
    }
    const mine = (this.ahead ? 3 - r.to_move : r.to_move) === this.role && !this.pending;
    if (mine && this.turnOn !== ply + 1) fairplay.turnStarted(partial && ply > 0);
    this.turnOn = mine ? ply + 1 : false;
  }

  nodeAtPly(ply) {
    let c = 0;
    for (let i = 0; i < ply && this.tree.nodes[c].children.length; i++) c = this.tree.nodes[c].children[0];
    return c;
  }

  live() { return !!(this.row && !this.row.result && !this.detached); }

  side() { return this.row ? this.row.to_move : null; }

  /** The human of this page moves now (not Kairos's turn). */
  myTurn() {
    const r = this.row;
    if (!r || !this.role || !this.live() || this.pending || this.cur !== this.lastNode()) return false;
    if (r.engine_color && r.to_move === r.engine_color) return false;
    // The opponent's action shown from its broadcast: ours to answer (sent once it's confirmed).
    if (this.ahead && this.ahead.ply === r.ply) return 3 - r.to_move === this.role;
    return r.to_move === this.role;
  }

  blockedHint() {
    const r = this.row;
    if (!r && this.finished) toast('The game is over');
    else if (!this.role) toast('You are watching this game');
    else if (!this.live()) toast('The game is over');
    else if (this.cur !== this.lastNode()) toast('Go to the latest position to move');
    else if (r.engine_color && r.to_move === r.engine_color) toast('Kairos is thinking…');
    else toast("It is your opponent's turn");
  }

  /** Send our action (shown at once; the server confirms or the page resyncs). */
  async submit(moves) {
    const r = this.row;
    if (!this.myTurn()) return;
    // An answer to the opponent's broadcast action comes after it.
    const ply = this.ahead && this.ahead.ply === r.ply ? r.ply + 1 : r.ply;
    const p = this.rules.call({ cmd: 'play', node: this.cur, moves });
    this.tree = p.tree;
    this.cur = p.node;
    const lan = this.tree.nodes[p.node].lan;
    this.lans.push(lan);
    // Our clock stops now (clockView), as lichess's does at the move.
    this.pending = { ply, lan, at: serverNow() };
    sounds.action(this.tree.nodes[p.node].san, { move: false, check: true });
    this.restoreTitle();
    this.turnOn = false;
    const signals = fairplay.fairplayStart(r.variant) ? fairplay.takeSignals() : null;
    // How long we thought, as this page saw it (lag compensation).
    const think = this.turnSeen && this.turnSeen.ply === ply ? performance.now() - this.turnSeen.at : null;
    this.broadcast(ply, lan);
    this.render();
    // The opponent's action isn't in the database yet: ours goes the moment it is (applyRow).
    if (ply > r.ply) {
      this.queued = { ply, lan, signals, think };
      return;
    }
    await this.send(ply, lan, signals, think);
  }

  /** What an action is signed for: the game, and after takebacks which line of it (an older line's stays there). */
  lineId() { return this.row.takebacks ? `${this.id}:${this.row.takebacks}` : this.id; }

  /** Show our action to the game's other pages at once, signed (movesign.js). */
  async broadcast(ply, lan) {
    const key = this.signKey, send = this.channelSend, id = this.id;
    if (!key || !send || !this.row || this.row.engine_color) return;
    try {
      send('move', { ply, lan, sig: await movesign.sign(key, this.lineId(), ply, lan) });
    } catch (e) { /* the database's update shows it anyway */ }
  }

  /**
   * The opponent's action from its page, before the database has it: shown at once when its
   * signature is the mover's key on the row and the action is legal here; the database's update
   * confirms it (applyRow).
   */
  async onBroadcast(m) {
    const fits = () => {
      const r = this.row;
      return r && this.live() && !r.engine_color && m && typeof m.lan === 'string' && typeof m.sig === 'string' && m.ply === r.ply
        && !this.ahead && !this.pending && this.lans.length === r.ply;
    };
    if (!fits()) return;
    const r = this.row;
    const pub = r.to_move === 1 ? r.white_key : r.black_key;
    if (!pub || !(await movesign.verify(pub, m.sig, this.lineId(), m.ply, m.lan)) || !fits()) return;
    let p;
    try {
      p = this.rules.call({ cmd: 'play', node: this.lastNode(), lan: m.lan });
    } catch (e) {
      return;
    }
    const atEnd = this.cur === this.lastNode();
    this.tree = p.tree;
    const lan = this.tree.nodes[p.node].lan;
    this.lans.push(lan);
    // The mover's clock stops here on this page and the next side's starts (clockView), with its
    // turn delay for the timelines active after the action; the database's update corrects both.
    const view = this.rules.call({ cmd: 'view', node: p.node, draft: [] }).view;
    const active = view.active[1] - view.active[0] + 1;
    const ahead = this.ahead = { ply: m.ply, lan, at: serverNow(), starts: view.status === 'playing' || view.status === 'unknown', delay: this.turnDelay(3 - r.to_move, active) };
    // Shown from the opponent's page, but its request may never reach the server (a phone that
    // froze the page on the way): not confirmed in AHEAD_WAIT_MS, the game is read again, which
    // takes it back (and a reply of ours queued behind it) if the database still doesn't have it.
    setTimeout(() => this.aheadOverdue(ahead), AHEAD_WAIT_MS);
    if (this.role === 3 - r.to_move) this.turnSeen = { ply: m.ply + 1, at: performance.now() };
    this.fairplayTrack();
    if (atEnd) {
      this.input.reset();
      this.cur = p.node;
    }
    if (this.active) sounds.action(this.tree.nodes[p.node].san, { check: true });
    this.liveTick = true;
    this.render();
    this.liveTick = false;
  }

  /** The opponent's broadcast action `ahead` is still not in the database: read the game. */
  async aheadOverdue(ahead) {
    if (this.ahead !== ahead || !this.live()) return;
    const queued = !!this.queued;
    await this.refetch();
    if (this.ahead === null && queued && !this.queued && this.role) {
      toast('Your opponent’s action did not reach the server: your reply was taken back. It is their turn again.', { error: true });
    }
  }

  /**
   * Send an action (ours, with its turn's fair-play `signals` and think time, or Kairos's). A
   * request with no answer in MOVE_TIMEOUT_MS is sent again (twice at most): one that did land
   * comes back 'resync' (its ply is taken), and the page reads the game.
   */
  async send(ply, lan, signals = undefined, think = null, tries = 0) {
    const id = this.id;
    let res;
    try {
      res = await edge('move', { id: this.id, ply, takebacks: this.row.takebacks || 0, lan, signals, ...(think != null ? { think_ms: Math.round(think) } : {}) }, { timeoutMs: MOVE_TIMEOUT_MS });
    } catch (e) {
      if (e.timeout && tries < 2 && this.id === id && this.live() && this.pending && this.pending.ply === ply) {
        return this.send(ply, lan, signals, think, tries + 1);
      }
      report(e);
      if (e.timeout) { this.refetch(); return; }
      // Sent again once the connection returns (if the game still waits for it).
      if (e.network) this.retryMove = { ply, lan, signals };
      else this.refetch();
      return;
    }
    // The new row comes with the reply: its clocks show now, before realtime brings it.
    if (res && res.row && this.id === id && this.row && res.row.id === id && res.row.ply > this.row.ply) {
      this.applyRow(res.row);
      return;
    }
    if (res && res.error) {
      if (res.error === 'illegal') toast('Oops! That was an illegal move. If this is a bug, please report it!', { error: true });
      this.pending = null;
      this.refetch();
    }
  }

  // ---------------------------------------------------------------- Kairos
  /** Against Kairos, on its turn: this page searches and sends its action. */
  maybeThink() {
    const r = this.row;
    if (!r || !r.engine_color || !this.role || !this.live() || this.superseded) return;
    if (r.to_move !== r.engine_color || this.pending) {
      if (this.searchFor != null && this.searchFor !== r.ply) this.stopEngine();
      return;
    }
    const node = this.nodeAtPly(r.ply);
    const view = this.rules.call({ cmd: 'view', node, draft: [] }).view;
    if (OVER.has(view.status)) {
      // The last action ended the game (game ocaMPq: mate at ply 51): the server has ended it, and
      // its end is on its way. No search (it would find no action); if the end doesn't come, read it.
      if (this.searchFor != null) this.stopEngine();
      clearTimeout(this.overPoll);
      if (this.overPly !== r.ply) { this.overPly = r.ply; this.overPolls = 0; }
      if (this.overPolls++ >= OVER_POLLS) return;
      this.overPoll = setTimeout(() => { if (this.live() && this.row.ply === r.ply) this.refetch(); }, OVER_POLL_MS);
      return;
    }
    if (this.searchFor === r.ply) return;
    this.searchFor = r.ply;
    const position = view.position;
    const level = r.engine_level || 8;
    const left = this.timeLeft(r.engine_color);
    const own = sideClock(r, r.engine_color); // Kairos's clock (a game can give each side its own)
    // What is left of this turn's delay once its clock runs: at least 1 ms, so the engine knows that
    // later turns have one too, and less a margin for the network when little else is left.
    const running = this.clockView().running === r.engine_color && (own.delay_ms || own.tl_delay_ms);
    const delay = running
      ? { delay: Math.max(1, Math.round(left.delayLeft - (left.ms < LOW_CLOCK_MS ? DELAY_MARGIN_MS : 0))), delayPerTimeline: 0 }
      : { delay: own.delay_ms, delayPerTimeline: own.tl_delay_ms };
    const limits = r.base_ms != null
      ? { movetime: null, timeLeft: Math.max(100, Math.round(left.ms)), otherTime: Math.max(1, Math.round(this.timeLeft(3 - r.engine_color).ms)), increment: own.inc_ms, ...delay }
      : level === 8 ? UNTIMED_CLOCK : { movetime: UNTIMED_MOVETIME };
    const p = this.engine.search({ position, newGame: r.ply <= 1, book: r.engine_book !== false, skillLevel: level, ...limits });
    this.searchId = this.engine.reqId;
    p.catch((e) => this.engineFailed(e));
  }

  stopEngine() {
    if (this.searchId != null && this.engine.reqId === this.searchId) this.engine.stop();
    this.searchId = null;
    this.searchFor = null;
  }

  async onEngine(m) {
    // The desktop app went away mid-search (or came back): search again on the engine now in use.
    if (m.type === 'switch') {
      if (this.searchId != null) {
        this.searchId = null;
        this.searchFor = null;
        this.maybeThink();
      }
      if (this.row) this.render();
      return;
    }
    if (this.searchId == null || m.id !== this.searchId) return;
    if (m.type === 'error') return this.engineFailed(new Error(m.message));
    if (m.type !== 'done') return;
    const r = this.row;
    const ply = this.searchFor;
    this.searchId = null;
    if (!r || !this.live() || r.ply !== ply) return;
    // No action in a game still on (the server ends it at mate or stalemate): the search failed.
    if (!m.bestmove) return this.engineFailed(new Error('Kairos’s search returned no action'));
    this.engineTries = 0;
    await this.send(ply, m.bestmove);
  }

  /**
   * Kairos's search failed in this browser: restart the engine and search again; after
   * ENGINE_TRIES failures the game is aborted (never a win for either side: game zVqatR was
   * given to the player as Kairos's resignation).
   */
  engineFailed(e) {
    if (!this.live() || !this.row.engine_color) return;
    console.error(e);
    this.searchId = null;
    this.engineTries = (this.engineTries || 0) + 1;
    if (this.engineTries < ENGINE_TRIES) {
      const ply = this.row.ply;
      this.engine.restart();
      setTimeout(() => {
        if (this.searchFor !== ply || this.searchId != null) return;
        this.searchFor = null;
        this.maybeThink();
      }, 1000 * this.engineTries);
      return;
    }
    // The game may have ended without this page hearing of it: read it before calling it a crash.
    this.refetch().catch(() => {}).then(() => { if (this.live()) this.engineGaveUp(e); });
  }

  /** Kairos's search kept failing in a game still on: abort it, and report the crash. */
  engineGaveUp(e) {
    rpc('engine_resign', { p_id: this.id }).catch(report);
    reportCrash({ message: e.message, stage: `online game, ${ENGINE_TRIES} tries`, game: this.id, ply: this.row.ply,
      position: this.engine.lastPosition }, { notify: false }).then((sent) => toast(
      `Kairos crashed in this browser, so the game was aborted (no result).${sent ? ' A crash report was sent so it can be fixed.' : ''}`,
      { error: true, ms: 9000 }));
  }

  // ---------------------------------------------------------------- actions
  /** A player's action through the intent layer (held across a lost connection). */
  async act(key, fn, args, valid) {
    if (!valid()) return;
    try {
      await intent(key, fn, { p_id: this.id, ...args }, valid);
    } catch (e) { report(e); }
    this.render();
  }

  /** A button that needs a second click within 3 s. */
  confirmable(btn, fn) {
    btn.onclick = () => {
      if (btn.classList.contains('confirming')) {
        btn.classList.remove('confirming');
        clearTimeout(btn.confirmTimer);
        fn();
      } else {
        btn.classList.add('confirming');
        btn.title = 'Click again to confirm';
        btn.confirmTimer = setTimeout(() => { btn.classList.remove('confirming'); btn.title = btn.dataset.title || ''; }, CONFIRM_MS);
      }
    };
    btn.dataset.title = btn.title;
  }

  /** A click on a block that only just appeared is ignored. */
  graced(e) {
    if (performance.now() - this.revealAt < GRACE_MS) { e.preventDefault(); return true; }
    return false;
  }

  drawOffered() {
    return this.live() && this.role && this.row.draw_offer === 3 - this.role;
  }

  /** The opponent's request for a takeback stands. */
  takebackOffered() { return this.takebacks() && this.row.takeback_by === 3 - this.role; }
  /** Ours does. */
  takebackAsked() { return this.takebacks() && this.row.takeback_by === this.role; }
  /** Whether takebacks exist in this game: a casual one (the database's rule: game_takeback). */
  takebacks() { return !!(this.live() && this.role && !this.row.rated); }
  /** Both have moved, no request stands, and the wait after a declined one is over (against Kairos: at once). */
  canTakeback() {
    const r = this.row;
    return this.takebacks() && r.ply >= 2 && r.takeback_by == null && !this.pending && takebackWait(r, this.role) === 0;
  }

  /** Whether this player may give the other more time (the database's rule: game_give_time). */
  canGiveTime() {
    const r = this.row;
    return !!(this.live() && this.role && !r.rated && !r.engine_color && r.base_ms != null);
  }

  canOfferDraw() {
    const r = this.row;
    if (!this.live() || !this.role || r.engine_color || r.ply <= 1 || r.draw_offer) return false;
    const last = this.role === 1 ? r.white_last_offer_ply : r.black_last_offer_ply;
    return last == null || r.ply - last >= 2;
  }

  async rematch() {
    const btn = $('#og-rematch');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const build = this.app.build && this.app.build.engine ? this.app.build.engine.sha.slice(0, 7) : null;
      const r = await rpc('game_rematch', { p_tab: tab, p_id: this.id, p_version: build });
      if (r && r.id) {
        // A rematch keeps the game's view (blindfold), with no peeks yet.
        const view = gameView(this.id);
        if (view) setGameView(r.id, { mode: view.mode, peeks: 0 });
        sounds.play('start');
        goTo(`./game/${r.id}`);
      }
    } catch (e) {
      report(e);
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- chat
  // Two rooms, as lichess: the players' chat (free in a private game or between two accounts,
  // the quick messages when a guest plays a public game; none against Kairos), and the
  // spectators' chat (signed-in watchers write; the players read it after the game). A line of
  // someone else's can be reported; the chat can be turned off.
  async loadChat() {
    if (this.chatLoading) return;
    this.chatLoading = true;
    try {
      const lines = await rpc('game_chat', { p_id: this.id, p_since: this.chatSince });
      for (const c of lines) if (c.idx >= this.chatSince) { this.chat.push(c); this.chatSince = c.idx + 1; }
      this.renderChat();
    } catch (e) { /* the next change retries */ } finally {
      this.chatLoading = false;
    }
  }

  async loadSpecChat() {
    if (this.specLoading) return;
    this.specLoading = true;
    try {
      const lines = await rpc('game_spec_chat', { p_id: this.id, p_since: this.specSince });
      for (const c of lines) if (c.idx >= this.specSince) { this.specChat.push(c); this.specSince = c.idx + 1; }
      this.renderChat();
    } catch (e) { /* the next change retries */ } finally {
      this.specLoading = false;
    }
  }

  /** The rooms this page shows: 'players' and/or 'spectators'. */
  chatRooms() {
    const r = this.row;
    if (!r) return [];
    const rooms = [];
    if (this.role && !r.engine_color) rooms.push('players');
    // Watchers always; the players after the game, once the watchers said something.
    if (!this.role || (r.result && this.specChat.length)) rooms.push('spectators');
    return rooms;
  }

  /** The room shown: the one picked, if this page has it. */
  room() {
    const rooms = this.chatRooms();
    return rooms.includes(this.chatRoom) ? this.chatRoom : rooms[0];
  }

  /** Whether the players can write freely (else the quick messages only). */
  chatFree() {
    const r = this.row;
    return !!(r && (r.private || (r.white_user && r.black_user)));
  }

  async say(preset) {
    const input = $('#og-chat-input');
    const text = preset || input.value.trim();
    if (!text) return;
    const room = this.room();
    try {
      await rpc(room === 'spectators' ? 'game_spec_say' : 'game_say', { p_id: this.id, p_text: text });
      if (!preset) input.value = '';
    } catch (e) {
      $('#og-chat-error').textContent = e.message;
      $('#og-chat-error').classList.remove('hidden');
      clearTimeout(this.chatErrTimer);
      this.chatErrTimer = setTimeout(() => $('#og-chat-error').classList.add('hidden'), 10000);
    }
  }

  async reportLine(room, idx, text) {
    const ok = await confirmDialog('Report this message?', { text: `“${text}” An admin will read it with the rest of this game's chat.`, ok: 'Report', danger: true });
    if (!ok) return;
    try {
      await rpc('chat_report', { p_room: room, p_id: this.id, p_idx: idx });
      toast('Reported. Thank you.');
    } catch (e) { toast(e.message, { error: true }); }
  }

  flag(room, c) {
    const b = el('button', { type: 'button', class: 'chat-flag', title: 'Report this message',
      onclick: () => this.reportLine(room, c.idx, c.message) });
    b.setAttribute('aria-label', 'Report this message');
    b.innerHTML = '<svg aria-hidden="true"><use href="#i-flag"/></svg>';
    return b;
  }

  renderChat() {
    const panel = $('#og-chat');
    const rooms = this.chatRooms();
    panel.classList.toggle('hidden', !rooms.length);
    if (!rooms.length) return;
    const room = this.room();
    const on = store('chatOn') !== false;
    $('#og-chat-on').checked = on;
    panel.classList.toggle('off', !on);
    for (const name of ['players', 'spectators']) {
      const t = $(`#og-chat-tab-${name}`);
      t.classList.toggle('hidden', !rooms.includes(name));
      t.classList.toggle('active', name === room);
      t.setAttribute('aria-selected', String(name === room));
    }
    const r = this.row;
    const input = $('#og-chat-input');
    let presets = false;
    if (room === 'players') {
      const free = this.chatFree();
      presets = !free && !this.detached;
      input.disabled = !free || this.detached;
      input.placeholder = free ? 'Please be nice!' : 'Quick messages only: a guest is playing.';
    } else if (this.role) {
      input.disabled = true;
      input.placeholder = 'Only spectators write here.';
    } else if (!account.profile) {
      input.disabled = true;
      input.placeholder = 'Sign in to chat.';
    } else {
      input.disabled = false;
      input.placeholder = 'Please be nice!';
    }
    $('#og-chat-presets').classList.toggle('hidden', !presets);
    const box = $('#og-chat-log');
    const switched = room !== this.shownRoom;
    if (switched) $('#og-chat-error').classList.add('hidden');
    this.shownRoom = room;
    const atBottom = switched || box.scrollHeight - box.scrollTop - box.clientHeight < 8;
    if (!on) return;
    const me = account.profile && account.profile.user_id;
    let lines;
    if (room === 'players') {
      // Going away and coming back show by the opponent's name, not in the chat (as lichess); games
      // from before the change still hold such lines.
      lines = mergeGiven(this.chat.filter((c) => !QUIET_NOTICES.has(c.notice)), (c) => c.player).map((c) => {
        const mine = c.player === this.role;
        if (c.notice) return el('div', { class: 'chat-notice', text: noticeText(c, mine) });
        return el('div', { class: 'chat-line' }, el('b', { text: mine ? 'You: ' : 'Opponent: ' }), c.message,
          mine ? null : this.flag('players', c));
      });
    } else {
      lines = this.specChat.map((c) => {
        const mine = me && c.user_id === me;
        return el('div', { class: 'chat-line' },
          c.user_id ? el('a', { class: 'chat-name', href: profileHref(c.user_id), text: c.name || 'Someone' }) : el('b', { text: c.name || 'Someone' }),
          ': ', c.message, mine ? null : this.flag('spectators', c));
      });
      if (!lines.length) lines = [el('div', { class: 'chat-empty', text: r.result ? 'No messages.' : 'No messages yet.' })];
    }
    box.replaceChildren(...lines);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  // ---------------------------------------------------------------- connection
  onConnection(on) {
    if (on && this.active) this.challengeGone(true);
    if (!this.active || !this.role || !this.live()) return;
    const self = $('#og-self');
    clearTimeout(this.selfTimer);
    if (!on) {
      self.textContent = 'You have disconnected.';
      self.className = 'self-disconnect lost';
    } else {
      this.refetch().then(() => {
        if (this.retryMove && this.row && this.row.ply === this.retryMove.ply) this.send(this.retryMove.ply, this.retryMove.lan, this.retryMove.signals);
        this.retryMove = null;
      });
      if (!self.classList.contains('hidden')) {
        self.textContent = 'Reconnected.';
        self.className = 'self-disconnect';
        this.selfTimer = setTimeout(() => self.classList.add('hidden'), 2000);
      }
    }
    this.render();
  }

  // ---------------------------------------------------------------- tab title
  flashTitle() {
    const r = this.row;
    const ours = this.active && this.myTurn();
    if (!document.hidden || !ours) return this.restoreTitle();
    if (this.titleTimer) return;
    this.baseTitle = this.baseTitle || document.title;
    let on = false;
    this.titleTimer = setInterval(() => { on = !on; document.title = on ? 'YOUR MOVE' : this.baseTitle; }, 1500);
    // Still away after 20 s: one reminder sound.
    if (r && r.ply >= 2) this.reminder = setTimeout(() => sounds.play('move'), 20000);
  }

  restoreTitle() {
    clearInterval(this.titleTimer);
    clearTimeout(this.reminder);
    this.titleTimer = null;
    if (this.baseTitle) document.title = this.baseTitle;
  }

  // ---------------------------------------------------------------- clocks
  /**
   * The clocks as this page shows them now: {ms: {1, 2}, running: the side whose clock runs (or
   * null), delayLeft: its turn delay still to come}. The row's clocks, moved on by the actions
   * this page shows before the database has them, as lichess's clock does: the opponent's
   * broadcast action stops its clock and starts ours when it came; our own action stops our
   * clock when we sent it (the opponent's starts with the database's update, as on lichess).
   * The row's numbers replace these the moment it has the actions.
   */
  clockView() {
    const r = this.row;
    const ms = { 1: r.white_ms, 2: r.black_ms };
    const out = { ms, running: null, delayLeft: 0 };
    if (r.result || r.base_ms == null) return out;
    let side = r.color_ticking, since = Date.parse(r.turn_started_at), delay = r.turn_delay_ms;
    let ply = r.ply, mover = r.to_move;
    for (const a of [this.ahead, this.pending]) {
      if (!a || a.ply !== ply || a.at == null) continue;
      if (side) ms[side] -= Math.max(0, a.at - since - delay);
      ply += 1;
      mover = 3 - mover;
      // The database starts the next side's clock from the second action on.
      side = a.starts && ply >= 2 ? mover : null;
      since = a.at;
      delay = a.delay || 0;
    }
    if (side) {
      const elapsed = serverNow() - since;
      out.delayLeft = Math.max(0, delay - elapsed);
      ms[side] -= Math.max(0, elapsed - delay);
      out.running = side;
    }
    ms[1] = Math.max(0, ms[1]);
    ms[2] = Math.max(0, ms[2]);
    return out;
  }

  /** {ms, delayLeft} on `side`'s clock now. */
  timeLeft(side) {
    const v = this.clockView();
    return { ms: v.ms[side], delayLeft: v.running === side ? v.delayLeft : 0 };
  }

  /** The turn delay of `side`'s turn with `active` timelines (the database's private.side_delay). */
  turnDelay(side, active) {
    const c = sideClock(this.row, side);
    return (c.delay_ms || 0) + (c.tl_delay_ms || 0) * active;
  }

  /**
   * The clocks as they were at the action shown, as lila's replay shows them: each side's time
   * when it last moved by then (the start time before its first action); `moves[i].clk` is the
   * mover's time after action i, increment included. Null at the live end of a game in progress
   * (or one whose live row we hold): those clocks run from the row.
   */
  pastClocks() {
    const g = this.row || this.finished;
    const n = this.tree && this.tree.nodes[this.cur];
    if (!g || g.base_ms == null || !n || (this.row && this.cur === this.lastNode())) return null;
    if (this.firstMoverOf !== this.start) {
      this.firstMoverOf = this.start;
      this.firstMover = this.rules.call({ cmd: 'view', node: 0, draft: [] }).view.player === 1 ? 2 : 1;
    }
    const out = { 1: sideClock(g, 1).base_ms, 2: sideClock(g, 2).base_ms };
    const moves = g.moves || [];
    for (let i = 0; i < Math.min(n.ply, moves.length); i++) {
      if (moves[i].clk != null) out[i % 2 === 0 ? this.firstMover : 3 - this.firstMover] = moves[i].clk;
    }
    // A game lost on time ends with the loser's flag down.
    if (g.termination === 'time' && !n.children.length) out[g.result === '1-0' ? 2 : 1] = 0;
    return out;
  }

  /** The clocks of `pastClocks` on the player bars, stopped. */
  showPastClocks(past) {
    const g = this.row || this.finished;
    for (const [pos, side] of this.bars()) {
      $(`#og-${pos}-clock`).textContent = clockText(past[side]);
      $(`#og-${pos}-delay`).textContent = '';
      const bar = $(`#og-${pos}`);
      bar.classList.remove('running', 'delaying');
      bar.classList.toggle('lowtime', past[side] < sideClock(g, side).base_ms / 8);
    }
  }

  /**
   * The next clock tick in `delay` ms (replacing any due). The clocks are drawn again when their
   * text next changes, as lichess's clock schedules itself, and at once when the game's state
   * changes (render): a fixed 100 ms beat showed every change up to 100 ms late.
   */
  scheduleTick(delay) {
    clearTimeout(this.tickTimer);
    this.tickTimer = setTimeout(() => this.scheduleTick(this.tick()), delay);
  }

  /** Draws the clocks; returns when they should be drawn next (ms). */
  tick() {
    if (!this.active || !this.row || this.row.base_ms == null) return 250;
    const r = this.row;
    const past = this.pastClocks();
    // A spectator reads the game again now and then: a realtime message that never came (a
    // dropped connection, the row gone right after the end) must not leave it watching a
    // clock that runs on in a game that is over.
    if (!this.role && this.live() && performance.now() > (this.nextPoll || 0)) {
      this.nextPoll = performance.now() + 10000;
      this.refetch();
    }
    const view = this.clockView();
    for (const [pos, side] of this.bars()) {
      const ms = view.ms[side];
      const running = view.running === side;
      const delayLeft = running ? view.delayLeft : 0;
      if (!past) {
        $(`#og-${pos}-clock`).textContent = clockText(ms);
        $(`#og-${pos}-delay`).textContent = running && delayLeft > 0 ? `${r.active_timelines} TL · ${(delayLeft / 1000).toFixed(1)}s` : '';
        const bar = $(`#og-${pos}`);
        bar.classList.toggle('running', running && delayLeft <= 0);
        bar.classList.toggle('delaying', running && delayLeft > 0);
        bar.classList.toggle('lowtime', ms < sideClock(r, side).base_ms / 8);
      }
      // A flag fell on this display: the server decides (once per turn).
      if (running && ms <= 0 && this.flagFor !== r.turn_started_at) {
        this.flagFor = r.turn_started_at;
        rpc('game_check', { p_id: this.id }).catch(() => {});
        // The flag falls after a grace of the side's lag quota (2 s at most): ask again then.
        const turn = r.turn_started_at;
        setTimeout(() => {
          if (this.live() && this.row.turn_started_at === turn) rpc('game_check', { p_id: this.id }).catch(() => {});
        }, 2200);
      }
      // Our clock below an eighth of the start: one sound per game.
      if (running && side === this.role && !this.lowtimePlayed && ms < sideClock(r, side).base_ms / 8 && sideClock(r, side).base_ms >= 60000) {
        this.lowtimePlayed = true;
        sounds.play('end', { volume: 0.7 });
      }
    }
    if (this.row && this.oppClaimAt) this.renderOpponent();
    // The running clock's text changes next at its next tenth (under 10 s, or during the turn
    // delay) or second (fmtClock rounds down); a stopped one waits for the next change of state.
    if (!view.running || past) return this.oppClaimAt ? 250 : 1000;
    if (view.delayLeft > 0) return Math.min(view.delayLeft % 100 + 1, view.delayLeft + 1);
    const ms = view.ms[view.running];
    if (ms <= 0) return 250; // the flag: the server decides
    return ms < 10000 ? ms % 100 + 1 : Math.min(ms % 1000 + 1, ms - 9999);
  }

  /** [[position, side]]: us (or White, watching) at the bottom. */
  bars() {
    const bottom = this.role || 1;
    return [['top', 3 - bottom], ['bottom', bottom]];
  }

  // ---------------------------------------------------------------- drawing
  name(side) {
    const r = this.row || this.finished;
    if (!r) return '';
    if (this.row && r.engine_color === side) return `Kairos${r.engine_level < 8 ? ` · Level ${r.engine_level}` : ''}`;
    const named = side === 1 ? r.white_name : r.black_name;
    if (!this.row) return named || (side === this.role ? 'You' : 'Anonymous');
    return named || (side === this.role ? 'You' : 'Anonymous');
  }

  /** A side's rating going into a rated game, and its change once it ended: "1500? +12". */
  ratingOf(side) {
    const r = this.row || this.finished;
    if (!r || !r.rated) return '';
    const rating = side === 1 ? r.white_rating : r.black_rating;
    const rd = side === 1 ? r.white_rd : r.black_rd;
    const diff = side === 1 ? r.white_diff : r.black_diff;
    if (rating == null) return '';
    return ratingText(Math.trunc(rating), rd >= 110) + (diff == null ? '' : ` ${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${Math.abs(diff)}`);
  }

  render() {
    if (!this.active) return;
    const r = this.row;
    const f = !r ? this.finished : null;
    if (!r && !f) return;
    // The clocks follow the new state at once (and their ticks from it).
    this.scheduleTick(this.tick());
    for (const [pos, side] of this.bars()) {
      const nameEl = $(`#og-${pos}-name`);
      nameEl.textContent = this.name(side) || (f ? (side === 1 ? f.white_name : f.black_name) : '');
      // Kairos running on the desktop app (the game options' Desktop engine switch). Only the
      // player's browser searches Kairos's moves (see the engine turn below), so only there does
      // this browser's engine say anything: a spectator's own paired app plays no part.
      if (r && r.engine_color === side && this.role && this.role !== r.engine_color && this.engine.external) {
        nameEl.append(' ', el('i', { class: 'engine-tech', text: 'Native', title: `${this.engine.external.info.name}: Kairos on your computer` }));
      }
      const user = (r || f) && (side === 1 ? (r || f).white_user : (r || f).black_user);
      if (user) nameEl.href = profileHref(user); else nameEl.removeAttribute('href');
      const diff = (r || f) && (side === 1 ? (r || f).white_diff : (r || f).black_diff);
      const ratingEl = $(`#og-${pos}-rating`);
      ratingEl.textContent = this.ratingOf(side);
      ratingEl.classList.toggle('up', diff > 0);
      ratingEl.classList.toggle('down', diff < 0);
      $(`#og-${pos}-dot`).className = `side-dot ${side === 1 ? 'white' : 'black'}`;
      $(`#og-${pos}`).classList.toggle('tempo', !!(r && this.live() && r.to_move === side));
      if (!r || r.base_ms == null) {
        $(`#og-${pos}-clock`).textContent = '';
        $(`#og-${pos}`).classList.remove('running', 'delaying', 'lowtime');
      }
    }
    const past = this.pastClocks();
    if (past) this.showPastClocks(past);
    const result = r ? r.result : f.result;
    const termination = r ? r.termination : f.termination;
    const at = this.tree && this.tree.nodes[this.cur];
    $('#og-nav-first').disabled = $('#og-nav-prev').disabled = !at || at.parent == null;
    $('#og-nav-next').disabled = $('#og-nav-last').disabled = !at || !at.children.length;
    $('#og-result').classList.toggle('hidden', !result);
    if (result) {
      $('#og-result-score').textContent = result === '*' ? '' : result.replace('1/2-1/2', '½-½');
      $('#og-result-text').textContent = resultText(result, termination);
    }
    // Status line.
    let status = '';
    if (r && this.live()) {
      if (this.pending) status = 'Sending…';
      else if (r.engine_color && r.to_move === r.engine_color) status = 'Kairos is thinking…';
      else if (this.role) status = r.to_move === this.role ? 'Your move' : "Opponent's move";
      else status = `${r.to_move === 1 ? 'White' : 'Black'} to move`;
    } else if (result) status = '';
    $('#og-status').textContent = status;
    $('#og-status').classList.toggle('yours', !!(r && this.myTurn()));
    $('#og-give').classList.toggle('hidden', !(r && this.canGiveTime()));
    $('#og-takeback-ask').classList.toggle('hidden', !(r && this.takebackOffered()));
    if (r && this.takebacks()) {
      const asked = this.takebackAsked(), wait = takebackWait(r, this.role), b = $('#og-takeback');
      b.classList.toggle('waiting', asked);
      b.querySelector('span').textContent = asked ? 'Cancel' : 'Takeback';
      b.title = asked ? 'Waiting for your opponent: click to cancel the takeback' : wait ? 'You can ask again in a moment' : r.engine_color ? 'Take your last action back' : 'Ask for a takeback';
      b.disabled = !(asked || this.canTakeback()) || isOutstanding('takeback');
      clearTimeout(this.takebackTimer);
      if (wait) this.takebackTimer = setTimeout(() => { if (this.active && this.row) this.render(); }, wait + 50);
    }
    $('#og-takeback').classList.toggle('hidden', !(r && this.takebacks()));
    // Exactly one action block.
    const over = !!result;
    const offered = !over && this.drawOffered();
    $('#og-actions-over').classList.toggle('hidden', !over);
    $('#og-actions-draw').classList.toggle('hidden', !offered);
    $('#og-actions-live').classList.toggle('hidden', over || offered || !this.role);
    $('#og-actions-spectate').classList.toggle('hidden', over || !!this.role);
    if (r && this.role && !over) {
      $('#og-draw').classList.toggle('hidden', !!r.engine_color);
      $('#og-draw').disabled = !this.canOfferDraw() || isOutstanding('draw');
      $('#og-abort').classList.toggle('hidden', r.ply >= 2);
      $('#og-resign').classList.toggle('hidden', r.ply < 2);
      $('#og-abort').disabled = isOutstanding('abort');
      $('#og-resign').disabled = isOutstanding('resign');
    }
    if (over) {
      const players = this.role && this.row && !this.detached;
      $('#og-rematch').classList.toggle('hidden', !players);
      if (players) {
        const mine = this.role === 1 ? r.white_rematch : r.black_rematch;
        const theirs = this.role === 1 ? r.black_rematch : r.white_rematch;
        const gone = this.role === 1 ? r.black_gone : r.white_gone;
        $('#og-rematch').disabled = mine || (!r.engine_color && gone);
        $('#og-rematch').classList.toggle('rematch-offered', !!theirs && !mine);
        $('#og-rematch').title = mine ? 'Waiting for your opponent' : theirs ? 'Your opponent wants a rematch: accept' : !r.engine_color && gone ? 'Your opponent left' : 'Rematch';
      }
      const g = r || f;
      const lans = g.moves.map((m) => m.lan);
      $('#og-analysis').classList.toggle('hidden', !lans.length);
      // Short and shareable: the game's id, and /b for a game we played as Black.
      $('#og-analysis').href = `./analysis/${this.id}${this.role === 2 ? '/b' : ''}`;
      // Game review: the same, reviewed at once (lichess's "Request a computer analysis").
      $('#og-review').classList.toggle('hidden', !lans.length);
      $('#og-review').href = `./analysis/${this.id}${this.role === 2 ? '/b' : ''}?review=1`;
    }
    this.renderOpponent();
    if (!this.role || !this.live()) $('#og-self').classList.add('hidden');
    else if ($('#og-self').classList.contains('lost')) $('#og-self').classList.remove('hidden');
    this.renderChat();
    this.renderMeta();
    this.board.setOverlay({ readonly: !this.myTurn(), pv: [] });
    this.applyView();
    this.renderMoves();
    if (this.tree) {
      try { this.input.refresh(this.liveTick ? 'live' : true); } catch (e) { /* redrawn on the next change */ }
    }
    $('#eval-bar').classList.add('hidden');
    this.flashTitle();
  }

  /**
   * Blindfold (the game options' View, kept in this browser by game id): while you play the game
   * the board shows no pieces nor marks, unless Peek is held; once it is over, everything.
   */
  blindfold() {
    const view = gameView(this.id);
    return !!(view && view.mode === 'blindfold' && this.role && this.live());
  }

  applyView() {
    const blind = this.blindfold();
    if (!blind) this.peeking = false;
    this.board.setVisibility({ mode: blind ? 'blindfold' : 'normal', reveal: blind && this.peeking });
    $('#og-peek').classList.toggle('hidden', !blind);
    $('#og-peek').classList.toggle('on', blind && this.peeking);
  }

  /** Peek on (counted) or off. */
  peek(on) {
    if (on === !!this.peeking || (on && !this.blindfold())) return;
    this.peeking = on;
    if (on) {
      const view = gameView(this.id);
      setGameView(this.id, { ...view, peeks: (view.peeks || 0) + 1 });
      this.renderMeta();
    }
    this.applyView();
  }

  /** The opponent's absence: a countdown to the claim, then Claim victory / Call a draw. */
  renderOpponent() {
    const r = this.row;
    const box = $('#og-opp');
    const opp = this.role ? 3 - this.role : null;
    const claimAt = r && opp && !r.engine_color && this.live() ? (opp === 1 ? r.white_claim_at : r.black_claim_at) : null;
    this.oppClaimAt = claimAt;
    const lost = $('#og-self').classList.contains('lost');
    box.classList.toggle('hidden', !claimAt || lost);
    if (!claimAt || lost) return;
    const voluntary = opp === 1 ? r.white_claim_voluntary : r.black_claim_voluntary;
    const lead = voluntary ? 'Opponent disconnected.' : 'Opponent lost connection.';
    let text = lead;
    let claimable = false;
    if (r.ply >= 2) {
      const secs = Math.ceil((Date.parse(claimAt) - serverNow()) / 1000);
      if (secs > 0) text = `${lead} You can claim victory in ${secs} second${secs === 1 ? '' : 's'}.`;
      else { text = `${lead} You may claim victory, call a draw, or wait.`; claimable = true; }
    }
    $('#og-opp-text').textContent = text;
    $('#og-claims').classList.toggle('hidden', !claimable);
    $('#og-claim-win').disabled = $('#og-claim-draw').disabled = isOutstanding('claim');
  }

  renderMeta() {
    if (!this.active) return;
    const g = this.row || this.finished;
    if (!g) return;
    const mins = Math.round((Date.now() - Date.parse(g.created_at)) / 60000);
    const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} minute${mins === 1 ? '' : 's'} ago` : `${Math.round(mins / 60)} h ago`;
    // Blindfold, and how many times the player peeked (this browser's own record).
    const view = this.role ? gameView(this.id) : null;
    const peeks = view && view.peeks ? ` · ${view.peeks} peek${view.peeks === 1 ? '' : 's'}` : '';
    $('#og-meta').replaceChildren(
      el('div', { class: 'og-meta-line' }, el('b', { text: g.variant }), ` · ${gameSpeed(g)} ${gameLabel(g)}`,
        (this.row && this.row.engine_color) ? ' · Against Kairos' : g.rated ? ' · Rated' : ' · Casual', g.private ? ' · Private' : '',
        view && view.mode === 'blindfold' ? ` · Blindfold${peeks}` : ''),
      el('div', { class: 'og-meta-line muted', title: gameText(g), text: `Started ${ago}` }));
    $('#og-watchers').classList.toggle('hidden', !this.spectators);
    $('#og-watchers-n').textContent = this.spectators;
  }

  onView(v) {
    showStatus(v);
  }

  renderMoves() {
    const box = $('#og-moves');
    if (!this.tree || !this.tree.nodes[0].children.length) {
      box.replaceChildren(el('div', { class: 'moves-empty', text: 'No actions yet.' }));
      return;
    }
    const rows = [];
    let row = null;
    const rootBlack = this.rules.call({ cmd: 'view', node: 0, draft: [] }).view.player;
    for (let c = 0; this.tree.nodes[c].children.length;) {
      c = this.tree.nodes[c].children[this.tree.nodes[c].children.length - 1];
      const n = this.tree.nodes[c];
      const k = n.ply - 1 + rootBlack;
      const black = k % 2 === 1;
      if (!row || !black) {
        row = el('div', { class: 'mv-row' }, el('div', { class: 'mv-num', text: Math.floor(k / 2) + 1 + '.' }));
        rows.push(row);
        if (black) row.append(el('div', { class: 'mv empty', text: '…' }));
      }
      const pending = this.pending && n.ply > this.pending.ply;
      row.append(el('div', { class: 'mv' + (c === this.cur ? ' cur' : '') + (pending ? ' pending' : ''), dataset: { id: c }, title: n.lan }, moveText(n) || n.lan));
      if (black) row = null;
    }
    box.replaceChildren(...rows);
    const cur = box.querySelector('.cur');
    scrollIntoBox(box, cur);
  }

  goto(id) {
    const n = this.tree && this.tree.nodes[id];
    if (!n || id === this.cur) return;
    const forward = n.ply > this.tree.nodes[this.cur].ply;
    this.cur = id;
    this.input.reset();
    this.render();
    if (forward) sounds.action(n.san, { check: false });
  }

  /** Step through the actions: to the first, the previous, the next or the last. */
  step(where) {
    const n = this.tree && this.tree.nodes[this.cur];
    if (!n) return;
    const next = where === 'first' ? 0 : where === 'prev' ? n.parent : where === 'next' ? n.children[n.children.length - 1] : this.lastNode();
    if (next != null) this.goto(next);
  }

  key(e) {
    const k = e.key;
    if (k === 'Enter' || k === 'f' || k === 'F') this.input.submit();
    else if (k === 'Backspace') this.input.undo();
    else if (k === 'Escape') this.input.clear();
    else if (k === 'ArrowLeft') this.step('prev');
    else if (k === 'ArrowRight') this.step('next');
    else if (k === 'Home' || k === 'ArrowUp') this.step('first');
    else if (k === 'End' || k === 'ArrowDown') this.step('last');
    else return false;
    return true;
  }
}

