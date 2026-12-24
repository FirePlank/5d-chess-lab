// The puzzle database (supabase/migrations) in PGlite: the puzzles load, the next puzzle follows
// the theme, rating range and difficulty and skips played ones, rounds rate once, the dashboard.
// Needs @electric-sql/pglite (npm i -D in tests/ or .tools/): node tests/puzzles-sql.mjs
import assert from 'node:assert/strict';
import { migratedDb } from './pg.mjs';

const db = await migratedDb();
if (!db) process.exit(0);

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const call = async (fn, args) => {
  const names = Object.keys(args);
  const r = await one(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args));
  return r.r;
};

const A = 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const total = +(await one('select count(*) as n from public.puzzles')).n;
assert.ok(total > 1000, `puzzles loaded: ${total}`);
const sample = await one('select * from public.puzzles limit 1');
assert.ok(Array.isArray(sample.themes) && sample.themes.length, 'themes are an array');
assert.ok(Array.isArray(sample.steps) && sample.steps[0].canonical, 'steps kept');

// A newcomer (rating 1000) starts at the easy end: the first rated rounds aim at 500, 600, ...
// Then the next puzzle follows the theme and the range.
const p1 = await call('puzzle_next', { p_token: A });
assert.ok(p1 && p1.id && p1.position && p1.steps, 'a puzzle');
assert.ok(p1.rating < 800, `a newcomer starts easy: ${p1.rating}`);
const easy = await call('puzzle_next', { p_token: A, p_offset: -600 });
assert.ok(easy.rating < 1100, `easiest is easy: ${easy.rating}`);
const mate = await call('puzzle_next', { p_token: A, p_theme: 'mateIn2', p_skip: [p1.id, easy.id] });
assert.ok(mate.themes.includes('mateIn2'));
const ranged = await call('puzzle_next', { p_token: A, p_min: 2000, p_max: 2200 });
assert.ok(ranged.rating >= 2000 && ranged.rating <= 2200, `in range: ${ranged.rating}`);
assert.equal(await call('puzzle_next', { p_token: A, p_min: 5000, p_max: 6000 }), null, 'none in an empty range');
const skipped = await call('puzzle_next', { p_token: A, p_theme: 'mateIn1' });
const mate1 = (await q(`select id from public.puzzles where themes @> '{mateIn1}'`)).map((r) => r.id);
const all1 = mate1.length;
assert.ok(all1 > 0, 'mateIn1 puzzles');

// A rated win moves both ratings once; a second round changes nothing.
const r1 = await call('puzzle_round', { p_token: A, p_id: p1.id, p_win: true, p_rated: true });
assert.ok(r1.first && r1.diff > 0 && r1.rating > 1000, JSON.stringify(r1));
assert.equal(r1.puzzle_rating, p1.rating, "a newcomer's round leaves the puzzle's rating");
// A settled player's round moves the puzzle, by less than a hundred.
const S = 'tokenSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS';
await call('puzzle_next', { p_token: S });
await db.exec(`update private.puzzle_players set rating = 1500, rd = 80 where rounds = 0 and rd = 350`);
const ps = await call('puzzle_next', { p_token: S, p_min: 1400, p_max: 1600 });
const rs = await call('puzzle_round', { p_token: S, p_id: ps.id, p_win: false, p_rated: true });
assert.ok(rs.puzzle_rating > ps.rating && rs.puzzle_rating - ps.rating < 100, `settled loss moves the puzzle: ${ps.rating} -> ${rs.puzzle_rating}`);const r2 = await call('puzzle_round', { p_token: A, p_id: p1.id, p_win: false, p_rated: true });
assert.ok(!r2.first && r2.diff === null && r2.rating === r1.rating, JSON.stringify(r2));
// A loss lowers it; an unrated round is kept but changes nothing.
const r3 = await call('puzzle_round', { p_token: A, p_id: easy.id, p_win: false, p_rated: true });
assert.ok(r3.diff < 0, JSON.stringify(r3));
const r4 = await call('puzzle_round', { p_token: A, p_id: mate.id, p_win: true, p_rated: false });
assert.ok(r4.first && r4.diff === null && r4.rating === r3.rating, JSON.stringify(r4));

// Played puzzles are not given again (unless replaying), and get says it was played.
// (Some of them may be the puzzles played above: those are not given again.)
const played = new Set([p1.id, easy.id, mate.id]);
const rated = new Set([p1.id, easy.id]);
for (let p; (p = await call('puzzle_next', { p_token: A, p_theme: 'mateIn1' }));) {
  assert.ok(!played.has(p.id), 'a played puzzle is not given again');
  played.add(p.id);
  rated.add(p.id);
  await call('puzzle_round', { p_token: A, p_id: p.id, p_win: true, p_rated: true });
}
assert.ok(mate1.every((id) => played.has(id)));
assert.equal(await call('puzzle_next', { p_token: A, p_theme: 'mateIn1' }), null, 'all mateIn1 played');
assert.ok(await call('puzzle_next', { p_token: A, p_theme: 'mateIn1', p_replay: true }), 'replay gives one');
const again = await call('puzzle_next', { p_token: A, p_skip: [skipped.id] });
assert.notEqual(again.id, skipped.id);
const got = await call('puzzle_get', { p_token: A, p_id: p1.id });
assert.ok(got.played && got.won === true);
assert.equal(await call('puzzle_get', { p_token: A, p_id: 'nope' }), null);

