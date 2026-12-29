// The site's addresses. A page is a real path under the site's root (/analysis, /game/<id>); the
// code writes them relative to the page's <base>: './analysis', './game/<id>'. page.js reads the
// address and names the page; this file changes it.
//
// Three other forms are read too (kairosAt in page.js):
//   #/analysis        the form before clean addresses: old links; the address is rewritten.
//   ./game?/<id>      what is copied to share (shareUrl). GitHub Pages has no file for /game/<id> and
//                     answers with the app as its 404 page, for which chats show no preview; /game is
//                     a file. (Once the service worker runs, it gives those addresses the code 200.)
//   ./analysis#uci=…  a whole game or position, or a secret: the part after # is not sent to the
//                     server, which refuses long addresses.

/** The current address in the form links are written in: './analysis?rules=hex'. */
export const address = () => globalThis.kairosAt();

/** The event after every change of address, back and forward included. */
export const ROUTE = 'kairosroute';

const absolute = (to) => new URL(to.replace(/^#\//, './'), document.baseURI).href;

/** Go to a page. `replace`: in place of this one in the history. */
export function goTo(to, { replace = false } = {}) {
  const url = absolute(to);
  if (url === location.href) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  setTimeout(() => window.dispatchEvent(new Event(ROUTE)));
}

/** The link to give others for a page ('./game/<id>'). */
export function shareUrl(to) {
  return absolute(to.replace(/^\.\/([^/?#]+)\/([^?#]+)\??/, (m, head, rest) => `./${head}?/${rest}${m.endsWith('?') ? '&' : ''}`));
}

/** Does this address open in the app (not a file, nor one of the plain text pages)? */
function inApp(url) {
  const root = new URL('.', document.baseURI);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return false;
  const path = url.pathname.slice(root.pathname.length);
  return !/\.\w+$/.test(path) && !/^(guide|engine)(\/|$)/.test(path);
}

export function initNav() {
  window.addEventListener('popstate', () => window.dispatchEvent(new Event(ROUTE)));
  // Links to the site's pages change the address without loading the app again.
  window.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || typeof a.href !== 'string' || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    if (!inApp(new URL(a.href))) return;
    e.preventDefault();
    goTo(a.href);
  });
}

/** Any other form of an address (above), in its own. One that hands over a secret is left for its page to clear. */
export function cleanAddress() {
  const url = absolute(address());
  if (url !== location.href && !/[?&#](engine|cast)=/.test(location.hash) && !/[?&]code=/.test(location.search)) history.replaceState(null, '', url);
}
