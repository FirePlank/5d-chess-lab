import { query, report } from './net.js';
import { account, profileHref, ratingText } from './account.js';
import { tcLabel } from './tc.js';
import { $, $$, el, toast, confirmDialog } from './util.js';

const CHAT_DECISIONS = { dismissed: 'Dismissed', hidden: 'Hidden', muted: 'Muted' };

/** The rule variants' names (a game's `variant` is the id). */
const VARIANT_NAMES = {
  four: '4-player 5D', duck: 'Duck', fog: 'Fog of war', koth: 'King of the Hill', atomic: 'Atomic', crazyhouse: 'Crazyhouse',
  handbrain: 'Hand and Brain', bughouse: 'Bughouse', spell: 'Spell', hex: 'Hex', drawback: 'Drawback',
};
const TERMINATIONS = { time: 'time forfeit', resignation: 'resignation', disconnect: 'abandonment', agreement: 'agreement' };
/** Games per page of the log. */
const GAMES_PAGE = 50;

/** "5 min ago", "3 h ago", "2 d ago". */
function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 1.5) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** Who a side is, in words. */
function sideName(s) {
  if (!s) return '?';
  if (s.empty) return 'open seat';
  if (s.kairos != null) return s.kairos >= 8 ? 'Kairos' : `Kairos (Level ${s.kairos})`;
  if (s.guest) return `Anonymous ${s.guest}`;
  return s.name || 'Someone';
}

/** How a game stands, for the log: in progress, waiting, or who won and how. */
function gameResult(g) {
  if (g.status === 'live' || g.status === 'playing') return 'In progress';
  if (g.status === 'open') return 'Waiting for players';
  const r = g.result;
  if (g.kind === 'standard') {
    if (r === '*' || g.termination === 'aborted') return 'Aborted';
    const how = TERMINATIONS[g.termination] || g.termination || '';
    const word = r === '1-0' ? 'White won' : r === '0-1' ? 'Black won' : 'Draw';
    return how ? `${word} · ${how}` : word;
  }
  if (!r || typeof r !== 'object') return 'Over';
  const reason = r.reason ? ` · ${r.reason}` : '';
  if (r.draw || !(r.winners || []).length) return `Draw${reason}`;
  return `${r.winners.map((i) => sideName(g.sides[i])).join(' & ')} won${reason}`;
}

