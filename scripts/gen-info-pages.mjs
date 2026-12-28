// Writes the site's text pages (static/guide/<page>/index.html, and static/engine/) and sitemap.xml.
//
// They are plain HTML, one topic each, that search engines read without running the app, and link
// into it. The app has the short addresses (/analysis; scripts/route_pages.py). Edit the text
// here and run `node scripts/gen-info-pages.mjs`; the tutorial's lesson list is read from
// static/js/lessons.js, so rerun it when lessons change.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LESSONS, LEVELS, CATEGORIES } from '../static/js/lessons.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const BASE = 'https://fireplank.github.io/5d-chess-lab/';
const SITE = '5D Chess Lab';
const IMAGE = `${BASE}og-image.png`;
/** A page's folder, and the way back to the site's root from it (UP in a body stands for that). */
const dir = (p) => (p.slug === 'engine' ? 'engine' : `guide/${p.slug}`);
const up = (p) => (p.slug === 'engine' ? '../' : '../../');
const UP = '@up@';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const lessonList = LEVELS.map((lv) => `<h2>${esc(lv.name)}</h2>\n<p>${esc(lv.blurb)}</p>\n${CATEGORIES.filter((c) => c.level === lv.key).map((c) => {
  const ls = LESSONS.filter((l) => (l.category || 'multiverse') === c.key);
  if (!ls.length) return '';
  return `<h3>${esc(c.name)}</h3>\n<p>${esc(c.blurb)}</p>\n<ul>\n${ls.map((l) => `  <li><a href="${UP}tutorial/${l.id}"><b>${esc(l.title)}</b></a>: ${esc(l.blurb)}</li>`).join('\n')}\n</ul>`;
}).join('\n')}`).join('\n');

