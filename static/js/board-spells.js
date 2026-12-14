// Spell 5D's effects on the board (board.js calls these; the rules are variants/spell/ruleset.js).
// Lasting effects come in the view (`view.effects`: frozen areas {spell: 'frost', l, x, y} and
// sealed timelines {spell: 'rift', l}, each with `bornAt`); a board a spell made carries `fx`
// ({kind: 'fire' | 'blink' | 'echo', x, y, x2?, y2?}) and `bornAt`. Everything is drawn in board
// units (a square is 1) under the board's transform, so it works in the flat and the 3D views.

export const FX_MS = 1100;
const clamp01 = (p) => Math.max(0, Math.min(1, p));
const easeOut = (p) => 1 - (1 - p) ** 3;
const motion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A small fixed pseudo-random sequence (sparks, crystals): the same every frame. */
function rnd(seed) {
  let s = seed * 9301 + 49297;
  return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
}

/** The board index of timeline l's latest board. */
function latestV(mv, l) {
  const tl = mv.timelines.get(l);
  return tl ? mv.n * tl.end[0] + tl.end[1] : null;
}

/** The frost areas on board b (only a timeline's latest board is frozen): [{e, cells}]. */
function frostOn(mv, b) {
  const out = [];
  for (const e of mv.view.effects || []) {
    if (e.spell !== 'frost' || e.l !== b.l || latestV(mv, b.l) !== b.v) continue;
    const cells = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = e.x + dx, y = e.y + dy;
      if (x >= 0 && y >= 0 && x < mv.bw && y < mv.bh && mv.onBoard(x, y)) cells.push([x, y]);
    }
    out.push({ e, cells });
  }
  return out;
}

/** Whether board b's timeline is sealed (a rift): the effect, or null. */
const riftOn = (mv, b) => (mv.view.effects || []).find((e) => e.spell === 'rift' && e.l === b.l) || null;

/** Whether anything here moves on its own (the board redraws while it does). */
export function spellsAnimate(mv, now) {
  const v = mv.view;
  if (!v || !v.effects || !v.effects.length) return false;
  return motion();
}

