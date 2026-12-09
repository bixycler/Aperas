#!/usr/bin/env python3
"""One-time marking of the root folder of every graph of a project. Python 3, standard library only.

  python3 monorepo/scripts/mark-graph-roots.py <project-dir>                          # dry run: prints what it would do, changes nothing
  python3 monorepo/scripts/mark-graph-roots.py <project-dir> --apply                  # does it
  python3 monorepo/scripts/mark-graph-roots.py <project-dir> --apply --backup <dir>   # does it, keeping a copy of every file it rewrites

<project-dir> is the directory of `aperas.config.json` (no walk-up, no default). Without `--apply` the script is a dry run (`--dry` says so
explicitly; it may not be given with `--apply`): it reads, checks, prints the plan and writes nothing. Run the dry run first.

Why: a path given to a command (`tree design/linking.md`, `project .threads/coder.md`) is resolved from the root folder of a graph, which is the
folder marked `root: true`. A project whose graphs were made before the mark existed has none, so every command that takes a path is refused
(ids and views still work). `aperas migrate` is to mark the roots among its steps; this script does that one step alone, ahead of it.

What it does: in `FolderNode.jsonld` of each graph the config names (every content mirror of `graphs`, and the threads graph: the folder
`<project>/.threads/Apeiron` or the record of `graphs` whose graph id is `threads.<projectId>`) it adds the field `"root": true`, directly after
`path`, to the one folder whose path is `.`. The views graph has no folder and is left alone. Nothing else is changed: no other field, no
other record, no other file. A graph whose root folder is marked already is left as it is; a second run says `nothing to do`.

What it refuses (exit 2, every condition listed, nothing written): a config or file it cannot read; a content mirror without `FolderNode.jsonld`;
a graph with no folder of the path `.`, or with more than one; a root folder that has a `parent` or `holder`, or a `root` that is not `true`;
an older layout still in the default mirror (`Apeiron/.state/` holds a kind file: run `migrate-project-graphs.py` first); with `--apply`, a
service running on the graph (the dry run notes it and goes on: stop the service, apply, start it, so that it loads the marked files; a service
that was left running keeps the unmarked records in memory and may write them back).

Order and failure: every file is read, checked and built in memory first; with `--backup <dir>` (not existing or empty, outside the project directory
and every graph) each file about to be rewritten is copied there, under its path relative to the project directory, before the first change; each file is
then written beside its place under a temporary name, renamed and read back. A failure restores the files already rewritten (exit 1). The writer is that
of `migrate-mirror.py` (two-space indent, `ensure_ascii=False`, the documents sorted by `@id`, a final newline); a file not already in that form is
noted in the plan and written in it.

Exit status: 0 a dry run, a completed run, or nothing to do; 1 a failure after the first write; 2 a usage error or a stop condition, nothing written.
"""
import importlib.util
import json
import os
import shutil
import sys

SCRIPT = "mark-graph-roots.py"
USAGE = "usage: %s <project-dir> [--dry | --apply] [--backup <dir>]   (the first argument is a project directory: one that holds aperas.config.json)" % SCRIPT
CONFIG_NAME = "aperas.config.json"
FOLDER_FILE = "FolderNode.jsonld"
LEGACY_FILES = ("ArtifactNode.jsonld", "FolderNode.jsonld", "BlockNode.jsonld", "TreeView.jsonld")
STATE = ".state"

_spec = importlib.util.spec_from_file_location("migrate_project_graphs", os.path.join(os.path.dirname(os.path.abspath(__file__)), "migrate-project-graphs.py"))
_m = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_m)
Usage, read_project, lock_standing, inside, serialize, show, read_bytes, tmp_name, load_docs = (
    _m.Usage, _m.read_project, _m.lock_standing, _m.inside, _m.serialize, _m.show, _m.read_bytes, _m.tmp_name, _m.load_docs)


def graphs_of(proj):
    """-> [(label, mirror dict)]: the content mirrors and the threads graph, in that order."""
    out = [("knowledge graph %s" % m["graphId"], m) for m in proj["mirrors"]]
    out.append(("threads graph", proj["threads"]))
    return out


def with_root(folder):
    """The folder with `"root": true` directly after `path`."""
    out = {}
    for k, v in folder.items():
        out[k] = v
        if k == "path":
            out["root"] = True
    return out


def plan_graph(label, mirror, default, stops, notes):
    """-> a dict for a file to rewrite, {"state": "marked"} for a graph already marked, or None (a stop, or nothing to look at)."""
    path = os.path.join(mirror["apeiron"], FOLDER_FILE)
    if mirror is default:
        for name in LEGACY_FILES:
            if os.path.lexists(os.path.join(mirror["apeiron"], STATE, name)):
                stops.append("%s: %s is a file of the older layout: run migrate-project-graphs.py first" % (label, os.path.join(mirror["apeiron"], STATE, name)))
    if not os.path.isfile(path):
        if mirror.get("implicit"):
            notes.append("NOTE: the %s has no %s (%s): nothing to mark" % (label, FOLDER_FILE, path))
        else:
            stops.append("%s: %s does not exist" % (label, path))
        return None
    docs = load_docs(path, stops)
    if docs is None:
        return None
    here = [d for d in docs if d.get("path") == "." and "tombstonedAt" not in d]
    if len(here) != 1:
        stops.append("%s: %d folders have the path . in %s%s" % (label, len(here), path, "" if here else " (a graph whose root folder is not at the path . is an older layout, or empty)"))
        return None
    root = here[0]
    for field in ("parent", "holder"):
        if field in root:
            stops.append("%s: the folder %s with the path . has a %s (%r): it is not the root folder of a graph" % (label, root["@id"], field, root[field]))
    if "root" in root and root["root"] is not True:
        stops.append("%s: the folder %s has root %r, which is not true" % (label, root["@id"], root["root"]))
    if any(s.startswith(label + ":") for s in stops):
        return None
    if root.get("root") is True:
        return {"state": "marked", "id": root["@id"], "path": path}
    raw = open(path, encoding="utf-8", newline="").read()
    reformatted = raw != serialize(sorted(docs, key=lambda d: d["@id"]))
    new = [with_root(d) if d is root else d for d in docs]
    return {"state": "mark", "id": root["@id"], "path": path, "raw": raw, "text": serialize(sorted(new, key=lambda d: d["@id"])), "records": len(docs), "reformatted": reformatted}


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        return run(args)
    except Usage as err:
        print("usage error: %s; nothing was read or written\n%s" % (err, USAGE), file=sys.stderr)
        return 2


