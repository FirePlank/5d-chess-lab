// Hidden information online: what one seat may know of a position (its view), as the server sends
// it, and a position rebuilt from a view on that seat's page. Used by the `game` edge function
// (a copy in supabase/functions/_shared/variants/) and the Variants page.
//
// A view keeps the multiverse's shape (timelines, their boards, who is out, the points): that is
// public in every hidden-information variant. On each board it holds only the squares the seat
// sees (the ruleset's `visibility` hook) and the pieces on them; the other squares are fog, and
// the opponents' last-move marks are left out. The rebuilt position has no piece on a fogged
// square, so the page's move generator may offer a move the fog makes impossible (a pawn whose
// blocker it cannot see): the server refuses it, as it would any illegal move.
import { initialState } from './rules.js';

const HEX = '0123456789abcdef';

/** Seat `seat`'s view of position `st`, with the ruleset's visibility predicate `visible(st, seat)`. */
export function viewOf(st, seat, visible) {
  const see = visible(st, seat);
  const w = st.rs.width;
  const lines = [];
  for (const line of st.lines.values()) {
    lines.push({
      l: line.l, start: line.start, creator: line.creator, parent: line.parent, branchV: line.branchV,
      boards: line.boards.map((b, i) => {
        const v = line.start + i;
        const bits = new Uint8Array(Math.ceil(b.sq.length / 4));
        const pcs = [];
        for (let q = 0; q < b.sq.length; q++) {
          const x = q % w, y = (q - x) / w;
          const pc = b.sq[q];
          if (!(pc && pc.s === seat) && !see(line.l, v, x, y)) continue;
          bits[q >> 2] |= 1 << (q & 3);
          if (pc) pcs.push([q, pc.s, pc.k, pc.m ? 1 : 0, pc.pr ? 1 : 0]);
        }
        return { vis: [...bits].map((n) => HEX[n]).join(''), pcs, pass: !!b.pass, mv: b.mv && b.mv.seat === seat ? b.mv : null };
      }),
    });
  }
  return {
    seat, mode: st.mode, lmin: st.lmin, lmax: st.lmax, alive: st.alive.slice(), points: st.points.slice(),
    outOrder: st.outOrder.slice(), outs: st.outs, events: st.events.slice(), over: st.over, lines,
  };
}

/**
 * The position a view describes, for the seat's page: `{st, visible}`, where `visible(l, v, x, y)`
 * answers from the view for its boards and is null for boards the view does not have (boards the
 * player's own draft created: the page asks the ruleset's hook for those).
 */
export function stateFromView(rs, view) {
  const st = initialState(rs, view.mode);
  const w = rs.width;
  const masks = new Map();
  st.lines = new Map();
  for (const ln of view.lines) {
    const boards = ln.boards.map((vb, i) => {
      const sq = new Array(rs.width * rs.height).fill(null);
      for (const [q, s, k, m, pr] of vb.pcs) sq[q] = { s, k, m: !!m, pr: !!pr };
      const mask = new Uint8Array(sq.length);
      for (let q = 0; q < sq.length; q++) mask[q] = (HEX.indexOf(vb.vis[q >> 2]) >> (q & 3)) & 1;
      masks.set(`${ln.l},${ln.start + i}`, mask);
      return { sq, mv: vb.mv || null, pass: !!vb.pass };
    });
    st.lines.set(ln.l, { l: ln.l, start: ln.start, boards, creator: ln.creator, parent: ln.parent, branchV: ln.branchV });
  }
  Object.assign(st, {
    lmin: view.lmin, lmax: view.lmax, alive: view.alive.slice(), points: view.points.slice(),
    outOrder: view.outOrder.slice(), outs: view.outs, events: view.events.slice(), over: view.over, pending: [],
  });
  const visible = (l, v, x, y) => {
    const m = masks.get(`${l},${v}`);
    if (!m) return null;
    return x >= 0 && y >= 0 && x < w && y < rs.height && m[y * w + x] === 1;
  };
  return { st, visible };
}
