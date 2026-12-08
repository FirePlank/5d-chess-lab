// The `lichess` edge function: signing in with Lichess, which Supabase Auth has no provider for.
// The page sends the player to lichess.org/oauth (PKCE, no scopes: only the public account) and
// back to lichess.html with a code; this function exchanges the code for a token, reads the
// Lichess account (its id and username), gives the token back, and signs the player in to the
// Supabase user of that Lichess account (made on the first sign-in, marked with the Lichess id in
// its app metadata): it returns a one-time sign-in token (a magic link's hash, sent to no one)
// that the page exchanges for a session with `verifyOtp`.
//
// POST {code, verifier, redirect_uri}  ->  {token_hash, username}

type Json = Record<string, any>;

export const LICHESS = 'https://lichess.org';
/** Lichess needs no registered app: the client id names the site on its consent page. */
export const CLIENT_ID = '5d-chess-lab';

export class UserError extends Error {}

/** The Supabase side (the Auth admin API and the database, with the service role; a test double in tests). */
export interface Auth {
  /** The user signed in with this Lichess id, if any. */
  findUser(lichessId: string): Promise<{ id: string; email: string } | null>;
  createUser(email: string, lichessId: string, username: string): Promise<{ id: string; email: string }>;
  /** A one-time sign-in token for the user with this email. */
  signInToken(email: string): Promise<string>;
}

/** The address of a Lichess user's Supabase user: never mailed, and not guessable from the id alone. */
export async function lichessEmail(id: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('lichess:' + id)));
  const tag = [...mac.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `lichess.${id}.${tag}@users.lichess.invalid`;
}

export async function handle(body: Json, auth: Auth, secret: string, http: typeof fetch = fetch) {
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
  let account: Json | null;
  try {
    const a = await http(`${LICHESS}/api/account`, { headers: { Authorization: `Bearer ${token}` } });
    account = a.ok ? await a.json().catch(() => null) : null;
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
  if (!user) user = await auth.createUser(await lichessEmail(id, secret), id, account.username);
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
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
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
      return Response.json(await handle(body, auth, secret), { headers: CORS });
    } catch (e) {
      if (e instanceof UserError) return Response.json({ error: e.message }, { status: 400, headers: CORS });
      console.error(e);
      return Response.json({ error: 'Signing in with Lichess failed. Please try again.' }, { status: 500, headers: CORS });
    }
  });
}
