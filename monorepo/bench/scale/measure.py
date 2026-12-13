#!/usr/bin/env python3
"""Measure one scratch project of the scale bench. measure.py DIR [--aperas CMD] [--heap-mb N] [--limit-s 600] [--minfree-mb 1200] [--real-cwd DIR]
The guard (bindScratchProject, through guard.ts) runs first and refuses unless DIR is a scratch project; every call then sets APERAS_CWD, XDG_CACHE_HOME and
APERAS_RUNTIME_DIR for DIR. CMD is the command that runs (default `aperas`, the built copy the real service runs; `aperas-src` runs the source).
--heap-mb sets APERAS_HEAP_MB for the scratch service (default: the service's own built-in heap). --real-cwd names the real project whose service is read (status) before and
after, to show that it was never touched. Prints one JSON object."""
import argparse, json, os, re, subprocess, sys, time, threading, signal
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import bind, refuse_ram
HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser(); ap.add_argument('dir'); ap.add_argument('--heap-mb', type=int, default=0)
ap.add_argument('--aperas', default='aperas'); ap.add_argument('--real-cwd', default=None); ap.add_argument('--allow-ram', action='store_true')
ap.add_argument('--limit-s', type=int, default=600); ap.add_argument('--minfree-mb', type=int, default=1200)
ap.add_argument('--skip-ops', action='store_true')
a = ap.parse_args()
D = os.path.abspath(a.dir)
refuse_ram(D, a.allow_ram)
ENV = dict(os.environ, **bind(D))
ENV.pop('LD_LIBRARY_PATH', None)
REAL = {k: v for k, v in os.environ.items() if k not in ('APERAS_CWD', 'XDG_CACHE_HOME', 'APERAS_RUNTIME_DIR', 'APERAS_HEAP_MB', 'LD_LIBRARY_PATH')}
if a.real_cwd: REAL['APERAS_CWD'] = os.path.abspath(a.real_cwd)
R = {'dir': D}
def memavail():
    for l in open('/proc/meminfo'):
        if l.startswith('MemAvailable'): return int(l.split()[1]) // 1024
def real_status():
    if not a.real_cwd: return None
    p = subprocess.run([a.aperas, 'service', 'status'], env=REAL, capture_output=True, text=True, timeout=30)
    pid = re.search(r'pid: (\d+)', p.stdout); up = re.search(r'uptime: (.*)', p.stdout)
    return {'pid': pid.group(1) if pid else None, 'uptime': up.group(1) if up else None, 'state': p.stdout.split('\n')[0]}
def lockpid():
    try: return json.load(open(D + '/.run/apeironngn.lock'))['pid']
    except Exception: return None
killed = {'why': None}
def watchdog(stop):
    while not stop.is_set():
        if memavail() < a.minfree_mb:
            pid = lockpid()
            killed['why'] = 'MemAvailable %d MB below %d' % (memavail(), a.minfree_mb)
            if pid:
                try: os.kill(int(pid), signal.SIGKILL)
                except Exception: pass
            return
        time.sleep(0.5)
def run(args, stdin=None, timeout=300, env=None):
    t = time.time()
    try:
        p = subprocess.run(args, env=env or ENV, input=stdin, capture_output=True, text=True, timeout=timeout)
        return {'s': round(time.time() - t, 3), 'rc': p.returncode, 'out': p.stdout, 'err': p.stderr[-600:]}
    except subprocess.TimeoutExpired:
        return {'s': round(time.time() - t, 3), 'rc': 'timeout', 'out': '', 'err': ''}
_plain_run = run
def alive():
    p = lockpid()
    if p is None: return False
    try: os.kill(int(p), 0); return True
    except OSError: return False
def vm(pid, key):
    try:
        for l in open('/proc/%s/status' % pid):
            if l.startswith(key): return int(l.split()[1]) // 1024
    except Exception: return None