/** Under the pieces: the ice on frozen squares, a fireball's scorch, an echo's trace. */
export function drawSpellUnder(mv, b, x0, y0) {
  const { ctx } = mv;
  const now = performance.now();
  for (const { e, cells } of frostOn(mv, b)) {
    const grow = motion() ? easeOut(clamp01((now - e.bornAt) / 500)) : 1;
    for (const [x, y] of cells) {
      const [col, r] = mv.cell(x, y);
      const d = Math.max(Math.abs(x - e.x), Math.abs(y - e.y));
      // The ice spreads from the centre square.
      const a = clamp01(grow * 2 - d * 0.6);
      if (a <= 0) continue;
      const g = ctx.createLinearGradient(x0 + col, y0 + r, x0 + col + 1, y0 + r + 1);
      g.addColorStop(0, `rgba(214, 240, 255, ${0.72 * a})`);
      g.addColorStop(1, `rgba(120, 190, 245, ${0.62 * a})`);
      ctx.fillStyle = g;
      ctx.fillRect(x0 + col, y0 + r, 1, 1);
    }
  }
  if (b.fx && b.fx.kind === 'fire') {
    const [col, r] = mv.cell(b.fx.x, b.fx.y);
    const cx = x0 + col + 0.5, cy = y0 + r + 0.5;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 1.3);
    g.addColorStop(0, 'rgba(30, 12, 4, .55)');
    g.addColorStop(0.55, 'rgba(60, 24, 8, .25)');
    g.addColorStop(1, 'rgba(60, 24, 8, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 1.4, cy - 1.4, 2.8, 2.8);
  }
  if (b.fx && b.fx.kind === 'echo') {
    const [col, r] = mv.cell(b.fx.x, b.fx.y);
    const cx = x0 + col + 0.5, cy = y0 + r + 0.5;
    const g = ctx.createRadialGradient(cx, cy, 0.1, cx, cy, 0.75);
    g.addColorStop(0, 'rgba(92, 224, 196, .5)');
    g.addColorStop(1, 'rgba(92, 224, 196, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 0.8, cy - 0.8, 1.6, 1.6);
  }
}

/** Over the pieces: the ice sheet and its glints, a sealed timeline's rim, a spell going off. */
export function drawSpellOver(mv, b, x0, y0) {
  const { ctx } = mv;
  const now = performance.now();
  const t = motion() ? now / 1000 : 0;
  // Frost: a sheet of ice over the pieces, crystals on its edge, a glint sweeping across.
  for (const { e, cells } of frostOn(mv, b)) {
    const grow = motion() ? easeOut(clamp01((now - e.bornAt) / 500)) : 1;
    ctx.save();
    ctx.beginPath();
    for (const [x, y] of cells) { const [col, r] = mv.cell(x, y); ctx.rect(x0 + col, y0 + r, 1, 1); }
    ctx.clip();
    ctx.fillStyle = `rgba(225, 245, 255, ${0.22 * grow})`;
    ctx.fillRect(x0 - 1, y0 - 1, mv.bw + 2, mv.bh + 2);
    // The glint: a soft diagonal band moving across the area.
    const [cc, cr] = mv.cell(e.x, e.y);
    const cx = x0 + cc + 0.5, cy = y0 + cr + 0.5;
    const k = ((t * 0.45) % 1) * 5 - 2.5;
    const g = ctx.createLinearGradient(cx + k - 1, cy - 1, cx + k + 1, cy + 1);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, `rgba(255,255,255,${0.35 * grow})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 2, cy - 2, 4, 4);
    // Crystals: thin white strokes, fixed per area.
    const R = rnd(e.l * 131 + e.x * 17 + e.y * 7);
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.75 * grow})`;
    ctx.lineWidth = 0.035;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 9; i++) {
      const px = cx + (R() - 0.5) * 2.8, py = cy + (R() - 0.5) * 2.8, len = 0.12 + R() * 0.18;
      for (let a = 0; a < 3; a++) {
        const ang = (a * Math.PI) / 3 + R() * 0.3;
        ctx.moveTo(px - Math.cos(ang) * len, py - Math.sin(ang) * len);
        ctx.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
      }
    }
    ctx.stroke();
    ctx.restore();
    // The area's edge.
    ctx.strokeStyle = `rgba(160, 220, 255, ${0.95 * grow})`;
    ctx.lineWidth = 0.07;
    ctx.beginPath();
    for (const [x, y] of cells) {
      const [col, r] = mv.cell(x, y);
      const inA = (dx, dy) => cells.some(([qx, qy]) => { const [qc, qr] = mv.cell(qx, qy); return qc === col + dx && qr === r + dy; });
      if (!inA(0, -1)) { ctx.moveTo(x0 + col, y0 + r); ctx.lineTo(x0 + col + 1, y0 + r); }
      if (!inA(0, 1)) { ctx.moveTo(x0 + col, y0 + r + 1); ctx.lineTo(x0 + col + 1, y0 + r + 1); }
      if (!inA(-1, 0)) { ctx.moveTo(x0 + col, y0 + r); ctx.lineTo(x0 + col, y0 + r + 1); }
      if (!inA(1, 0)) { ctx.moveTo(x0 + col + 1, y0 + r); ctx.lineTo(x0 + col + 1, y0 + r + 1); }
    }
    ctx.stroke();
    // The cast: a burst of frost from the centre.
    const p = clamp01((now - e.bornAt) / FX_MS);
    if (p < 1 && motion()) {
      const rad = 0.3 + 2.2 * easeOut(p);
      const gb = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      gb.addColorStop(0, `rgba(255,255,255,${0.7 * (1 - p)})`);
      gb.addColorStop(0.6, `rgba(124,200,255,${0.45 * (1 - p)})`);
      gb.addColorStop(1, 'rgba(124,200,255,0)');
      ctx.fillStyle = gb;
      ctx.fillRect(cx - rad, cy - rad, 2 * rad, 2 * rad);
    }
  }
  // Rift: the timeline's boards sealed by a violet rim, pulsing, with runes turning at the corners.
  const rift = riftOn(mv, b);
  if (rift) {
    const p = motion() ? clamp01((now - rift.bornAt) / FX_MS) : 1;
    const pulse = 0.65 + 0.35 * Math.sin(t * 2.6 + b.v * 0.7);
    ctx.save();
    const o = 0.18 + 0.5 * (1 - easeOut(p));
    ctx.strokeStyle = `rgba(176, 124, 255, ${(0.55 + 0.4 * pulse) * easeOut(p)})`;
    ctx.lineWidth = 0.16;
    ctx.shadowColor = 'rgba(176, 124, 255, .9)';
    ctx.shadowBlur = 12 * (mv.dpr || 1);
    mv.outlinePath(x0, y0, o);
    ctx.stroke();
    ctx.shadowBlur = 0;
    // An inner glow along the edge.
    const inner = (side) => {
      const w = 0.9;
      const g = side === 0 ? ctx.createLinearGradient(x0, 0, x0 + w, 0) : side === 1 ? ctx.createLinearGradient(x0 + mv.bw, 0, x0 + mv.bw - w, 0)
        : side === 2 ? ctx.createLinearGradient(0, y0, 0, y0 + w) : ctx.createLinearGradient(0, y0 + mv.bh, 0, y0 + mv.bh - w);
      g.addColorStop(0, `rgba(150, 90, 255, ${0.35 * pulse * easeOut(p)})`);
      g.addColorStop(1, 'rgba(150, 90, 255, 0)');
      ctx.fillStyle = g;
      if (side < 2) ctx.fillRect(side === 0 ? x0 : x0 + mv.bw - w, y0, w, mv.bh);
      else ctx.fillRect(x0, side === 2 ? y0 : y0 + mv.bh - w, mv.bw, w);
    };
    if (!mv.view.onBoard) for (let sd = 0; sd < 4; sd++) inner(sd);
    // Runes: small rotating rings at the corners.
    ctx.strokeStyle = `rgba(220, 190, 255, ${0.8 * easeOut(p)})`;
    ctx.lineWidth = 0.05;
    for (const [qx, qy] of [[x0 - o, y0 - o], [x0 + mv.bw + o, y0 - o], [x0 - o, y0 + mv.bh + o], [x0 + mv.bw + o, y0 + mv.bh + o]]) {
      const a = t * 1.4;
      ctx.beginPath();
      ctx.arc(qx, qy, 0.28, a, a + Math.PI * 1.3);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(qx, qy, 0.16, -a * 1.5, -a * 1.5 + Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  }
  // A spell that made this board, going off.
  const fx = b.fx;
  if (!fx || !b.bornAt || !motion()) return;
  const p = (now - b.bornAt) / FX_MS;
  if (p < 0 || p >= 1) return;
  const at = (x, y) => { const [col, r] = mv.cell(x, y); return [x0 + col + 0.5, y0 + r + 0.5]; };
  ctx.save();
  if (fx.kind === 'fire') {
    const [cx, cy] = at(fx.x, fx.y);
    // A fireball falls in (the first fifth), then bursts: a flash, a ring and sparks.
    if (p < 0.2) {
      const q = p / 0.2;
      const fx0 = cx + 2.4 * (1 - q), fy0 = cy - 3.2 * (1 - q);
      const g = ctx.createRadialGradient(fx0, fy0, 0, fx0, fy0, 0.55);
      g.addColorStop(0, 'rgba(255, 250, 210, 1)');
      g.addColorStop(0.5, 'rgba(255, 160, 50, .9)');
      g.addColorStop(1, 'rgba(255, 80, 20, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(fx0 - 0.6, fy0 - 0.6, 1.2, 1.2);
      ctx.strokeStyle = 'rgba(255, 140, 40, .55)';
      ctx.lineWidth = 0.22;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(fx0 + 0.9, fy0 - 1.2);
      ctx.lineTo(fx0, fy0);
      ctx.stroke();
    } else {
      const q = (p - 0.2) / 0.8;
      const rad = 0.4 + 1.9 * easeOut(q);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      g.addColorStop(0, `rgba(255, 250, 215, ${0.95 * (1 - q)})`);
      g.addColorStop(0.35, `rgba(255, 170, 60, ${0.85 * (1 - q)})`);
      g.addColorStop(0.75, `rgba(230, 70, 20, ${0.5 * (1 - q)})`);
      g.addColorStop(1, 'rgba(200, 40, 10, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - rad, cy - rad, 2 * rad, 2 * rad);
      ctx.strokeStyle = `rgba(255, 200, 120, ${0.8 * (1 - q)})`;
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.arc(cx, cy, 0.5 + 1.6 * easeOut(q), 0, Math.PI * 2);
      ctx.stroke();
      const R = rnd(fx.x * 31 + fx.y * 7 + b.v);
      for (let i = 0; i < 16; i++) {
        const ang = R() * Math.PI * 2, sp = 0.8 + R() * 1.6, d = sp * easeOut(q);
        const sx = cx + Math.cos(ang) * d, sy = cy + Math.sin(ang) * d + 0.6 * q * q;
        ctx.fillStyle = `rgba(255, ${170 + Math.floor(R() * 80)}, 60, ${(1 - q) * 0.95})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 0.06 + 0.05 * (1 - q), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (fx.kind === 'blink') {
    const [ax, ay] = at(fx.x, fx.y), [bx, by] = at(fx.x2, fx.y2);
    // The piece folds away at its square and unfolds where it lands, a streak between.
    const out = clamp01(p / 0.5), inn = clamp01((p - 0.25) / 0.75);
    ctx.strokeStyle = `rgba(255, 124, 224, ${0.95 * (1 - out)})`;
    ctx.lineWidth = 0.11;
    ctx.beginPath();
    ctx.arc(ax, ay, 0.55 * (1 - easeOut(out)) + 0.05, 0, Math.PI * 2);
    ctx.stroke();
    const g = ctx.createLinearGradient(ax, ay, bx, by);
    g.addColorStop(0, 'rgba(255, 124, 224, 0)');
    g.addColorStop(1, `rgba(255, 180, 240, ${0.7 * (1 - p)})`);
    ctx.strokeStyle = g;
    ctx.lineWidth = 0.14 * (1 - p);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    if (inn > 0) {
      const fl = ctx.createRadialGradient(bx, by, 0, bx, by, 0.9);
      fl.addColorStop(0, `rgba(255, 220, 248, ${0.75 * (1 - inn)})`);
      fl.addColorStop(1, 'rgba(255, 124, 224, 0)');
      ctx.fillStyle = fl;
      ctx.fillRect(bx - 0.9, by - 0.9, 1.8, 1.8);
      ctx.strokeStyle = `rgba(255, 150, 230, ${0.95 * (1 - inn)})`;
      ctx.lineWidth = 0.11;
      ctx.beginPath();
      ctx.arc(bx, by, 0.15 + 0.85 * easeOut(inn), 0, Math.PI * 2);
      ctx.stroke();
      const R = rnd(fx.x2 * 13 + fx.y2);
      for (let i = 0; i < 8; i++) {
        const ang = R() * Math.PI * 2, d = 0.25 + 0.7 * easeOut(inn) * (0.6 + R() * 0.4);
        const sx = bx + Math.cos(ang) * d, sy = by + Math.sin(ang) * d, sz = 0.09 * (1 - inn);
        ctx.fillStyle = `rgba(255, 235, 250, ${1 - inn})`;
        ctx.beginPath();
        ctx.moveTo(sx, sy - sz * 2); ctx.lineTo(sx + sz, sy); ctx.lineTo(sx, sy + sz * 2); ctx.lineTo(sx - sz, sy);
        ctx.fill();
      }
    }
  } else if (fx.kind === 'echo') {
    const [cx, cy] = at(fx.x, fx.y);
    // The echo rises from the past: rings closing in on the square, a column of light.
    for (let i = 0; i < 3; i++) {
      const q = clamp01(p * 1.3 - i * 0.15);
      if (q <= 0 || q >= 1) continue;
      ctx.strokeStyle = `rgba(92, 224, 196, ${0.95 * (1 - q)})`;
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      ctx.arc(cx, cy, 1.4 * (1 - easeOut(q)) + 0.15, 0, Math.PI * 2);
      ctx.stroke();
    }
    const g = ctx.createLinearGradient(cx, cy + 0.5, cx, cy - 1.8);
    g.addColorStop(0, `rgba(150, 255, 230, ${0.8 * (1 - p)})`);
    g.addColorStop(1, 'rgba(150, 255, 230, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 0.45, cy - 2.2, 0.9, 2.7);
  }
  ctx.restore();
}

/**
 * A spell being aimed (overlay.aim {spell, color}): Frost's area under the pointer on a latest
 * board; Rift's timelines (overlay.aimBoards), the one under the pointer brighter.
 */
export function drawAim(mv) {
  const { ctx } = mv, o = mv.overlay, aim = o.aim;
  if (!aim) return;
  const h = o.hover;
  if (aim.spell === 'frost' && h && latestV(mv, h.l) === h.v && mv.boards.has(`${h.l},${h.v}`)) {
    ctx.save();
    ctx.fillStyle = 'rgba(124, 200, 255, .38)';
    ctx.strokeStyle = 'rgba(190, 232, 255, .95)';
    ctx.lineWidth = 0.06;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = h.x + dx, y = h.y + dy;
      if (x < 0 || y < 0 || x >= mv.bw || y >= mv.bh || !mv.onBoard(x, y)) continue;
      const [x0, y0] = mv.squareRect(h.l, h.v, x, y);
      ctx.fillRect(x0, y0, 1, 1);
    }
    const [cx, cy] = mv.squareRect(h.l, h.v, h.x, h.y);
    ctx.strokeRect(cx - 1, cy - 1, 3, 3);
    ctx.restore();
  }
  if (aim.spell === 'rift') {
    ctx.save();
    const lines = new Set((o.aimBoards || []).map(([l]) => l));
    // Every board of the timeline under the pointer, else each timeline's latest board.
    const list = h && lines.has(h.l) ? [...mv.boards.values()].filter((bd) => bd.l === h.l).map((bd) => [bd.l, bd.v]) : [];
    for (const [l, v] of [...(o.aimBoards || []).filter(([l]) => !h || l !== h.l), ...list]) {
      if (!mv.boards.has(`${l},${v}`)) continue;
      const on = h && h.l === l;
      const x0 = mv.boardX(v), y0 = mv.boardTop(l, v);
      ctx.strokeStyle = on ? 'rgba(200, 160, 255, .95)' : 'rgba(176, 124, 255, .45)';
      ctx.lineWidth = on ? 0.16 : 0.08;
      ctx.setLineDash(on ? [] : [0.3, 0.2]);
      mv.outlinePath(x0, y0, 0.25);
      ctx.stroke();
      if (on) {
        ctx.fillStyle = 'rgba(176, 124, 255, .16)';
        ctx.fillRect(x0, y0, mv.bw, mv.bh);
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }
}

/** Whether square sq (the pointer's) is somewhere the spell aimed can go (a pointer cursor). */
export function aimTarget(mv, sq) {
  const aim = mv.overlay.aim;
  if (!aim) return false;
  if (aim.spell === 'frost') return latestV(mv, sq.l) === sq.v;
  if (aim.spell === 'rift') return (mv.overlay.aimBoards || []).some(([l]) => l === sq.l);
  return false;
}
