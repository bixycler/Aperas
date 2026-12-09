#!/usr/bin/env python3
"""Rehearse the migration of the mirror at the cutover on a scratch copy (Python 3, standard library, git and the shell's own load).

  python3 monorepo/scripts/cutover-rehearsal.py <graph-root> --out <dir> [--allow-real-root] [--tools <dir>]

<graph-root> is a graph root: a directory that holds `Apeiron/` (and so `Apeiron/.state/`). The script only reads it. It copies
`Apeiron/` into `<dir>/Apeiron` (and `artifacts/.threads`, the projections of the threads, into `<dir>/artifacts/.threads`, when the root has them), writes the
`aperas.config.json` of a scratch project in `<dir>`, makes `<dir>` a git repository with a baseline commit of everything it holds (`.state/` too, which
the real graph's own repository ignores), then runs, in this order, and checks each step:

  1. the copy and the baseline commit            (the commit holds every file of the copy; the working tree is clean)
  2. `migrate-mirror.py --dry`                   (exit 0; writes nothing)
  3. `migrate-mirror.py`                         (exit 0; changes the files the dry run named, and no others)
  4. `verify-migration.py`                       (exit 0, `UNEXPECTED differences: 0`, every conformity count 0)
  5. `migrate-mirror.py` again                   (exit 0, `files that differ after the rules: 0`, no byte changes)
  6. `migrate-project-graphs.py`                 (a dry run that changes no byte, the apply with `--apply` (exit 0, `MIGRATION: done`: the threads graph, the views and the projections
                                                  move to `.threads/` and `.views/`), and a second apply that says `nothing to do` and changes no byte)
  7. the load with the new engine, in a child process (`packages/cli/diagnostics/mirror_loaddump.ts --project`): no error, no warning,
     no rejected id, nothing dangling, as many documents loaded as the files hold
  8. the dump of that load: each of the eight files of the mapping (`Apeiron/`, `.threads/Apeiron/`, `.views/`) is the migrated file byte for byte, and the migrated copy
     holds no other `.jsonld` file

It prints a table with the result, the time and the counts of each step, and ends `REHEARSAL: PASS` (exit 0) or `REHEARSAL: FAIL`
(exit 1). The migrated copy is left in `<dir>`, which must not exist or must be empty, and which must lie neither in the graph
root nor in the real graph (`AperasKG` beside this monorepo). The dump goes to a temporary directory that is removed. Exit status 2:
a usage error or a refusal, with nothing read or written.

The real graph root (`AperasKG` beside this monorepo, however it is spelled) is refused unless `--allow-real-root` is given: the
rehearsal belongs on a copy of it made with `cp -a`, and run on the real one it is still read-only, but only on purpose.
`--tools <dir>` names the directory that holds `migrate-mirror.py`, `migrate-project-graphs.py` and `verify-migration.py` (default: this script's own).
The rehearsal is of this project's own graph, so both scripts run with `--rules 123456`: all six rules, the two that are the project's own included
(the scripts' default is the four general ones).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MONOREPO = os.path.dirname(HERE)
REAL_GRAPH = os.path.realpath(os.path.join(MONOREPO, "..", "AperasKG"))
LOADDUMP = os.path.join(MONOREPO, "packages", "cli", "diagnostics", "mirror_loaddump.ts")
TSX = os.path.join(MONOREPO, "node_modules", ".bin", "tsx")
STEP_TIMEOUT = 300
RULES = "123456"   # this project's graph needs all six rules; the scripts' own default is the general four
GIT_ENV = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0"}


def usage_error(message):
    print("usage error: " + message, file=sys.stderr)
    print(__doc__, file=sys.stderr)
    return 2


def inside(path, directory):
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(directory))
    return rel == "." or not (rel == ".." or rel.startswith(".." + os.sep) or os.path.isabs(rel))


def child_env(extra=None):
    env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
    env.update(GIT_ENV)
    env.update(extra or {})
    return env


def run(cmd, cwd=None):
    """-> (status, stdout + stderr, seconds). A command that outlives the step timeout is killed and has status -1."""
    t = time.time()
    try:
        r = subprocess.run(cmd, cwd=cwd, env=child_env(), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=STEP_TIMEOUT, stdin=subprocess.DEVNULL)
        return r.returncode, r.stdout + r.stderr, time.time() - t
    except subprocess.TimeoutExpired:
        return -1, "timed out after %d s" % STEP_TIMEOUT, time.time() - t


def git(out, *args):
    return run(["git", "-c", "user.name=rehearsal", "-c", "user.email=rehearsal@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + os.devnull] + list(args), cwd=out)


PROJECT_FOLDERS = ("Apeiron", os.path.join(".threads", "Apeiron"), ".views")   # the folders of the kind files: the mirror, the threads graph and the views graph of the layout of the project graphs


def jsonld_files(base):
    """The `.jsonld` files under `<base>/Apeiron`, and under `<base>/.threads/Apeiron` and `<base>/.views` once the project graphs are there, as paths relative to `base`, sorted."""
    found = []
    for folder in PROJECT_FOLDERS:
        for d, _, names in os.walk(os.path.join(base, folder)):
            found += [os.path.relpath(os.path.join(d, n), base) for n in names if n.endswith(".jsonld")]
    return sorted(found)


def all_files(base):
    """{relative path: sha256} of every file under `base` but its `.git`: what a dry run, or a second run, must leave as it was."""
    import hashlib
    out = {}
    for d, dirs, names in os.walk(base):
        dirs[:] = [x for x in dirs if x != ".git"]
        for n in names:
            f = os.path.join(d, n)
            out[os.path.relpath(f, base)] = hashlib.sha256(open(f, "rb").read()).hexdigest()
    return out


def digests(base):
    import hashlib
    return {rel: hashlib.sha256(open(os.path.join(base, rel), "rb").read()).hexdigest() for rel in jsonld_files(base)}


def count_documents(base, rels):
    n = 0
    for rel in rels:
        n += len(json.load(open(os.path.join(base, rel), encoding="utf-8")))
    return n


APERAS_CLI = os.path.join(MONOREPO, "packages", "cli", "src", "aperas.ts")


def migrate_shape(out):
    """`aperas migrate --apply` on the scratch project `out` (the step that brings the mirrors to the stored shape of this code), then a second run: -> (status, text, seconds, again), `again` being whether the second run said there was nothing to do."""
    t = time.time()
    env_cwd = {"APERAS_CWD": out}
    try:
        r = subprocess.run([TSX, APERAS_CLI, "migrate", "--apply"], cwd=out, env=child_env(env_cwd), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=STEP_TIMEOUT, stdin=subprocess.DEVNULL)
        r2 = subprocess.run([TSX, APERAS_CLI, "migrate", "--apply"], cwd=out, env=child_env(env_cwd), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=STEP_TIMEOUT, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return -1, "timed out after %d s" % STEP_TIMEOUT, time.time() - t, False
    return r.returncode, r.stdout + r.stderr, time.time() - t, r2.returncode == 0 and "Nothing to do" in r2.stdout


def number_after(label, text):
    m = re.search(re.escape(label) + r"\s*(\d+)", text)
    return int(m.group(1)) if m else None


class Table:
    def __init__(self):
        self.rows = []
        self.failed = False

    def add(self, name, ok, seconds, detail, notes=()):
        self.rows.append((name, ok, seconds, detail, list(notes)))
        self.failed = self.failed or not ok

    def show(self):
        print()
        print("%-34s %-5s %8s  %s" % ("step", "", "seconds", "counts"))
        for name, ok, seconds, detail, notes in self.rows:
            print("%-34s %-5s %8.2f  %s" % (name, "ok" if ok else "FAIL", seconds, detail))
            for n in notes:
                print("    " + n)


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__, file=sys.stderr)
        return 2
    root, out, allow_real, tools = None, None, False, HERE
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--out":
            out = argv[i + 1] if i + 1 < len(argv) else None
            i += 2
        elif a == "--tools":
            tools = argv[i + 1] if i + 1 < len(argv) else None
            i += 2
        elif a == "--allow-real-root":
            allow_real = True
            i += 1
        elif a.startswith("-") or root is not None:
            return usage_error("unknown or repeated argument %r" % a)
        else:
            root = a
            i += 1
    if root is None or out is None or tools is None:
        return usage_error("a graph root and --out <dir> are required, and --out and --tools take a value")
    if not os.path.isdir(os.path.join(root, "Apeiron")):
        return usage_error("%s is not a graph root: it holds no Apeiron/" % root)
    if inside(root, REAL_GRAPH) and not allow_real:
        return usage_error("%s is the real graph root (%s); pass --allow-real-root to rehearse on it on purpose" % (root, REAL_GRAPH))
    if inside(out, REAL_GRAPH) or inside(out, root):
        return usage_error("--out %s lies inside the graph root or the real graph" % out)
    if os.path.exists(out) and (not os.path.isdir(out) or os.listdir(out)):
        return usage_error("--out %s exists and is not an empty directory" % out)
    migrate = os.path.join(tools, "migrate-mirror.py")
    migrate_project = os.path.join(tools, "migrate-project-graphs.py")
    verify = os.path.join(tools, "verify-migration.py")
    for needed in (migrate, migrate_project, verify, LOADDUMP, TSX):
        if not os.path.exists(needed):
            return usage_error("%s does not exist" % needed)

    table = Table()
    os.makedirs(out, exist_ok=True)
    py = sys.executable

    # 1. the copy and the baseline commit
    t = time.time()
    shutil.copytree(os.path.join(root, "Apeiron"), os.path.join(out, "Apeiron"), symlinks=False)
    if os.path.isdir(os.path.join(root, "artifacts", ".threads")):   # the projections of the threads: the script of step 6 moves them
        shutil.copytree(os.path.join(root, "artifacts", ".threads"), os.path.join(out, "artifacts", ".threads"), symlinks=False)
    with open(os.path.join(out, "aperas.config.json"), "w", encoding="utf-8") as fh:   # a scratch project: the id is not the real project's, and no port or run directory is named, so nothing can start a service here
        json.dump({"projectId": "rehearsal.test", "graphs": [{"apeiron": "./Apeiron", "artifacts": "./artifacts"}]}, fh, indent=2)
        fh.write("\n")
    rels = jsonld_files(out)
    docs_before = count_documents(out, rels)
    status, text, _ = git(out, "init", "-q")
    ok = status == 0
    if ok:
        status, text, _ = git(out, "add", "-A")
        ok = status == 0
    if ok:
        status, text, _ = git(out, "commit", "-q", "-m", "baseline")
        ok = status == 0
    tracked, dirty = 0, "?"
    if ok:
        _, listing, _ = git(out, "ls-files", "--", "*.jsonld")
        tracked = len([l for l in listing.splitlines() if l.strip()])
        _, dirty, _ = git(out, "status", "--porcelain")
        ok = tracked == len(rels) and dirty.strip() == ""
    table.add("1 copy and baseline commit", ok, time.time() - t, "%d files, %d documents, %d tracked by the baseline" % (len(rels), docs_before, tracked), [] if ok else [text.strip()[:300] or "the baseline does not hold every file or the tree is not clean"])
    if not ok:
        table.show()
        print("REHEARSAL: FAIL")
        return 1

    # 2. the dry run
    status, text, secs = run([py, migrate, out, "--dry", "--rules", RULES])
    _, dirty, _ = git(out, "status", "--porcelain")
    would = number_after("files that differ after the rules:", text)
    ok = status == 0 and would is not None and dirty.strip() == ""
    table.add("2 migrate --dry", ok, secs, "exit %s, %s files would change, tree %s" % (status, would, "clean" if dirty.strip() == "" else "CHANGED"), [] if ok else [text.strip()[-400:]])
    stats = [l.strip() for l in text.splitlines() if re.match(r"^\s+\S.*\s\d+$", l) and "files that differ" not in l]

    # 3. the migration
    status, text, secs = run([py, migrate, out, "--rules", RULES])
    _, changed, _ = git(out, "status", "--porcelain")
    changed_files = [l[3:] for l in changed.splitlines() if l.strip()]
    ok = status == 0 and would is not None and len(changed_files) == would and all(f.endswith(".jsonld") for f in changed_files)
    table.add("3 migrate", ok, secs, "exit %s, %d files changed (the dry run said %s)" % (status, len(changed_files), would), [] if ok else [text.strip()[-400:]])
    migrated = digests(out)

    # 4. the verifier
    status, text, secs = run([py, verify, out, "--rules", RULES])
    gates = [
        ("UNEXPECTED differences:", "unexpected differences"),
        ("Link with a predicate (any document):", "links with a predicate"),
        ("unfolds entries whose target is not defined:", "unfolds to undefined"),
        ("artifacts that hold a type:", "artifacts with a type"),
        ("containers listing a tombstone:", "containers listing a tombstone"),
        ("references to ids defined in neither directory:", "dangling references"),
    ]
    values = {name: number_after(label, text) for label, name in gates}
    m = re.search(r"tombstones: (\d+); with parent (\d+), links (\d+), props (\d+), non-empty children (\d+)", text)
    tombstones = m.groups() if m else None
    ok = status == 0 and all(v == 0 for v in values.values()) and tombstones is not None and all(int(x) == 0 for x in tombstones[1:])
    detail = "exit %s, %s; tombstones %s with structure %s" % (status, ", ".join("%s %s" % (name, values[name]) for _, name in gates), tombstones[0] if tombstones else "?", "/".join(tombstones[1:]) if tombstones else "?")
    table.add("4 verify-migration", ok, secs, detail, [] if ok else [text.strip()[-600:]])
    parentless = re.search(r"parentless live documents: (\d+) (\{.*\})", text)

    # 5. the second run
    status, text, secs = run([py, migrate, out, "--rules", RULES])
    again = number_after("files that differ after the rules:", text)
    same = digests(out) == migrated
    ok = status == 0 and again == 0 and same
    table.add("5 migrate again", ok, secs, "exit %s, %s files differ after the rules, bytes %s" % (status, again, "unchanged" if same else "CHANGED"), [] if ok else [text.strip()[-400:]])

    # 6. the layout of the project graphs: a dry run, the apply, a second apply
    t = time.time()
    before = all_files(out)
    d_status, d_text, _ = run([py, migrate_project, out])
    unchanged_dry = all_files(out) == before
    a_status, a_text, _ = run([py, migrate_project, out, "--apply"])
    moved = all_files(out)
    r_status, r_text, _ = run([py, migrate_project, out, "--apply"])
    unchanged_again = all_files(out) == moved
    gone = sorted(set(before) - set(moved))
    made = sorted(f for f in set(moved) - set(before) if f != ".gitignore")   # the script also makes the `.gitignore` of the project
    ok = (d_status == 0 and "MIGRATION: dry run, nothing written" in d_text and unchanged_dry and a_status == 0 and "MIGRATION: done" in a_text and r_status == 0
          and "MIGRATION: nothing to do" in r_text and unchanged_again and len(gone) == len(made) and all(f.startswith((".threads", ".views")) for f in made))
    detail = "dry run exit %s, %s; apply exit %s, %d files moved to %s; second run exit %s, %s" % (
        d_status, "no byte changed" if unchanged_dry else "BYTES CHANGED", a_status, len(made), ".threads/ and .views/" if made else "nowhere", r_status, "nothing to do, no byte changed" if "nothing to do" in r_text and unchanged_again else "NOT a no-op")
    table.add("6 migrate-project-graphs", ok, time.time() - t, detail, [] if ok else [(d_text + a_text + r_text).strip()[-600:]])

    # 7 and 8. the load with the new engine in the layout of the project graphs, and the dump
    dump = tempfile.mkdtemp(prefix="cutover-dump-")
    try:
        # The load refuses a stored `path` and a mirror with no stamp; neither script changes them (that is `aperas migrate`), which runs here, twice.
        m_status, m_text, m_secs, m_again = migrate_shape(out)
        m_clean = "warning(s) at the load" not in m_text   # a mirror the load repairs is a finding of the rehearsal, as a warning of the load was at step 7
        table.add("6b aperas migrate", m_status == 0 and m_again and m_clean, m_secs, "apply exit %s, %s, second run %s" % (m_status, "no warning at the load" if m_clean else "THE LOAD WARNED", "nothing to do" if m_again else "NOT a no-op"), [] if m_status == 0 and m_again and m_clean else [m_text.strip()[-600:]])
        status, text, secs = run([TSX, LOADDUMP, out, dump, "--project"], cwd=MONOREPO)
        report = None
        try:
            report = json.loads(text.strip().splitlines()[-1])
        except (ValueError, IndexError):
            pass
        after = jsonld_files(out)
        docs_after = count_documents(out, after) if after else 0
        if report is None:
            table.add("7 load, new engine", False, secs, "exit %s, no report" % status, [text.strip()[-600:]])
            table.add("8 dump, eight files", False, 0.0, "no dump", [])
        else:
            clean = all(report[k] == 0 for k in ("errors", "warnings", "rejected", "dangling"))
            built = report["documents"] == docs_after
            ok = status == 0 and clean and built
            detail = "exit %s, %d documents of %d in the files, %d embedded; errors %d, warnings %d, rejected %d, dangling %d; load %d ms, dump %d ms" % (
                status, report["documents"], docs_after, report["embedded"], report["errors"], report["warnings"], report["rejected"], report["dangling"], report["loadMs"], report["dumpMs"])
            table.add("7 load, new engine", ok, secs, detail, [] if ok else report["firstProblems"])
            files = report["files"]
            differ = []
            for rel in files:
                a, b = os.path.join(dump, rel), os.path.join(out, rel)
                if not os.path.exists(a) or not os.path.exists(b) or open(a, "rb").read() != open(b, "rb").read():
                    differ.append(rel)
            outside = [rel for rel in after if rel not in files]
            ok = not differ and not outside and len(files) == 8
            table.add("8 dump, byte for byte", ok, report["dumpMs"] / 1000.0, "%d of %d files identical%s" % (len(files) - len(differ), len(files), "" if not outside else ", files outside the mapping: " + ", ".join(outside)), differ if differ else [])
    finally:
        shutil.rmtree(dump, ignore_errors=True)

    print("graph root %s" % root)
    print("migrated copy left in %s (baseline commit holds the unmigrated files)" % out)
    if stats:
        print("what the dry run counted:")
        for s in stats:
            print("    " + s)
    if parentless:
        print("parentless live documents after the migration: %s %s" % (parentless.group(1), parentless.group(2)))
    table.show()
    print()
    print("REHEARSAL: FAIL" if table.failed else "REHEARSAL: PASS")
    return 1 if table.failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
