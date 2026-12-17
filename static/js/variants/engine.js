// Kairos for the rule variants it plays (Atomic 5D, Duck 5D, Hex 5D): the engine's own search
// for these rules (the `variants` part of the Kairos core, its vsearch/vmoves/vplay commands),
// fed the variant core's position. The core stays the source of truth: the engine's turn comes
// back as step records [l, v, x, y, l2, v2, x2, y2] / [l, v, x, y] that the page plays with the
// core (playStep), so a turn the core refuses is never played.

import { onBoard } from './core/rules.js';

/** The variants Kairos plays. */
export const ENGINE_VARIANTS = new Set(['atomic', 'duck', 'hex', 'four']);

/**
 * Whether Kairos plays variant `id` (with this ruleset: two seats, or 4-player 5D's four). Kairos
 * plays 4-player by king capture only: not the check rule of games created before it.
 */
export function enginePlays(id, rs) {
  return ENGINE_VARIANTS.has(id) && (!rs || (rs.seats.length === (id === 'four' ? 4 : 2) && (id !== 'four' || rs.check === 'none')));
}

/** 4-player 5D's board as Kairos reads it: per square '.' or kind letter + seat digit, '*' if
 * unmoved, '+' if a promoted queen (variant/four_api.rs). */
function fourTokens(b) {
  let s = '';
  for (const pc of b.sq) {
    if (!pc) { s += '.'; continue; }
    s += pc.k + pc.s + (pc.m ? '' : '*') + (pc.pr ? '+' : '');
  }
  return s;
}

/** 4-player 5D's position as Kairos's state (variant/four_api.rs `parse_state`). */
function fourState(st) {
  const lines = [...st.lines.values()].sort((a, b) => a.l - b.l)
    .map((line) => ({ l: line.l, start: line.start, creator: line.creator, boards: line.boards.map(fourTokens) }));
  return {
    mode: st.teams ? 'teams' : 'ffa',
    lines,
    alive: st.alive.slice(),
    points: st.points.slice(),
    outOrder: st.outOrder.slice(),
    outs: st.outs,
    over: st.over ? { winners: st.over.winners.slice().sort((a, b) => a - b), draw: !!st.over.draw } : null,
    sleeping: (st.sleeping || []).filter((d) => d.pts).map((d) => ({ seat: d.seat, pts: d.pts, l: d.l })),
    pending: [],
  };
}

/** One board as the engine reads it: per square '.', '@' (the duck) or a letter, '*' if unmoved. */
function boardTokens(b) {
  let s = '';
  for (const pc of b.sq) {
    if (!pc) { s += '.'; continue; }
    if (pc.s < 0) { s += '@'; continue; }
    s += pc.s === 0 ? pc.k.toUpperCase() : pc.k;
    if (!pc.m) s += '*';
  }
  return s;
}

/** The core's position `st` as the engine's state (Kairos's variant/mod.rs `parse_state`). */
export function engineState(st) {
  const rs = st.rs;
  if (rs.id === 'four') return fourState(st);
  const w = rs.width, h = rs.height;
  let mask = '';
  const promo = ['', ''], home = ['', ''];
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w;
    const on = onBoard(st, x, y);
    mask += on ? '1' : '0';
    for (let s = 0; s < 2; s++) {
      promo[s] += on && rs.promotes(s, x, y, st.mode) ? '1' : '0';
      home[s] += on && rs.geo && rs.geo.pawn.home(s, x, y) ? '1' : '0';
    }
  }
  const lines = [...st.lines.values()].sort((a, b) => a.l - b.l)
    .map((line) => ({ l: line.l, start: line.start, creator: line.creator, boards: line.boards.map(boardTokens) }));
  return {
    w, h, even: !!rs.even, hex: !!rs.geo, mask, promo, home,
    branchSpares: !!rs.branchSparesKings,
    youngSpares: !!rs.youngSparesKings,
    plusBlast: !!rs.plusBlast,
    royalsSleep: !!rs.royalsSleep,
    lines,
    alive: st.alive.slice(),
    over: st.over ? { winners: st.over.winners.slice(), draw: !!st.over.draw } : null,
    sleeping: (st.sleeping || []).filter((d) => !d.pts).map((d) => ({ seat: d.seat, by: d.by, l: d.l })),
    pending: st.pending.map((p) => [p.l, p.v]),
  };
}

/** The parts of an engine state that are the rules' (for comparing the core's and the engine's). */
export function stateKey(e) {
  return JSON.stringify({
    lines: e.lines.map((l) => [l.l, l.start, l.creator, l.boards]),
    alive: e.alive,
    over: e.over && (e.over.draw ? 'draw' : e.over.winners),
    sleeping: e.sleeping.map((d) => [d.seat, d.by ?? d.pts, d.l]),
    pending: e.pending,
    points: e.points,
  });
}
