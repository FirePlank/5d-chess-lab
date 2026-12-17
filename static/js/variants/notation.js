// The rule variants' records as text, in the shapes of standard 5D's: 5dpgn (headers, then
// numbered rounds, the seats' turns split by "/", variations in parentheses) and 5DUCI (one line,
// each turn's steps then "submit"). A step is written in coordinates, as standard 5D's moves:
//   (0T1)e2e4            a move on its board          (0T3)Ne1(1T2)e3   a travel to another board
//   @(0T2)e5             the duck placed              (0T4)N@e4         a drop from the hand
//   @frost(0T3)e4        a spell (and its target)     resign / timeout / claim / draw   an event
// Reading a step does not parse coordinates: it is matched against the text of every legal step
// of the position (the rules core makes them), so every variant reads back exactly what it wrote,
// and a step written as the move list shows it (Nf3, (0T2)Qxe7, e4@e5...) reads as well.
import * as R from './core/rules.js';
import { VARIANTS } from './registry.js';
import { notationSettings } from '../notation.js';

const LONE = new WeakMap();
/**
 * The Settings dialog's notation options for an action from position `st`, as the standard move
 * list applies them: the whole source square unless left out, and no source board when the side
 * to move had one board to play on (and the setting says so).
 */
export function textOpts(st) {
  const s = notationSettings();
  let lone = false;
  if (s.omitSourceBoards && st && !st.over) {
    if (!LONE.has(st)) { const p = R.playable(st, R.toMove(st)); LONE.set(st, p.must.length + p.may.length === 1); }
    lone = LONE.get(st);
  }
  return { full: !s.omitSourceSquares, lone };
}

const EVENTS = { resign: 'resign', flag: 'timeout', claim: 'claim', draw: 'draw' };
const EVENT_OF = Object.fromEntries(Object.entries(EVENTS).map(([k, v]) => [v, k]));

/** A step (a move, placement, drop or spell from the rules core) in coordinates. */
export function stepText(st, m) {
  const bn = (l, v) => R.boardName(st, l, v), sq = (x, y) => R.squareName(st, x, y);
  if (m.place) return `@${bn(m.place[0], m.place[1])}${sq(m.place[2], m.place[3])}`;
  if (m.spell) {
    const [l, v, x, y] = m.at;
    const d = m.dest;
    return `@${m.spell}${bn(l, v)}${sq(x, y)}${d ? (d[0] !== l || d[1] !== v ? bn(d[0], d[1]) : '') + sq(d[2], d[3]) : ''}`;
  }
  if (m.drop) return `${bn(m.to[0], m.to[1])}${m.drop.toUpperCase()}@${sq(m.to[2], m.to[3])}`;
  const [l, v, x, y] = m.from, [l2, v2, x2, y2] = m.to;
  return `${bn(l, v)}${sq(x, y)}${l2 !== l || v2 !== v ? bn(l2, v2) : ''}${sq(x2, y2)}`;
}

/** Every legal step of `seat` now (the placement owed, else moves, drops and spells). */
export function candidates(st, seat) {
  if (st.pending.length) return R.placeOptions(st).map((p) => ({ place: p }));
  const out = [...R.seatMoves(st, seat), ...R.castOptions(st, seat)];
  const seen = new Set(out.map((m) => JSON.stringify(R.stepRecord(m))));
  for (const line of st.lines.values()) {
    const e = R.lineEnd(line);
    if (R.seatOf(st, e) !== seat) continue;
    for (const m of R.extraMovesOn(st, seat, line.l, e)) {
      const k = JSON.stringify(R.stepRecord(m));
      if (!seen.has(k)) { seen.add(k); out.push(m); }
    }
  }
  return out;
}