T0 = time.time()
R['real_before'] = real_status()
R['memavail_before_mb'] = memavail()
R['disk_mb'] = int(subprocess.run(['du', '-sm', D], capture_output=True, text=True).stdout.split()[0])
R['mirror_mb'] = {os.path.relpath(p, D): int(subprocess.run(['du', '-sm', p], capture_output=True, text=True).stdout.split()[0]) for p in [D + '/Apeiron', D + '/.threads/Apeiron'] + [D + '/' + x for x in os.listdir(D) if re.fullmatch(r'G\d+', x)]}
probe = D + '/probe.jsonl'
if os.path.exists(probe): os.unlink(probe)
senv = dict(ENV, PROBE_OUT=probe, NODE_OPTIONS='--require ' + HERE + '/heapprobe.cjs --report-on-fatalerror --report-directory=' + D + '/reports')
if a.heap_mb: senv['APERAS_HEAP_MB'] = str(a.heap_mb)
stop = threading.Event(); threading.Thread(target=watchdog, args=(stop,), daemon=True).start()
st = run([a.aperas, 'service', 'start'], env=senv, timeout=a.limit_s)
R['start'] = {'wall_s': st['s'], 'rc': st['rc'], 'out': st['out'][-500:], 'err': st['err']}
pid = lockpid()
R['pid'] = pid
if st['rc'] != 0:
    # report the why
    R['killed'] = killed['why']
    lg = subprocess.run('ls -t %s/.run 2>/dev/null | head' % D, shell=True, capture_output=True, text=True).stdout
    R['rundir'] = lg
    for f in os.listdir(D + '/.run') if os.path.isdir(D + '/.run') else []:
        if f.endswith('.log'):
            R['log_tail_' + f] = open(D + '/.run/' + f, errors='replace').read()[-1500:]
    R['status'] = run([a.aperas, 'service', 'status'], timeout=30)['out'][:1500]
    if pid:
        try: os.kill(int(pid), signal.SIGKILL)
        except Exception: pass
    stop.set()
    R['real_after'] = real_status(); print(json.dumps(R, indent=1)); sys.exit(0)
time.sleep(2)
R['after_ready'] = {'vmrss_mb': vm(pid, 'VmRSS'), 'vmhwm_mb': vm(pid, 'VmHWM')}
try:
    samples = [json.loads(l) for l in open(probe)]
    R['probe_heap_limit_mb'] = samples[0].get('heapLimitMb')
    last = [s for s in samples if 'heapUsed' in s]
    R['after_ready']['probe_last'] = last[-1] if last else None
    R['peak_heapUsed_mb'] = max([s['heapUsed'] for s in last] or [0]); R['peak_heapTotal_mb'] = max([s['heapTotal'] for s in last] or [0])
except Exception as e: R['probe_err'] = str(e)
S = run([a.aperas, 'service', 'status'], timeout=60)['out']
def acct(pat):
    m = re.search(pat, S); return m.group(0).strip() if m else None
