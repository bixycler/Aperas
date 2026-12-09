#!/usr/bin/env python3
"""One-time migration of a project from the older layout of its threads and views to the project graphs. Python 3, standard library only.

  python3 monorepo/scripts/migrate-project-graphs.py <project-dir>                          # dry run: prints what it would do, changes nothing
  python3 monorepo/scripts/migrate-project-graphs.py <project-dir> --apply                  # does it
  python3 monorepo/scripts/migrate-project-graphs.py <project-dir> --apply --backup <dir>   # does it, keeping a copy of every file it removes or rewrites
  python3 monorepo/scripts/migrate-project-graphs.py <project-dir> --project-id <id> ...    # the project id for a config in the older form (see below)

<project-dir> is the directory of `aperas.config.json` (no walk-up, no default). Without `--apply` the script is a dry run (`--dry` says so
explicitly; it may not be given with `--apply`): it reads, checks, prints the plan and writes nothing. Run the dry run first.

Why: the older layout kept the threads graph and the views graph in the `Apeiron/.state/` of the default mirror (`ArtifactNode.jsonld`,
`FolderNode.jsonld`, `BlockNode.jsonld` and `TreeView.jsonld`, beside `service.lock`) and the projections of the thread documents in the
`.threads/` folder of the mirror's `artifacts/`. The project graphs are folders of the project of their own (design/packaging.md, "The
project graphs"): the threads graph in `<project>/.threads/Apeiron` with its projections in `<project>/.threads/artifacts`, the views graph
in `<project>/.views` (or where a record of `graphs` with the graph id `threads.<projectId>` / `views.<projectId>` puts them). The service,
and every command that starts it, refuses to start while the older files are present and the new folders are not, and names this script.

What it does, on the project:
  - moves the three kind files of the threads graph from `<default apeiron>/.state/` to the threads graph's `Apeiron` directory, and
    `TreeView.jsonld` to the views graph's directory; `BlockNode.jsonld` and `TreeView.jsonld` byte for byte
  - rewrites the stored `path` of every thread document: the prefix `.threads/` goes (`.threads/coder.md` becomes `coder.md`), and the
    `.threads` folder becomes the root folder of the threads graph (path `.`, title `Artifacts`, `root: true`, no `holder`, no `parent`; its id and its
    `children` stay, so the `parent` of the documents, the `links` and the `unfolds` and `root` of the views stay valid); folders below it
    lose the prefix from their paths
  - takes the id of the `.threads` folder out of the `children` of the root folder of the main graph (`<default apeiron>/FolderNode.jsonld`)
  - moves the projections `<default artifacts>/.threads/**.md` byte for byte into the threads graph's `artifacts` (so `fileHash` and
    `projectedHash` of the documents still match) and removes `<default artifacts>/.threads` when it is empty
  - adds `.threads/` and `.views/` to the `.gitignore` of the project directory, as `aperas init` does (whole lines at its end, under the
    comment line when that is not there; no other line touched)
  - leaves `service.lock` and `.state/` alone, and every other file of the mirror

The config: a config in the older form (the key `graph`, one record, and no `graphs`) is rewritten first, in the same run (and in the dry run's
plan): `projectId` is written first, and `graph` becomes `graphs`, a list of that one record; every other key (`name`, `threadSizeCap`, ...) stays
as it was, in its order. The `projectId` is the one the config already has; else the one `--project-id <id>` gives; else the one made of its
`name` by the rule of `aperas init` (lowercase, every run of characters outside `a-z 0-9` one hyphen, the hyphens at the ends trimmed). A name that
gives no valid id (a domain name such as aperas.prj; not `id`), or a `--project-id` that is not one, or one that differs from the id the config
has, is a usage error: nothing is written. A config with both `graph` and `graphs` is refused. `--backup` keeps the old config as it was.

What it refuses (exit 2, every condition listed, nothing written): a config or default mirror it cannot read; a file it does not recognise
in `<default apeiron>/.state/` (only the four files above and `service.lock`) or in `<default artifacts>/.threads/` (only `.md` files);
legacy files in the `.state/` of another mirror; the new folders existing and not empty while legacy files are present ("already migrated
or half migrated"); an id defined twice; a thread document whose `parent` is not the `.threads` folder, a `.threads` folder whose `children`
are not exactly its documents and folders, an id in `children` or `parent` that is defined nowhere; a path that does not begin with
`.threads/`; a service running on the project (a note in the dry run). With no legacy file at all it says so and exits 0.

Order and failure: everything is read, checked and built in memory first; the new files are written beside their places under temporary names and
renamed, then read back and compared; only then the root folder file of the main graph is rewritten, the `.gitignore` written and the legacy files
removed. A failure before the removals removes what this run made and restores what it rewrote (exit 1, with a message that says so); a failure
among the removals exits 1 and says what was done. `--backup <dir>` (the directory must not exist or be empty, and lie outside the project
directory and every mirror) copies every file the run removes or rewrites into `<dir>`, under its path relative to the project directory (a file
outside it under `mirror/`), before the first change. The state and the projections are git-ignored: use it on a real project.

Exit status: 0 a dry run, a completed run, or nothing to do; 1 a failure after the first write; 2 a usage error or a stop condition, nothing written.
The writer of the rewritten files is that of `migrate-mirror.py` (two-space indent, `ensure_ascii=False`, the documents sorted by `@id`, a final newline).
A second run on a migrated project says `nothing to do` and changes nothing.
"""
import json
import os
import re
import shutil
import stat
import sys

