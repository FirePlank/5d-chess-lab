// Combines the app's modules for Pages (scripts/build_pages.sh): node scripts/bundle_app.mjs <site> [<live site>]
//
// <site>/app/ gets each page's code in a few files instead of over a hundred: what every page of
// the app needs together, and what a page loads on demand (studies, a variant's rules) apart. The
// files' names carry a digest of what is in them, so the browser keeps them for good
// (coi-serviceworker.js) and a page never mixes two builds. The source modules stay in <site>/js/
// for pages opened before a deploy; for the same reason the last builds' files, which open pages
// may still load, are copied over from the live site (app/files.json lists them).
// Needs esbuild: npm install --no-save --prefix .tools esbuild@0.28.2
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';

const KEEP_DAYS = 3;
const [site, live] = process.argv.slice(2);
let esbuild;
try { esbuild = createRequire(new URL('../.tools/package.json', import.meta.url))('esbuild'); } catch (e) {
  console.error('esbuild is missing: npm install --no-save --prefix .tools esbuild@0.28.2');
  process.exit(1);
}
const src = (name) => join(site, 'js', name), out = join(site, 'app');
const HASHED = /-[A-Z0-9]{8}\.(js|css)$/;
const files = new Set();

async function bundle(entries, options) {
  const r = await esbuild.build({
    entryPoints: entries.map(src), outdir: out, bundle: true, format: 'esm', target: 'es2022', charset: 'utf8',
    // Names stay: a crash report's stack is read without the source map.
    minifyWhitespace: true, minifySyntax: true, sourcemap: true, metafile: true, logLevel: 'warning', ...options,
  });
  const outputs = r.metafile.outputs;
  for (const f of Object.keys(outputs)) if (f.endsWith('.js')) files.add(basename(f));
  return outputs;
}

/** Points `page` at the combined `entry`, and asks for the files it imports along with it. */
function use(page, entry, outputs) {
  const path = join(site, page);
  let html = readFileSync(path, 'utf8');
  const [file, meta] = Object.entries(outputs).find(([, o]) => o.entryPoint?.endsWith(`js/${entry}`));
  const deps = new Set();
  const walk = (o) => { for (const i of o.imports) if (i.kind === 'import-statement' && !i.external && !deps.has(i.path)) { deps.add(i.path); walk(outputs[i.path]); } };
  walk(meta);
  const tag = `<script type="module" src="js/${entry}"></script>`;
  if (html.split(tag).length !== 2) throw Error(`${page}: no ${tag}`);
  html = html.replace(tag, [...[...deps].map((d) => `<link rel="modulepreload" href="app/${basename(d)}">`),
    `<script type="module" src="app/${basename(file)}"></script>`].join('\n'));
  writeFileSync(path, html);
  console.log(`${page}: ${deps.size + 1} files instead of js/${entry}'s modules`);
}

/** The page's other scripts and styles under names of the same kind (relative addresses in them hold: app/ is beside css/). */
async function digest(page) {
  const path = join(site, page);
  let html = readFileSync(path, 'utf8');
  for (const [, ref] of [...html.matchAll(/(?:<script(?: defer)? src|<link rel="stylesheet" href)="((?:js|css|vendor)\/[^"]+)"/g)]) {
    const loader = ref.endsWith('.css') ? 'css' : 'js';
    const { code } = await esbuild.transform(readFileSync(join(site, ref), 'utf8'), { loader, minifyWhitespace: true, charset: 'utf8' });
    const hash = createHash('sha256').update(code).digest('hex').slice(0, 8).toUpperCase();
    const name = `${basename(ref, `.${loader}`)}-${hash}.${loader}`;
    writeFileSync(join(out, name), code);
    files.add(name);
    html = html.replace(`"${ref}"`, `"app/${name}"`);
  }
  writeFileSync(path, html);
}

mkdirSync(out, { recursive: true });
// Loaded by these names: the engine's workers (kairos.js), and the modules the admin panel imports
// (admin.js), which must be the app's own instances.
const NAMED = ['account.js', 'util.js', 'tc.js', 'net.js'];
const app = await bundle(['main.js', ...NAMED], { splitting: true, entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]' });
use('index.html', 'main.js', app);
for (const n of NAMED) {
  const [file] = Object.entries(app).find(([, o]) => o.entryPoint?.endsWith(`js/${n}`));
  writeFileSync(join(out, n), `export * from './${basename(file)}';\n`);
}
await bundle(['engine-worker.js', 'thread-worker.js'], { entryNames: '[name]' });
for (const page of ['broadcast', 'overlay']) use(`${page}.html`, `${page}.js`, await bundle([`${page}.js`], { splitting: true, entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]' }));

for (const page of ['index.html', 'broadcast.html', 'overlay.html']) await digest(page);

// The files of the builds before this one that a page may still ask for.
const now = Date.now(), list = {};
for (const f of files) if (HASHED.test(f)) list[f] = now;
if (live) {
  try {
    const r = await fetch(`${live}app/files.json?t=${now}`);
    const before = r.ok ? await r.json() : {};
    for (const [f, seen] of Object.entries(before)) {
      if (!HASHED.test(f) || basename(f) !== f || list[f] || now - seen > KEEP_DAYS * 864e5) continue;
      const old = await fetch(`${live}app/${f}`);
      if (old.ok) { writeFileSync(join(out, f), Buffer.from(await old.arrayBuffer())); list[f] = seen; }
    }
  } catch (e) { console.warn(`the live site's files were not kept: ${e.message}`); }
}
writeFileSync(join(out, 'files.json'), JSON.stringify(list));
if (!existsSync(join(out, 'engine-worker.js'))) throw Error('no engine worker');
console.log(`app/: ${files.size} files, ${Object.keys(list).length - [...files].filter((f) => HASHED.test(f)).length} kept from earlier builds`);