export class AdminPage {
  constructor(app) {
    this.app = app;
    this.status = 'open';
    this.caseId = null;
    this.view = 'fair';
    // The game log: its filters and the games shown so far.
    this.gl = { who: 'guests', vs: '', player: null, rows: [], more: false, token: 0, timer: null };
    $$('#ad-views button').forEach((b) => (b.onclick = () => { location.hash = b.dataset.view === 'games' ? '#/admin?view=games' : '#/admin'; }));
    $$('#ad-gl-who button').forEach((b) => (b.onclick = () => { this.gl.who = b.dataset.who; this.loadGames(true); }));
    $$('#ad-gl-vs button').forEach((b) => (b.onclick = () => { this.gl.vs = b.dataset.vs; this.loadGames(true); }));
    $('#ad-gl-refresh').onclick = () => { this.loadGames(true); this.loadStats(); };
    $('#ad-gl-more').onclick = () => this.loadGames(false);
    $('#ad-gl-body').addEventListener('click', (e) => {
      if (e.target.closest('a, button')) return;
      const tr = e.target.closest('tr[data-href]');
      if (tr) location.hash = tr.dataset.href;
    });
    $$('#ad-tabs button').forEach((b) => (b.onclick = () => { this.status = b.dataset.status; this.loadList(); }));
    $('#ad-list-body').addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const tr = e.target.closest('tr[data-id]');
      if (tr) location.hash = `#/admin/${tr.dataset.id}`;
    });
    this.chatStatus = 'open';
    $$('#ad-chat-tabs button').forEach((b) => (b.onclick = () => { this.chatStatus = b.dataset.status; this.loadChatReports(); }));
    $('#ad-dismiss').onclick = () => this.decide('dismiss');
    $('#ad-ban').onclick = () => this.decide('ban');
    $('#ad-health-refresh').onclick = () => this.health();
    $('#ad-event').onsubmit = async e => {
      e.preventDefault();
      const data = new FormData(e.target);
      try {
        await query('fairplay_event', {p_event:data.get('event'), p_round:Number(data.get('round')),
          p_ids:[...new Set(data.get('ids').trim().split(/[\s,]+/))]});
        toast('Round assigned. Scoring queued.');
        this.health();
      } catch (error) { report(error); }
    };
    account.onChange(() => { if (this.app.route === 'admin') this.show(); });
  }

  activate(params) {
    this.caseId = params && params.get('case');
    this.view = !this.caseId && params && params.get('view') === 'games' ? 'games' : 'fair';
    this.show();
  }

  deactivate() {
    clearInterval(this.gl.timer);
    this.gl.timer = null;
  }

  show() {
    const admin = account.profile && account.profile.admin;
    const games = this.view === 'games' && !this.caseId;
    $('#ad-denied').classList.toggle('hidden', !account.ready || !!admin);
    $('#ad-views').classList.toggle('hidden', !admin || !!this.caseId);
    $$('#ad-views button').forEach((b) => b.classList.toggle('on', b.dataset.view === (games ? 'games' : 'fair')));
    $('#ad-list').classList.toggle('hidden', !admin || !!this.caseId || games);
    $('#ad-gamelog').classList.toggle('hidden', !admin || !games);
    $('#ad-case').classList.toggle('hidden', !admin || !this.caseId);
    clearInterval(this.gl.timer);
    this.gl.timer = null;
    if (!admin) return;
    if (this.caseId) this.loadCase();
    else if (games) {
      this.loadGames(true);
      this.loadStats();
      // Games change while it is open: refresh the first page now and then (not once more pages are loaded).
      this.gl.timer = setInterval(() => {
        if (document.hidden || this.gl.rows.length > GAMES_PAGE) return;
        this.loadGames(true);
        this.loadStats();
      }, 30000);
    } else { this.loadList(); this.loadChatReports(); }
  }

  /** The log's counts: games on now, and the last day, week and all time. */
  async loadStats() {
    let s;
    try { s = await query('admin_game_stats'); } catch (e) { report(e); return; }
    const card = (label, w) => el('div', { class: 'ad-gl-stat' },
      el('small', { text: label }),
      el('b', { text: String(w.anon_games) }),
      el('small', { text: 'games with anonymous players' }),
      el('small', { text: `${w.anon_vs_kairos} vs Kairos · ${w.anon_vs_people} vs people` }),
      el('small', { text: `${w.anon_players} anonymous player${w.anon_players === 1 ? '' : 's'} · ${w.games} game${w.games === 1 ? '' : 's'} in all` }));
    $('#ad-gl-stats').replaceChildren(
      el('div', { class: 'ad-gl-stat' }, el('small', { text: 'Now' }), el('b', { text: String(s.live) }), el('small', { text: `game${s.live === 1 ? '' : 's'} in progress` })),
      card('Last 24 hours', s.windows.day), card('Last 7 days', s.windows.week), card('All time', s.windows.all));
  }

  /** Show only the games of the anonymous player tagged `tag` (null: everyone's). */
  showPlayer(tag) {
    const gl = this.gl;
    // A player's games are all of them, signed in or not; clearing goes back to the filter before.
    if (tag && !gl.player) gl.whoBefore = gl.who;
    if (tag) gl.who = 'all';
    else if (gl.whoBefore) gl.who = gl.whoBefore;
    gl.player = tag;
    this.loadGames(true);
  }

  /** The log: the first page (`reset`) or the next one under the games shown. */
  async loadGames(reset) {
    const gl = this.gl;
    const token = ++gl.token;
    const before = !reset && gl.rows.length ? gl.rows[gl.rows.length - 1].created_at : null;
    let rows;
    try {
      rows = await query('admin_games', { p_who: gl.who, p_vs: gl.vs || null, p_player: gl.player, p_before: before, p_limit: GAMES_PAGE });
    } catch (e) {
      report(e);
      return;
    }
    if (token !== gl.token) return;
    gl.rows = reset ? rows : gl.rows.concat(rows);
    gl.more = rows.length === GAMES_PAGE;
    this.renderGames();
  }

  renderGames() {
    const gl = this.gl;
    $$('#ad-gl-who button').forEach((b) => b.classList.toggle('on', b.dataset.who === gl.who));
    $$('#ad-gl-vs button').forEach((b) => b.classList.toggle('on', b.dataset.vs === gl.vs));
    const chip = $('#ad-gl-player');
    chip.classList.toggle('hidden', !gl.player);
    chip.replaceChildren(...(gl.player ? [
      el('span', { text: `Anonymous ${gl.player}` }),
      el('button', { type: 'button', class: 'ad-gl-clear', title: 'Show everyone\'s games', 'aria-label': 'Show everyone\'s games', text: '×', onclick: () => this.showPlayer(null) })] : []));
    const side = (g, i) => {
      const s = g.sides[i];
      const standard = g.kind === 'standard';
      const who = s.empty ? el('span', { class: 'muted', text: 'open seat' })
        : s.kairos != null ? el('span', { class: 'ad-kairos', text: sideName(s) })
        : s.guest ? el('button', { type: 'button', class: 'ad-guest', title: "List this anonymous player's games", text: sideName(s), onclick: () => this.showPlayer(s.guest) })
        : s.user ? el('a', { href: profileHref(s.user), text: s.name || 'Someone' })
        : el('span', { text: sideName(s) });
      return el('span', { class: 'ad-gl-side' }, standard ? el('span', { class: `ad-dot ${i ? 'b' : 'w'}`, 'aria-hidden': 'true' }) : null, who);
    };
    $('#ad-gl-body').replaceChildren(...gl.rows.map((g) => {
      const live = g.status === 'live' || g.status === 'playing';
      const href = g.kind === 'variant' ? `#/variants/online/${g.id}` : `#/game/${g.id}`;
      return el('tr', { class: live ? 'ad-gl-live' : '', dataset: { href }, title: 'Open the game' },
        el('td', {}, el('a', { href, title: new Date(g.created_at).toLocaleString(), text: ago(g.created_at) })),
        el('td', {}, el('div', { class: 'ad-gl-sides' }, ...g.sides.map((_, i) => side(g, i)))),
        el('td', {}, el('span', { text: g.kind === 'variant' ? VARIANT_NAMES[g.variant] || g.variant : g.variant }),
          g.is_private ? el('span', { class: 'ad-badge', text: 'private' }) : null,
          g.rated ? el('span', { class: 'ad-badge', text: 'rated' }) : null),
        el('td', { text: tcLabel(g) }),
        el('td', { class: live ? 'ad-gl-now' : '', text: gameResult(g) }),
        el('td', { class: 'num', text: String(g.moves ?? '') }));
    }));
    $('#ad-gl-empty').classList.toggle('hidden', gl.rows.length > 0);
    $('#ad-gl-more').classList.toggle('hidden', !gl.more);
  }

  /** Reported chat lines, one row a line (however many reported it). */
  async loadChatReports() {
    $$('#ad-chat-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.status === this.chatStatus));
    let rows;
    try {
      rows = await query('chat_reports', { p_status: this.chatStatus === 'all' ? null : this.chatStatus });
    } catch (e) {
      report(e);
      return;
    }
    const decide = async (r, action, hours) => {
      const who = r.guest ? 'this guest' : r.author_name;
      if (action === 'mute' && !(await confirmDialog(`Mute ${who} in chat for ${hours === 24 ? 'a day' : 'a week'}?`, { ok: 'Mute', danger: true }))) return;
      try { await query('chat_report_decide', { p_report: r.id, p_action: action, p_hours: hours || 24 }); } catch (e) { report(e); return; }
      toast(action === 'dismiss' ? 'Report dismissed.' : action === 'hide' ? 'Line hidden.' : `${who} is muted in chat.`);
      this.loadChatReports();
      refreshAdminBadge();
    };
    $('#ad-chat-body').replaceChildren(...rows.map((r) => el('tr', {},
      el('td', { text: new Date(r.at).toLocaleString() }),
      el('td', {}, r.author_user ? el('a', { href: profileHref(r.author_user), text: r.author_name || 'Someone' }) : el('span', { class: 'muted', text: 'Guest' }),
        r.muted_until ? el('div', { class: 'muted', text: `muted until ${new Date(r.muted_until).toLocaleString()}` }) : null),
      el('td', { class: 'ad-chat-msg', text: r.message }),
      el('td', {}, el('a', { href: `#/game/${r.game_id}`, text: r.game_id }),
        el('div', { class: 'muted', text: r.room === 'players' ? "players' chat" : "spectators' chat" })),
      el('td', { class: 'num', text: String(r.reports) }),
      el('td', {}, r.status === 'open'
        ? el('div', { class: 'ad-chat-acts' },
          el('button', { type: 'button', class: 'btn sm', text: 'Dismiss', onclick: () => decide(r, 'dismiss') }),
          el('button', { type: 'button', class: 'btn sm', text: 'Hide', onclick: () => decide(r, 'hide') }),
          el('button', { type: 'button', class: 'btn sm danger', text: 'Mute 1 day', onclick: () => decide(r, 'mute', 24) }),
          el('button', { type: 'button', class: 'btn sm danger', text: 'Mute 1 week', onclick: () => decide(r, 'mute', 168) }))
        : el('span', { class: 'muted', text: CHAT_DECISIONS[r.status] || r.status })))));
    $('#ad-chat-empty').classList.toggle('hidden', rows.length > 0);
  }

  // Detailed review tools are supplied separately.
  async loadList() {}
  async loadCase() {}
  async health() {}

  async decide(action) {
    const c = this.view && this.view.case;
    if (!c) return;
    const name = this.view.profile.name;
    const ok = await confirmDialog(action === 'ban' ? `Ban ${name}?` : `Dismiss the case against ${name}?`, {
      text: action === 'ban' ? 'A ban prevents rated play. If there are multiple admins, another admin must agree. A ban can be lifted from the profile.'
        : 'The reviewed assessments will stop counting toward future cases.',
      ok: action === 'ban' ? 'Ban' : 'Dismiss', danger: action === 'ban' });
    if (!ok) return;
    try {
      await query('fairplay_decide', { p_case: c.id, p_revision:this.view.revision, p_action: action, p_note: $('#ad-note').value.trim() || null });
    } catch (e) {
      report(e);
      return;
    }
    toast(action === 'ban' ? 'Decision recorded. Check the case status for confirmation.' : 'Case dismissed.');
    this.loadCase();
    refreshAdminBadge();
  }
}

