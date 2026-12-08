// The `lichess` edge function: signing in with Lichess, which Supabase Auth has no provider for.
// The page sends the player to lichess.org/oauth (PKCE, the email:read scope) and back to
// lichess.html with a code; this function exchanges the code for a token, reads the Lichess
// account (its id and username) and its email address, gives the token back, and signs the
// player in to the Supabase user of that Lichess account (marked with the Lichess id in its app
// metadata, which only the service role writes): the one it signed in before; else the user with
// the same email (signed in with Discord or Google: as Supabase links those by email, all three
// are one account); else a new one. It returns a one-time sign-in token (a magic link's hash,
// sent to no one) that the page exchanges for a session with `verifyOtp`.
//
// POST {code, verifier, redirect_uri}  ->  {token_hash, username}

type Json = Record<string, any>;

export const LICHESS = 'https://lichess.org';
/** Lichess needs no registered app: the client id names the site on its consent page. */
export const CLIENT_ID = '5d-chess-lab';

export class UserError extends Error {}

type User = { id: string; email: string };

/** The Supabase side (the Auth admin API and the database, with the service role; a test double in tests). */
export interface Auth {
  /** The user signed in with this Lichess id, if any. */
  findUser(lichessId: string): Promise<User | null>;
  /** The user with this email address (any provider), if any. */
  findByEmail(email: string): Promise<User | null>;
  /** Mark a user as this Lichess account's. */
  addLichess(userId: string, lichessId: string): Promise<void>;
  createUser(email: string, lichessId: string, username: string): Promise<User>;
  /** A one-time sign-in token for the user with this email. */
  signInToken(email: string): Promise<string>;
}

export async function handle(body: Json, auth: Auth, http: typeof fetch = fetch) {
  const { code, verifier, redirect_uri: redirect } = body;
  if (typeof code !== 'string' || typeof verifier !== 'string' || typeof redirect !== 'string'
      || !code || code.length > 512 || verifier.length < 43 || verifier.length > 128 || redirect.length > 512) {
    throw new UserError('Bad sign-in request.');
  }
  // The code for a token (Lichess checks the verifier and the redirect address).
  const t = await http(`${LICHESS}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: CLIENT_ID }),
  });
  const tj = await t.json().catch(() => null);
  if (!t.ok || !tj || !tj.access_token) throw new UserError('Lichess did not accept the sign-in. Please try again.');
  const token: string = tj.access_token;
  let account: Json | null, email: string | null = null;
  try {
    const bearer = { headers: { Authorization: `Bearer ${token}` } };
    const a = await http(`${LICHESS}/api/account`, bearer);
    account = a.ok ? await a.json().catch(() => null) : null;
    const e = await http(`${LICHESS}/api/account/email`, bearer);
    const ej = e.ok ? await e.json().catch(() => null) : null;
    if (ej && typeof ej.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ej.email)) email = ej.email.toLowerCase();
  } finally {
    // The site needs nothing more from Lichess: give the token back.
    await http(`${LICHESS}/api/token`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  }
  if (!account || typeof account.id !== 'string' || typeof account.username !== 'string') {
    throw new UserError('Could not read your Lichess account. Please try again.');
  }
  if (account.disabled || account.tosViolation) throw new UserError('That Lichess account cannot sign in here.');
  const id = account.id.toLowerCase();
  let user = await auth.findUser(id);
  if (!user) {
    if (!email) throw new UserError('Your Lichess account has no email address. Add one on Lichess, or sign in with Discord or Google.');
    user = await auth.findByEmail(email);
    if (user) await auth.addLichess(user.id, id);
    else user = await auth.createUser(email, id, account.username);
  }
  return { token_hash: await auth.signInToken(user.email), username: account.username };
}

/** The production side: the Auth admin API and PostgREST with the service role key the platform provides. */
function supabase(): Auth {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const post = async (path: string, body: Json) => {
    const r = await fetch(`${url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  return {
    async findUser(lichessId) {
      return await post('/rest/v1/rpc/lichess_user', { p_id: lichessId });
    },
    async findByEmail(email) {
      return await post('/rest/v1/rpc/email_user', { p_email: email });
    },
    async addLichess(userId, lichessId) {
      await post('/rest/v1/rpc/lichess_link', { p_user: userId, p_id: lichessId });
    },
    async createUser(email, lichessId, username) {
      const u = await post('/auth/v1/admin/users', {
        email, email_confirm: true,
        app_metadata: { lichess_id: lichessId },
        user_metadata: { full_name: username, preferred_username: username, lichess_username: username },
      });
      return { id: u.id, email: u.email };
    },
    async signInToken(email) {
      const r = await post('/auth/v1/admin/generate_link', { type: 'magiclink', email });
      const hash = r.hashed_token ?? r.properties?.hashed_token;
      if (!hash) throw new Error('generate_link: no hashed_token');
      return hash;
    },
  };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  // The site is cross-origin isolated (its engine threads share memory): its fetches need CORP.
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

if (import.meta.main) {
  const auth = supabase();
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: CORS });
    let body: Json;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'bad request' }, { status: 400, headers: CORS });
    }
    try {
      return Response.json(await handle(body, auth), { headers: CORS });
    } catch (e) {
      if (e instanceof UserError) return Response.json({ error: e.message }, { status: 400, headers: CORS });
      console.error(e);
      return Response.json({ error: 'Signing in with Lichess failed. Please try again.' }, { status: 500, headers: CORS });
    }
  });
}
