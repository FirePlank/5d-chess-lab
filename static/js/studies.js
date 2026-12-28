// The list of studies (./study), after lichess's: everyone's public ones and your own, those you
// belong to and those you liked; searched, sorted, by topic.
import { query, report } from './net.js';
import { account, openSignIn } from './account.js';
import { ago } from './player.js';
import { createStudy } from './study-forms.js';
import { $, el, svg, debounce } from './util.js';
import { address, goTo } from './nav.js';

const KINDS = [['all', 'All studies'], ['mine', 'My studies'], ['member', 'Studies I joined'], ['public', 'My public studies'], ['private', 'My private studies'], ['likes', 'My favourite studies']];
// Admins only: what others keep private or unlisted, to look at (study.js opens it read-only).
const CLOSED = ['closed', 'Closed studies (admin)'];
const kinds = () => (account.profile && account.profile.admin ? [...KINDS, CLOSED] : KINDS);
const ORDERS = [['hot', 'Hot'], ['updated', 'Recently updated'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['popular', 'Most popular'], ['name', 'Alphabetical']];
const VISIBILITY = { unlisted: ['i-link', 'Unlisted: whoever has the link'], private: ['i-lock', 'Invite only'] };

export class StudiesPage {
  constructor(app) {
    this.app = app;
    this.state = {};
    $('#studies-new').onclick = () => createStudy(app);
    $('#studies-order').replaceChildren(...ORDERS.map(([v, text]) => el('option', { value: v, text })));
    $('#studies-order').onchange = (e) => this.go({ order: e.target.value });
    $('#studies-search').addEventListener('input', debounce((e) => this.go({ q: $('#studies-search').value.trim() || null }), 350));
    $('#studies-kind').onchange = (e) => this.go({ kind: e.target.value, topic: null, by: null });
    $('#studies-more').onclick = () => this.load(this.page + 1);
    account.onChange(() => { if (this.on) this.activate(kairosPage(address()).params); });
  }

  href(o) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...this.state, ...o })) if (v && !(k === 'kind' && v === 'all')) p.set(k, v);
    const qs = p.toString();
    return `./study${qs ? `?${qs}` : ''}`;
  }
  go(o) {
    const href = this.href(o);
    // Typing in the search does not fill the back button's history.
    if ('q' in o) { history.replaceState(null, '', href); this.activate(kairosPage(href).params); }
    else goTo(href);
  }

  activate(params) {
    this.on = true;
    const get = (k) => params.get(k);
    const kind = kinds().some(([k]) => k === get('kind')) ? get('kind') : 'all';
    this.state = { kind, order: get('order'), q: get('q'), topic: get('topic'), by: get('by') };
    $('#studies-search').value !== (this.state.q || '') && document.activeElement !== $('#studies-search') && ($('#studies-search').value = this.state.q || '');
    $('#studies-order').value = this.state.order || (kind === 'all' ? 'hot' : 'updated');
    $('#studies-kind').replaceChildren(...kinds().map(([v, text]) => el('option', { value: v, text, selected: v === kind })));
    $('#studies-nav').replaceChildren(...kinds().map(([k, text]) => el('a', { href: `./study${k === 'all' ? '' : `?kind=${k}`}`, class: k === kind && !this.state.topic && !this.state.by ? 'on' : '', text })));
    $('#studies-title').textContent = this.state.topic ? this.state.topic : this.state.by ? 'Studies' : kinds().find(([k]) => k === kind)[1];
    this.load();
    this.topics();
  }
  deactivate() { this.on = false; }

  async topics() {
    let list;
    try { list = await query('study_popular_topics'); } catch (e) { return; }
    $('#studies-topics').replaceChildren(...(list.length ? [el('h2', { text: 'Topics' }), el('div', { class: 'st-topics' }, ...list.map((t) => el('a', { class: `st-topic${t === this.state.topic ? ' on' : ''}`, href: t === this.state.topic ? './study' : `./study?topic=${encodeURIComponent(t)}`, text: t })))] : []));
  }

  async load(page = 1) {
    const s = this.state, want = this.want = {};
    const box = $('#studies-list'), empty = $('#studies-empty');
    if (s.kind !== 'all' && !account.profile) {
      box.replaceChildren();
      $('#studies-more').classList.add('hidden');
      empty.classList.remove('hidden');
      empty.replaceChildren('Sign in to see your studies. ', el('button', { type: 'button', class: 'btn sm primary', text: 'Sign in', onclick: openSignIn }));
      return;
    }
    let r;
    try { r = await query('study_list', { p_kind: s.by ? 'by' : s.kind, p_order: $('#studies-order').value, p_q: s.q, p_topic: s.topic, p_user: s.by, p_page: page }); }
    catch (e) { report(e); return; }
    if (this.want !== want || !this.on) return;
    this.page = page;
    const cards = r.items.map((x) => this.card(x));
    if (page === 1) box.replaceChildren(...cards); else box.append(...cards);
    $('#studies-more').classList.toggle('hidden', !r.more);
    empty.classList.toggle('hidden', !!box.children.length);
    empty.replaceChildren(s.q ? 'No study matches that.' : 'None yet.');
    if (s.by && r.items[0]) $('#studies-title').textContent = `${r.items[0].owner.name}'s studies`;
  }

  card(x) {
    const vis = VISIBILITY[x.visibility];
    return el('a', { class: 'sc', href: `./study/${x.id}` },
      el('div', { class: 'sc-head' }, svg('i-book', 'sc-icon'), el('div', {},
        el('h2', {}, vis ? el('span', { class: 'sc-vis', title: vis[1] }, svg(vis[0])) : null, x.name, x.new ? el('span', { class: 'sc-new', text: 'New' }) : null),
        el('p', { class: 'muted' }, el('span', { class: `sc-likes${x.liked ? ' on' : ''}` }, svg('i-heart'), String(x.likes)), ` • ${x.owner.name} • ${ago(x.updated_at)}`))),
      el('div', { class: 'sc-body' },
        el('ol', {}, ...x.chapters.map((c) => el('li', { text: c })), x.count > x.chapters.length ? el('li', { class: 'muted sc-rest', text: `${x.count - x.chapters.length} more` }) : null),
        el('ul', {}, ...x.members.map((m) => el('li', {}, svg(m.role === 'w' ? 'i-user' : 'i-eye'), m.name)))));
  }
}