// The dashboard.
const d = await call('puzzle_dashboard', { p_token: A });
assert.equal(d.total, total);
assert.equal(d.played, played.size);
assert.equal(d.rated, rated.size);
const m1 = d.themes.find((t) => t.theme === 'mateIn1');
assert.equal(m1.total, all1);
assert.equal(m1.played, all1);
assert.equal(m1.left, 0);
assert.equal(d.recent.length, Math.min(played.size, 60)); // the 60 latest
const dr = await call('puzzle_dashboard', { p_token: A, p_min: 1000, p_max: 1200 });
assert.ok(dr.themes.every((t) => t.in_range <= t.total));
assert.ok(dr.left < d.left);

// Mistakes: the lost puzzles, the longest untouched first, until solved without a hint.
const M = 'tokenMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM';
assert.deepEqual(await call('puzzle_mistake', { p_token: M }), { left: 0, puzzle: null }, 'no mistakes yet');
const [m0, m2, m3] = (await q('select id from public.puzzles order by id limit 3')).map((r) => r.id);
for (const [id, win] of [[m0, false], [m2, false], [m3, true]]) await call('puzzle_round', { p_token: M, p_id: id, p_win: win, p_rated: true });
const before = (await call('puzzle_dashboard', { p_token: M }));
assert.equal(before.mistakes, 2);
let mk = await call('puzzle_mistake', { p_token: M });
assert.ok(mk.left === 2 && mk.puzzle.id === m0 && mk.puzzle.steps, 'the oldest mistake first');
mk = await call('puzzle_mistake', { p_token: M, p_skip: [m0] });
assert.ok(mk.left === 1 && mk.puzzle.id === m2, 'skipping one');
assert.equal((await call('puzzle_round', { p_token: M, p_id: m0, p_win: true, p_rated: false })).fixed, false, 'a hint does not fix it');
mk = await call('puzzle_mistake', { p_token: M });
assert.ok(mk.left === 2 && mk.puzzle.id === m2, 'tried again: to the end');
const fx = await call('puzzle_round', { p_token: M, p_id: m2, p_win: true, p_rated: true });
assert.ok(fx.fixed && !fx.first && fx.diff === null, JSON.stringify(fx));
assert.equal((await call('puzzle_round', { p_token: M, p_id: m2, p_win: false, p_rated: true })).fixed, false);
const after = await call('puzzle_dashboard', { p_token: M });
assert.ok(after.mistakes === 1 && after.rating === before.rating && after.solved === before.solved, 'fixed stays fixed, no rating change');
assert.equal((await call('puzzle_round', { p_token: M, p_id: m3, p_win: false, p_rated: true })).fixed, false);
assert.equal((await call('puzzle_dashboard', { p_token: M })).mistakes, 1, 'a solved puzzle never becomes a mistake');

// Votes: on played puzzles only; changed and taken back.
await call('puzzle_vote', { p_token: M, p_id: m0, p_vote: -1 });
assert.equal((await call('puzzle_get', { p_token: M, p_id: m0 })).vote, -1);
await call('puzzle_vote', { p_token: M, p_id: m3, p_vote: 1 });
await call('puzzle_vote', { p_token: M, p_id: m3, p_vote: 0 });
assert.equal((await call('puzzle_get', { p_token: M, p_id: m3 })).vote, null);
const fresh = (await q('select id from public.puzzles order by id desc limit 1'))[0].id;
await assert.rejects(call('puzzle_vote', { p_token: M, p_id: fresh, p_vote: 1 }), /Play the puzzle first/);
await assert.rejects(call('puzzle_vote', { p_token: M, p_id: m0, p_vote: 5 }), /not a vote/);
await assert.rejects(call('admin_puzzle_votes', {}), /Admins only/);

// Signing in carries mistakes and votes into the account, also into one with puzzles already;
// an admin sees the votes.
const U = '00000000-0000-4000-8000-0000000000aa';
await db.exec(`insert into auth.users (id) values ('${U}') on conflict do nothing; insert into public.profiles (user_id, name, admin) values ('${U}', 'Votes', true) on conflict (user_id) do update set admin = true;`);
const key = 'u:' + U;
await q('select private.puzzle_player($1)', [key]);
await q('select private.adopt(private.pid($1), $2::uuid)', [M, U]);
const kept = await q('select puzzle, vote, fixed_at is not null as fixed from private.puzzle_rounds where player = $1 order by puzzle', [key]);
assert.deepEqual(kept, [{ puzzle: m0, vote: -1, fixed: false }, { puzzle: m2, vote: null, fixed: true }, { puzzle: m3, vote: null, fixed: false }]);
await db.exec(`select set_config('request.jwt.claims', '{"sub":"${U}"}', false), set_config('request.jwt.claim.sub', '${U}', false)`);
const votes = await call('admin_puzzle_votes', {});
assert.ok(votes.length === 1 && votes[0].id === m0 && votes[0].down === 1 && votes[0].up === 0, JSON.stringify(votes));

// Anonymous players cannot write the tables.
await db.exec('set role anon');
await assert.rejects(db.exec(`update public.puzzles set rating = 0`));
await assert.rejects(db.exec(`select * from private.puzzle_rounds`));
await db.exec('reset role');
console.log(`puzzles-sql: ok (${total} puzzles)`);
await db.close();
