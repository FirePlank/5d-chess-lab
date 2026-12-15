// The waiting room of an online variant game (variants/online.js, Hand and Brain's handbrain.js):
// one layout for every room. A head with the room's state and how full it is, the settings as
// chips, the invite link (lichess's copy box), the seats as cards (by team when there are teams:
// each team a column), and the room's actions. Kairos's seats pick a level as the standard
// computer game does: eight buttons, not a menu.

import { el, svg, toast } from '../util.js';

export const KAIROS_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8];
/** Kairos joins a room at full strength; its seat's buttons lower it. */
export const KAIROS_DEFAULT = 8;

/**
 * The room panel's children. opts: {title, state ('waiting' | 'ready'), note, filled, total,
 * facts: [[icon, text, title?]], link (invite URL, null for none), groups: [{name, color, cards}]
 * (or one group without a name), start: {ready, onclick} | null, leave: fn | null}.
 */
export function roomPanel(o) {
  const head = el('div', { class: 'rm-head' },
    el('div', { class: 'rm-title' }, el('b', { text: o.title }),
      el('span', { class: 'rm-pill ' + o.state, text: o.state === 'ready' ? 'Ready' : `${o.filled} of ${o.total}` })),
    el('div', { class: 'rm-note', text: o.note }),
    el('div', { class: 'rm-bar' }, el('i', { style: `width:${(100 * o.filled) / o.total}%` })));
  const facts = el('div', { class: 'rm-facts' }, ...o.facts.map(([icon, text, title]) => el('span', { class: 'rm-fact', title: title || text }, svg(icon), text)));
  const link = o.link ? copyBox(o.link) : null;
  const groups = el('div', { class: 'rm-groups' + (o.groups.length > 1 ? ' teams' : '') },
    ...o.groups.map((g) => el('div', { class: 'rm-group' },
      g.name ? el('div', { class: 'rm-group-name' }, g.color ? el('i', { class: 'rm-swatch', style: `background:${g.color}` }) : null, g.name) : null,
      ...g.cards)));
  const actions = el('div', { class: 'rm-actions' },
    o.start ? el('button', { class: 'btn primary rm-start', type: 'button', disabled: !o.start.ready, onclick: o.start.onclick }, svg('i-play'), el('span', { text: 'Start the game' })) : null,
    o.leave ? el('button', { class: 'rm-leave', type: 'button', onclick: o.leave, text: 'Leave the room' }) : null);
  return [head, facts, link, groups, actions].filter(Boolean);
}

/** lichess's copy box: the link, and a button that copies it. */
function copyBox(url) {
  const input = el('input', { class: 'rm-link-input', readonly: true, spellcheck: 'false', value: url, 'aria-label': 'Invite link', onfocus: (e) => e.target.select() });
  const btn = el('button', { class: 'rm-link-copy', type: 'button', title: 'Copy the link', 'aria-label': 'Copy the invite link' }, svg('i-copy'));
  btn.onclick = () => navigator.clipboard.writeText(url).then(() => { btn.classList.add('done'); toast('Link copied'); setTimeout(() => btn.classList.remove('done'), 1500); }, () => toast(url));
  return el('div', { class: 'rm-link' }, el('span', { class: 'rm-link-label', text: 'Invite' }), el('div', { class: 'rm-link-box' }, input, btn));
}

/**
 * A seat's card. s: {color, role, name, me, empty, kairos (its level or null), host (the
 * room's owner sees the controls), onSit, sitText, onKairos (level | null), onSwap, swap
 * ('from' | 'to' | null)}.
 */
