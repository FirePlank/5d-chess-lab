// Admin-only code is published separately. Verify bytes before loading either module.
import { sb, query, report } from './net.js';
import { account } from './account.js';
import { $, el, toast, confirmDialog } from './util.js';

const release = 'c0a9ab0f4a8b676df9ead88d120192d47b2fd68764a9395f240921d5f8d4b5a1';
function moduleURL(source) {
  return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
}
async function loadPanel() {
  const { data, error } = await sb().storage.from('review-client').download(release + '.bin');
  if (error || !data) throw Error('Admin access unavailable. Sign in again or reload.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await data.arrayBuffer()));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== release)
    throw Error('Admin module integrity check failed. Reload and retry.');
  const { main, worker } = await new Response(data.stream().pipeThrough(new DecompressionStream('gzip'))).json();
  const engine = new URL('../fairplay.wasm', import.meta.url).href;
  const workerURL = moduleURL('const reviewEngineURL=' + JSON.stringify(engine) + ';\n' + worker);
  const source = main.replace(/from\s*['"](\.\/(?:account|util|tc|net)\.js)['"]/g,
    (_, path) => 'from ' + JSON.stringify(new URL(path, import.meta.url).href));
  const url = moduleURL('const reviewWorkerURL=' + JSON.stringify(workerURL) + ';\n' + source);
  try { return (await import(url)).AdminPage; }
  catch (e) { URL.revokeObjectURL(workerURL); throw e; }
  finally { URL.revokeObjectURL(url); }
}

export class AdminPage {
  constructor(app) {
    this.app = app;
    account.onChange(() => {
      if (this.owner && (!account.profile?.admin || account.profile.user_id !== this.owner)) {
        this.panel?.deactivate();
        location.reload();
        return;
      }
      if (this.app.route === 'admin') this.activate(this.params);
    });
  }
  deactivate() {
    this.generation = (this.generation || 0) + 1;
    this.panel?.deactivate();
  }
  async activate(params) {
    this.params = params;
    const generation = this.generation = (this.generation || 0) + 1;
    const user = account.profile;
    $('#ad-denied').classList.toggle('hidden', !account.ready || !!user?.admin);
    if (!user?.admin) return;
    this.owner = user.user_id;
    try {
      const Panel = await (this.loading ??= loadPanel());
      if (this.generation !== generation || !account.profile?.admin || account.profile.user_id !== this.owner) return;
      this.panel ??= new Panel(this.app);
      this.panel.activate(params);
    } catch (error) {
      this.loading = null;
      if (this.generation !== generation) return;
      report(error);
      $('#ad-denied').textContent = 'Could not load admin tools. Reload to try again.';
      $('#ad-denied').classList.remove('hidden');
    }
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
