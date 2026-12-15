// Spell 5D: standard 2-player 5D chess with a spellbook. Each player has mana (1 at the start,
// +1 at the start of each of their turns, +1 for each capture on an active timeline, at most 8)
// and five spells, each with a cost and a cooldown. One spell a turn, at any point of the turn.
//
// Two kinds of spell:
// - free spells change no board: Frost (a 3x3 area of a timeline's latest board: the pieces there
//   can't move, capture or be captured) and Rift (a timeline nothing may travel to: no arrival on
//   it and no branch off its past). Both last until the caster's next turn starts.
// - board spells are a board's move, on one of the caster's latest boards (as a drop is in
//   Crazyhouse): Blink (one of your pieces, not the king, jumps up to 2 squares to an empty
//   square), Fireball (burn an enemy piece, not a king, within 2 squares of one of yours) and Echo
//   (a piece of yours that stood on an empty square of this board up to two turns ago appears
//   there again: its echo from the timeline's past).
//
// No check (as Atomic and Duck): spells could make a position whose checks the core can't judge
// (a frozen king), so you may leave your king attacked and you win by capturing a king. A player
// with no legal move at all draws, unless the exiled-kings rule decides it. The core runs spells through the castOptions / cast /
// castText hooks (core/rules.js); everything about them lives here.

import { classic } from '../classic/ruleset.js';
import {
  cloneState, copyBoard, appendBoard, lineEnd, seatOf, sqIndex, onBoard, isActive, boardName, squareName,
} from '../core/rules.js';

export const MANA_MAX = 8;
export const MANA_START = 1;

/** The spells, in spellbook order. `board`: the spell is a board's move. */
export const SPELLS = {
  frost: { id: 'frost', name: 'Frost', cost: 2, cooldown: 3, board: false, color: '#7cc8ff',
    text: 'Freeze a 3×3 area of any timeline\'s latest board until your next turn: the pieces there can\'t move, capture or be captured.' },
  rift: { id: 'rift', name: 'Rift', cost: 2, cooldown: 3, board: false, color: '#b07cff',
    text: 'Seal a timeline until your next turn: nothing may travel to any of its boards, from another timeline or by branching off its past.' },
  blink: { id: 'blink', name: 'Blink', cost: 3, cooldown: 2, board: true, color: '#ff7ce0',
    text: 'One of your pieces (not the king) teleports up to 2 squares to an empty square. This is the board\'s move.' },
  fireball: { id: 'fireball', name: 'Fireball', cost: 5, cooldown: 4, board: true, color: '#ff8a3c',
    text: 'Burn an enemy piece (not a king) within 2 squares of one of your pieces. This is the board\'s move.' },
  echo: { id: 'echo', name: 'Echo', cost: 4, cooldown: 5, board: true, color: '#5ce0c4',
    text: 'A piece of yours that stood on an empty square of this board up to two turns ago appears there again: its echo from the past. This is the board\'s move.' },
};
export const SPELL_ORDER = ['frost', 'rift', 'blink', 'fireball', 'echo'];

const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
const totalBoards = (st) => { let n = 0; for (const line of st.lines.values()) n += line.boards.length; return n; };

/** The vars with `seat`'s entry of `key` replaced (vars are copied with each position: never mutate). */
function setSeat(st, key, seat, value) {
  const a = st.vars[key].slice();
  a[seat] = value;
  st.vars[key] = a;
}

/** The frost areas on timeline l's latest board: whether (x, y) of it is frozen. */
export function frozen(st, l, x, y) {
  for (const e of st.vars.effects || []) if (e.spell === 'frost' && e.l === l && cheb(e.x, e.y, x, y) <= 1) return true;
  return false;
}
/** Whether timeline l is sealed by a rift. */
export const sealed = (st, l) => (st.vars.effects || []).some((e) => e.spell === 'rift' && e.l === l);

/** Whether `seat` may cast `id` now: the mana, the cooldown and one spell a turn. */
function ready(st, seat, id) {
  const v = st.vars;
  return !v.cast[seat] && v.mana[seat] >= SPELLS[id].cost && !(v.cd[seat][id] > 0);
}

/** `seat`'s latest boards: [{l, v, b}] (the boards a board spell may act on, as drops). */
function ownBoards(st, seat) {
  const out = [];
  for (const line of st.lines.values()) {
    const v = lineEnd(line);
    if (seatOf(st, v) === seat) out.push({ l: line.l, v, b: line.boards[line.boards.length - 1] });
  }
  return out;
}