/** Token `tok` as one of the legal steps of `seat` in `st` (its record), or an error. */
function readStep(st, seat, tok) {
  const all = candidates(st, seat);
  // Marks the move list adds (check, mate, the present moving, a new timeline) mean nothing here.
  const bare = tok.replace(/[+#!?]+$/, '');
  const tries = [bare, bare.replace(/(\d)=?[QRBNqrbn]$/, '$1')];
  for (const t of tries) {
    const hit = all.filter((m) => stepText(st, m) === t);
    if (hit.length === 1) return R.stepRecord(hit[0]);
  }
  // As the move list writes it (short or long algebraic, a spell's own words, no board for a lone one).
  for (const t of tries) {
    const hit = all.filter((m) => {
      if (m.place) return `@${R.squareName(st, m.place[2], m.place[3])}` === t || stepText(st, m) === t;
      if (m.spell) return st.rs.hooks.castText && (st.rs.hooks.castText(st, m) === t || st.rs.hooks.castText(st, m, { lone: true }) === t);
      return [R.moveText(st, m), R.moveText(st, m, { full: true }), R.moveText(st, m, { lone: true }), R.moveText(st, m, { full: true, lone: true })].includes(t);
    });
    if (hit.length === 1) return R.stepRecord(hit[0]);
    if (hit.length > 1) throw new Error(`"${tok}" is ambiguous here: write it with its board, as (0T1)e2e4`);
  }
  throw new Error(`"${tok}" is not a legal step for ${st.rs.seats[seat].name} here`);
}

/** A turn's text: its steps, or its event (with the seat when it isn't the seat to move). */
function turnWords(st, t) {
  if (t.event) return EVENTS[t.event] ? EVENTS[t.event] + (t.seat !== R.toMove(st) ? `:${t.seat + 1}` : '') : null;
  const out = [];
  let s = st;
  for (const r of t.moves) {
    const m = stepOf(s, t.seat, r);
    out.push(stepText(s, m));
    s = R.playStep(s, t.seat, r);
  }
  return out.join(' ');
}

/** The rules core's step for record r (the one whose record it is). */
function stepOf(st, seat, r) {
  const key = JSON.stringify(r);
  const m = candidates(st, seat).find((c) => JSON.stringify(R.stepRecord(c)) === key);
  if (!m) throw new Error('A step of this record is not legal: ' + key);
  return m;
}

/** The turns of `words` (one turn's tokens) played from `st`: the turn record. */
function readTurn(st, words) {
  if (words.length === 1 && /^(resign|timeout|claim|draw)(:\d+)?$/.test(words[0])) {
    const [w, s] = words[0].split(':');
    return { seat: s ? Number(s) - 1 : R.toMove(st), event: EVENT_OF[w] };
  }
  const seat = R.toMove(st);
  if (seat == null) throw new Error('The game is over: no more turns');
  const moves = [];
  let s = st;
  for (const w of words) {
    const r = readStep(s, seat, w);
    moves.push(r);
    s = R.playStep(s, seat, r);
  }
  return { seat, moves };
}

// ---------------------------------------------------------------- 5dpgn

const pad = (n) => String(n).padStart(2, '0');

/**
 * The record `rec` (an analysis record: its tree [[parent, turn]...] and `at`, or a line of
 * `turns`) of variant `v`, played by ruleset `rs`, as 5dpgn: headers, then every line.
 */
export function toPgn(v, rs, rec) {
  const tree = rec.tree && rec.tree.length > 1 ? rec.tree : [[null, null], ...rec.turns.map((t, i) => [i, t])];
  const kids = tree.map(() => []);
  tree.forEach(([p], i) => { if (i) kids[p].push(i); });
  const start = R.replay(rs, { ...rec, turns: [] })[0];
  const pos = [start];
  const n = rs.seats.length, first = R.toMove(start);
  const d = new Date(rec.date || Date.now());
  const head = [['Variant', v.meta.name], ['Rules', v.id], ['Board', rec.start ? rec.start.name : 'Standard'], ['Mode', '5D']];
  if (rec.start && rec.start.name === 'Custom') head.push(['Position', rec.start.text]);
  if (v.meta.modes) head.push(['VariantMode', rec.mode || v.meta.modes[0].id]);
  if (rec.drawbacks) head.push(['Drawbacks', drawbacksText(rec.drawbacks)]);
  head.push(['UTCDate', `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`], ['UTCTime', `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`]);
  const names = rec.names || [];
  rs.seats.forEach((s, i) => { if (names[i] && names[i] !== s.name) head.push([n === 2 ? (i ? 'Black' : 'White') : s.name.replace(/\s+/g, ''), names[i]]); });
  // Positions, rounds: as the move list numbers them (a round starts at the first seat's turn).
  const info = [{ round: 0 }];
  for (let i = 1; i < tree.length; i++) {
    const [p, t] = tree[i];
    pos[i] = R.playTurn(pos[p], t);
    const starts = !p || t.seat <= tree[p][1].seat || (n === 2 && t.seat === first);
    info[i] = { round: info[p].round + (starts ? 1 : 0), starts };
  }
  const end = (() => { let c = 0; while (kids[c].length) c = kids[c][0]; return pos[c]; })();
  const o = end.over;
  const result = o && n === 2 && o.reason !== 'aborted' ? (o.draw || !(o.winners || []).length ? '1/2-1/2' : o.winners.includes(0) ? '1-0' : '0-1') : '*';
  head.push(['Result', result]);
  // A line from node `c`: its turns, each variation after the turn it replaces.
  const out = [];
  const line = (c, opened) => {
    let fresh = opened;
    for (; kids[c].length;) {
      const [main, ...alts] = kids[c];
      const { round, starts } = info[main];
      const text = turnWords(pos[c], tree[main][1]);
      if (starts) out.push(`${round}.`); else if (fresh) out.push(`${round}...`); else out.push('/');
      out.push(text);
      fresh = false;
      for (const a of alts) {
        out.push('(');
        const ai = info[a];
        out.push(ai.starts ? `${ai.round}.` : `${ai.round}...`, turnWords(pos[c], tree[a][1]));
        line(a, false);
        out.push(')');
        fresh = true;
      }
      c = main;
    }
  };
  line(0, true);
  // Rounds on lines of their own (as standard 5dpgn), variations kept with their turn.
  const body = out.join(' ').replace(/\( /g, '(').replace(/ \)/g, ')').replace(/ (?=\d+\. )/g, '\n').trim();
  return `${head.map(([k, val]) => `[${k} "${String(val).replace(/"/g, "'")}"]`).join('\n')}\n\n${body}${body ? ' ' : ''}${result}\n`;
}

/**
 * Drawback 5D's drawbacks as text, for 5dpgn's [Drawbacks] and 5DUCI's `drawbacks`: each side's
 * id with its parameters (id or id:key=value,key=value; - for none), sides joined by "/".
 */
export function drawbacksText(list) {
  return list.map((d) => (!d ? '-' : d.id + (d.p && Object.keys(d.p).length ? ':' + Object.entries(d.p).map(([k, x]) => `${k}=${x}`).join(',') : ''))).join('/');
}

/** The drawbacks of drawbacksText's text: [{id, p} | null] per side. */
export function readDrawbacks(text) {
  return String(text).trim().split('/').map((w) => {
    w = w.trim();
    if (!w || w === '-') return null;
    const [id, ps] = w.split(':');
    const p = {};
    for (const kv of (ps || '').split(',').filter(Boolean)) {
      const [k, x] = kv.split('=');
      p[k] = /^-?\d+(\.\d+)?$/.test(x) ? Number(x) : x;
    }
    return { id, p };
  });
}

/** The headers of a 5dpgn text ({key: value}) and its move text. */
export function pgnParts(text) {
  const head = {};
  const body = String(text).replace(/^\s*\[(\w+)\s+"([^"]*)"\]\s*$/gm, (_, k, val) => { head[k] = val; return ''; });
  return { head, body };
}

/**
 * The tree of 5dpgn move text `body` played from `start` (a position of the rules core):
 * [[parent, turn]...] with node 0 the start, and the end of its main line.
 */
export function readPgnMoves(start, body) {
  const toks = String(body).replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ')
    .replace(/\((>L[^)]*|~T[^)]*)\)/g, ' ') // the move list's notes: a new timeline, the present moving
    .replace(/(^|\s)(1-0|0-1|1\/2-1\/2|½-½|\*)(?=\s|$)/g, ' ')
    .replace(/\((?!-?\+?\d+T)/g, ' ( ').replace(/(\d|[a-z]|[A-Z])\)(?=\s|$|\))/g, '$1 )').replace(/(^|\s)\)/g, ' ) ')
    .replace(/\//g, ' / ').split(/\s+/).filter(Boolean);
  const tree = [[null, null]];
  const pos = [start];
  let main = 0;
  let i = 0;
  const line = (from) => {
    let cur = from, prev = from, words = [];
    const flush = () => {
      if (!words.length) return;
      const t = readTurn(pos[cur], words);
      pos.push(R.playTurn(pos[cur], t));
      tree.push([cur, t]);
      prev = cur;
      cur = tree.length - 1;
      words = [];
    };
    while (i < toks.length) {
      const t = toks[i++];
      if (t === ')') { flush(); return cur; }
      if (t === '(') { flush(); line(prev); continue; }
      if (t === '/' || /^\d+\.(\.\.)?$/.test(t)) { flush(); continue; }
      if (/^\d+\.(\.\.)?\S/.test(t)) { flush(); words.push(t.replace(/^\d+\.(\.\.)?/, '')); continue; }
      words.push(t);
    }
    flush();
    return cur;
  };
  main = line(0);
  return { tree, at: main };
}

