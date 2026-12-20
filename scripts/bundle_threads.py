"""Inline the search helper and its only dependency in the Pages engine controller."""
import json
import sys
from pathlib import Path

js = Path(sys.argv[1]) / 'js'
controller = js / 'kairos.js'
source = controller.read_text(encoding='utf-8')
helper = (js / 'thread-worker.js').read_text(encoding='utf-8')
wasi = (js / 'wasi.js').read_text(encoding='utf-8')
dependency = "import { instantiateThread } from './wasi.js';"
marker = 'const THREAD_SOURCE = null;'
if helper.count(dependency) != 1 or source.count(marker) != 1:
    raise SystemExit('Worker imports or controller changed. Update bundle_threads.py.')

# Keep this a module so WASI exports and strict mode work exactly as in the source files.
bundle = helper.replace(dependency, wasi)
(js / 'thread-worker.js').write_text(bundle, encoding='utf-8')
controller.write_text(source.replace(marker, f'const THREAD_SOURCE = {json.dumps(bundle)};'), encoding='utf-8')