const hooks = {
  /** Mana, cooldowns and spells cast: each turn start of `seat` (once per turn), and its own effects end. */
  turnStart(st, seat) {
    const mark = `${seat}:${totalBoards(st)}`;
    if (st.vars.mark === mark) return;
    st.vars.mark = mark;
    setSeat(st, 'mana', seat, Math.min(MANA_MAX, st.vars.mana[seat] + 1));
    const cd = { ...st.vars.cd[seat] };
    for (const k of Object.keys(cd)) cd[k] = Math.max(0, cd[k] - 1);
    setSeat(st, 'cd', seat, cd);
    setSeat(st, 'cast', seat, false);
    st.vars.effects = st.vars.effects.filter((e) => e.seat !== seat);
  },

  /** Frozen pieces don't move, capture or get captured; nothing travels to a sealed timeline. */
  filterMove(st, m) {
    const fx = st.vars.effects;
    if (!fx || !fx.length || !m.from) return true;
    for (const e of fx) {
      if (e.spell === 'rift') {
        if (m.to[0] === e.l && (m.from[0] !== e.l || m.from[1] !== m.to[1])) return false;
        continue;
      }
      const line = st.lines.get(e.l);
      if (!line) continue;
      const end = lineEnd(line);
      const inArea = (x, y) => cheb(e.x, e.y, x, y) <= 1;
      if (m.from[0] === e.l && m.from[1] === end && (inArea(m.from[2], m.from[3]) || (m.castle && inArea(...m.castle.from)))) return false;
      if (m.to[0] === e.l && m.to[1] === end) {
        if (m.cap && inArea(m.to[2], m.to[3]) && !m.ep) return false;
        if (m.ep && inArea(m.ep[0], m.ep[1])) return false;
      }
    }
    return true;
  },

  /** A capture on an active timeline gives the capturer a mana. */
  afterMove(st, m, created) {
    if (!m.cap || m.cap.s < 0 || !m.from) return;
    if (!isActive(st, created[created.length - 1])) return;
    const seat = seatOf(st, m.from[1]);
    setSeat(st, 'mana', seat, Math.min(MANA_MAX, st.vars.mana[seat] + 1));
  },

  castOptions(st, seat) {
    const out = [];
    const w = st.rs.width, h = st.rs.height;
    if (ready(st, seat, 'frost')) {
      for (const line of st.lines.values()) {
        const v = lineEnd(line);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (onBoard(st, x, y)) out.push({ spell: 'frost', at: [line.l, v, x, y] });
      }
    }
    if (ready(st, seat, 'rift')) {
      for (const line of st.lines.values()) {
        if (!sealed(st, line.l)) out.push({ spell: 'rift', at: [line.l, lineEnd(line), w >> 1, h >> 1] });
      }
    }
    const blink = ready(st, seat, 'blink'), fire = ready(st, seat, 'fireball'), echo = ready(st, seat, 'echo');
    if (!blink && !fire && !echo) { for (const c of out) c.seat = seat; return out; }
    const n = st.rs.seats.length;
    for (const { l, v, b } of ownBoards(st, seat)) {
      const line = st.lines.get(l);
      for (let i = 0; i < b.sq.length; i++) {
        const x = i % w, y = (i - x) / w;
        if (!onBoard(st, x, y)) continue;
        const pc = b.sq[i];
        if (blink && pc && pc.s === seat && pc.k !== 'k' && !frozen(st, l, x, y)) {
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const x2 = x + dx, y2 = y + dy;
            if ((!dx && !dy) || !onBoard(st, x2, y2) || b.sq[sqIndex(st, x2, y2)]) continue;
            if (pc.k === 'p' && st.rs.promotes(seat, x2, y2, st.mode)) continue;
            out.push({ spell: 'blink', at: [l, v, x, y], dest: [l, v, x2, y2] });
          }
        }
        if (fire && pc && pc.s >= 0 && pc.s !== seat && pc.k !== 'k' && !frozen(st, l, x, y)) {
          let near = false;
          for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2 && !near; dx++) {
            const q = onBoard(st, x + dx, y + dy) ? b.sq[sqIndex(st, x + dx, y + dy)] : null;
            if (q && q.s === seat) near = true;
          }
          if (near) out.push({ spell: 'fireball', at: [l, v, x, y] });
        }
        if (echo && !pc) {
          // The most recent of the earlier boards, up to two of the caster's turns back.
          for (let u = v - 1; u >= Math.max(line.start, v - 2 * n); u--) {
            const q = line.boards[u - line.start].sq[i];
            if (q && q.s === seat && q.k !== 'k') { out.push({ spell: 'echo', at: [l, v, x, y], from: u }); break; }
          }
        }
      }
    }
    // The caster rides along: a free spell names a timeline, not one of the caster's boards.
    for (const c of out) c.seat = seat;
    return out;
  },

  /** The position after cast c: mana and cooldown paid, then the spell. */
  cast(st, c) {
    const s1 = cloneState(st);
    const [l, v, x, y] = c.at;
    const seat = c.seat;
    const sp = SPELLS[c.spell];
    setSeat(s1, 'mana', seat, s1.vars.mana[seat] - sp.cost);
    setSeat(s1, 'cd', seat, { ...s1.vars.cd[seat], [c.spell]: sp.cooldown });
    setSeat(s1, 'cast', seat, true);
    s1.events.push({ type: 'spell', spell: c.spell, seat, at: c.at, dest: c.dest || null });
    if (c.spell === 'frost') { s1.vars.effects = s1.vars.effects.concat({ spell: 'frost', seat, l, x, y }); return s1; }
    if (c.spell === 'rift') { s1.vars.effects = s1.vars.effects.concat({ spell: 'rift', seat, l }); return s1; }
    const src = s1.lines.get(l).boards[s1.lines.get(l).boards.length - 1];
    const nb = copyBoard(src);
    const i = sqIndex(st, x, y);
    if (c.spell === 'blink') {
      const [, , x2, y2] = c.dest;
      nb.sq[sqIndex(st, x2, y2)] = { ...src.sq[i], m: true };
      nb.sq[i] = null;
      nb.mv = { seat, from: [x, y], to: [x2, y2] };
      nb.fx = { kind: 'blink', x, y, x2, y2 };
    } else if (c.spell === 'fireball') {
      nb.sq[i] = null;
      nb.mv = { seat, from: null, to: [x, y] };
      nb.fx = { kind: 'fire', x, y, burnt: src.sq[i] };
    } else if (c.spell === 'echo') {
      const line = s1.lines.get(l);
      nb.sq[i] = { ...line.boards[c.from - line.start].sq[i], m: true };
      nb.mv = { seat, from: null, to: [x, y] };
      nb.fx = { kind: 'echo', x, y };
    }
    appendBoard(s1, l, nb);
    return s1;
  },

  castText(st, c, { lone = false } = {}) {
    const [l, v, x, y] = c.at;
    const board = lone ? '' : boardName(st, l, v);
    const sq = squareName(st, x, y);
    const b = st.lines.get(l).boards[v - st.lines.get(l).start];
    const pc = b && b.sq[sqIndex(st, x, y)];
    const letter = (p) => (p && p.k !== 'p' ? p.k.toUpperCase() : '');
    if (c.spell === 'frost') return `${board}Frost:${sq}`;
    if (c.spell === 'rift') return `${board}Rift`;
    if (c.spell === 'blink') return `${board}Blink:${letter(pc)}${sq}-${squareName(st, c.dest[2], c.dest[3])}`;
    if (c.spell === 'fireball') return `${board}Fireball:x${letter(pc)}${sq}`;
    const line = st.lines.get(l);
    const was = c.from != null ? line.boards[c.from - line.start].sq[sqIndex(st, x, y)] : null;
    return `${board}Echo:${letter(was) || 'P'}@${sq}`;
  },

  /** `seat`'s spellbook for the panel: mana and each spell's state. */
  spellbook(st, seat) {
    const v = st.vars;
    return {
      mana: v.mana[seat], max: MANA_MAX, cast: !!v.cast[seat],
      spells: SPELL_ORDER.map((id) => ({ ...SPELLS[id], wait: v.cd[seat][id] || 0, ready: ready(st, seat, id) })),
    };
  },

  /** For the board: frozen areas and sealed timelines (each effect object keeps its identity). */
  effects(st) {
    return st.vars.effects || [];
  },
};