// ---------------------------------------------------------------- 5DUCI

/** The line to the position shown as 5DUCI: variant, date, start position, the turns. */
export function toUci(v, rec, rs) {
  const start = R.replay(rs, { ...rec, turns: [] })[0];
  let st = start;
  const words = [];
  for (const t of rec.turns) {
    const w = turnWords(st, t);
    if (w == null) break;
    words.push(w, 'submit');
    st = R.playTurn(st, t);
  }
  const mode = v.meta.modes ? ` mode ${rec.mode || v.meta.modes[0].id}` : '';
  const dbs = rec.drawbacks ? ` drawbacks ${drawbacksText(rec.drawbacks)}` : '';
  const position = !rec.start ? 'Standard' : rec.start.name === 'Custom' ? rec.start.text : rec.start.name;
  return `variant ${v.id}${mode} date ${Math.round(rec.date || Date.now())}${dbs} position ${position} moves ${words.join(' ')}`.trim();
}

/** A 5DUCI line's parts: {variant, mode, date, drawbacks, position, moves} (null if it isn't one of these). */
export function uciParts(text) {
  const m = /^\s*(?:variant\s+([a-z0-9-]+)\s+)?(?:mode\s+(\w+)\s+)?(?:date\s+(\d+)\s+)?(?:drawbacks\s+(\S+)\s+)?(?:position\s+(.*?))?\s*(?:\bmoves\b\s*(.*))?\s*$/s.exec(String(text));
  if (!m || (!m[1] && !m[5])) return null;
  return { variant: m[1] || null, mode: m[2] || null, date: m[3] ? Number(m[3]) : null, drawbacks: m[4] ? readDrawbacks(m[4]) : null, position: m[5] ? m[5].trim() : null, moves: m[6] || '' };
}

