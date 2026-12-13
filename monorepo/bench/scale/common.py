"""Shared by mkproject.py and measure.py: the guard (bindScratchProject, through guard.ts) and the check that a mirror is not on a RAM-backed disk."""
import json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
MONOREPO = os.path.abspath(os.path.join(HERE, '..', '..'))
RAM_FS = {'tmpfs', 'ramfs'}


def fs_type(path):
    while not os.path.exists(path):
        path = os.path.dirname(path)
    return subprocess.run(['stat', '-f', '-c', '%T', path], capture_output=True, text=True).stdout.strip()


def refuse_ram(path, allow=False):
    """Synthetic mirrors of 100 MB or more are written to a disk. A tmpfs (the scratchpad of an agent, /tmp on some systems, /run) counts against the RAM the bench measures."""
    t = fs_type(path)
    if t in RAM_FS and not allow:
        sys.exit('refusing: %s is on a %s (RAM-backed); give a directory on a disk (or --allow-ram for a small run)' % (path, t))


def bind(scratch_dir, port=None):
    """Runs the guard; returns the variables to set on every call (APERAS_CWD, XDG_CACHE_HOME, APERAS_RUNTIME_DIR) or exits with the refusal."""
    cmd = [os.path.join(MONOREPO, 'node_modules', '.bin', 'tsx'), os.path.join(HERE, 'guard.ts'), scratch_dir] + (['--port', str(port)] if port else [])
    env = {k: v for k, v in os.environ.items() if k != 'LD_LIBRARY_PATH'}
    p = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if p.returncode != 0:
        sys.exit(p.stderr.strip() or 'the scratch guard refused')
    v = json.loads(p.stdout)
    return {k: v[k] for k in ('APERAS_CWD', 'XDG_CACHE_HOME', 'APERAS_RUNTIME_DIR')}
