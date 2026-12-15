// Standard 2-player 5D chess as a ruleset of the variant core: the base that rule variants for
// two players (duck, fog of war) build on. The site's normal games use the Kairos engine's rules;
// tests/variants-classic.mjs checks this one against Kairos.

const ARMY = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];

export const classic = {
  id: 'classic',
  width: 8,
  height: 8,
  files: 'abcdefgh',
  seats: [
    { name: 'White', letter: 'w', color: '#f0f0f0', fwd: [0, 1], ldir: -1, side: 1 },
    { name: 'Black', letter: 'b', color: '#202020', fwd: [0, -1], ldir: 1, side: -1 },
  ],
  setup() {
    const out = [];
    for (let x = 0; x < 8; x++) {
      out.push({ x, y: 0, s: 0, k: ARMY[x] }, { x, y: 1, s: 0, k: 'p' });
      out.push({ x, y: 7, s: 1, k: ARMY[x] }, { x, y: 6, s: 1, k: 'p' });
    }
    return out;
  },
  promotes: (s, x, y) => (s === 0 ? y === 7 : y === 0),
  castling: true,
  enPassant: true,
  pawnTimelineDouble: true,
  check: 'next',
  // The tournament rule, as Kairos and the site's normal games have it: at a stalemate, the side
  // whose kings are all on inactive timelines loses. (A variant built on this sets its own.)
  stalemate: 'exiled',
  teams: null,
  scoring: false,
};
