// Which Kairos this site runs: its release number and the engine commit it was built from
// (version.json, or the local server's /api/info). The site takes every engine change, the desktop
// app only releases, so the two often differ: the engine card names the version of the one in use.

let built = null;
let shown = null; // the card's last showEngineName: written again once the version is known

/** The engine this site was built with: {version: "3.1.3", sha, url}. */
export function setBuiltEngine(engine) {
  if (!engine || !(engine.version || engine.sha)) return;
  built = { version: engine.version || '', sha: engine.sha || '', url: engine.url || '' };
  if (shown) showEngineName(...shown);
}

/** "Kairos 3.1.3", as kept with a game played here (an unknown version: the commit, else a local build). */
export function builtEngineName() {
  if (!built) return 'Kairos (local build)';
  return `Kairos ${built.version || built.sha.slice(0, 7)}`;
}

/**
 * The engine card's name line and the settings' version line. `ext`: the desktop engine in use, or
 * null for the browser's; `card`: where the card's parts are looked up (it leaves the document
 * while a variant's board is rebuilt).
 */
export function showEngineName(ext, threads, note = '', card = document) {
  shown = [ext, threads, note, card];
  const q = (id) => card.querySelector('#' + id);
  // The desktop app says "Kairos 3.1.2" in one string.
  const said = ext ? (ext.provider && ext.provider.engine) || 'Kairos' : '';
  const m = /^(.*?)\s+v?(\d[\w.-]*)$/.exec(said);
  const name = ext ? (m ? m[1] : said) : 'Kairos';
  const version = ext ? (m ? m[2] : '') : built ? built.version : '';
  const count = `${threads} thread${threads > 1 ? 's' : ''}`;
  const commit = !ext && built && built.sha ? `engine ${built.sha.slice(0, 7)}` : '';
  const full = [name, version].filter(Boolean).join(' ');
  q('engine-name').textContent = name;
  q('engine-version').textContent = version;
  // The desktop engine's badge takes the thread count's place.
  q('engine-where').textContent = ext ? '' : `· ${count}`;
  // Fewer threads than asked for: why, as the browser said it.
  q('engine-where').title = note;
  q('engine-name').parentElement.title = [full, commit, ext ? `${ext.info.name}: the 5D Chess Lab Engine app` : '', count].filter(Boolean).join(' · ');
  const tech = q('engine-tech');
  tech.classList.toggle('hidden', !ext);
  tech.classList.toggle('off', !!ext && !ext.online);
  tech.title = ext ? (ext.online ? 'Running natively on your computer (5D Chess Lab Engine)' : 'The desktop app is not running') : '';
  // The settings say it too: touch screens cannot hover, and a narrow card drops the thread count.
  const line = q('set-engine-version');
  line.textContent = [full, commit || (ext ? 'desktop app' : '')].filter(Boolean).join(' · ');
  line.classList.toggle('hidden', !version && !commit);
  if (commit && built.url) line.href = built.url;
  else line.removeAttribute('href');
}