SCRIPT = "migrate-project-graphs.py"
USAGE = "usage: %s <project-dir> [--dry | --apply] [--backup <dir>] [--project-id <id>]   (the first argument is a project directory: one that holds aperas.config.json)" % SCRIPT
CONFIG_NAME = "aperas.config.json"
GRAPH_NAME = "aperas.graph.json"
KINDS = ("ArtifactNode", "FolderNode", "BlockNode")
KIND_FILES = tuple(k + ".jsonld" for k in KINDS)
VIEW_FILE = "TreeView.jsonld"
LEGACY_FILES = KIND_FILES + (VIEW_FILE,)
LOCK_NAME = "service.lock"
RUNTIME_LOCK_NAME = "apeironngn.lock"
STATE = ".state"
THREADS_PREFIX = ".threads/"
GITIGNORE_ENTRIES = (".threads/", ".views/")
GITIGNORE_COMMENT = "# Aperas: the threads and views graphs of the project, and the mirror lock the service keeps"
FOLDER_KEYS = ("@id", "@type", "title", "holder", "path", "parent", "children")


class Usage(Exception):
    pass


def serialize(docs):
    return json.dumps(docs, indent=2, ensure_ascii=False) + "\n"


def read_json(path):
    with open(path, encoding="utf-8") as h:
        return json.load(h)


def read_bytes(path):
    with open(path, "rb") as h:
        return h.read()


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def real(path):
    return os.path.realpath(path)


def inside(path, directory):
    rel = os.path.relpath(real(path), real(directory))
    return rel == "." or not (rel == ".." or rel.startswith(".." + os.sep) or os.path.isabs(rel))


# ---- the config ---------------------------------------------------------------------------------------------------------------------------

def graph_id_of(apeiron):
    """The `graphId` of the `aperas.graph.json` in a mirror's `apeiron` directory, else `tree`."""
    path = os.path.join(apeiron, GRAPH_NAME)
    if not os.path.isfile(path):
        return "tree"
    try:
        raw = read_json(path)
    except (OSError, ValueError) as err:
        raise Usage("%s cannot be read as JSON: %s" % (path, err))
    if not isinstance(raw, dict):
        raise Usage("%s must hold a JSON object" % path)
    gid = raw.get("graphId")
    return gid if isinstance(gid, str) and gid else "tree"


LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


def is_graph_name(value):
    """The grammar of a graph's name (`graphName.ts`): the hostname rule of RFC 1123 in lowercase, at most 253 characters, and not `id`."""
    return isinstance(value, str) and 0 < len(value) <= 253 and value != "id" and all(LABEL.match(l) for l in value.split("."))


def project_id_of_name(name):
    """What `aperas init` makes of a name (`projectIdOfName`): lowercase, every run of other characters one hyphen, none at the ends; None when that is no valid id."""
    pid = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return pid if is_graph_name(pid) and len(pid) <= 63 else None


def modernised(config, raw, project_id):
    """-> the config in the current form, as a dict, for a config `raw` in the older form (the key `graph`)."""
    if "graphs" in raw:
        raise Usage("%s: the config has both \"graph\" and \"graphs\"; remove the one that is not meant" % config)
    record = raw["graph"]
    if isinstance(record, dict):
        if not isinstance(record.get("apeiron"), str) or not record["apeiron"] or not isinstance(record.get("artifacts"), str):
            raise Usage("%s: \"graph\" must be { \"apeiron\": \"...\", \"artifacts\": \"...\" }" % config)
        graphs = [record]
    elif isinstance(record, str) and record:
        graphs = record
    else:
        raise Usage("%s: \"graph\" must be a record { \"apeiron\": \"...\", \"artifacts\": \"...\" } or the folder of a mirror" % config)
    have = raw.get("projectId")
    if have is not None and (not isinstance(have, str) or not have):
        raise Usage("%s: \"projectId\" must be a non-empty string" % config)
    if have is not None and project_id is not None and project_id != have:
        raise Usage("%s: --project-id %s differs from the \"projectId\" %s the config has" % (config, json.dumps(project_id), json.dumps(have)))
    if have is not None:
        pid = have
    elif project_id is not None:
        pid = project_id
        if not is_graph_name(pid):
            raise Usage("--project-id %s gives no valid project id (a domain name such as aperas.prj: lowercase labels of letters, digits and hyphens joined by dots; not \"id\")" % json.dumps(pid))
    else:
        name = raw.get("name")
        pid = project_id_of_name(name) if isinstance(name, str) else None
        if pid is None:
            raise Usage("%s gives no valid project id (a domain name such as aperas.prj: lowercase labels of letters, digits and hyphens joined by dots; not \"id\"); pass one with --project-id <id>" % ("The name %s" % json.dumps(name) if isinstance(name, str) else "The config, which has no \"name\","))
    out = {"projectId": pid}
    for key, value in raw.items():
        if key == "projectId":
            continue
        out["graphs" if key == "graph" else key] = graphs if key == "graph" else value
    return out


