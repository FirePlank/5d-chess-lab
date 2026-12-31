// Studies (supabase/migrations) in PGlite: who can read and change a study at each visibility and
// role, the chapters, every change to a chapter's tree (two people at once too), comments one for
// each author, likes, clones, lists, invitations and the chat; and that the pages hear of it.
// Needs @electric-sql/pglite (npm i in .tools): node tests/studies-sql.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { migratedDb } from './pg.mjs';

const db = await migratedDb();
if (!db) process.exit(0);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
// Not a migration yet: the draft, on top of the others.
const draft = new URL('../.tools/draft/20261228200000_studies.sql', import.meta.url);
if (!(await q(`select to_regclass('private.studies') as t`))[0].t && existsSync(draft)) await db.exec(readFileSync(draft, 'utf8'));

const U = { alice: '11111111-1111-1111-1111-111111111111', bob: '22222222-2222-2222-2222-222222222222', carol: '33333333-3333-3333-3333-333333333333', admin: '44444444-4444-4444-4444-444444444444' };
for (const [name, id] of Object.entries(U)) {
  await q(`insert into public.profiles (user_id, name, admin) values ($1, $2, $3)`, [id, name[0].toUpperCase() + name.slice(1), name === 'admin']);
}
/** Call `fn` as `who` (null: a guest), through the role the page's requests have. */
const as = async (who, fn, args = {}) => {
  await db.exec(`set request.jwt.claim.sub = '${who ? U[who] : ''}'; set role ${who ? 'authenticated' : 'anon'}`);
  try {
    const names = Object.keys(args);
    const vals = Object.values(args).map((v) => (v && typeof v === 'object' && !(Array.isArray(v) && v.every((x) => typeof x === 'string') && v.length) ? JSON.stringify(v) : v));
    return (await q(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, vals))[0].r;
  } finally { await db.exec('reset role'); }
};
const fails = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return e; } return assert.fail('expected an error ' + re); };
const sent = async () => { const r = await q('select topic, payload, is_private from realtime.sent'); await q('delete from realtime.sent'); return r; };

const chapter = (name, extra = {}) => ({ name, start: 'Standard - Turn Zero', variant: 'Standard - Turn Zero', ...extra });
const { id, chapter: ch } = await as('alice', 'study_create', { p_study: { name: ' My  openings ', visibility: 'private' }, p_chapters: [chapter('Intro'), chapter('Second')] });
assert.match(id, /^\w{8}$/);

// A private study: its members only; nothing of the tables themselves.
let s = await as('alice', 'study_load', { p_id: id });
assert.equal(s.role, 'owner');
assert.equal(s.chapter.id, ch);
assert.deepEqual(s.chapters.map((c) => c.name), ['Intro', 'Second']);
assert.deepEqual(s.chapter.tree, { r: { k: [] } });
await fails(as('bob', 'study_load', { p_id: id }), /private/);
await fails(as(null, 'study_load', { p_id: id }), /private/);
await fails(as('bob', 'study_like', { p_id: id, p_on: true }), /private/);
await fails(as('bob', 'study_clone', { p_id: id }), /private/);
await fails(as('bob', 'study_export', { p_id: id }), /private/);
await fails(as('bob', 'study_chat', { p_id: id }), /private/);
await fails(as(null, 'study_create', { p_study: {}, p_chapters: [chapter('x')] }), /permission denied/);
await db.exec(`set role authenticated`);
await fails(q('select * from private.studies'), /permission denied/);
await fails(q(`select private.study_role(null, null)`), /permission denied/);
await db.exec('reset role');

