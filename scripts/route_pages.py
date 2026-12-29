#!/usr/bin/env python3
"""The app at each of its addresses (GitHub Pages serves files only): python route_pages.py <site> <base>

Writes index.html's copies <page>.html and <page>/index.html, with that page's title, description and
canonical address, and 404.html, which GitHub answers with for every other address (/game/<id>). <base>
is the site's root, "/5d-chess-lab/"; the app's files and links are relative to it.
"""
import html, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))

PAGES = {
    'game': ('Join a 5D chess game', 'Open this link to join or watch a game of 5D Chess With Multiverse Time Travel in your browser.'),
    'play': ('Play 5D chess online or against the engine', 'Join a game in the lobby, challenge a friend with a link, or play the Kairos engine at eight levels.'),
    'analysis': ('5D chess analysis board with an engine and game review', 'Load 5DPGN, 5DFEN or 5DUCI, step through every timeline, see live engine lines and review whole games.'),
    'study': ('5D chess studies', 'Shared 5D chess analysis with chapters, comments, variations and interactive lessons. Read public studies or make your own.'),
    'tutorial': ('Learn 5D chess', 'An interactive tutorial for 5D chess: time travel, timelines, the present and checkmate, one short lesson at a time.'),
    'puzzles': ('5D chess puzzles', 'Rated 5D chess puzzles from real games: checkmates across time and timelines.'),
    'variants': ('5D chess variants', '4-player, Duck, Fog of war, Atomic, Crazyhouse, Hex, Spell and more, online or on one device.'),
    'rules': ('The rules of 5D chess', 'How pieces move through time and timelines, what the present is, and how a game is won.'),
    'openings': ('5D chess openings', 'The opening book of 5D chess with names, statistics and engine evaluations.'),
    'editor': ('5D chess board editor', 'Set up any 5D chess position on any number of timelines.'),
    'practice': ('5D checkmate practice', 'Practise the basic 5D checkmates against the engine.'),
    'games': ('Your 5D chess games', 'Games you played or saved, ready to replay and review.'),
    'player': ('5D chess player', 'A player on 5D Chess Lab: ratings and games.'),
    'players': ('5D chess players', 'Players on 5D Chess Lab.'),
    'leaderboard': ('5D chess leaderboard', 'The highest rated 5D chess players on 5D Chess Lab.'),
}
# Addresses of the app that are not for search engines.
UNLISTED = ['admin', '4p', 'puzzles/themes', 'analysis/puzzle', 'variants/online', 'variants/saved']
SITE = '5D Chess Lab'
HOME = 'https://fireplank.github.io/5d-chess-lab/'


def main(root, base):
    path = os.path.join(root, 'index.html')
    app = open(path, encoding='utf-8', newline='').read()
    app, n = re.subn(r'<base href="[^"]*">', f'<base href="{base}">', app)
    assert n == 1, 'index.html has no <base>'
    write(path, app)

    def meta(page, attr, name, value):
        page, n = re.subn(rf'(<(?:meta|link) {attr}="{re.escape(name)}" (?:content|href)=")[^"]*', lambda m: m[1] + html.escape(value), page)
        assert n == 1, f'index.html has no {name}'
        return page

    for name, (title, text) in PAGES.items():
        p = re.sub(r'<title>.*?</title>', f'<title>{html.escape(title)} · {SITE}</title>', app, count=1)
        for a, k, v in [('name', 'description', text), ('rel', 'canonical', HOME + name), ('property', 'og:title', title), ('property', 'og:description', text),
                        ('property', 'og:url', HOME + name), ('name', 'twitter:title', title), ('name', 'twitter:description', text)]:
            p = meta(p, a, k, v)
        both(root, name, p)
    missing = re.sub(r'<link rel="canonical"[^>]*>\s*', '', meta(app, 'name', 'robots', 'noindex'))
    # Every lesson and rule variant has a file too: their ids are in the source.
    ids = lambda path, pattern: re.findall(pattern, open(os.path.join(HERE, '../static/js', path), encoding='utf-8').read(), re.M)
    lessons = ids('lessons.js', r"^    id: '([\w-]+)', title:")
    variants = ids('variants/registry.js', r"^\s*\{ id: '([\w-]+)', load:")
    assert lessons and variants, 'no lessons or variants found'
    unlisted = UNLISTED + ['tutorial/' + i for i in lessons] + ['variants/' + i for i in variants]
    for name in unlisted:
        both(root, name, missing)
    write(os.path.join(root, '404.html'), missing)
    print(f'the app at {len(PAGES) + len(unlisted)} addresses under {base}')


def both(root, name, page):
    os.makedirs(os.path.join(root, name), exist_ok=True)
    write(os.path.join(root, name + '.html'), page)
    write(os.path.join(root, name, 'index.html'), page)


def write(path, text):
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(text)


main(*sys.argv[1:3])