/** The turns of 5DUCI moves (each turn's steps, then "submit") played from `start`. */
export function readUciMoves(start, moves) {
  const turns = [];
  let st = start, words = [];
  for (const w of String(moves).split(/\s+/).filter(Boolean)) {
    if (w !== 'submit') { words.push(w); continue; }
    if (!words.length) continue;
    const t = readTurn(st, words);
    st = R.playTurn(st, t);
    turns.push(t);
    words = [];
  }
  if (words.length) { const t = readTurn(st, words); turns.push(t); }
  return turns;
}

/** The variant a text names (5dpgn's [Rules] or [Variant], 5DUCI's `variant`, a JSON record's), or null. */
export function textVariant(text) {
  const t = String(text).trim();
  if (t.startsWith('{')) {
    try { const o = JSON.parse(t.split('\n')[0]); const r = o.record || o; return o.rules || (Array.isArray(r.turns) && typeof r.variant === 'string' ? r.variant : null); } catch { return null; }
  }
  const { head } = pgnParts(t);
  if (head.Rules) return head.Rules;
  if (head.Variant) { const v = VARIANTS.find((x) => x.id === head.Variant.toLowerCase()); if (v) return v.id; }
  const u = !Object.keys(head).length && uciParts(t);
  return u && u.variant ? u.variant : null;
}
