// No detector source or credentials are bundled in the public deployment.
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = '78655841f8cb28e8db93d5273373e1c557069d88c4a1f7cf23857603508c1a05';
const api = 'https://iazwinlpwqcdamnybzll.supabase.co';
const key = 'sb_publishable_PTo_ji_9zGfGaIK1xKpLUw_fBA_7Jjk';
if (!process.env.FAIRPLAY_KEY) throw Error('Missing worker credential');
const res = await fetch(api + '/rest/v1/rpc/review_runner', {
  method: 'POST', signal: AbortSignal.timeout(30000),
  headers: { apikey: key, 'Content-Type': 'application/json' },
  body: JSON.stringify({p_key: process.env.FAIRPLAY_KEY, p_digest: digest}),
});
if (!res.ok) throw Error('Worker release unavailable');
const bytes = Buffer.from(await res.json(), 'base64');
if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('Worker integrity check failed');
const { main, worker } = JSON.parse(gunzipSync(bytes));
const dir = mkdtempSync(join(tmpdir(), 'review-'));
try {
  copyFileSync(new URL('./kairos.wasm.gz', import.meta.url), join(dir, 'kairos.wasm.gz'));
  writeFileSync(join(dir, 'worker.mjs'), worker);
  writeFileSync(join(dir, 'main.mjs'), main);
  await import(pathToFileURL(join(dir, 'main.mjs')).href);
} finally {
  rmSync(dir, {recursive:true, force:true});
}
