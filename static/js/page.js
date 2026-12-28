// Which page the address names, and showing its sections. A classic script loaded in the head:
// the document runs `kairosShow` as soon as the page's markup is parsed, so a reload shows the
// right page from the first paint instead of the analysis board until the app has loaded
// (main.js routes with the same two functions from then on).

/** A game id from a link, without what came along when it was pasted ("s5xgeY\", "s5xgeY)."). */
function kairosId(id) {
  const m = /^[0-9A-Za-z_-]+/.exec(id || '');
  return m ? m[0] : id;
}

/** The page's address as links write it ('./game/<id>', './analysis?rules=hex'); see nav.js. */
function kairosAt() {
  const { hash } = location;
  if (hash.startsWith('#/')) return './' + hash.slice(2);
  const root = new URL('.', document.baseURI).pathname;
  let path = location.pathname.startsWith(root) ? location.pathname.slice(root.length) : '', qs = location.search;
  path = path.replace(/(^|\/)index\.html$|\.html$|\/$/, '');
  // ./game?/<id>, a shared link; a chat may have encoded it or added to it.
  const shared = /^\?(?:\/|%2F)([^&=]*)=?&?(.*)$/i.exec(qs);
  if (shared) { path += '/' + decodeURIComponent(shared[1]); qs = shared[2] ? '?' + shared[2] : ''; }
  return './' + path + qs + (/^#\w+=/.test(hash) ? hash : '');
}

/** The page of an address (kairosAt's) and its parameters (see main.js's `route`). */
function kairosPage(at) {
  const [, path, qs] = /^([^?#]*)[?#]?(.*)$/s.exec((at || './').slice(2));
  const params = new URLSearchParams(qs.replace('#', '&'));
  const [head, id, color, side] = path.split('/');
  // ./game/<id>: a challenge or an online game.
  if (head === 'game' && id) params.set('id', kairosId(id));
  // The old Play page's links (./play[?position=...]): the home page's options against Kairos.
  if (head === 'play') params.set('play', 'computer');
  // ./analysis/<id>[/w|/b]: a finished online game on the analysis board, from that side.
  // ./analysis/puzzle/<id>[/b]: a puzzle and its solution on the analysis board.
  if (head === 'analysis' && id === 'puzzle' && color) {
    params.set('puzzle', color);
    if (side === 'b') params.set('color', 'b');
  } else if (head === 'analysis' && id) {
    params.set('online', kairosId(id));
    if (color === 'w' || color === 'b') params.set('color', color);
  }
  // ./puzzles/themes (and plain ./puzzles): the themes; ./puzzles?new=1: the next puzzle;
  // ./puzzles/<id>: that one.
  if (head === 'puzzles' && id && id !== 'themes') params.set('id', id);
  // ./tutorial: the lessons; ./tutorial/<lesson>: that lesson.
  if (head === 'tutorial' && id) params.set('lesson', id);
  // ./player/<user id>: a player's profile.
  if (head === 'player' && id) params.set('id', id);
  // ./players and ./leaderboard: the Community pages.
  if (head === 'players' || head === 'leaderboard') params.set('view', head);
  // ./variants: the rule variants; ./variants/<id>: a game of one; ./variants/saved/<n>: a saved
  // game; ./variants/online/<id>: an online game or room; ./4p: four-player 5D.
  if (head === '4p') params.set('variant', 'four');
  if (head === 'variants' && id === 'online' && color) params.set('online', kairosId(color));
  else if (head === 'variants' && id === 'saved' && color != null) params.set('saved', color);
  else if (head === 'variants' && id) params.set('variant', id);
  // ./study: the studies; ./study/<id>[/<chapter>]: one, on the analysis board.
  if (head === 'study' && id) {
    params.set('study', kairosId(id));
    if (color) params.set('chapter', kairosId(color));
  }
  // ./admin: fair play's cases (admins); ./admin/<case id>: one case.
  if (head === 'admin' && id) params.set('case', id);
  const pages = ['home', 'puzzles', 'analysis', 'editor', 'games', 'rules', 'openings', 'practice', 'tutorial', 'player', 'admin', 'variants'];
  let name = head === '4p' ? 'variants' : pages.includes(head) ? head : head === 'game' && id ? 'game' : head === 'players' || head === 'leaderboard' ? 'community' : 'home';
  if (head === 'study') name = id ? 'analysis' : 'studies';
  if (head === 'puzzles' && (id === 'themes' || (!id && !params.get('new') && !params.get('mistakes')))) name = 'puzzlethemes';
  return { name, params };
}

/** Pages on the board workspace (the others are full-page sections). */
const KAIROS_BOARD_PAGES = ['game', 'puzzles', 'analysis', 'play', 'editor', 'practice', 'tutorial'];

/** Show page `name`'s sections and mark its tab in the header. */
function kairosShow(name) {
  const $ = (s) => document.querySelector(s);
  const toggle = (sel, hidden) => { const e = $(sel); if (e) e.classList.toggle('hidden', hidden); };
  // An online game is part of Play.
  const navRoute = name === 'game' ? 'home' : name === 'puzzlethemes' ? 'puzzles'
    : name === 'community' ? (kairosAt().startsWith('./leaderboard') ? 'leaderboard' : 'players')
    : name === 'analysis' && kairosAt().startsWith('./study/') ? 'studies' : name;
  document.querySelectorAll('.site-nav a').forEach((a) => a.classList.toggle('on', a.dataset.route === navRoute));
  document.querySelectorAll('.nav-group').forEach((g) => g.classList.toggle('on', !!g.querySelector(`a[data-route="${navRoute}"]`)));
  toggle('#workspace', !KAIROS_BOARD_PAGES.includes(name));
  toggle('#home', name !== 'home');
  toggle('#puzzles', name !== 'puzzlethemes');
  toggle('#side-puzzle', name !== 'puzzles');
  if (name !== 'puzzles') toggle('#pz-empty', true);
  if (name !== 'game') toggle('#challenge', true);
  toggle('#side-game', name !== 'game');
  toggle('#openings', name !== 'openings');
  toggle('#rules', name !== 'rules');
  toggle('#browser', name !== 'games');
  toggle('#player', name !== 'player');
  toggle('#admin', name !== 'admin');
  toggle('#variants', name !== 'variants');
  toggle('#community', name !== 'community');
  toggle('#studies', name !== 'studies');
  toggle('#side-analysis', name !== 'analysis');
  toggle('#side-play', name !== 'play');
  toggle('#side-editor', name !== 'editor');
  toggle('#side-practice', name !== 'practice');
  if (name !== 'practice') toggle('#practice-select', true);
  toggle('#side-tutorial', name !== 'tutorial');
  if (name !== 'tutorial') toggle('#tutorial-select', true);
  const ws = $('#workspace');
  if (ws) ws.classList.toggle('editing', name === 'editor');
}