const PAGES = [
  {
    slug: 'play',
    nav: 'Play',
    title: 'Play 5D chess online: the lobby, friends and the Kairos engine',
    description: 'Play 5D Chess With Multiverse Time Travel online: join a game in the lobby, challenge a friend with a link, or play the Kairos engine at eight strength levels. Free, in your browser.',
    cta: ['Open the lobby', ''],
    body: `
<h1>Play 5D chess online</h1>
<p class="lead">${SITE} runs <a href="https://en.wikipedia.org/wiki/5D_Chess_with_Multiverse_Time_Travel">5D Chess With Multiverse Time Travel</a> in your browser. There is nothing to download, and you can play three ways.</p>

<h2>Against other people</h2>
<p>Create an online game and it appears in the lobby for anyone to join. You choose the variant, the start position and the clock. Clocks can add a delay for every active timeline, so a game with many timelines does not run you out of time in the opening.</p>
<p>Sign in with Discord, Google or Lichess to play rated games. Ratings use Glicko-2, as on lichess. Games have chat and spectators.</p>

<h2>Against a friend</h2>
<p>Challenge a friend makes a private game and a link to send them. It is not listed in the lobby, but anyone who has the link can open it and watch.</p>

<h2>Against Kairos</h2>
<p><a href="${UP}engine/">Kairos</a> is the engine behind the site. It plays at eight strength levels, on any variant or from any position you set up, and runs in your browser.</p>

<h2>New to 5D chess?</h2>
<p>Take the <a href="${UP}guide/tutorial/">interactive tutorial</a> first, or read the <a href="${UP}guide/rules/">rules</a>. There are also <a href="${UP}guide/variants/">rule variants</a> such as 4-player 5D chess, Atomic and Duck.</p>`,
  },
  {
    slug: 'tutorial',
    nav: 'Learn',
    title: 'Learn 5D chess: a free interactive tutorial',
    description: `Learn 5D Chess With Multiverse Time Travel by playing: ${LESSONS.length} short interactive lessons on timelines, time travel, every piece, check and checkmate, and the tactics players use.`,
    cta: ['Start the tutorial', 'tutorial'],
    body: `
<h1>Learn 5D chess</h1>
<p class="lead">The tutorial teaches 5D chess by playing it. There are ${LESSONS.length} short lessons. Each step is one short message and one thing to do on a real board: make a move, click a board, or answer a question.</p>
<p>A wrong move is explained and taken back, and hints are there when you ask for them. Your progress and stars are saved in your browser, so you can leave and come back.</p>
${lessonList}
<h2>After the tutorial</h2>
<p>Practise checkmates, solve <a href="${UP}puzzles/themes">puzzles</a>, or <a href="${UP}guide/play/">play a game</a>. The full <a href="${UP}guide/rules/">rules</a> are on one page.</p>`,
  },
  {
    slug: 'rules',
    nav: 'Rules',
    title: '5D chess rules: turns, timelines, check and checkmate',
    description: 'The rules of 5D Chess With Multiverse Time Travel as 5D Chess Lab plays them: the present, actions, new timelines, check across time, checkmate and the exiled-kings stalemate rule.',
    cta: ['Learn by playing', 'tutorial'],
    body: `
<h1>5D chess rules</h1>
<p class="lead">5D chess is chess played across many boards at once. Every move makes a new board, a piece can move into the past, and doing so branches a new timeline. These are the rules ${SITE} and Kairos play by: the original game, with the community tournament standard for stalemate.</p>

<h2>The pieces</h2>
<p>The pieces move through four dimensions: file and rank (as in chess), turn and timeline.</p>
<ul>
  <li><b>Rook:</b> any distance along one dimension.</li>
  <li><b>Bishop:</b> the same distance along two dimensions.</li>
  <li><b>Queen:</b> any number of dimensions at once.</li>
  <li><b>King:</b> one step, in any dimensions.</li>
  <li><b>Knight:</b> two steps along one dimension and one along another.</li>
  <li><b>Pawn:</b> forward up the board and up the timelines. It captures diagonally, on the board or through time, one turn back or ahead and one timeline over.</li>
</ul>
<p>Boards are up to 8×8. The game also has fairy pieces: princess, unicorn, dragon, brawn, royal queen and common king. Castling and en passant work as in the original game, and pawns promote on the last rank.</p>

<h2>Turns</h2>
<ul>
  <li>The <b>present</b> is the earliest of the newest boards among the active timelines. The side whose board it is moves.</li>
  <li>An <b>action</b> is one move on every playable board in the present, plus any moves on boards further on where it is also that side's turn. Then the side submits.</li>
  <li>An action is legal only if the mover's royal pieces cannot be captured afterwards.</li>
</ul>

<h2>Timelines</h2>
<ul>
  <li>Moving onto a board that is no longer the newest of its timeline creates a new timeline from that board.</li>
  <li>White's new timelines are numbered up from the main one, Black's down.</li>
  <li>A side may create at most one more active timeline than its opponent. Any timeline beyond that is <b>inactive</b>: it stays on the board and can be moved into, but it does not count for the present and never has to be played.</li>
</ul>

<h2>Check and checkmate</h2>
<ul>
  <li><b>Check:</b> a royal piece can be captured next move, from the same board, another board or another time.</li>
  <li><b>Checkmate:</b> in check, with no legal action.</li>
  <li><b>Softmate:</b> in check, and every escape is a move into the past that creates a timeline. It is shown with an asterisk in notation and is not a result.</li>
  <li><b>Stalemate:</b> not in check, with no legal action. A draw, unless the exiled-kings rule applies.</li>
</ul>

<h2>Exiled kings</h2>
<blockquote>At a stalemate, a side whose royal pieces all stand on inactive timelines loses.</blockquote>
<p>Boards on inactive timelines are not played, so a king exiled there cannot be checkmated. Hiding the kings there is a way to almost never lose, and stalemate would be the exiled side's free escape. The rule closes it: running out of moves while your opponent still has a king in play is a loss. If both sides or neither are exiled, a stalemate is a draw.</p>

<h2>How a game ends</h2>
<table>
  <thead><tr><th>Ending</th><th>Result</th></tr></thead>
  <tbody>
    <tr><td>Checkmate</td><td>The checking side wins.</td></tr>
    <tr><td>Stalemate, both or neither side exiled</td><td>Draw.</td></tr>
    <tr><td>Stalemate, one side exiled</td><td>The exiled side loses.</td></tr>
    <tr><td>The same position seven times in a row</td><td>Draw (a community rule: the game is going round a loop).</td></tr>
    <tr><td>Resignation</td><td>The opponent wins.</td></tr>
    <tr><td>Time forfeit</td><td>The side that ran out of time loses.</td></tr>
  </tbody>
</table>
<p>There is no fifty-move rule.</p>
<p>${SITE} is an unofficial fan project, not affiliated with Thunkspace, the makers of the original game.</p>`,
  },
  {
    slug: 'analysis',
    nav: 'Analysis',
    title: '5D chess analysis board with an engine and game review',
    description: 'Analyse 5D chess in your browser: load 5DPGN, 5DFEN or 5DUCI, step through every timeline on one board, see live engine lines, build variations and run a computer review of a whole game.',
    cta: ['Open the analysis board', 'analysis'],
    body: `
<h1>5D chess analysis board</h1>
<p class="lead">One board for every timeline of a game, with the Kairos engine running beside it. Everything runs in your browser.</p>

<h2>What it does</h2>
<ul>
  <li><b>Load games and positions</b> in 5DPGN, 5DFEN or 5DUCI, or start from any of the game's variants.</li>
  <li><b>Step through every timeline</b> on one board: pan and zoom across the multiverse, and follow a move through time.</li>
  <li><b>Live engine lines.</b> Kairos shows its best lines with scores and depth, as many as you ask for.</li>
  <li><b>Variations.</b> Play your own moves from any position and keep the branches in a move tree.</li>
  <li><b>Game review.</b> A lichess-style computer analysis of a whole game that finds the moves that changed the evaluation.</li>
  <li><b>Board editor.</b> Set up any position piece by piece, with the 5DFEN kept in sync.</li>
</ul>

<h2>More engine power</h2>
<p>The engine in the browser is limited to WebAssembly and part of your processor. The <a href="https://github.com/FirePlank/5d-chess-lab-engine">5D Chess Lab Engine</a> app runs Kairos natively instead, using every core and as much memory as you give it, and connects to the analysis board.</p>
<p>Read more about the engine on the <a href="${UP}engine/">Kairos page</a>.</p>`,
  },
  {
    slug: 'engine',
    nav: 'Engine',
    title: 'Kairos: an open-source 5D chess engine in Rust',
    description: 'Kairos is an open-source engine for 5D Chess With Multiverse Time Travel, written in Rust. Play it or analyse with it in your browser, or run it natively with the 5DUCI protocol.',
    cta: ['Play Kairos', ''],
    body: `
<h1>Kairos, a 5D chess engine</h1>
<p class="lead">Kairos is the engine behind ${SITE}: a Rust program that plays <a href="https://en.wikipedia.org/wiki/5D_Chess_with_Multiverse_Time_Travel">5D Chess With Multiverse Time Travel</a>. It is open source under the GPL-3.0.</p>

<h2>What it plays</h2>
<ul>
  <li>The full 5D rules on boards up to 8×8: time travel, branching timelines, the present, odd and even timeline layouts, all the fairy pieces, castling and en passant.</li>
  <li>Every variant of the original game, and from any position you give it.</li>
  <li>Some of the site's <a href="${UP}guide/variants/">rule variants</a>, such as Atomic, Duck and Hex.</li>
</ul>

<h2>How it works</h2>
<ul>
  <li><b>Search:</b> iterative deepening principal variation search over whole turns, with a transposition table and a search of the tactical lines at the end. Legal turns are generated lazily and best first, which keeps positions with many timelines tractable.</li>
  <li><b>Evaluation:</b> material, timeline advantage, king safety (including pieces near a king from neighbouring timelines), mobility and pawn structure, with weights fitted to its own games.</li>
  <li><b>Opening book:</b> Turn Zero theory from the community guides.</li>
  <li><b>Strength levels:</b> eight levels from 1 to 8; level 8 runs the full search.</li>
  <li><b>Protocol:</b> it speaks 5DUCI, so it works with any 5DUCI interface or match runner.</li>
</ul>

<h2>Where to use it</h2>
<ul>
  <li><b>In your browser:</b> ${SITE} compiles Kairos to WebAssembly. <a href="${UP}guide/play/">Play it</a> or <a href="${UP}guide/analysis/">analyse with it</a>.</li>
  <li><b>On your computer:</b> ready-made builds for Windows, macOS and Linux are on the <a href="https://github.com/FirePlank/5d-chess-engine/releases/latest">releases page</a>, and the 5D Chess Lab Engine app connects them to the analysis board.</li>
  <li><b>Source code:</b> <a href="https://github.com/FirePlank/5d-chess-engine">github.com/FirePlank/5d-chess-engine</a>.</li>
</ul>`,
  },
  {
    slug: 'variants',
    nav: 'Variants',
    title: '5D chess variants: 4-player, Duck, Fog of war, Atomic and more',
    description: 'Rule variants of 5D chess you can play online: 4-player free-for-all and teams, Duck, Fog of war, Atomic, Crazyhouse, Hex, Actual 5D Chess, Hand and Brain, Bughouse and Spell.',
    cta: ['Browse the variants', 'variants'],
    body: `
<h1>5D chess variants</h1>
<p class="lead">Besides the original game's start positions (Standard, Turn Zero, Princess, Two Timelines, Very Small and more), ${SITE} has variants that change the rules. All of them can be played online, and some can be played against Kairos.</p>
<ul>
  <li><b>4-player 5D:</b> four armies on the 4-player chess cross, all travelling through the same multiverse. Free-for-all with points, or two teams of two.</li>
  <li><b>Duck 5D:</b> a duck that nobody owns and everybody must move.</li>
  <li><b>Fog of war 5D:</b> you only see what your pieces can reach.</li>
  <li><b>Atomic 5D:</b> every capture explodes. Blow up a king in any timeline to win.</li>
  <li><b>Crazyhouse 5D:</b> captured pieces change sides and drop back in.</li>
  <li><b>Hex 5D:</b> Gliński's hexagonal chess on 91 hexagons, travelling through time and timelines.</li>
  <li><b>Actual 5D Chess:</b> every board is a 5x5x5 cube (Raumschach), so pieces move along five axes: file, rank, level, turn and timeline.</li>
  <li><b>Hand and Brain 5D:</b> teams of two. The brain names a piece and a board, the hand moves it. The engine can fill any seat.</li>
  <li><b>Bughouse 5D:</b> two Crazyhouse 5D games side by side, where your captures go to your partner.</li>
  <li><b>Spell 5D:</b> 5D chess with a spellbook: freeze, seal timelines, blink, burn and call echoes from the past.</li>
  <li><b>Drawback 5D:</b> each side has a secret drawback, a rule only they must keep. No check: capture the king.</li>
</ul>
<p>Each variant has a rules summary on its card. New to 5D chess? Read the <a href="${UP}guide/rules/">standard rules</a> first.</p>`,
  },
];