def read_project(project, project_id=None):
    """-> dict(dir, id, mirrors, default, threads, views): the places of the project's graphs as `graphConfig.ts` makes them (paths as configured, symlinks not resolved)."""
    config = os.path.join(project, CONFIG_NAME)
    try:
        raw = read_json(config)
    except (OSError, ValueError) as err:
        raise Usage("%s cannot be read as JSON: %s" % (config, err))
    if not isinstance(raw, dict):
        raise Usage("%s: the config must be a JSON object" % config)
    config_new = None
    if "graph" in raw:
        old_bytes = read_bytes(config)
        raw = modernised(config, raw, project_id)
        config_new = {"path": config, "text": serialize(raw), "old": old_bytes}
    elif project_id is not None and raw.get("projectId") != project_id:
        raise Usage("%s: --project-id %s is for a config in the older form; this one is in the current form%s" % (config, json.dumps(project_id), " and has the \"projectId\" %s" % json.dumps(raw.get("projectId")) if raw.get("projectId") else ""))
    pid = raw.get("projectId")
    if not isinstance(pid, str) or not pid:
        raise Usage("%s: \"projectId\" is required" % config)
    graphs = raw.get("graphs")
    records = []
    if isinstance(graphs, str) and graphs:
        root = os.path.normpath(os.path.join(project, graphs))
        records.append({"apeiron": os.path.join(root, "Apeiron"), "artifacts": os.path.join(root, "artifacts")})
    elif isinstance(graphs, (dict, list)) and graphs:
        for record in graphs if isinstance(graphs, list) else [graphs]:
            if not isinstance(record, dict) or not isinstance(record.get("apeiron"), str) or not record["apeiron"] or not isinstance(record.get("artifacts"), str):
                raise Usage("%s: every record of \"graphs\" must be { \"apeiron\": \"...\", \"artifacts\": \"...\" }" % config)
            records.append({
                "apeiron": os.path.normpath(os.path.join(project, record["apeiron"])),
                "artifacts": os.path.normpath(os.path.join(project, record["artifacts"])) if record["artifacts"] else None,
            })
    else:
        raise Usage("%s: \"graphs\" is required: the list of the project's mirrors" % config)
    for r in records:
        r["graphId"] = graph_id_of(r["apeiron"])
    threads_id, views_id = "threads." + pid, "views." + pid
    mirrors = [r for r in records if r["graphId"] not in (threads_id, views_id)]
    explicit = {r["graphId"]: r for r in records if r["graphId"] in (threads_id, views_id)}
    if not mirrors:
        raise Usage("%s: \"graphs\" must list at least one content mirror" % config)
    threads = explicit.get(threads_id) or {"apeiron": os.path.join(project, ".threads", "Apeiron"), "artifacts": os.path.join(project, ".threads", "artifacts"), "implicit": True}
    views = explicit.get(views_id) or {"apeiron": os.path.join(project, ".views"), "artifacts": None, "implicit": True}
    default = raw.get("default")
    if default is None:
        if len(mirrors) > 1:
            raise Usage("%s: \"default\" is required for a project of %d content mirrors" % (config, len(mirrors)))
        chosen = mirrors[0]
    else:
        chosen = next((m for m in mirrors if m["graphId"] == default), None)
        if chosen is None:
            raise Usage("%s: \"default\" %r is not the id of a content mirror of the project" % (config, default))
    return {"dir": project, "id": pid, "mirrors": mirrors, "default": chosen, "threads": threads, "views": views, "config": config_new}


# ---- what the older code left -------------------------------------------------------------------------------------------------------------

def is_regular(path):
    try:
        return stat.S_ISREG(os.lstat(path).st_mode)
    except OSError:
        return False


