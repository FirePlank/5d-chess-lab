// Signing in with Lichess: the `lichess` edge function against a fake lichess.org and Auth, and
// its database side (lichess_user, bans following the Lichess account) in PGlite.
// Run: node --experimental-strip-types tests/lichess-fn.mjs   (Node 22.6+; plain `node` on 23.6+)
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const { handle, CLIENT_ID } = await import('../supabase/functions/lichess/index.ts');

// ---------------------------------------------------------------- the edge function
const calls = [];
let account = { id: 'Ben_5D', username: 'Ben_5D' };
let mail = { email: 'Ben@Example.com' };
let tokenOk = true;
const http = async (url, opts = {}) => {
  calls.push([opts.method || 'GET', url, opts.body ? String(opts.body) : null, opts.headers && opts.headers.Authorization]);
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  if (url === 'https://lichess.org/api/token' && opts.method === 'POST') return tokenOk ? json({ access_token: 'lio_x' }) : json({ error: 'invalid_grant' }, 400);
  if (url === 'https://lichess.org/api/token' && opts.method === 'DELETE') return new Response(null, { status: 204 });
  if (url === 'https://lichess.org/api/account') return json(account);
  if (url === 'https://lichess.org/api/account/email') return json(mail);
  throw new Error('unexpected ' + url);
};
const users = []; // {id, email, lichess}
const made = [], linked = [];
const auth = {
  async findUser(id) { return users.find((u) => u.lichess === id) || null; },
  async findByEmail(email) { return users.find((u) => u.email === email) || null; },
  async addLichess(userId, id) { users.find((u) => u.id === userId).lichess = id; linked.push([userId, id]); },
  async createUser(email, id, username) { const u = { id: 'u-' + id, email, lichess: id }; users.push(u); made.push([email, id, username]); return u; },
  async signInToken(email) { return 'hash:' + email; },
};
const body = { code: 'c0de', verifier: 'v'.repeat(43), redirect_uri: 'https://fireplank.github.io/5d-chess-lab/lichess.html' };

let r = await handle(body, auth, http);
assert.deepEqual(r, { token_hash: 'hash:ben@example.com', username: 'Ben_5D' }, 'first sign-in: a user is made with the Lichess email');
assert.deepEqual(made, [['ben@example.com', 'ben_5d', 'Ben_5D']]);
const tokenCall = new URLSearchParams(calls[0][2]);
assert.deepEqual(Object.fromEntries(tokenCall), { grant_type: 'authorization_code', code: 'c0de', code_verifier: body.verifier,
  redirect_uri: body.redirect_uri, client_id: CLIENT_ID }, 'the code is exchanged with the verifier');
assert.deepEqual(calls.slice(1).map((c) => [c[0], c[1], c[3]]), [
  ['GET', 'https://lichess.org/api/account', 'Bearer lio_x'],
  ['GET', 'https://lichess.org/api/account/email', 'Bearer lio_x'],
  ['DELETE', 'https://lichess.org/api/token', 'Bearer lio_x'],
], 'the account and its email are read and the token given back');
mail = { email: 'new@example.com' };
r = await handle(body, auth, http);
assert.equal(made.length, 1, 'the next sign-in finds the same user (even with another email at Lichess)');
assert.equal(r.token_hash, 'hash:ben@example.com');
// Signed in with Discord or Google before with the same email: the same account.
users.push({ id: 'u-google', email: 'cy@example.com' });
account = { id: 'Cy', username: 'Cy' };
mail = { email: 'cy@example.com' };
r = await handle(body, auth, http);
assert.equal(r.token_hash, 'hash:cy@example.com', 'the account with that email');
assert.deepEqual(linked, [['u-google', 'cy']], 'marked as the Lichess account\'s');
assert.equal(made.length, 1);

