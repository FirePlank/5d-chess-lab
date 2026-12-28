#!/usr/bin/env bash
# Assemble the static site (GitHub Pages) in $1 (default _site): static/, the browser build of
# the Kairos core (`cargo wasm`), and the game records in games/ with an index
# (games/files.json). Everything runs in the browser; no server.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:-_site}
wasm=target/wasm32-wasip1-threads/release/kairos_wasm.wasm
[ -f "$wasm" ] || { echo "missing $wasm: run cargo wasm" >&2; exit 1; }
# The online-play server's build (single-threaded; the `game` edge function fetches it).
server_wasm=target/wasm32-wasip1/release/kairos_wasm.wasm
[ -f "$server_wasm" ] || { echo "missing $server_wasm: run cargo wasm-server" >&2; exit 1; }
rm -rf "$out"
mkdir -p "$out"
cp -r static/. "$out"/
"${PYTHON:-python3}" scripts/bundle_threads.py "$out"
# The pages' scripts and styles in a few files each (needs esbuild, see there). LIVE_SITE: where
# the last builds' files are kept from, for pages open during a deploy.
node scripts/bundle_app.mjs "$out" ${LIVE_SITE:-}
cp "$wasm" "$out/kairos.wasm"
gzip -dc scripts/kairos.wasm.gz > "$out/fairplay.wasm"
# The same build without wasm SIMD, for browsers that lack it (static/js/kairos.js picks one).
nosimd=target/nosimd/wasm32-wasip1-threads/release/kairos_wasm.wasm
if [ -f "$nosimd" ]; then cp "$nosimd" "$out/kairos-nosimd.wasm"; fi
cp "$server_wasm" "$out/kairos-server.wasm"
mkdir -p "$out/games"
cp -r games/. "$out/games"/
"${PYTHON:-python3}" - "$out/games" <<'PY'
import json, os, sys
root = sys.argv[1]
files = []
for d, _, names in os.walk(root):
    for n in sorted(names):
        if not n.endswith(('.jsonl', '.5dpgn')):
            continue
        p = os.path.join(d, n)
        rel = os.path.relpath(p, root).replace(os.sep, '/')
        st = os.stat(p)
        files.append({'id': rel, 'name': n, 'dir': os.path.dirname(rel) or 'games', 'size': st.st_size, 'mtime': int(st.st_mtime)})
files.sort(key=lambda f: f['id'])
with open(os.path.join(root, 'files.json'), 'w') as f:
    json.dump({'ok': True, 'files': files}, f)
print(f'{len(files)} record files')
PY
# The build, shown in the header: the site's commit, and the engine's release number and commit
# from Cargo.lock (the engine card shows them, and games played in the browser record them).
sha=${GITHUB_SHA:-$(git rev-parse HEAD)}
repo=${GITHUB_REPOSITORY:-FirePlank/5d-chess-lab}
engine=$(sed -n '/^name = "kairos"$/,/^$/s/^source = ".*#\([0-9a-f]*\)"$/\1/p' Cargo.lock)
engine_version=$(sed -n '/^name = "kairos"$/,/^$/s/^version = "\(.*\)"$/\1/p' Cargo.lock)
"${PYTHON:-python3}" - "$out/version.json" "$sha" "$repo" "$(git show -s --format=%cI "$sha" 2>/dev/null || true)" "$(git show -s --format=%s "$sha" 2>/dev/null || true)" "$engine" "$engine_version" <<'PY'
import json, sys
out, sha, repo, date, subject, engine, engine_version = sys.argv[1:8]
json.dump({
    'sha': sha, 'date': date, 'subject': subject, 'url': f'https://github.com/{repo}/commit/{sha}',
    'engine': {'version': engine_version, 'sha': engine, 'url': f'https://github.com/FirePlank/5d-chess-engine/commit/{engine}'} if engine else None,
}, open(out, 'w'))
PY
# The app at its addresses (/analysis, /game/<id>), under the site's root.
"${PYTHON:-python3}" scripts/route_pages.py "$out" "${SITE_BASE:-/5d-chess-lab/}"
touch "$out/.nojekyll"
echo "site in $out (Kairos $engine_version, engine ${engine:0:7})"
