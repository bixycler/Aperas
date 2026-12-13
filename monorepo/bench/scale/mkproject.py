#!/usr/bin/env python3
"""Build a scratch Aperas project: mkproject.py DIR --graphs N --text-mb M [--thread-mb T] [--port P] [--seed S]
DIR gets `aperas init` (through aperas-src, scratch variables set), N generated graphs of M MB of text each,
a generated threads graph of T MB (2 artifacts, coder.md and grapher.md), and a config with its own port and runtime dir."""
import argparse, json, os, shutil, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import bind, refuse_ram
ap = argparse.ArgumentParser()
ap.add_argument('dir'); ap.add_argument('--graphs', type=int, default=1); ap.add_argument('--text-mb', type=float, required=True)
ap.add_argument('--thread-mb', type=float, default=5.6); ap.add_argument('--port', type=int, default=52999); ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--allow-ram', action='store_true', help='allow a RAM-backed directory (small runs only)')
ap.add_argument('--gen', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gengraph.py'))
a = ap.parse_args()
d = os.path.abspath(a.dir)
refuse_ram(d, a.allow_ram)
os.makedirs(d, exist_ok=True)
env = dict(os.environ, APERAS_CWD=d, XDG_CACHE_HOME=d + '/.cache', APERAS_RUNTIME_DIR=d + '/.run')
subprocess.run(['aperas-src', 'init', '--project-id', 'scale.scratch'], cwd=d, env=env, check=True, capture_output=True)
# The config gets its own port and run directory before anything is generated, and the guard (bindScratchProject) must accept the project: it shares nothing with this checkout's.
cfg = json.load(open(d + '/aperas.config.json'))
cfg['httpPort'] = a.port
cfg['runtimeDir'] = d + '/.run'
json.dump(cfg, open(d + '/aperas.config.json', 'w'), indent=2)
bind(d, a.port)
graphs = []
ids = {}
for i in range(a.graphs):
    ap_dir = 'Apeiron' if i == 0 else 'G%d/Apeiron' % (i + 1)
    shutil.rmtree(os.path.join(d, ap_dir), ignore_errors=True)
    out = subprocess.run([sys.executable, a.gen, '--out', os.path.join(d, ap_dir), '--text-mb', str(a.text_mb), '--seed', str(a.seed), '--graph-index', str(i)] + ([] if i == 0 else ['--graph-id', 'g%d' % (i + 1)]), check=True, capture_output=True, text=True).stdout
    print('graph', i + 1, out.strip()); ids['g%d' % (i + 1)] = json.loads(out)
    os.makedirs(os.path.join(d, ap_dir, '..', 'artifacts'), exist_ok=True)
    graphs.append({'apeiron': ap_dir, 'artifacts': ap_dir.replace('Apeiron', 'artifacts')})
if a.thread_mb > 0:
    shutil.rmtree(d + '/.threads/Apeiron'); 
    out = subprocess.run([sys.executable, a.gen, '--out', d + '/.threads/Apeiron', '--text-mb', str(a.thread_mb), '--seed', '7', '--graph-index', '90', '--fixed-artifacts', '2'], check=True, capture_output=True, text=True).stdout
    print('threads', out.strip()); ids['threads'] = json.loads(out)
    # the threads graph has the two artifacts coder.md and grapher.md and no graphId
    for n, f in (('coder.md', 0), ('grapher.md', 1)):
        p = d + '/.threads/Apeiron/ArtifactNode.jsonld'
        arts = json.load(open(p)); arts[f]['title'] = n; json.dump(arts, open(p, 'w'), indent=2)
json.dump(ids, open(d + '/ids.json', 'w'))
cfg = json.load(open(d + '/aperas.config.json'))
cfg['graphs'] = graphs
if len(graphs) > 1: cfg['default'] = 'tree'
cfg['httpPort'] = a.port
cfg['runtimeDir'] = d + '/.run'
cfg['perfLog'] = True
cfg.pop('//httpPort', None); cfg.pop('//runtimeDir', None); cfg.pop('//perfLog', None)
cfg['threadSizeCap'] = 10000
json.dump(cfg, open(d + '/aperas.config.json', 'w'), indent=2)