export const spell = {
  ...classic,
  id: 'spell',
  check: 'none',
  // The standard game's exiled-kings rule (a stalemated side whose royals are all on inactive
  // timelines loses); games created before exiledFrom draw every stalemate (core's rulesAt).
  stalemate: 'exiled',
  exiledFrom: '2026-12-15T11:10:00Z',
  freeSpells: ['frost', 'rift'], // spells that act on no board (the board leaves them out of the last move)
  initVars: (n) => ({
    mana: Array(n).fill(MANA_START), cd: Array.from({ length: n }, () => ({})), cast: Array(n).fill(false),
    effects: [], mark: null,
  }),
  hooks,
};
export const ruleset = spell;

export const meta = {
  id: 'spell',
  name: 'Spell 5D',
  players: 2,
  tagline: '5D chess with a spellbook: freeze, seal timelines, blink, burn and call echoes from the past.',
  rules: [
    'Standard 5D chess for two players, plus five spells. There is no check: you win by capturing a king, on any timeline, active or inactive.',
    'Mana: you start with 1, gain 1 at the start of each of your turns and 1 for each capture on an active timeline, up to 8. A spell costs mana and then cools down for a few of your turns.',
    'One spell a turn, cast at any point of your turn (before, between or after your moves). Undo takes it back like a move.',
    'Frost (2 mana, cooldown 3): freeze a 3×3 area of any timeline\'s latest board until your next turn. The pieces there, of both sides, can\'t move, capture or be captured.',
    'Rift (2 mana, cooldown 3): seal a timeline until your next turn. Nothing may travel to any of its boards: no arrivals from other timelines and no branching off its past.',
    'Blink (3 mana, cooldown 2): one of your pieces, not the king, teleports to an empty square up to 2 squares away. It is that board\'s move. A pawn can\'t blink onto its promotion rank.',
    'Fireball (5 mana, cooldown 4): burn an enemy piece, not a king, standing within 2 squares of one of your pieces. It is that board\'s move. Frozen pieces can\'t be burnt.',
    'Echo (4 mana, cooldown 5): a piece of yours that stood on an empty square of this board up to two turns ago appears there again, an echo from the timeline\'s past (not a king). It is that board\'s move.',
    'Board spells (Blink, Fireball, Echo) go on your latest boards only, as moves do. Frost and Rift can target any timeline.',
    'A player with no legal move at all is stalemated: a draw, unless the exiled-kings rule decides it (the side whose kings are all on inactive timelines loses).',
  ],
};
