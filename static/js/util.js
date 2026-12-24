// Small shared helpers.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Dismiss dialogs on backdrop clicks, without dismissing a drag started inside. */
export function bindDialogDismiss() {
  for (const dialog of $$('dialog.modal')) {
    let startedOutside = false;
    const outside = (event) => {
      const bounds = dialog.getBoundingClientRect();
      return event.target === dialog && (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom);
    };
    dialog.addEventListener('pointerdown', (event) => { startedOutside = event.button === 0 && outside(event); });
    dialog.addEventListener('pointercancel', () => { startedOutside = false; });
    dialog.addEventListener('close', () => { startedOutside = false; });
    dialog.addEventListener('click', (event) => {
      const dismiss = startedOutside && outside(event);
      startedOutside = false;
      if (dialog.open && dismiss && dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close('cancel');
    });
  }
  // Enter in a dialog's text field presses its primary button (Save, OK...). Left to the browser,
  // Enter presses the form's first button, which in most dialogs here is Cancel.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
    const form = e.target.closest('dialog[open] form');
    const primary = form && [...form.querySelectorAll('button.primary')].find((b) => !b.disabled && b.offsetParent);
    if (!primary) return;
    e.preventDefault();
    primary.click();
  }, true);
}

/** Bring `item` into view inside the scrolling list `box`, and scroll nothing else: scrollIntoView
 *  also scrolls the page's panels, which on phones moved the move arrows out from under the finger.
 *  Works for a vertical list and for the phones' one-row move strip. */
export function scrollIntoBox(box, item) {
  if (!box || !item) return;
  const b = box.getBoundingClientRect(), r = item.getBoundingClientRect();
  if (box.scrollHeight > box.clientHeight + 1) {
    if (r.top < b.top) box.scrollTop += r.top - b.top;
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
  }
  if (box.scrollWidth > box.clientWidth + 1) {
    // The strip keeps the current action a little in from the edge, so the next one shows too.
    const pad = Math.min(48, b.width / 4);
    if (r.left < b.left + pad) box.scrollLeft += r.left - b.left - pad;
    else if (r.right > b.right - pad) box.scrollLeft += r.right - b.right + pad;
  }
}

/**
 * Make `box`'s children match `fresh`'s (a fragment or element) by changing only what differs.
 * Rebuilding a list under a finger ends the touch scroll (the touched node is gone), which kept
 * the analysis move list from scrolling while the engine ran. Text changes in place; an element
 * whose tag or attributes changed is replaced whole, so its listeners stay true to it.
 */
export function morph(box, fresh) {
  const sameAttrs = (a, b) => a.attributes.length === b.attributes.length
    && [...b.attributes].every((at) => a.getAttribute(at.name) === at.value);
  const sync = (a, b) => {
    const olds = [...a.childNodes], news = [...b.childNodes];
    news.forEach((n, i) => {
      const o = olds[i];
      if (!o) a.append(n);
      else if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) o.replaceWith(n);
      else if (o.nodeType === Node.TEXT_NODE) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; }
      else if (o.nodeType !== Node.ELEMENT_NODE || !sameAttrs(o, n)) o.replaceWith(n);
      else sync(o, n);
    });
    for (let i = news.length; i < olds.length; i++) olds[i].remove();
  };
  sync(box, fresh);
}

/**
 * Taps on `selector` items inside `box`, as every touch site works: on release, only when the
 * finger did not move (a drag scrolls instead). The item touched calls `fn` even if a re-render
 * replaced it meanwhile. With a mouse the press keeps the focus where it was (arrow keys).
 */
export function onTap(box, selector, fn) {
  let down = null;
  box.addEventListener('pointerdown', (e) => {
    const item = e.button === 0 && e.target.closest(selector);
    down = item && box.contains(item) ? { item, x: e.clientX, y: e.clientY, id: e.pointerId } : null;
    if (down && e.pointerType === 'mouse') e.preventDefault();
  });
  box.addEventListener('pointermove', (e) => {
    if (down && e.pointerId === down.id && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) down = null;
  });
  box.addEventListener('pointercancel', () => { down = null; });
  box.addEventListener('pointerup', (e) => {
    const d = down;
    down = null;
    if (!d || e.pointerId !== d.id) return;
    dropClick();
    fn(d.item, e);
  });
}

/**
 * The browser sends a click after the release, to whatever is under the finger by then: when the
 * tap changed the page, that was another control (a move of the list below the engine lines).
 */