// Actions.
const op = (who, ops, c = ch, extra = {}) => as(who, 'study_op', { p_id: id, p_chapter: c, p_ops: ops, ...extra });
const node = async (i) => (await as('alice', 'study_load', { p_id: id, p_chapter: ch })).chapter.tree[i];
await sent();
await op('alice', [{ t: 'add', n: [{ i: 'aaaaaa', p: 'r', l: '(0T1)e2e4' }, { i: 'bbbbbb', p: 'aaaaaa', l: '(0T1)e7e5' }] }], ch, { p_sri: 'x1' });
let msgs = await sent();
assert.equal(msgs.length, 1);
assert.equal(msgs[0].topic, 'live:study-' + s.feed);
assert.equal(msgs[0].is_private, true);
assert.equal(msgs[0].payload.sri, 'x1');
await op('alice', [{ t: 'add', n: [{ i: 'aaaaaa', p: 'r', l: '(0T1)e2e4' }, { i: 'cccccc', p: 'r', l: '(0T1)d2d4' }, { i: 'dddddd', p: 'r', l: '(0T1)c2c4' }] }]);
assert.deepEqual((await node('r')).k, ['aaaaaa', 'cccccc', 'dddddd'], 'an action already there is not added twice');
await op('alice', [{ t: 'order', i: 'r', k: ['cccccc', 'zzzzzz'] }]);
assert.deepEqual((await node('r')).k, ['cccccc', 'aaaaaa', 'dddddd'], 'the rest keep their order after the ones named');
await op('alice', [{ t: 'force', i: 'cccccc', on: true }]);
assert.equal((await node('cccccc')).f, 1);
for (const bad of [{ i: 'aaaaaa!', p: 'r', l: '(0T1)e2e4' }, { i: 'eeeeee', p: 'r', l: '<img src=x>' }, { i: 'eeeeee', l: '(0T1)e2e4' }, { p: 'r', l: '(0T1)e2e4' }]) await fails(op('alice', [{ t: 'add', n: [bad] }]), /could not be saved/);
assert.equal((await fails(op('alice', [{ t: 'add', n: [{ i: 'eeeeee', p: 'ffffff', l: '(0T1)e2e4' }] }]), /study changed/)).hint, 'reload');

// Glyphs: one on the move, one on the position, any observations.
await op('alice', [{ t: 'glyphs', i: 'aaaaaa', g: [1, 3, 14, 16, 32, 146, 999, 'x'] }]);
assert.deepEqual((await node('aaaaaa')).g, [1, 14, 32, 146]);
await op('alice', [{ t: 'glyphs', i: 'aaaaaa', g: [] }]);
assert.equal((await node('aaaaaa')).g, undefined);
await op('alice', [{ t: 'marks', i: 'aaaaaa', s: { squares: [{ l: 0, v: 2, x: 4, y: 3, evil: 'x' }, { l: 'a' }], arrows: [{ from: { l: 0, v: 2, x: 4, y: 3 }, to: { l: -1, v: 3, x: 4, y: 4 } }] } }]);
assert.deepEqual((await node('aaaaaa')).s, { squares: [{ l: 0, v: 2, x: 4, y: 3 }], arrows: [{ from: { l: 0, v: 2, x: 4, y: 3 }, to: { l: -1, v: 3, x: 4, y: 4 } }] });