const head = (p) => {
  const url = `${BASE}${dir(p)}/`;
  const ld = [{
    '@context': 'https://schema.org', '@type': 'WebPage', '@id': `${url}#page`, url, name: p.title, description: p.description,
    inLanguage: 'en', isPartOf: { '@id': `${BASE}#website` }, primaryImageOfPage: { '@type': 'ImageObject', url: IMAGE },
    breadcrumb: { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: SITE, item: BASE },
      { '@type': 'ListItem', position: 2, name: p.nav, item: url }] },
  }];
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)} · ${SITE}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta name="theme-color" content="#161512">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE}">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${SITE}: boards in several timelines linked by branches">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(p.title)}">
<meta name="twitter:description" content="${esc(p.description)}">
<meta name="twitter:image" content="${IMAGE}">
<link rel="icon" href="${up(p)}favicon.svg" type="image/svg+xml">
<link rel="icon" href="${up(p)}icons/favicon-48.png" sizes="48x48" type="image/png">
<link rel="apple-touch-icon" href="${up(p)}apple-touch-icon.png">
<link rel="manifest" href="${up(p)}manifest.webmanifest">
<script>
  // The site's saved theme (the page reads fine without it).
  try { let t = localStorage.getItem('kairos.theme'); if (t === 'system') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch (e) {}
</script>
<link rel="stylesheet" href="${up(p)}css/app.css">
<link rel="stylesheet" href="${up(p)}css/info.css">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head>`;
};

const page = (p) => `${head(p)}
<body class="info">
<header class="info-head">
  <a class="info-logo" href="${up(p)}" aria-label="${SITE} home"><span class="logo-5d">5D</span> Chess Lab</a>
  <nav aria-label="Sections">
${PAGES.map((q) => `    <a href="${up(p)}${dir(q)}/"${q.slug === p.slug ? ' aria-current="page"' : ''}>${q.nav}</a>`).join('\n')}
  </nav>
</header>
<main class="info-main">${p.body.replaceAll(UP, up(p))}
<p class="info-cta"><a class="btn primary" href="${up(p)}${p.cta[1]}">${p.cta[0]}</a></p>
</main>
<footer class="info-foot">
  <a href="${up(p)}">${SITE}</a><span aria-hidden="true">·</span><a href="${up(p)}privacy.html">Privacy</a><span aria-hidden="true">·</span><a href="${up(p)}terms.html">Terms</a><span aria-hidden="true">·</span><a href="https://github.com/FirePlank/5d-chess-lab">Source</a>
</footer>
</body>
</html>
`;

for (const p of PAGES) {
  mkdirSync(join(root, dir(p)), { recursive: true });
  writeFileSync(join(root, dir(p), 'index.html'), page(p));
}
// The app's own pages, as scripts/route_pages.py writes them.
const APP = ['play', 'analysis', 'tutorial', 'rules', 'puzzles', 'variants', 'openings', 'study', 'players', 'leaderboard', 'editor', 'practice'];
const urls = [BASE, ...APP.map((x) => BASE + x), ...PAGES.map((p) => `${BASE}${dir(p)}/`), `${BASE}privacy.html`, `${BASE}terms.html`];
writeFileSync(join(root, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`);
console.log(`${PAGES.length} pages and sitemap.xml in static/`);
