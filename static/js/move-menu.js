// The move list's right-click menu on the analysis board, for standard 5D (analysis.js) and the
// rule variants (variants/table.js): Promote variation, Make main line, Force variation and
// Delete from here, under the action's name; a study adds its comments and glyphs (`extra`).
import { el } from './util.js';

export function closeMoveMenu() {
  for (const m of document.querySelectorAll('.ctx-menu')) m.remove();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.ctx-menu')) closeMoveMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMoveMenu(); });
addEventListener('resize', closeMoveMenu);

/** The menu at (x, y) for the action titled `title`; each choice a function, or null where it doesn't apply. */
export function openMoveMenu(title, { promote = null, mainLine = null, force = null, extra = [], remove }, x, y) {
  closeMoveMenu();
  const item = (label, fn, cls = '') => el('button', { type: 'button', class: 'ctx-item' + cls, onclick: () => { closeMoveMenu(); fn(); } }, label);
  const items = [];
  if (promote) items.push(item('Promote variation', promote));
  if (mainLine) items.push(item('Make main line', mainLine));
  if (force) items.push(item('Force variation', force));
  for (const [label, fn] of extra) items.push(item(label, fn));
  items.push(item('Delete from here', remove, ' danger'));
  const menu = el('div', { class: 'ctx-menu', role: 'menu' }, el('div', { class: 'ctx-title', title, text: title }), ...items);
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  menu.querySelector('.ctx-item').focus({ preventScroll: true });
}