// Members: a reader reads, a contributor changes, only the owner invites.
await fails(as('bob', 'study_invite', { p_id: id, p_name: 'Carol' }), /owner/);
await fails(as('alice', 'study_invite', { p_id: id, p_name: 'Nobody' }), /no player/);
await as('alice', 'study_invite', { p_id: id, p_name: ' bob ' });
await fails(as('alice', 'study_invite', { p_id: id, p_name: 'Bob' }), /already/);
assert.deepEqual((await as('bob', 'study_invites')).map((x) => [x.id, x.by]), [[id, 'Alice']]);
s = await as('bob', 'study_load', { p_id: id });
assert.equal(s.role, 'r');
assert.deepEqual(await as('bob', 'study_invites'), [], 'opened: no longer new');
await fails(op('bob', [{ t: 'comment', i: 'aaaaaa', text: 'hi' }]), /contributors/);
await fails(as('bob', 'study_edit', { p_id: id, p_study: { name: 'x' } }), /owner/);
await fails(as('bob', 'study_goto', { p_id: id, p_chapter: ch, p_node: 'r' }), /contributors/);
await as('alice', 'study_set_role', { p_id: id, p_user: U.bob, p_role: 'w' });
await fails(as('alice', 'study_set_role', { p_id: id, p_user: U.alice, p_role: 'r' }), /can't/);
await sent();
await op('bob', [{ t: 'comment', i: 'aaaaaa', text: ' Best \u0007by test\nsecond line ' }]);
await op('alice', [{ t: 'comment', i: 'aaaaaa', text: 'I agree' }]);
await op('alice', [{ t: 'comment', i: 'aaaaaa', text: 'I agree fully' }]);
msgs = await sent();
assert.deepEqual(msgs[2].payload.notes.aaaaaa.c.map((c) => [c.n, c.t]), [['Bob', 'Best  by test\nsecond line'], ['Alice', 'I agree fully']]);
const cs = (await node('aaaaaa')).c;
assert.equal(cs.length, 2, 'one comment for each author');
await op('alice', [{ t: 'uncomment', i: 'aaaaaa', c: cs[0].i }]);
await op('alice', [{ t: 'comment', i: 'aaaaaa', text: '' }]);
assert.equal((await node('aaaaaa')).c, undefined);
await fails(as('bob', 'study_delete', { p_id: id }), /owner/);

// Everyone in sync follows; a jump is not a change to the study.
await as('bob', 'study_goto', { p_id: id, p_chapter: ch, p_node: 'aaaaaa' });
s = await as('alice', 'study_load', { p_id: id });
assert.deepEqual(s.at, { chapter: ch, node: 'aaaaaa' });

// Deleting an action takes everything after it; deleting it again is nothing.
await op('bob', [{ t: 'del', i: 'aaaaaa' }]);
await op('alice', [{ t: 'del', i: 'aaaaaa' }]);
s = await as('alice', 'study_load', { p_id: id });
assert.deepEqual(Object.keys(s.chapter.tree).sort(), ['cccccc', 'dddddd', 'r']);
await fails(op('alice', [{ t: 'comment', i: 'bbbbbb', text: 'x' }]), /study changed/);
await fails(op('alice', [{ t: 'del', i: 'r' }]), /could not be saved/);

// Clearing: the notes, then the variations.
await op('alice', [{ t: 'comment', i: 'r', text: 'Start' }, { t: 'glyphs', i: 'cccccc', g: [1] }, { t: 'clear', what: 'notes' }]);
assert.deepEqual((await as('alice', 'study_load', { p_id: id })).chapter.tree.r, { k: ['cccccc', 'dddddd'] });
await op('alice', [{ t: 'clear', what: 'lines' }]);
assert.deepEqual((await as('alice', 'study_load', { p_id: id })).chapter.tree, { r: { k: ['cccccc'] }, cccccc: { p: 'r', l: '(0T1)d2d4', k: [] } });

// Chapters: a whole tree brought in is checked, its comments become the importer's.
const tree = { r: { k: ['aaaaaa'], c: [{ t: 'Hello', n: 'Mallory', u: U.carol }] }, aaaaaa: { p: 'r', l: '(0T1)e2e4', k: [], g: [2, 99], junk: 1 } };
let r = await as('bob', 'study_chapter_add', { p_id: id, p_chapters: [chapter('Game', { tree, black: true, tags: { White: 'A', 'bad key': 'x' } })] });
const game = r.id;
s = await as('alice', 'study_load', { p_id: id, p_chapter: game });
assert.equal(s.chapter.tree.r.c[0].n, 'Bob');
assert.deepEqual(s.chapter.tree.aaaaaa, { p: 'r', l: '(0T1)e2e4', k: [], g: [2] });
assert.deepEqual(s.chapter.tags, { White: 'A' });
assert.equal(s.chapter.black, true);
for (const bad of [{ r: { k: ['aaaaaa'] } }, { r: { k: [] }, aaaaaa: { p: 'r', l: '(0T1)e2e4', k: [] } }, { aaaaaa: {} }, { r: { k: ['aaaaaa', 'aaaaaa'] }, aaaaaa: { p: 'r', l: '(0T1)e2e4', k: [] } }]) {
  await fails(as('bob', 'study_chapter_add', { p_id: id, p_chapters: [chapter('Bad', { tree: bad })] }), /could not be read/);
}
await as('bob', 'study_chapter_edit', { p_id: id, p_chapter: game, p_fields: { name: 'The game', mode: 'lesson', description: 'Look' } });
r = await as('bob', 'study_chapter_sort', { p_id: id, p_ids: [game, ch] });
assert.deepEqual(r.map((c) => c.name), ['The game', 'Intro', 'Second']);
r = await as('bob', 'study_chapter_delete', { p_id: id, p_chapter: ch });
s = await as('alice', 'study_load', { p_id: id });
assert.equal(s.chapter.name, 'Second', 'deleted under everyone in sync: on to the next');
for (const c of s.chapters) await as('alice', 'study_chapter_delete', { p_id: id, p_chapter: c.id });
s = await as('alice', 'study_load', { p_id: id });
assert.equal(s.chapters.length, 1, 'a study always has a chapter');
await fails(as('alice', 'study_chapter_add', { p_id: id, p_chapters: Array.from({ length: 64 }, (_, i) => chapter('c' + i)) }), /at most 64/);

// Sharing: unlisted by its link, public in the list. Topics, search, likes, order.
const names = async (who, args) => (await as(who, 'study_list', args)).items.map((x) => x.name);
assert.deepEqual(await names(null, {}), []);
assert.deepEqual(await names('bob', { p_kind: 'member' }), ['My openings']);
await as('alice', 'study_edit', { p_id: id, p_study: { visibility: 'unlisted' } });
assert.equal((await as(null, 'study_load', { p_id: id })).role, null);
assert.deepEqual(await names(null, {}), [], 'unlisted is not listed');
assert.deepEqual(await names('carol', { p_kind: 'by', p_user: U.alice }), []);
await as('alice', 'study_edit', { p_id: id, p_study: { visibility: 'public' } });
assert.deepEqual(await names(null, {}), ['My openings']);
await as('bob', 'study_describe', { p_id: id, p_text: 'About', p_topics: ['Openings', ' Openings ', 'x', 'Branches'] });
assert.deepEqual(await as(null, 'study_popular_topics'), ['Branches', 'Openings']);
assert.deepEqual(await names(null, { p_topic: 'Branches' }), ['My openings']);
assert.deepEqual(await names(null, { p_q: 'alice OPEN' }), ['My openings']);
assert.deepEqual(await names(null, { p_q: '%' }), []);
const c2 = await as('carol', 'study_create', { p_study: { name: 'Carols', visibility: 'public' }, p_chapters: [chapter('One')] });
assert.equal(await as('bob', 'study_like', { p_id: c2.id, p_on: true }), 2);
assert.equal(await as('bob', 'study_like', { p_id: c2.id, p_on: true }), 2, 'a like counts once');
assert.deepEqual(await names(null, { p_order: 'popular' }), ['Carols', 'My openings']);
assert.deepEqual(await names(null, { p_order: 'name' }), ['Carols', 'My openings']);
assert.deepEqual(await names('bob', { p_kind: 'likes' }), ['Carols']);
await q('update private.studies set likes = 6 where id = $1', [id]);
assert.deepEqual(await names(null, { p_order: 'hot' }), ['My openings', 'Carols']);
for (const o of ['updated', 'newest', 'oldest']) assert.equal((await names(null, { p_order: o })).length, 2);

// Settings.
await as('alice', 'study_edit', { p_id: id, p_study: { settings: { cloneable: 'member', shareable: 'owner', computer: 'bogus', sticky: false } } });
s = await as('carol', 'study_load', { p_id: id });
assert.deepEqual(s.can, { computer: true, book: true, clone: false, share: false, chat: false });
await fails(as('carol', 'study_clone', { p_id: id }), /cloned/);
await fails(as('carol', 'study_export', { p_id: id }), /exported/);
const cl = await as('bob', 'study_clone', { p_id: id });
s = await as('bob', 'study_load', { p_id: cl.id });
assert.equal(s.visibility, 'private');
assert.equal(s.role, 'owner');
assert.equal(s.members.length, 1);
assert.equal(s.source.id, id);
await fails(as('alice', 'study_load', { p_id: cl.id }), /private/);

// Chat: members by default.
await as('bob', 'study_say', { p_id: id, p_text: ' hello ' });
assert.deepEqual((await as('alice', 'study_chat', { p_id: id })).map((c) => [c.name, c.text]), [['Bob', 'hello']]);
await fails(as('carol', 'study_say', { p_id: id, p_text: 'x' }), /members/);
assert.deepEqual(await as('carol', 'study_chat', { p_id: id }), []);
await as('alice', 'study_chat_clear', { p_id: id });
assert.deepEqual(await as('alice', 'study_chat', { p_id: id }), []);

// Leaving and closing: the topic changes, so those put out hear nothing more.
await as('alice', 'study_edit', { p_id: id, p_study: { visibility: 'private' } });
const f1 = (await as('alice', 'study_load', { p_id: id })).feed;
await fails(as('carol', 'study_kick', { p_id: id, p_user: U.bob }), /owner/);
await as('bob', 'study_kick', { p_id: id, p_user: U.bob });
assert.notEqual((await as('alice', 'study_load', { p_id: id })).feed, f1);
await fails(as('bob', 'study_load', { p_id: id }), /private/);
await fails(as('alice', 'study_kick', { p_id: id, p_user: U.alice }), /can't leave/);

// An admin looks at a private study and changes nothing in it.
{
  const l = await as('admin', 'study_load', { p_id: id });
  assert.equal(l.look, true); assert.equal(l.role, null);
  assert.deepEqual([l.can.computer, l.can.clone, l.can.share, l.can.chat], [true, false, false, false]);
  assert.equal((await as('alice', 'study_load', { p_id: id })).look, false);
  for (const [f, x] of [['study_op', { p_chapter: l.chapter.id, p_ops: [{ t: 'comment', i: 'r', text: 'x' }] }], ['study_edit', { p_study: { name: 'x' } }], ['study_describe', { p_text: 'x' }], ['study_like', { p_on: true }],
    ['study_say', { p_text: 'x' }], ['study_clone', {}], ['study_export', {}], ['study_goto', { p_chapter: l.chapter.id, p_node: 'r' }], ['study_chapter_delete', { p_chapter: l.chapter.id }], ['study_invite', { p_name: 'Bob' }]]) {
    await assert.rejects(as('admin', f, { p_id: id, ...x }), undefined, f);
  }
  assert.equal(JSON.stringify((await as('alice', 'study_load', { p_id: id })).chapter), JSON.stringify(l.chapter));
  const has = async (who, kind, x = {}) => (await as(who, 'study_list', { p_kind: kind, ...x })).items.some((y) => y.id === id);
  assert.deepEqual([await has('admin', 'closed'), await has('admin', 'by', { p_user: U.alice }), await has('admin', 'all'), await has('bob', 'closed'), await has('bob', 'by', { p_user: U.alice })], [true, true, false, false, false]);
  await fails(as('bob', 'study_load', { p_id: id }), /private/);
}
// An admin deletes a public study, not a private one; the owner any of theirs.
await fails(as('admin', 'study_delete', { p_id: id }), /owner/);
await as('admin', 'study_delete', { p_id: c2.id });
await as('alice', 'study_delete', { p_id: id });
assert.equal((await q('select count(*)::int as n from private.study_chapters where study = $1', [id]))[0].n, 0);
// Interactive chapters finished: a guest's, which go to the account signed in to on that browser.
{
  const [G1, G2] = ['guestGuestGuestGuestGuest1', 'guestGuestGuestGuestGuest2'];
  const L = await as('alice', 'study_create', { p_study: { name: 'Lessons', visibility: 'public' }, p_chapters: ['a', 'b', 'c'].map((n) => chapter(n, { mode: 'lesson' })).concat(chapter('plain')) });
  const [a, b2, c3, plain] = (await as('alice', 'study_load', { p_id: L.id })).chapters.map((x) => x.id);
  const done = (who, t) => as(who, 'study_lessons', { p_token: t, p_id: L.id });
  const mark = (who, t, ch, solved, study = L.id) => as(who, 'study_lesson', { p_token: t, p_id: study, p_chapter: ch, p_solved: solved });
  assert.deepEqual(await done(null, G1), {});
  await mark(null, G1, a, false); await mark(null, G1, b2, true); await mark(null, G1, b2, false); await mark(null, G1, plain, true); await mark(null, G1, 'nope', true);
  assert.deepEqual(await done(null, G1), { [a]: false, [b2]: true });
  assert.deepEqual(await done(null, G2), {});
  // Bob signs in there: his now, on every browser of his, and no longer the guest's.
  await as('bob', 'account_link', { p_token: G2 });
  await mark('bob', G2, a, true); await mark('bob', G2, c3, false);
  await as('bob', 'account_link', { p_token: G1 });
  for (const t of [G1, G2]) assert.deepEqual(await done('bob', t), { [a]: true, [b2]: true, [c3]: false });
  assert.equal((await q(`select count(*)::int as n from private.study_lessons where player not like 'u:%'`))[0].n, 0);
  // Signed out, the browser is a guest again; a private study tells nothing.
  await as('bob', 'account_unlink', { p_token: G1 });
  assert.deepEqual(await done(null, G1), {});
  await as('alice', 'study_edit', { p_id: L.id, p_study: { visibility: 'private' } });
  await fails(done('bob', G2), /private/);
  await fails(mark('bob', G2, a, true), /private/);
  await as('alice', 'study_edit', { p_id: L.id, p_study: { visibility: 'public' } });
  // Gone with the chapter, and with the account.
  await as('alice', 'study_chapter_delete', { p_id: L.id, p_chapter: a });
  assert.deepEqual(await done('bob', G2), { [b2]: true, [c3]: false });
  await as('bob', 'account_delete', { p_confirm: 'Bob' });
  assert.equal((await q('select count(*)::int as n from private.study_lessons'))[0].n, 0);
}
// A big chapter: many actions at once stay quick.
const big = { r: { k: [] } };
let p = 'r';
for (let i = 0; i < 2900; i++) { const n = (100000 + i).toString(36).padStart(8, '0'); big[p].k.push(n); big[n] = { p, l: '(0T1)e2e4', k: [] }; if (i % 100) p = n; }
const b = await as('alice', 'study_create', { p_study: { name: 'Big' }, p_chapters: [chapter('Big', { tree: big })] });
const t0 = Date.now();
await as('alice', 'study_op', { p_id: b.id, p_chapter: b.chapter, p_ops: [{ t: 'comment', i: p, text: 'deep' }] });
await as('alice', 'study_op', { p_id: b.id, p_chapter: b.chapter, p_ops: [{ t: 'add', n: [{ i: 'newnode', p, l: '(0T1)e2e4' }] }] });
console.log(`two edits of a 2900-action chapter: ${Date.now() - t0} ms`);
await as('alice', 'study_op', { p_id: b.id, p_chapter: b.chapter, p_ops: [{ t: 'clear', what: 'lines' }] });
await db.close();
console.log('studies: ok');