def inventory(proj, stops):
    """-> (state files found in the default mirror {name: path}, projections [(relative path, absolute path)], the empty directories of the old projection); stops get what is not recognised."""
    default = proj["default"]
    state_dir = os.path.join(default["apeiron"], STATE)
    files = {}
    if os.path.isdir(state_dir):
        for name in sorted(os.listdir(state_dir)):
            path = os.path.join(state_dir, name)
            if name == LOCK_NAME and is_regular(path):
                continue
            if name in LEGACY_FILES and is_regular(path):
                files[name] = path
            else:
                stops.append("%s is not a file the older code left in a .state directory (only %s and %s are recognised)" % (path, ", ".join(LEGACY_FILES), LOCK_NAME))
    for m in proj["mirrors"]:
        if m is default:
            continue
        other = os.path.join(m["apeiron"], STATE)
        for name in LEGACY_FILES:
            if os.path.lexists(os.path.join(other, name)):
                stops.append("%s is in the .state directory of the mirror %s, which is not the default mirror: not a state the older code made" % (os.path.join(other, name), m["graphId"]))
        if m["artifacts"] and os.path.isdir(os.path.join(m["artifacts"], ".threads")) and os.listdir(os.path.join(m["artifacts"], ".threads")):
            stops.append("%s holds files, in the mirror %s, which is not the default mirror: not a state the older code made" % (os.path.join(m["artifacts"], ".threads"), m["graphId"]))
    projections, dirs = [], []
    if default["artifacts"]:
        top = os.path.join(default["artifacts"], ".threads")
        if os.path.isdir(top):
            for here, subdirs, names in os.walk(top, followlinks=False):
                for d in sorted(subdirs):
                    if os.path.islink(os.path.join(here, d)):
                        stops.append("%s is a symbolic link; the projections of the older code are plain files in plain directories" % os.path.join(here, d))
                dirs.append(here)
                for name in sorted(names):
                    path = os.path.join(here, name)
                    if name.endswith(".md") and is_regular(path):
                        projections.append((os.path.relpath(path, top), path))
                    else:
                        stops.append("%s is not a projection of the older code (only .md files are recognised in %s)" % (path, top))
    return files, sorted(projections), dirs


def occupied(directory):
    """The entries of a folder of the new layout that would be in the way: everything but its `aperas.graph.json`."""
    if not os.path.isdir(directory):
        return []
    return [n for n in sorted(os.listdir(directory)) if n != GRAPH_NAME]


def lock_standing(apeiron):
    """-> ('none',) | ('held', pid, detail) | ('stale', reason): what the lock beside a mirror says (design/packaging.md, "The mirror lock"), read by the pid in the older lock or by the runtime lock of the run directory it names."""
    path = os.path.join(apeiron, STATE, LOCK_NAME)
    if not os.path.exists(path):
        return ("none",)
    try:
        lock = read_json(path)
    except (OSError, ValueError):
        return ("stale", "the lock file cannot be read")
    if not isinstance(lock, dict):
        return ("stale", "the lock file cannot be read")
    pid = lock.get("pid")
    if isinstance(pid, int) and not isinstance(pid, bool):
        return ("held", pid, "the pid in the lock") if pid_alive(pid) else ("stale", "the pid %d in the lock is dead" % pid)
    run_dir = lock.get("runDir")
    if not isinstance(run_dir, str) or not run_dir:
        return ("stale", "the lock file names no run directory")
    if not os.path.isdir(run_dir):
        return ("stale", "the run directory %s does not exist" % run_dir)
    try:
        runtime = read_json(os.path.join(run_dir, RUNTIME_LOCK_NAME))
    except (OSError, ValueError):
        runtime = None
    if not isinstance(runtime, dict) or not isinstance(runtime.get("pid"), int):
        return ("stale", "the run directory %s holds no readable runtime lock" % run_dir)
    if not pid_alive(runtime["pid"]):
        return ("stale", "the runtime lock in %s names the dead pid %d" % (run_dir, runtime["pid"]))
    served = [p.get("apeiron") for p in runtime.get("pairs", []) if isinstance(p, dict)] if isinstance(runtime.get("pairs"), list) else []
    if real(apeiron) not in served:
        return ("stale", "the service of the run directory %s does not serve this mirror" % run_dir)
    return ("held", runtime["pid"], "the runtime lock in %s" % run_dir)


# ---- the plan -----------------------------------------------------------------------------------------------------------------------------

def load_docs(path, stops):
    try:
        docs = read_json(path)
    except (OSError, ValueError) as err:
        stops.append("%s cannot be read as JSON: %s" % (path, err))
        return None
    if not isinstance(docs, list) or not all(isinstance(d, dict) and isinstance(d.get("@id"), str) for d in docs):
        stops.append("%s is not a list of documents with an @id" % path)
        return None
    return docs


