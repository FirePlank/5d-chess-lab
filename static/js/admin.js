import { query, report } from './net.js';
import { account, profileHref, ratingText } from './account.js';
import { tcLabel } from './tc.js';
import { $, $$, el, toast, confirmDialog } from './util.js';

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
    else this.loadList();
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
  const n = s ? s.open_cases : 0;
  $('#btn-admin-count').textContent = n ? String(n) : '';
  $('#btn-admin-count').classList.toggle('hidden', !n);
  link.title = n ? `Fair play: ${n} open case${n === 1 ? '' : 's'}` : 'Fair play: no open cases';
}

/** Admins' controls on a profile page: make or unmake an admin, ban or lift a ban. */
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
      } }));
}