const fails = async (p, re) => { await assert.rejects(p, re); };
account = { id: 'Dee', username: 'Dee' };
mail = {};
await fails(handle(body, auth, http), /no email address/);
mail = { email: 'not an email' };
await fails(handle(body, auth, http), /no email address/);
mail = { email: 'dee@example.com' };
await fails(handle({ ...body, verifier: 'short' }, auth, http), /Bad sign-in request/);
await fails(handle({ ...body, code: 7 }, auth, http), /Bad sign-in request/);
tokenOk = false;
calls.length = 0;
await fails(handle(body, auth, http), /did not accept/);
assert.equal(calls.length, 1, 'no token: nothing else');
tokenOk = true;
account = { id: 'cheat', username: 'Cheat', tosViolation: true };
await fails(handle(body, auth, http), /cannot sign in/);
account = { error: 'nope' };
await fails(handle(body, auth, http), /Could not read/);

// ---------------------------------------------------------------- the database
const require = createRequire(new URL('../.tools/node_modules/', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
const dir = new URL('../supabase/migrations/', import.meta.url);
for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const as = async (u) => db.exec(`set request.jwt.claim.sub = '${u || ''}'`);

const L1 = '44444444-4444-4444-4444-444444444444', L2 = '55555555-5555-5555-5555-555555555555';
await q(`insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
  ($1, 'a@x.invalid', '{"full_name": "Ben_5D"}', '{"lichess_id": "ben_5d"}')`, [L1]);
assert.deepEqual((await one('select public.lichess_user($1) as r', ['Ben_5D'])).r, { id: L1, email: 'a@x.invalid' }, 'found by Lichess id');
assert.equal((await one('select public.lichess_user($1) as r', ['nobody'])).r, null);
await q(`insert into auth.users (id, email) values ('66666666-6666-6666-6666-666666666666', 'Cy@Example.com')`);
assert.deepEqual((await one('select public.email_user($1) as r', ['cy@example.com'])).r,
  { id: '66666666-6666-6666-6666-666666666666', email: 'Cy@Example.com' }, 'found by email, case ignored');
await q(`select public.lichess_link('66666666-6666-6666-6666-666666666666', 'Cy')`);
assert.equal((await one('select public.lichess_user($1) as r', ['cy'])).r.id, '66666666-6666-6666-6666-666666666666', 'then by its Lichess id');
await as(L1);
let me = (await one('select public.account_link(p_token => $1) as r', ['tokenLichessLichessLichessLichess1'])).r;
assert.equal(me.name, 'Ben_5D', 'the profile takes the Lichess username');
await as(null);
// Banned, the account closed: a new account of the same Lichess account starts banned.
await q('update public.profiles set banned = true where user_id = $1', [L1]);
await as(L1);
await one(`select public.account_delete(p_confirm => 'Ben_5D') as r`);
await as(null);
assert.equal((await q("select * from private.banned_identities where provider = 'lichess'")).length, 1, 'the ban is kept for the Lichess account');
await q(`insert into auth.users (id, email, raw_app_meta_data) values ($1, 'b@x.invalid', '{"lichess_id": "ben_5d"}')`, [L2]);
await as(L2);
me = (await one('select public.account_link(p_token => $1) as r', ['tokenLichessAgainLichessAgainLich1'])).r;
await as(null);
assert.equal((await one('select banned from public.profiles where user_id = $1', [L2])).banned, true, 'and follows it');
// Nobody can read the lookup but the service role.
const grants = await q(`select grantee from information_schema.routine_privileges where routine_name = 'lichess_user'`);
assert.deepEqual(grants.map((g) => g.grantee).filter((g) => ['anon', 'authenticated', 'PUBLIC'].includes(g)), []);
for (const fn of ['email_user', 'lichess_link']) {
  const g = await q(`select grantee from information_schema.routine_privileges where routine_name = $1`, [fn]);
  assert.deepEqual(g.map((x) => x.grantee).filter((x) => ['anon', 'authenticated', 'PUBLIC'].includes(x)), [], fn + ': the service role only');
}

console.log('lichess-fn: the code exchange, the account and its email, the token given back, users made once or found by email, refusals, the lookups and bans passed');