def plan(proj, files, projections, stops):
    """Reads the legacy documents, checks them and builds every new file in memory -> a plan dict (None when something stops the run)."""
    default = proj["default"]
    docs, raws = {}, {}
    for name in LEGACY_FILES:
        if name in files:
            loaded = load_docs(files[name], stops)
            if loaded is not None:
                docs[name] = loaded
            raws[name] = files[name]
    main_folder_file = os.path.join(default["apeiron"], "FolderNode.jsonld")
    main = load_docs(main_folder_file, stops) if os.path.isfile(main_folder_file) else []
    if main is None:
        main = []
    if stops:
        return None

    where = {}
    for label, lst in [(n, docs.get(n, [])) for n in LEGACY_FILES] + [("main FolderNode.jsonld", main)]:
        for d in lst:
            if d["@id"] in where:
                stops.append("id defined twice: %s (in %s and in %s)" % (d["@id"], where[d["@id"]], label))
            where[d["@id"]] = label

    artifacts = docs.get("ArtifactNode.jsonld", [])
    folders = docs.get("FolderNode.jsonld", [])
    blocks = docs.get("BlockNode.jsonld", [])
    by_id = {d["@id"]: d for d in artifacts + folders + blocks + main}

    # the .threads folder and the folders below it
    below = [f for f in folders if f.get("path") == ".threads" or (isinstance(f.get("path"), str) and f["path"].startswith(THREADS_PREFIX))]
    for f in folders:
        if f not in below:
            stops.append("the folder %s has the path %r, which is not .threads or below it" % (f["@id"], f.get("path")))
    holder = [f for f in folders if f.get("path") == ".threads"]
    if len(holder) > 1:
        stops.append("%d folders have the path .threads: %s" % (len(holder), ", ".join(f["@id"] for f in holder)))
    if not holder and (artifacts or folders):
        stops.append("the threads graph has documents or folders and no folder with the path .threads")
    for f in below:
        extra = [k for k in f if k not in FOLDER_KEYS]
        if extra:
            stops.append("the folder %s has fields this script does not know: %s" % (f["@id"], ", ".join(extra)))
    folder_ids = {f["@id"] for f in below}

    # the documents: a path that begins with .threads/, a parent that is the .threads folder or one below it
    for a in artifacts:
        p = a.get("path")
        if not isinstance(p, str) or not p.startswith(THREADS_PREFIX) or len(p) == len(THREADS_PREFIX):
            stops.append("the thread document %s has the path %r, which does not begin with .threads/" % (a["@id"], p))
        if "tombstonedAt" not in a and a.get("parent") not in folder_ids:
            stops.append("the thread document %s has the parent %r, which is not the .threads folder or a folder below it" % (a["@id"], a.get("parent")))
    for f in below:
        if f.get("path") != ".threads" and f.get("parent") not in folder_ids:
            stops.append("the folder %s (%s) has the parent %r, which is not the .threads folder or a folder below it" % (f["@id"], f.get("path"), f.get("parent")))
    for f in below:
        listed = f.get("children", [])
        if not isinstance(listed, list) or len(set(listed)) != len(listed):
            stops.append("the folder %s has children that are not a list of distinct ids" % f["@id"])
            continue
        owned = {d["@id"] for d in artifacts + below if d.get("parent") == f["@id"]}
        if set(listed) != owned:
            stops.append("the folder %s (%s) lists children that are not exactly its documents and folders: listed only %s; owned only %s" % (
                f["@id"], f.get("path"), sorted(set(listed) - owned) or "none", sorted(owned - set(listed)) or "none"))
    # ids that name nothing
    for label, lst in (("ArtifactNode.jsonld", artifacts), ("BlockNode.jsonld", blocks), ("FolderNode.jsonld", below)):
        for d in lst:
            refs = list(d.get("children", [])) if isinstance(d.get("children", []), list) else []
            if isinstance(d.get("parent"), str) and not (label == "FolderNode.jsonld" and d.get("path") == ".threads"):
                refs.append(d["parent"])
            for ref in refs:
                if ref not in by_id:
                    stops.append("%s in %s names %s, which is defined in none of the files this script reads" % (d["@id"], label, ref))
    root_main = None
    if holder:
        h = holder[0]
        parent = h.get("parent")
        if parent is not None:
            root_main = next((d for d in main if d["@id"] == parent), None)
            if root_main is None:
                stops.append("the .threads folder %s names the parent %s, and no such folder is in %s" % (h["@id"], parent, main_folder_file))
    if stops:
        return None

    # the new files
    out = {"threads": {}, "views": {}}
    paths_rewritten = 0
    new_artifacts = []
    for a in artifacts:
        b = dict(a)
        b["path"] = a["path"][len(THREADS_PREFIX):]
        new_artifacts.append(b)
        paths_rewritten += 1
    new_folders = []
    for f in folders:
        if f.get("path") == ".threads":
            root = {"@id": f["@id"], "@type": f.get("@type", "FolderNode"), "title": "Artifacts", "path": ".", "root": True, "children": f.get("children", [])}
            new_folders.append(root)
        else:
            g = dict(f)
            g["path"] = f["path"][len(THREADS_PREFIX):]
            new_folders.append(g)
            paths_rewritten += 1
    if "ArtifactNode.jsonld" in docs:
        out["threads"]["ArtifactNode.jsonld"] = {"text": serialize(sorted(new_artifacts, key=lambda d: d["@id"])), "records": len(new_artifacts), "from": files["ArtifactNode.jsonld"]}
    if "FolderNode.jsonld" in docs:
        out["threads"]["FolderNode.jsonld"] = {"text": serialize(sorted(new_folders, key=lambda d: d["@id"])), "records": len(new_folders), "from": files["FolderNode.jsonld"]}
    if "BlockNode.jsonld" in docs:
        out["threads"]["BlockNode.jsonld"] = {"bytes": read_bytes(files["BlockNode.jsonld"]), "records": len(blocks), "from": files["BlockNode.jsonld"]}
    if VIEW_FILE in docs:
        out["views"][VIEW_FILE] = {"bytes": read_bytes(files[VIEW_FILE]), "records": len(docs[VIEW_FILE]), "from": files[VIEW_FILE]}

    # the root folder of the main graph
    main_new = None
    reformatted = False
    if holder:
        h_id = holder[0]["@id"]
        lists = [d for d in main if h_id in (d.get("children") or [])]
        if lists:
            raw = open(main_folder_file, encoding="utf-8", newline="").read()
            reformatted = raw != serialize(sorted(main, key=lambda d: d["@id"]))
            edited = []
            for d in main:
                if d in lists:
                    d = dict(d)
                    d["children"] = [c for c in d["children"] if c != h_id]
                edited.append(d)
            main_new = {"text": serialize(sorted(edited, key=lambda d: d["@id"])), "raw": raw, "path": main_folder_file, "records": len(main), "listed_by": [d["@id"] for d in lists]}
    return {"out": out, "main": main_new, "reformatted": reformatted, "paths_rewritten": paths_rewritten, "counts": {
        "artifacts": len(artifacts), "folders": len(folders), "blocks": len(blocks), "views": len(docs.get(VIEW_FILE, []))}}