export function seatCard(s) {
  const avatar = el('span', { class: 'rm-avatar' + (s.kairos ? ' kairos' : '') + (s.empty ? ' empty' : ''), style: `--seat:${s.color};--ink:${inkOn(s.color)}` },
    s.kairos ? svg('i-chip') : s.empty ? svg('i-plus') : el('span', { text: (s.name || '?').trim().charAt(0).toUpperCase() }));
  const who = el('div', { class: 'rm-who' },
    el('span', { class: 'rm-role', text: s.role, title: s.roleTitle || s.role }),
    el('span', { class: 'rm-name' }, s.empty ? 'Open seat' : s.name, s.me ? el('span', { class: 'rm-you', text: 'you' }) : null,
      s.kairos ? el('span', { class: 'rm-lv', text: `Level ${s.kairos}` }) : null));
  const side = el('div', { class: 'rm-card-side' });
  if (s.onSwap) {
    side.append(el('button', {
      class: 'rm-icon' + (s.swap ? ' on' : ''), type: 'button', onclick: s.onSwap,
      title: s.swap === 'from' ? 'Cancel the swap' : s.swap === 'to' ? 'Swap with the chosen seat' : 'Swap this seat with another',
      'aria-label': 'Swap seats',
    }, svg('i-flip')));
  }
  if (s.kairos && s.host && s.onKairos) side.append(el('button', { class: 'rm-icon', type: 'button', title: 'Remove Kairos', 'aria-label': 'Remove Kairos', onclick: () => s.onKairos(null) }, svg('i-x')));
  const card = el('div', { class: 'rm-card' + (s.me ? ' me' : '') + (s.empty ? ' empty' : '') + (s.swap ? ` swap-${s.swap}` : ''), style: `--seat:${s.color}` },
    el('div', { class: 'rm-card-row' }, avatar, who, side));
  if (s.kairos && s.host && s.onKairos) {
    card.append(el('div', { class: 'rm-levels', role: 'radiogroup', 'aria-label': 'Kairos level' },
      ...KAIROS_LEVELS.map((n) => el('button', {
        type: 'button', role: 'radio', 'aria-checked': String(n === s.kairos), class: n === s.kairos ? 'on' : '',
        title: n === 8 ? 'Level 8 · Full strength' : `Level ${n}`, text: String(n), onclick: () => n !== s.kairos && s.onKairos(n),
      }))));
  } else if (s.empty && (s.onSit || (s.host && s.onKairos))) {
    // An open seat: sit there, or (the room's owner) give it to Kairos.
    card.append(el('div', { class: 'rm-card-actions' },
      s.onSit ? el('button', { class: 'btn sm primary', type: 'button', text: s.sitText || 'Sit here', onclick: s.onSit }) : null,
      s.host && s.onKairos ? el('button', { class: 'rm-add-kairos', type: 'button', onclick: () => s.onKairos(KAIROS_DEFAULT) }, svg('i-chip'), el('span', { text: 'Add Kairos' })) : null));
  }
  return card;
}

const PIECE_FILES = { k: 'king', q: 'queen', b: 'bishop', n: 'knight', r: 'rook', p: 'pawn', u: 'unicorn', d: 'dragon', s: 'princess', c: 'commonking' };
/** A piece as the board draws it (static/pieces), for the panels: kind k, white or black. */
export function pieceImg(k, white, cls = 'pc-img') {
  return el('img', { class: cls, src: `pieces/${PIECE_FILES[k] || 'pawn'}-${white ? 'white' : 'black'}.svg`, alt: '', draggable: 'false' });
}

/** Black or white text, whichever reads on `hex`. */
function inkOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#fff';
  const n = parseInt(m[1], 16), lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 150 ? '#1c1c1c' : '#fff';
}

/** The room's settings as chips: [[icon, text, title]]. */
export function roomFacts(r, { start, mode = null, clock, extra = [] }) {
  return [
    ['i-grid', start],
    mode ? ['i-users', mode] : null,
    ['i-clock', clock],
    ['i-medal-bronze', 'Casual', 'Rule variants are casual for now'],
    r.private ? ['i-shield', 'Private', 'Only people with the link can join'] : ['i-globe', 'Open', 'Listed in the lobby'],
    ...extra,
  ].filter(Boolean);
}