R['account'] = {k: acct(r'(pass %s: .*)' % k) for k in ['start', 'load', 'startupSweep', 'linkSweep', 'warmUp', 'tombstoneGc']}
R['status_resident'] = acct(r'cpu: .*')
if not a.skip_ops:
    ids = json.load(open(D + '/ids.json'))
    big = ids['g1']['biggest']['artifact']; h1 = ids['g1']['biggest']['h1']; mid = ids['g1']['mid_block']; th1 = ids['threads']['biggest']['h1']
    R['biggest'] = ids['g1']['biggest']
    # the artifact projections need a path: folder + title
    ops = {}
    _run = run
    def run(args, stdin=None, timeout=300, env=None):
        r = _run(args, stdin, timeout, env)
        if not alive() and 'died_after' not in R:
            R['died_after'] = ' '.join(args[1:3]); R['died_at_s'] = round(time.time() - T0, 1)
        return r
    def flushline():
        S2 = run([a.aperas, 'service', 'status'], timeout=60)['out']
        m = re.search(r'^\s+flush: .*$', S2, re.M); return m.group(0).strip() if m else None
    ops['show_block'] = run([a.aperas, 'show', mid], timeout=60)['s']
    ops['ping_call'] = run([a.aperas, 'service', 'status'], timeout=60)['s']
    t = run([a.aperas, 'tree', big], timeout=300); ops['tree_largest'] = {'s': t['s'], 'bytes': len(t['out']), 'rc': t['rc']}
    u = run([a.aperas, 'unfold', big], timeout=300); ops['unfold_largest'] = {'s': u['s'], 'bytes': len(u['out']), 'rc': u['rc']}
    u2 = run([a.aperas, 'unfold', h1], timeout=300); ops['unfold_h1'] = {'s': u2['s'], 'bytes': len(u2['out']), 'rc': u2['rc']}
    p = run([a.aperas, 'project', ids['g1']['biggest']['path'], '--flush'], stdin='yes\n', timeout=300); ops['project_largest'] = {'s': p['s'], 'rc': p['rc'], 'err': p['err'][-200:], 'out': p['out'][-200:]}
    ops['flush_after_project'] = flushline() if alive() else None
    w = run([a.aperas, 'insert', h1, '--flush'], stdin='- a synthetic note written by the survey\n', timeout=300); ops['write_artifact_flush'] = {'s': w['s'], 'rc': w['rc'], 'err': w['err']}
    ops['flush_after_artifact_write'] = flushline()
    w2 = run([a.aperas, 'insert', th1, '--flush'], stdin='- a synthetic note written by the survey\n', timeout=300); ops['write_thread_flush'] = {'s': w2['s'], 'rc': w2['rc'], 'err': w2['err']}
    ops['flush_after_thread_write'] = flushline()
    w3 = run([a.aperas, 'insert', h1], stdin='- a second synthetic note, no --flush\n', timeout=300); ops['write_artifact_noflush'] = {'s': w3['s'], 'rc': w3['rc']}
    fl = run([a.aperas, 'flush'], timeout=300); ops['flush_cmd'] = {'s': fl['s'], 'rc': fl['rc']}
    ops['flush_after_flush_cmd'] = flushline()
    cl = run([a.aperas, 'check-links'], timeout=a.limit_s); ops['check_links'] = {'s': cl['s'], 'rc': cl['rc'], 'out': cl['out'][-300:]}
    rl = run([a.aperas, 'reload'], timeout=a.limit_s); ops['reload'] = {'s': rl['s'], 'rc': rl['rc'], 'out': rl['out'][-200:], 'err': rl['err']}
    R['ops'] = ops
    time.sleep(1)
    S2 = run([a.aperas, 'service', 'status'], timeout=60)['out']
    R['status_after_ops'] = {k: (re.search(r'(%s: .*)' % k, S2).group(1) if re.search(r'(%s: .*)' % k, S2) else None) for k in ['flush', 'cpu', 'pass load', 'pass linkSweep', 'pass reload', 'op insert', 'op tree', 'op project', 'op unfold', 'op checkLinks', 'op reload']}
R['after_ops'] = {'vmrss_mb': vm(pid, 'VmRSS'), 'vmhwm_mb': vm(pid, 'VmHWM')}
try:
    last = [json.loads(l) for l in open(probe)]; last = [s for s in last if 'heapUsed' in s]
    R['peak_heapUsed_after_ops_mb'] = max(s['heapUsed'] for s in last); R['peak_rss_probe_mb'] = max(s['rss'] for s in last)
except Exception as e: pass
# stop the scratch service
sp = _plain_run([a.aperas, 'service', 'stop'], timeout=120); R['stop'] = {'s': sp['s'], 'rc': sp['rc']}
time.sleep(1)
if pid:
    try: os.kill(int(pid), 0); R['still_alive'] = True; os.kill(int(pid), signal.SIGKILL)
    except OSError: pass
stop.set()
R['killed'] = killed['why']
R['real_after'] = real_status()
print(json.dumps(R, indent=1))
