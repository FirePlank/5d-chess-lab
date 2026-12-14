// The database of the SQL and edge-function tests: PGlite (npm i in .tools) with the Supabase
// stub and every migration. The migrated database is cached in .tools/cache, keyed by the stub's
// and the migrations' text and PGlite's version, so a test starts from it in half a second and a
// changed migration is always run. Close it at the end (`await db.close()`): PGlite keeps node
// alive otherwise.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../.tools/package.json', import.meta.url));

/** PGlite, pgcrypto and PGlite's version, or null if it is not installed. */
async function pglite() {
  let main;
  try { main = require.resolve('@electric-sql/pglite'); } catch { return null; }
  const esm = (m) => pathToFileURL(m.replace(/\.cjs$/, '.js')).href;
  const { PGlite } = await import(esm(main));
  const { pgcrypto } = await import(esm(require.resolve('@electric-sql/pglite/contrib/pgcrypto')));
  // Its package.json (not exported): up from the main file.
  let dir = new URL('.', pathToFileURL(main));
  while (!existsSync(new URL('package.json', dir))) dir = new URL('..', dir);
  const { version } = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'));
  return { PGlite, pgcrypto, version };
}

/** A fresh database with every migration, or null (with a note) if PGlite is not installed. */
export async function migratedDb() {
  const pg = await pglite();
  if (!pg) { console.log('skipped: @electric-sql/pglite is not installed (npm i in .tools)'); return null; }
  const { PGlite, pgcrypto, version } = pg;
  const dir = new URL('../supabase/migrations/', import.meta.url);
  const sql = [readFileSync(new URL('supabase-stub.sql', import.meta.url), 'utf8'),
    ...readdirSync(dir).sort().map((f) => readFileSync(new URL(f, dir), 'utf8'))];
  const hash = createHash('sha256').update(version).update(sql.join('\0')).digest('hex').slice(0, 16);
  const cacheDir = new URL('../.tools/cache/', import.meta.url);
  const cached = new URL(`pg-${hash}.tgz`, cacheDir);
  if (existsSync(cached)) {
    const db = new PGlite({ loadDataDir: new Blob([readFileSync(cached)]), extensions: { pgcrypto } });
    await db.waitReady;
    return db;
  }
  const db = new PGlite({ extensions: { pgcrypto } });
  for (const s of sql) await db.exec(s);
  mkdirSync(cacheDir, { recursive: true });
  for (const f of existsSync(cacheDir) ? readdirSync(cacheDir) : []) if (/^pg-.*\.tgz$/.test(f)) rmSync(new URL(f, cacheDir));
  writeFileSync(cached, Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer()));
  return db;
}