def run(args):
    project = args[0]
    if project.startswith("-") or not os.path.isfile(os.path.join(project, CONFIG_NAME)):
        raise Usage("the first argument must be the project directory, one that holds %s; got %r" % (CONFIG_NAME, project))
    rest = args[1:]
    apply = dry = False
    backup = None
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == "--apply":
            apply = True
        elif a == "--dry":
            dry = True
        elif a == "--backup":
            if i + 1 >= len(rest) or rest[i + 1].startswith("-"):
                raise Usage("--backup takes a directory")
            backup = rest[i + 1]
            i += 1
        else:
            raise Usage("unknown argument %r" % a)
        i += 1
    if apply and dry:
        raise Usage("--apply and --dry are opposites; give one (without --apply the run is a dry run)")
    proj = read_project(project)
    graphs = graphs_of(proj)
    if backup is not None:
        roots = [proj["dir"]] + [x for _, g in graphs for x in (g["apeiron"], g["artifacts"]) if x]
        for r in roots:
            if inside(backup, r) or inside(r, backup):
                raise Usage("--backup %s must lie outside the project directory and every graph (it meets %s)" % (backup, r))
        if os.path.exists(backup) and (not os.path.isdir(backup) or os.listdir(backup)):
            raise Usage("--backup %s must not exist or be an empty directory" % backup)

    print("project directory: %s (%s)" % (proj["dir"], proj["id"]))
    for label, g in graphs:
        print("%s: %s%s" % (label, g["apeiron"], " [implicit]" if g.get("implicit") else ""))
    print("views graph: %s (no folder, nothing to mark)" % proj["views"]["apeiron"])
    print("(applying)" if apply else "(dry run, nothing written)")

    stops, notes, plans = [], [], []
    for label, g in graphs:
        p = plan_graph(label, g, proj["default"], stops, notes)
        plans.append((label, g, p))
        standing = lock_standing(g["apeiron"])
        if standing[0] == "held":
            message = "%s: a service is running on this graph (pid %d, from %s); stop it first, and start it again after" % (label, standing[1], standing[2])
            if apply:
                stops.append(message)
            else:
                notes.append("NOTE: " + message + " (a dry run goes on; the apply refuses)")
        elif standing[0] == "stale":
            notes.append("NOTE: the lock of the %s is stale (%s) and is left alone" % (label, standing[1]))
    if stops:
        print("STOP: %d condition(s) the script cannot decide; nothing was written" % len(stops))
        for s in stops:
            print("  -", s)
        return 2

    todo = [(label, p) for label, _, p in plans if p and p["state"] == "mark"]
    for label, _, p in plans:
        if p and p["state"] == "marked":
            print("  keep     %s  %s: %s is marked already" % (show(proj, p["path"]), label, p["id"]))
    if backup is not None and todo:
        print("  %-8s %s  %d files, each under its path relative to the project directory" % ("backup", backup, len(todo)))
    for label, p in todo:
        print("  %-8s %s  %s: root: true on %s, after path; %d records%s" % ("rewrite", show(proj, p["path"]), label, p["id"], p["records"],
              "; the file was not in the writer's form and is written in it" if p["reformatted"] else ""))
    for n in notes:
        print(n)
    if not todo:
        print("MARKING: nothing to do")
        return 0
    if not apply:
        print("MARKING: dry run, nothing written (add --apply to do it%s)" % ("" if backup is not None else "; --backup <dir> keeps the old files"))
        return 0

    done = []
    try:
        if backup is not None:
            for _, p in todo:
                rel = os.path.relpath(os.path.normpath(p["path"]), proj["dir"])
                dst = os.path.join(backup, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(p["path"], dst)
        for _, p in todo:
            tmp = tmp_name(p["path"])
            with open(tmp, "w", encoding="utf-8", newline="") as h:
                h.write(p["text"])
            os.replace(tmp, p["path"])
            done.append(p)
            if read_bytes(p["path"]) != p["text"].encode("utf-8"):
                raise OSError("%s was written and read back different" % p["path"])
    except Exception as err:
        for p in done:
            with open(tmp_name(p["path"]), "w", encoding="utf-8", newline="") as h:
                h.write(p["raw"])
            os.replace(tmp_name(p["path"]), p["path"])
        print("MARKING: failed: %s" % err)
        print("  the %d file(s) already rewritten were restored; every file is as it was%s" % (len(done), "; the backup in %s stays" % backup if backup else ""))
        return 1
    print("MARKING: done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
