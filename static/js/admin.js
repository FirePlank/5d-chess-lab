import { query, report } from './net.js';
import { account, profileHref, ratingText } from './account.js';
import { tcLabel } from './tc.js';
import { $, $$, el, toast, confirmDialog } from './util.js';

const CHAT_DECISIONS = { dismissed: 'Dismissed', hidden: 'Hidden', muted: 'Muted' };

export class AdminPage {
  constructor(app) {
    this.app = app;
    this.status = 'open';
    this.caseId = null;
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
    account.onChange(() => { if (this.app.route === 'admin') this.show(); });
  }

  activate(params) {
    this.caseId = params && params.get('case');
    this.show();
  }

  show() {
    const admin = account.profile && account.profile.admin;
    $('#ad-denied').classList.toggle('hidden', !account.ready || !!admin);
    $('#ad-list').classList.toggle('hidden', !admin || !!this.caseId);
    $('#ad-case').classList.toggle('hidden', !admin || !this.caseId);
    if (!admin) return;
    if (this.caseId) this.loadCase();
    else { this.loadList(); this.loadChatReports(); }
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
      text: action === 'ban' ? 'They can no longer play rated games. The ban can be lifted from their profile.'
        : 'They are cleared: the evidence so far stops counting toward future cases.',
      ok: action === 'ban' ? 'Ban' : 'Dismiss', danger: action === 'ban' });
    if (!ok) return;
    try {
      await query('fairplay_decide', { p_case: c.id, p_action: action, p_note: $('#ad-note').value.trim() || null });
    } catch (e) {
      report(e);
      return;
    }
    toast(action === 'ban' ? `${name} is banned from rated games.` : 'Case dismissed.');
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