function dropClick() {
  const drop = (e) => { if (e.detail) { e.preventDefault(); e.stopPropagation(); end(); } }; // detail 0: a key's click
  const end = () => { removeEventListener('click', drop, true); removeEventListener('pointerdown', end, true); clearTimeout(timer); };
  const timer = setTimeout(end, 700);
  addEventListener('click', drop, true);
  addEventListener('pointerdown', end, true);
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

/** A toast over the board of the page in view (the standard board page's, or the variant table's). */
export function toast(msg, { error = false, ms = 3200 } = {}) {
  const host = $$('.toast-host').find((h) => h.offsetParent) || $('#toasts');
  if (!host) return;
  const t = el('div', { class: 'toast' + (error ? ' err' : ''), text: msg });
  host.append(t);
  setTimeout(() => t.remove(), ms);
}

/**
 * In-app confirmation: resolves true when the user confirms, false on Cancel, Esc or a click
 * outside. `danger` styles the confirm button as destructive.
 */
export function confirmDialog(title, { text = '', ok = 'OK', danger = false } = {}) {
  const dlg = $('#dlg-confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-text').classList.toggle('hidden', !text);
  const btn = $('#confirm-ok');
  btn.textContent = ok;
  btn.classList.toggle('danger', danger);
  return new Promise((resolve) => {
    // Settle from the controls themselves (not the dialog's close event).
    const handlers = [
      [btn, 'click', (e) => { e.preventDefault(); done(true); }],
      [$('#confirm-cancel'), 'click', (e) => { e.preventDefault(); done(false); }],
      [dlg, 'cancel', (e) => { e.preventDefault(); done(false); }],
    ];
    const done = (v) => {
      for (const [node, ev, fn] of handlers) node.removeEventListener(ev, fn);
      if (dlg.open) dlg.close();
      resolve(v);
    };
    for (const [node, ev, fn] of handlers) node.addEventListener(ev, fn);
    dlg.showModal();
    btn.focus();
  });
}

/**
 * Scores are on the engine's reported scale ("score cp X": internal units * 100 / 4800, see
 * kairos::engine::REPORT_SCALE), where +100 is about a 75% expected score, +200 about 90%
 * and +400 about 99%. Numbers show cp / 100; the bar and the graph use the engine's "wdl"
 * when it sent one, else the same logistic: p = 1 / (1 + exp(-(48 / 4350) * cp)).
 */
export const REPORT_SCALE = 4800;
export const WDL_K = 1 / 4350;

/** Engine score (White's view): "+2.3", "-0.4", "0.0"; mates "#3" / "#-2"; a bound "≥+1.2". */
export function fmtScore(s) {
  if (!s) return '-';
  if (s.bound) return (s.bound === 'lower' ? '≥' : '≤') + fmtScore({ ...s, bound: null });
  // Recorded mates (SPRT writes ±20000) carry no distance.
  if (s.mate != null && s.recorded) return s.mate > 0 ? '+#' : '-#';
  if (s.mate != null) return s.mate > 0 ? `#${s.mate}` : `#-${-s.mate}`;
  if (s.cp == null) return '-';
  const v = Math.round(s.cp / 10) / 10;
  return v > 0 ? `+${v.toFixed(1)}` : v < 0 ? `-${(-v).toFixed(1)}` : '0.0';
}

/** White's expected score in [0, 1]. */
export function winProbability(s) {
  if (!s) return 0.5;
  if (s.mate != null) return s.mate > 0 ? 1 : 0;
  if (s.wdl) return (s.wdl[0] + s.wdl[1] / 2) / 1000;
  return 1 / (1 + Math.exp(-WDL_K * (REPORT_SCALE / 100) * (s.cp || 0)));
}

/** The same as an advantage in [-1, 1] (0 = even), for the bar and the graph. */
export function winChance(s) {
  return 2 * winProbability(s) - 1;
}

/** A recorded engine score (mover's view, ±20000 = mate) as {cp|mate} for White. */
export function recordScore(e, moverBlack) {
  if (e == null) return null;
  const v = moverBlack ? -e : e;
  if (Math.abs(v) >= 20000) return { mate: v > 0 ? 1 : -1, recorded: true };
  return { cp: v };
}

export function fmtNodes(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'G';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

/** "4:58", "1:02:03" or "0:07.3" (tenths under 10 s) for ms left; "--:--" for none. Every clock on the site. */
export function fmtClock(ms) {
  if (ms == null) return '--:--';
  ms = Math.max(0, ms);
  if (ms < 10000) return `0:${String(Math.floor(ms / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/** An icon of the page's sprite (<symbol id>) as an <svg> (el() makes HTML elements). */
export function svg(id, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${id}`);
  s.append(use);
  return s;
}

export function fmtBytes(n) {
  if (n >= 1 << 20) return (n / (1 << 20)).toFixed(1) + ' MB';
  if (n >= 1 << 10) return Math.round(n / (1 << 10)) + ' KB';
  return n + ' B';
}

const LAN = /^\((-?\d+)T(-?\d+)\)([a-h])([1-8])(?:\((-?\d+)T(-?\d+)\))?([a-h])([1-8])([A-Z])?$/;

/** A 5DUCI move like "(0T5)b5(0T3)b6" as {from:[l,t,x,y], to:[l,t,x,y]}. */
export function parseLan(tok) {
  const m = LAN.exec(tok);
  if (!m) return null;
  const l1 = +m[1], t1 = +m[2];
  const l2 = m[5] != null ? +m[5] : l1, t2 = m[6] != null ? +m[6] : t1;
  const f = (c) => c.charCodeAt(0) - 97;
  return { from: [l1, t1, f(m[3]), +m[4] - 1], to: [l2, t2, f(m[7]), +m[8] - 1], promote: m[9] };
}

export function debounce(fn, ms) {
  let t = 0;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem('kairos.' + key));
    localStorage.setItem('kairos.' + key, JSON.stringify(value));
  } catch (e) { return undefined; }
}

/** The letter of a name's avatar: its first character whole (𝓓 is two code units, half of one showed as "�"). */
export const initial = (name) => ([...(name || '').trim()][0] || '?').toUpperCase();

/** Listen for a window event (the settings changing); nothing where there is no window (tests in Node). */
export function onWindow(type, fn) {
  if (typeof window !== 'undefined') window.addEventListener(type, fn);
}