# ---- applying -----------------------------------------------------------------------------------------------------------------------------

def tmp_name(path):
    return "%s.migrating-%d" % (path, os.getpid())


def made_dirs(path):
    """The directories that do not exist yet on the way to `path`, outermost first."""
    missing = []
    d = path
    while d and not os.path.isdir(d):
        missing.append(d)
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    return list(reversed(missing))


def write_new(path, data, undo):
    """Writes `data` (bytes) to `path` under a temporary name and renames it; registers the removal of what it made in `undo`; reads back and compares."""
    for d in made_dirs(os.path.dirname(path)):
        os.mkdir(d)
        undo.append(("rmdir", d))
    tmp = tmp_name(path)
    undo.append(("remove", tmp))
    with open(tmp, "wb") as h:
        h.write(data)
    os.replace(tmp, path)
    undo.pop()
    undo.append(("remove", path))
    if read_bytes(path) != data:
        raise OSError("%s was written and read back different" % path)


def copy_new(src, dst, undo):
    for d in made_dirs(os.path.dirname(dst)):
        os.mkdir(d)
        undo.append(("rmdir", d))
    tmp = tmp_name(dst)
    undo.append(("remove", tmp))
    shutil.copy2(src, tmp)
    os.replace(tmp, dst)
    undo.pop()
    undo.append(("remove", dst))
    if read_bytes(src) != read_bytes(dst):
        raise OSError("%s was copied and compared different from %s" % (dst, src))


def roll_back(undo):
    for entry in reversed(undo):
        kind, path = entry[0], entry[1]
        try:
            if kind == "remove":
                os.remove(path)
            elif kind == "rmdir":
                os.rmdir(path)
            elif kind == "restore":
                with open(tmp_name(path), "wb") as h:
                    h.write(entry[2])
                os.replace(tmp_name(path), path)
        except OSError:
            pass


def backup_target(proj, backup, path):
    here = os.path.normpath(path)
    rel = os.path.relpath(here, proj["dir"])
    if rel == ".." or rel.startswith(".." + os.sep):
        rel = os.path.join("mirror", os.path.relpath(here, os.path.dirname(proj["default"]["apeiron"])))
    return os.path.join(backup, rel)


def gitignore_update(proj):
    """-> (path, new text or None when it needs no change, the entries added)."""
    path = os.path.join(proj["dir"], ".gitignore")
    existing = open(path, encoding="utf-8", newline="").read() if os.path.exists(path) else None
    lines = set((existing or "").split("\n"))
    lines = {l[:-1] if l.endswith("\r") else l for l in lines}
    wanted = [e for e in GITIGNORE_ENTRIES if e == ".threads/" and proj["threads"].get("implicit") or e == ".views/" and proj["views"].get("implicit")]
    missing = [e for e in wanted if e not in lines]
    if (existing is not None and not missing) or (existing is None and not wanted):
        return path, None, []
    added = ([] if GITIGNORE_COMMENT in lines else [GITIGNORE_COMMENT]) + missing
    lead = "" if existing is None or existing == "" or existing.endswith("\n") else "\n"
    return path, "%s%s%s\n" % (existing or "", lead, "\n".join(added)), missing


def write_config(cfg):
    """Writes the config under a temporary name and renames it."""
    tmp = tmp_name(cfg["path"])
    with open(tmp, "w", encoding="utf-8", newline="") as h:
        h.write(cfg["text"])
    os.replace(tmp, cfg["path"])