/** The header's fair-play link for admins, with the number of open cases. */
export async function refreshAdminBadge() {
  const link = $('#btn-admin');
  const admin = account.profile && account.profile.admin;
  link.classList.toggle('hidden', !admin);
  if (!admin) return;
  let s = null;
  try { s = await query('admin_status'); } catch (e) { /* keep the old count */ return; }
  const cases = s ? s.open_cases : 0, chats = s ? s.chat_reports || 0 : 0;
  const n = cases + chats;
  $('#btn-admin-count').textContent = n ? String(n) : '';
  $('#btn-admin-count').classList.toggle('hidden', !n);
  link.title = n ? `Fair play: ${[cases && `${cases} open case${cases === 1 ? '' : 's'}`, chats && `${chats} chat report${chats === 1 ? '' : 's'}`].filter(Boolean).join(', ')}`
    : 'Fair play: no open cases';
}

/** Admins' controls on a profile page: make or unmake an admin, ban or lift a ban, mute in chat. */
export function profileControls(p, reload) {
  if (!(account.profile && account.profile.admin) || !p) return null;
  const act = async (fn, args, msg) => {
    try { await query(fn, { p_user: p.user_id, ...args }); } catch (e) { report(e); return; }
    toast(msg);
    reload();
  };
  return el('div', { class: 'pl-admin' },
    el('button', { type: 'button', class: 'btn sm', text: p.admin ? 'Remove admin' : 'Make admin',
      onclick: async () => {
        if (await confirmDialog(p.admin ? `Remove ${p.name} as an admin?` : `Make ${p.name} an admin?`, { ok: p.admin ? 'Remove' : 'Make admin' })) {
          act('admin_set', { p_admin: !p.admin }, p.admin ? `${p.name} is no longer an admin.` : `${p.name} is an admin.`);
        }
      } }),
    el('button', { type: 'button', class: `btn sm${p.banned ? '' : ' danger'}`, text: p.banned ? 'Lift ban' : 'Ban',
      onclick: async () => {
        if (await confirmDialog(p.banned ? `Let ${p.name} play rated games again?` : `Ban ${p.name} from rated games?`, { ok: p.banned ? 'Lift ban' : 'Ban', danger: !p.banned })) {
          act('admin_ban', { p_banned: !p.banned }, p.banned ? `${p.name} can play rated games again.` : `${p.name} is banned from rated games.`);
        }
      } }),
    p.chat_muted_until
      ? el('button', { type: 'button', class: 'btn sm', text: 'Lift chat mute', title: `Muted in chat until ${new Date(p.chat_muted_until).toLocaleString()}`,
        onclick: () => act('admin_chat_mute', { p_hours: 0 }, `${p.name} can chat again.`) })
      : el('button', { type: 'button', class: 'btn sm', text: 'Mute in chat',
        onclick: async () => {
          if (await confirmDialog(`Mute ${p.name} in chat for a week?`, { ok: 'Mute', danger: true })) act('admin_chat_mute', { p_hours: 168 }, `${p.name} is muted in chat for a week.`);
        } }));
}