def show(proj, path):
    p = os.path.normpath(path)
    rel = os.path.relpath(p, proj["dir"])
    return p if rel == ".." or rel.startswith(".." + os.sep) else rel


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
    project_id = None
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
        elif a == "--project-id":
            if i + 1 >= len(rest) or rest[i + 1].startswith("-"):
                raise Usage("--project-id takes an id")
            project_id = rest[i + 1]
            i += 1
        else:
            raise Usage("unknown argument %r" % a)
        i += 1
    if apply and dry:
        raise Usage("--apply and --dry are opposites; give one (without --apply the run is a dry run)")
    proj = read_project(project, project_id)
    if backup is not None:
        roots = [proj["dir"]] + [x for m in proj["mirrors"] for x in (m["apeiron"], m["artifacts"]) if x] + [x for g in (proj["threads"], proj["views"]) for x in (g["apeiron"], g["artifacts"]) if x]
        for r in roots:
            if inside(backup, r) or inside(r, backup):
                raise Usage("--backup %s must lie outside the project directory and every mirror (it meets %s)" % (backup, r))
        if os.path.exists(backup) and (not os.path.isdir(backup) or os.listdir(backup)):
            raise Usage("--backup %s must not exist or be an empty directory" % backup)

    stops = []
    files, projections, old_dirs = inventory(proj, stops)
    default = proj["default"]
    legacy = bool(files) or bool(projections)
    new_dirs = [g for g in (proj["threads"]["apeiron"], proj["threads"]["artifacts"], proj["views"]["apeiron"]) if g]
    in_the_way = [d for d in new_dirs if occupied(d)]

    print("project directory: %s (%s)" % (proj["dir"], proj["id"]))
    print("default mirror: %s (artifacts %s)" % (default["apeiron"], default["artifacts"] or "none"))
    print("threads graph: %s (artifacts %s)%s" % (proj["threads"]["apeiron"], proj["threads"]["artifacts"] or "none", " [implicit]" if proj["threads"].get("implicit") else ""))
    print("views graph: %s%s" % (proj["views"]["apeiron"], " [implicit]" if proj["views"].get("implicit") else ""))
    print("(applying)" if apply else "(dry run, nothing written)")

    cfg = proj["config"]
    if cfg is not None:
        print("config: %s is in the older form (\"graph\"); it becomes the current form, with projectId %s" % (CONFIG_NAME, proj["id"]))
    if not legacy and not stops and cfg is None:
        print("nothing to do: no file of the older layout is left in %s or %s" % (os.path.join(default["apeiron"], STATE), os.path.join(default["artifacts"] or "<no artifacts>", ".threads")))
        print("MIGRATION: nothing to do")
        return 0
    if legacy and in_the_way:
        stops.append("legacy files are present and %s exist and are not empty: already migrated or half migrated; nothing was changed" % ", ".join(in_the_way))

    built = plan(proj, files, projections, stops) if legacy and not stops else None
    notes = []
    standing = lock_standing(default["apeiron"])
    if standing[0] == "held":
        message = "a service is running on this project (pid %d, from %s); stop it first" % (standing[1], standing[2])
        if apply:
            stops.append(message)
        else:
            notes.append("NOTE: " + message + " (a dry run goes on; the apply refuses)")
    elif standing[0] == "stale":
        notes.append("NOTE: the lock %s is stale (%s) and is left alone" % (os.path.join(default["apeiron"], STATE, LOCK_NAME), standing[1]))
    if stops:
        print("STOP: %d condition(s) the script cannot decide; nothing was written" % len(stops))
        for s in stops:
            print("  -", s)
        return 2

    if built is None:   # a config in the older form and no file of the older layout: the config is all there is
        print("  rewrite  %s  projectId %s, graph becomes graphs" % (CONFIG_NAME, proj["id"]))
        if not apply:
            print("MIGRATION: dry run, nothing written (add --apply to do it%s)" % ("" if backup is not None else "; --backup <dir> keeps the old config"))
            return 0
        if backup is not None:
            dst = backup_target(proj, backup, cfg["path"])
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(cfg["path"], dst)
        write_config(cfg)
        print("MIGRATION: done")
        return 0

    # ---- the plan, as lines
    t_apeiron, v_apeiron, t_artifacts = proj["threads"]["apeiron"], proj["views"]["apeiron"], proj["threads"]["artifacts"]
    actions = []   # (verb, shown path, detail)
    for name, item in built["out"]["threads"].items():
        size = len(item["text"].encode("utf-8")) if "text" in item else len(item["bytes"])
        actions.append(("move" if "bytes" in item else "rewrite", show(proj, os.path.join(t_apeiron, name)),
                        "%d records, %d bytes%s (from %s)" % (item["records"], size, ", byte for byte" if "bytes" in item else ", paths without .threads/ and the root folder", show(proj, item["from"]))))
    for name, item in built["out"]["views"].items():
        actions.append(("move", show(proj, os.path.join(v_apeiron, name)), "%d records, %d bytes, byte for byte (from %s)" % (item["records"], len(item["bytes"]), show(proj, item["from"]))))
    top = os.path.join(default["artifacts"], ".threads") if default["artifacts"] else None
    if projections and t_artifacts is None:
        print("STOP: 1 condition(s) the script cannot decide; nothing was written\n  - the threads graph has no artifacts directory, and there are projections to move")
        return 2
    for rel, path in projections:
        actions.append(("move", show(proj, os.path.join(t_artifacts, rel)), "%d bytes, byte for byte (from %s)" % (os.path.getsize(path), show(proj, path))))
    main_new = built["main"]
    if main_new:
        actions.append(("rewrite", show(proj, main_new["path"]), "%d records, the .threads folder out of the children of %s%s" % (main_new["records"], ", ".join(main_new["listed_by"]), "; the file was not in the writer's form and is written in it" if built["reformatted"] else "")))
    if cfg is not None:
        actions.append(("rewrite", CONFIG_NAME, "projectId %s, graph becomes graphs" % proj["id"]))
    gpath, gtext, gadded = gitignore_update(proj)
    if gtext is not None:
        actions.append(("append" if os.path.exists(gpath) else "write", show(proj, gpath), "%s" % ", ".join(gadded)))
    for name, path in files.items():
        actions.append(("remove", show(proj, path), "%d bytes" % os.path.getsize(path)))
    for rel, path in projections:
        actions.append(("remove", show(proj, path), "%d bytes" % os.path.getsize(path)))
    if top and old_dirs:
        actions.append(("remove", show(proj, top), "the directory, when it is empty"))
    if backup is not None:
        to_back = list(files.values()) + [p for _, p in projections] + ([main_new["path"]] if main_new else []) + ([gpath] if gtext is not None and os.path.exists(gpath) else []) + ([cfg["path"]] if cfg is not None else [])
        actions.insert(0, ("backup", backup, "%d files, each under its path relative to the project directory" % len(to_back)))
    for verb, path, detail in actions:
        print("  %-8s %s  %s" % (verb, path, detail))
    c = built["counts"]
    print("counts: artifacts %d, folders %d, blocks %d, views %d; paths rewritten %d; projections moved %d" % (c["artifacts"], c["folders"], c["blocks"], c["views"], built["paths_rewritten"], len(projections)))
    for n in notes:
        print(n)
    if main_new is None:
        print("NOTE: no folder of %s lists the .threads folder: nothing to take out" % os.path.join(default["apeiron"], "FolderNode.jsonld"))
    if not apply:
        print("MIGRATION: dry run, nothing written (add --apply to do it%s)" % ("" if backup is not None else "; --backup <dir> keeps the old files"))
        return 0

    # ---- apply
    undo = []
    wrote = []
    try:
        if backup is not None:
            for path in to_back:
                dst = backup_target(proj, backup, path)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(path, dst)
            wrote.append("backup of %d files in %s" % (len(to_back), backup))
        if cfg is not None:
            undo.append(("restore", cfg["path"], cfg["old"]))
            write_config(cfg)
        for name, item in built["out"]["threads"].items():
            write_new(os.path.join(t_apeiron, name), item["text"].encode("utf-8") if "text" in item else item["bytes"], undo)
        for name, item in built["out"]["views"].items():
            write_new(os.path.join(v_apeiron, name), item["bytes"], undo)
        for rel, path in projections:
            copy_new(path, os.path.join(t_artifacts, rel), undo)
        if main_new:
            tmp = tmp_name(main_new["path"])
            undo.append(("remove", tmp))
            with open(tmp, "w", encoding="utf-8", newline="") as h:
                h.write(main_new["text"])
            os.replace(tmp, main_new["path"])
            undo.pop()
            undo.append(("restore", main_new["path"], main_new["raw"].encode("utf-8")))
        if gtext is not None:
            existed = os.path.exists(gpath)
            before = read_bytes(gpath) if existed else None
            tmp = tmp_name(gpath)
            undo.append(("remove", tmp))
            with open(tmp, "w", encoding="utf-8", newline="") as h:
                h.write(gtext)
            os.replace(tmp, gpath)
            undo.pop()
            undo.append(("restore", gpath, before) if existed else ("remove", gpath))
    except Exception as err:   # nothing of the older layout is removed yet: put the project back as it was
        roll_back(undo)
        print("MIGRATION: failed before any file of the older layout was removed: %s" % err)
        print("  what this run had made was removed and what it had rewritten was restored; every legacy file is as it was%s" % ("; the backup in %s stays" % backup if backup else ""))
        return 1
    removed = []
    try:
        for path in list(files.values()) + [p for _, p in projections]:
            os.remove(path)
            removed.append(path)
        for d in sorted(old_dirs, key=len, reverse=True):
            try:
                os.rmdir(d)
            except OSError:
                pass
    except OSError as err:
        print("MIGRATION: failed while removing the legacy files: %s" % err)
        print("  the new files are written and read back; removed so far: %d of %d; remove the rest by hand (the old files are in the backup if --backup was given), or run this script again after fixing the cause (it stops while a legacy file and a new folder stand together: remove the legacy files by hand)" % (len(removed), len(files) + len(projections)))
        return 1
    print("MIGRATION: done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
