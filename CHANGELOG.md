# Changelog

What changed in each release of Aperas, for someone who knows the project. The version numbers are
those of the npm package `aperas` and of the workspace in this repository, which move together.

## Unreleased

- **`aperas project <path> --dry-run` prints exactly the bytes the write would**: it printed one newline more after a markdown that ends in a newline.
- **The default thread size cap is 1000 blocks** (it was 200): a thread warns on a write past it. A project that sets `threadSizeCap` in `aperas.config.json` is unchanged.

## 0.5.2 - 2026-12-17

Changes to the service, the client and the skills. There is no migration step and the protocol is still 5;
**restart the service after upgrading** to get the documentation routes.

### For a user of the package

- **The documentation is served by the service.** `GET /v1/openapi.yaml` answers the shipped `openapi.yaml`
  and `GET /v1/docs` the README of the package, both with no credential (the `Host` check of a TCP call still
  applies; any other method is 405). `/v1/openapi.json` is not added. The built copy of the service
  (`.built/current/`) ships the two files too.
- **A path of a projection is refused with the address that names it.** A command given a file under the
  `artifacts` folder of a graph (for example `.threads/artifacts/grapher.md`) used to answer "isn't a tracked
  artifact/folder path"; it now says "'<arg>' is a file of the projection of graph <graphId>; name it by its
  address: aperas://<graphId>/<path>", with `.threads/<path>` too for the threads graph. What resolved before
  resolves the same; the client sends its directory in the header `X-Aperas-Caller-Directory` for this, and a
  caller of the HTTP API with no such header gets the old message.
- **The help points to the HTTP API.** `aperas --help`, `aperas serve --help` and `aperas service --help` end
  with one line: "HTTP API: /v1 on the port of the service (httpPort, default 2736); docs at /v1/docs and the
  OpenAPI file at /v1/openapi.yaml, both with no credential; see the README." `aperas serve` also prints
  the docs URL (`http://127.0.0.1:<port>/v1/docs`) beside the webapp URL, from the port the service reports.
- **The skills are 4.15.0.** They tell an address from a path on disk side by side, and describe a project
  with several graphs: the pair `<apeiron>` and `<artifacts>` of each graph, `--graph <id>`, `default`, an
  explicit threads graph, and one `git add` for each graph written.
- **A move of a block to another graph carries its record.** `aperas insert <block> --after <anchor>` with an
  anchor in another graph than the block's used to leave the record in the source graph's `BlockNode.jsonld` and
  write only its id into the target's list, so the target graph could not be read alone. The block and everything
  beneath it and embedded in it now move to the graph of the new host with their ids: the record is in the
  target's file and gone from the source's, links by id into them still resolve, and the moved top block has the
  new host as its `parent`.
- **`--start-anyway` settles an id carried by two documents by the `parent`.** A flush writes the graph that
  receives a moved block before the graph that gives it, so a crash between the two writes leaves the record in
  both files and the start refuses that mirror. With `aperas service start --start-anyway` (and `aperas reload
  --start-anyway`) the load now keeps the copy whose `parent` names a container that lists it, and where several
  copies fit it keeps the one in the file modified last, which is the graph that received the record. The other
  copy goes to the side file (`<file>.rejected-<stamp>.json`), and the next flush rewrites its file without it.
  The file time chooses for the top block of the moved subtree only: every block beneath it is kept from the same
  graph as its top block, so a subtree is never split between two graphs. When the time chose, the start warns,
  naming the id: if the kept copy is in the graph the block was moved out of, the move is undone (a tool that
  rewrote the time of the source's file after the crash does this), and the copy that was dropped is in the side file.
  A repeated id where no copy fits, or where the files cannot be told apart, stays rejected on every copy, and so
  does every repeated id without the option.
- **A start no longer warns again and again of a move a crash cut early.** When the crash left the receiver's file
  of containers written and its file of blocks not, the receiver lists an id it holds no record of; the load drops
  the entry with a warning and leaves the id where it was. The load now marks that graph as changed, so the next
  flush rewrites its file without the entry and the warning does not return at the next start.

## 0.5.1 - 2026-12-17

Documentation and packaging only: no change to the service, the CLI or the API. There is no migration step
and no need to restart the service.

### For a user of the package

- **The HTTP API is documented.** The README of the package has a section "The HTTP API": the port (2736, set
  by `httpPort` or `APERAS_HTTP_PORT`), the secret (`APERAS_HTTP_SECRET` over `httpSecret`; with none set no
  Bearer credential is accepted), the bind (`APERAS_HTTP_BIND` over `httpBind` over `127.0.0.1`), the
  backend and browser scopes, the unix socket, a `curl` example and the error statuses.
- **`openapi.yaml` ships in the package**, at the package root beside the README. Its `servers` entry names
  the default port 2736, and its `bearer` scheme says how the secret is set.
- **The README says which copy of the binary to link.** `node_modules/aperas/bin/aperas` (also
  `node_modules/.bin/aperas`) is the copy to link or call; the one inside `node_modules/aperas-linux-x64/` has no
  Node CLI beside it and fails with "The Node CLI ... was not found".
- **The 0.5.0 entry says that the packages are published**: they are on npm; it said "not published yet".

## 0.5.0 - 2026-12-16

Changes since 0.4.0. There is no migration step: the stored shape of the mirror is still 2. **Stop the
service and start it again after upgrading**, because the handshake is protocol 5 and a client and a
service of different protocols refuse each other. The changes in default behaviour are the tombstone grace
window and the removal of the webapp's old `/api/*` routes.

### For a user of the package

- **An HTTP API, version 1**, under `/v1/projects/<id>`, on the unix socket and on TCP: a browser scope
  (a per-run token, 8 operations) and a backend scope (a Bearer secret), structured results, a `settings`
  operation, a `batch` route and a graph catalog. `monorepo/packages/cli/openapi.yaml` describes it. The webapp
  is a client of `/v1`; its old `/api/*` routes are gone.
- **On Linux x64 the package installs a Rust binary as `aperas`.** A command takes about 2 ms where the
  Node CLI takes about 150 ms, and it prints the same text byte for byte. The binary is in the package
  `aperas-linux-x64`, an optional dependency of `aperas` at its exact version, and `aperas`'s `postinstall`
  puts it in place of the command file `bin/aperas`. The binary serves the content verbs itself and runs
  `init`, `identity`, `skill install`, `service`, `serve` and `migrate` through Node, from the bundle in the
  package's `dist/`. **Linux x64 only**: on any other platform, and with `npm install --ignore-scripts`,
  the command stays a small Node launcher script that runs the whole Node CLI as before (nothing is lost
  but the speed). The packages are made by `npm run pack:release -- --out <dir>` from `monorepo/` and are
  published to npm.
- **`--graph <id>`** on the content verbs and on `flush` names the graph of a project that has several; the
  project-level routes of the API take the same optional `graph`.
- **Faster start and safer files for a large graph.** The service keeps a per-block cache of broken links,
  so the start sweep went from 2.7 s to 67 ms on the real mirror; `check-links --full` still sweeps
  everything. A `search` setting turns the search index on; off, it loads nothing. The mirror is written to a
  temporary file, synced and renamed, so a crash cannot leave a half-written file. The service's heap comes
  from the `heapMb` setting (`APERAS_HEAP_MB`), and its run directory and socket are owner-only.
- **`aperas revive <id> [--after <sibling>]`** brings a tombstoned block back with its own id. It refuses
  a live node, a tombstone host, a place out of range and a host in another graph. The links are
  re-derived from the text; a link that cannot be resolved is skipped and printed with its reason. The
  props and the order of the children are not restored.
- **A tombstone is kept for 24 hours before the sweep deletes it** (it was deleted at the next stop). The
  setting is `tombstoneGraceSeconds` (default 86,400; `0` deletes at once; env
  `APERAS_TOMBSTONE_GRACE_SECONDS`). `aperas service status` shows it as `tombstone window` and
  `aperas init` writes its hint in the config.
- **Faster writes.** The first 11-node insert went from 23.9 to 5.6 ms, the first write after a start from
  9.5 to 5.3 ms and a warm thread write from 3.2 to 1.4 ms (measured on a scratch copy). The service warms
  the insert and update path before it is ready, so the start is about 0.1 s longer. The flush writes
  only what changed.
- **Faster link checks.** The link sweep parses only the blocks that can hold a link: `check-links` went
  from 5.5 to 2.4 s and the sweep at start from 5.6 to 2.6 s. The check a write runs reads only what the
  write named and never repairs; a thread write went from 2.8 s to 0.17-0.46 s. `check-links` reports a
  dead id that a link backs once, among the dead ids.
- **Slug collisions are found by lookup, and refused in more places.** The guard looks up the holders of
  a name (the siblings, and an anchor index per graph) instead of deriving every path; an ordinary write
  went from 450 to about 150 ms. A collision is now also refused on a move into another parent, on a
  retype and on the blocks below a renamed heading.
- **A service account.** `aperas service status` shows the count, the total and the worst time of each
  operation, of the flush and of the passes over the whole graph (the op `perf`).
- **Performance logs** in `$XDG_CACHE_HOME/aperas/<projectId>/`: `perf-summary.jsonl` is always on (one
  line a minute, kept 90 days); `perf.jsonl` writes one line for each operation, with an `ids` field, and
  is off unless the `perfLog` setting or `APERAS_PERF_LOG` is set (10 MB, 5 files). `service.log` is
  unchanged.

### In the repository only

- **`aperas` is a small Rust program in a checkout.** The crate `packages/client` (about 1,000 lines) builds
  the binary `aperas`, which `npm run refresh:built` puts beside `aperas.js` in `.built/current/` and which
  is the one entry in a checkout. It talks to the service directly: a command takes about 2 ms, where the
  Node CLI takes about 150 ms, and it prints the same text byte for byte. The verbs it does not serve itself
  (`init`, `identity`, `skill install`, `service`, `serve`, `migrate`) it runs by starting Node as a child
  process. It takes the handshake facts from `aperas service status --client-identity`, cached against the
  service lock. The shim is gone; `aperas-src` is the command that runs the source.
- The service answers `render: true` with the ready-made lines of the Node CLI (`lines`, `errLines`,
  `exit`), built by `src/service/cliLines.ts`, which the Node CLI prints from as well; every graph-level
  operation has a project-level twin, `POST /v1/projects/<id>/<op>`, and a stray argument naming another
  graph is refused on the per-graph routes. The handshake is `GET .../ping` and `POST .../handshake`
  (`PROTOCOL` 5; 4 was the structured results).
- New test suites `graphops`, `client`, `compare` and `caches`, and `npm run verify` now runs `commit`,
  `graphops`, `processes`, `caches` and `client`. `compare` (`npm run verify -- --suite compare`) holds the
  write verbs and their prompts against the Node CLI byte for byte, with the accepted differences as pairs.
- `monorepo/bench/scale/` holds the scale survey: a synthetic graph generator, a project maker, a heap probe
  and measurement scripts; they refuse a RAM-backed directory.
- Skills 4.11.0: `aperas flush` once before `git add`, before a `grep` of the mirror and at the end of a turn;
  reload the skills after a compaction; `md_to_html.py` renders a projected document.
- Skills 4.12.0: the bare `aperas` described as the Rust binary and `aperas-src` as the source, the five
  suites of `npm run verify`.
- The test suite `service` is split into `service` and `servicestate`, both in `demand`; new tests for
  `revive`, the grace window, the performance work, the link filter, the write check, the slug guard, the
  anchor index and the service account and logs.
- The test runner gives each run its own `XDG_CACHE_HOME`.
- `bindScratchProject` refuses a scratch run that would reach the real service.
- Skills 4.10.0: a warning that `update --text-only` prepends overflow raw, `revive` in the Prune step,
  and `skill_drift.py` also reading `aperas/references/`; `check-links` is the grapher's net at the
  finishing turn, the write check is the primary check, and no finding is the pass.

## 0.4.0 - 2026-12-09

This release changes how a project is found and configured, what a client and the service must agree
on, where the threads and views of a project are kept, and how the mirror stores links and paths. **A
project of 0.3.x or 0.2.x must be upgraded once, in the order given below, and the service must be
stopped first.** Nothing in 0.4.0 reads the old layout or the old stored form, and the service refuses to
start on them.

### Upgrading

**Stop the service before upgrading** (`aperas service stop` with the old `aperas`): the default run
directory moved, so a service of 0.3.0 and one of 0.4.0 no longer share a lock, and a client of 0.4.0
refuses a service of older code.

From 0.3.x, for a project with the old layout (its threads and views in `Apeiron/.state/`):

1. Fetch the one file `monorepo/scripts/migrate-project-graphs.py` of the repository
   (<https://github.com/bixycler/Aperas>); the package does not ship it (Python 3, standard library only).
2. `python3 migrate-project-graphs.py <project-dir>` is a dry run that prints what it would do and
   changes nothing; read any `STOP:` line before going on.
3. `python3 migrate-project-graphs.py <project-dir> --apply --backup <dir>`, with a directory that is
   absent or empty and outside the project, keeps a copy of every file it removes or rewrites. A second
   run prints `MIGRATION: nothing to do`. If old files remain beside the new directories the service
   starts and logs a WARNING that names them; remove them by hand.
4. `aperas migrate`, a dry run, then `aperas migrate --apply --backup <dir>` once (a new or empty
   directory outside the project). It brings the mirror to stored shape 2.
5. `aperas service start`.

Until step 3 is applied, `service start`, `restart` and `serve` refuse with `REFUSING TO START` and name
the script; until step 4 is applied they refuse and name `aperas migrate`.

From 0.2.x (a mirror of the Oxigraph era, a config with the single key `graph`): stop the service; run
`migrate-mirror.py` on the graph root, a dry run first, then `verify-migration.py` (the steps are those of
0.3.0 below); run `migrate-project-graphs.py <project-dir>` (with `--project-id <id>` where the config has
no `projectId` and the id made from its `name` is not the one wanted), which also writes `projectId` and
`graphs` into the old config; run `aperas migrate --apply --backup <dir>`; then start the new service.
The two scripts are files fetched by URL, as above, and each is a dry run until it is told to apply.

`aperas migrate` converts the stored text of every graph of the project, keeps the ids of the links, drops
the stored `path` of artifacts and folders, writes `formerParent` on a tombstoned artifact or folder where
it can be derived, reports a parentless artifact and the links between graphs, and stamps `storedShape` 2
on each mirror. Run again it says there is nothing to do. A mirror stamped 1 by an earlier build is brought
to 2 by the same run.

### Breaking changes

- **The config is required and is the only way to name a graph.** `aperas.config.json` must exist in the
  project and list the mirrors in `graphs` (the key was `graph`; the old key is refused with a message that
  names the rename). `projectId` is required, in the syntax of a domain name; `name` is free text for the
  UI. `default` names the default graph by its id (`tree` for a mirror that defines none). The id of a
  mirror is the `graphId` of the file `aperas.graph.json` in its `apeiron` directory, and `tree` without one.
- **`APERAS_APEIRON_ROOT`, `APERAS_ARTIFACTS_ROOT` and `APERAS_GRAPH_NAME` are retired.** A command starts
  from the caller's directory (`APERAS_CWD` when set, else the working directory) and walks up to the
  nearest `aperas.config.json`. With none found, every command that needs a graph refuses and names the
  directory where the search began; there is no fallback to `../AperasKG`. A caller outside the project
  sets `APERAS_CWD`.
- **The default run directory is `<projectId>-aperas-<uid>`** (it was `aperas` and `aperas-<uid>`).
- **The threads and views of a project moved** out of `Apeiron/.state/` into `.threads/` and `.views/` of
  the project, graphs of their own, `threads.<projectId>` and `views.<projectId>`. `Apeiron/.state/` keeps
  only the mirror lock. The stored path of a thread document loses its `.threads/` prefix: `.threads/coder.md`
  is the alias of `aperas://threads.<projectId>/coder.md`, and `aperas project .threads/<doc>` writes
  `.threads/artifacts/<doc>`. The old table of persistence settings, `graphs`, is gone; the flush interval is
  the `flushIntervalMs` of a mirror record.
- **The wire protocol is 3 and the handshake is strict.** The identity of the client and of the service, the
  lock and the ping carry the project's identity (its `projectId` and the real pairs of its graphs), the
  stored shape of the mirrors (`storedShape`, 2 in this release) and the set of operations of the service.
  A client and a service that differ in any of them refuse each other with a message that says which and
  how to restart, so a client of 0.4.0 refuses a service of older code, and nobody meets "unknown op" from
  an old service. The service refuses to start on a mirror of another stored shape.
- **Links are stored as `[title](aperas://id/<ID>)`**, with the full `Kind:snowflake` id. `show --text`,
  `tree`, `unfold` and `backlinks --text` print that form, so a script that reads stored text and expects
  a relative path and a `#id/` fragment breaks. `insert` and `update` convert a slug-path link, an
  `aperas://<graph id>/<path>` link and a compatible link to it, so the text read back is not the text
  written; a reference to a target that does not exist yet is stored at once as the id of a placeholder.
  A projection writes each reference as a compatible link from the target's current location.
- **An artifact and a folder store no `path`**: it is derived from the tree.
- **The shim and the wrapper record the caller's directory** before they change directory and hand it on as
  `APERAS_CWD`, for that exec only. A shim written for 0.3.0 binds every command to the checkout's own
  project; rewrite it with the new text.

### New

- **`aperas migrate [--apply] [--backup <dir>]`** (above).
- **`aperas init`** takes `--project-id`, derives the id from `--name` or the name of the directory, and
  refuses before it writes anything when no valid id results. It makes the thread documents `coder.md` and
  `grapher.md` in `.threads/`, writes the three settings as `//` hints in the config (rename a key, dropping
  the `//`, to turn it on), writes a `.gitignore` (`.threads/`, `.views/` and `Apeiron/.state/`, merged line
  by line into an existing file) and ends on a line that names the project, its id and the config. It can be
  run through the shim.
- **`aperas skill install`** installs into the project root, the directory of the nearest config found
  from the caller's directory (else the directory it is run in), so it can be run from a subdirectory, and
  prints a first line that says which directory and how it was found.
- **Several content mirrors.** The service serves each mirror of `graphs`, loaded, dumped and locked on its
  own. An operation that names a node by its id works on a node of any of them; one that takes a path, the
  root folder or the projection works on the default graph and the threads graph only and is refused for
  another mirror as not designed yet. A mirror may have any valid graph id.
- **`aperas service status`** shows the config found, the project id, one `graph:` line for each graph, the
  settings with their source (the config, the environment or the default), the code fingerprint, every field
  of the lock, and one block for each graph with its mirror lock. `--json` adds `lock`, `lockPath` and
  `mirrorLocks`.
- **The mirror lock** holds the run directory only (`{ "runDir": … }`), written beside every mirror the
  service serves at `<apeiron>/.state/service.lock` and cleared at shutdown; the pid, the version, the
  ports and the real roots are read from the runtime lock of that run directory. A stale lock is written
  over with a line in the log, and a second service on a held mirror is refused naming the holder's pid and
  run directory.
- **A built copy of the service, for a checkout.** `npm run refresh:built` (from `monorepo/`) builds the
  bundle, the webapp, the skills and the agent definitions into `monorepo/.built/` and swaps it in only
  after a smoke test passes, so a build that fails changes nothing; the bare `aperas` of a checkout runs that
  copy. A change reaches a running service by the refresh and a restart. The published package is unchanged
  by it.
- **`check-links`** verifies the id of every reference, flags a non-id form left after the migration, and
  reports a placeholder that nothing replaces.
- `service start`, `restart` and `serve` refuse when the `apeiron` directory of a mirror that the config
  names is missing; a client verb has no such check and ends on "No ApeironNgn service running".

### Known limits

- A path-based operation (a path argument, the root folder, the projection) on a mirror other than the
  default graph and the threads graph is refused as not designed yet.
- The layout script is a file fetched by URL and is not shipped in the package.

## 0.3.0 - 2026-10-24

Aperas now runs on a new in-memory engine, written for its own data model, in place of the Oxigraph
triple store. The commands, the graph and the Markdown projections are the same. The service starts
sooner, holds less memory and answers commands faster, and the mirror on disk (the `Apeiron/` JSON-LD
files) has a new format that an existing graph must be migrated to once.

### Upgrading from 0.2.x: migrate the mirror once

The migration is one way. 0.2.x cannot read a migrated mirror, and 0.3.0 refuses an unmigrated one
(the service will not start; the refusal names at most 20 of the ids it refused and their count, and
`service.log` holds the full list). The previous engine stays on the `oxigraph` branch of this
repository, for reading and for a rollback to a backup of the mirror.

Two Python 3 scripts in `monorepo/scripts/` do it, with no dependency beyond the standard library and
`git`:

```sh
aperas service stop
git -C <graph-root> status                      # clean: the committed mirror is the baseline
python3 monorepo/scripts/migrate-mirror.py <graph-root> --dry   # counts only, writes nothing
python3 monorepo/scripts/migrate-mirror.py <graph-root>         # migrates in place
python3 monorepo/scripts/verify-migration.py <graph-root>       # ends "UNEXPECTED differences: 0"
aperas service start
```

Run the verifier before the service is started on the migrated mirror: it compares the working tree
with `HEAD`, and the first start prunes tombstones that the migration leaves, which the verifier would
then report. Both scripts read and write only `Apeiron/*.jsonld` and `Apeiron/.state/*.jsonld`, and
the graph root is a required first argument: a first argument that starts with `-` (`--help` among
them) or is not a directory that holds `Apeiron/` is a usage error,
with exit status 2 and nothing read or written. The migration stops without writing when it meets
something its rules cannot decide.

The migration makes six changes: a link loses its stored `predicate`; a removed (tombstoned) node
loses its content and leaves the list of its container; the `unfolds` entries of a view that name
nothing are dropped; an artifact loses its `type`; and two changes that name documents of this
project's own graph (the six `README.md` artifacts and one profile). The scripts' default is the
four general changes (`--rules 1256`), which is what any other graph needs. `--rules 123456` runs all
six and is for this project's own graph; give the migration and the verifier the same `--rules`.

### New

- **`aperas --version`** (and `-v`) prints `aperas <version>`, read from the package's `package.json`,
  and exits 0 without starting or reaching the service.
- **`aperas service status`** says whether the service is running, and starts, stops and clears
  nothing. It prints one state word, then the pid, the uptime, the HTTP port, the two roots, the run
  directory, the version and the fingerprint of the code the service runs. The states and exit codes:
  `ready` (the process lives and answers a ping) 0; `starting` (the lock says so and its process
  lives) 1; `busy` (the process lives and does not answer) 1; `stopped` (no lock, or the lock of a
  process that is gone, which is reported and left in place) 3. `--json` prints the same as one line
  of JSON. When the running service holds older code than the source now on disk, the line for the
  code fingerprint says so and gives `aperas service restart`; every command already prints that
  note when it meets such a service.
- **Tools for a comparison with the previous engine.** `monorepo/scripts/differential/` holds a
  harness that runs one list of commands on a service of each engine, a comparer that explains every
  difference between their answers and their graphs, and a script of 311 commands on a small corpus;
  its README gives the recipe for using it against the `oxigraph` branch. The test runner has seven
  suites, `essential`, `commit`, `models`, `service`, `tools`, `cutover` and `differential`, and `demand` on
  request; `npm run verify -- --help` lists them.

### Changed

- **The engine.** The graph is held in memory as records with typed fields and ports, validated by one
  schema, and written to the mirror by a dump at each flush. Oxigraph is no longer a dependency: the
  published package has no runtime dependency at all.
- **Speed and memory**, measured against the previous engine on copies of this project's own mirror
  (about 13,000 blocks): the service answers its first ping about 5.8 s after `aperas service start`,
  where the previous one answered about 20 s after its start; it holds 297 MB at the first ping against
  637 MB; and a run of 285 commands takes about a third of the time (282 s against 918 s). Loading the
  mirror takes 0.4 to 0.5 s against 10 to 11 s, and neither engine's memory grows without levelling
  off over repeated reloads.
- **A removed node is gone from its container.** `tree` and `unfold` show nothing in place of a removed
  child, even with `--tombstoned`; the removed node itself is still reached by its id (`tree <id>
  --tombstoned`) until the next start, reload or stop prunes it. A path that is tracked again after its
  artifact was removed gets a new artifact with new ids.
- **A refused command leaves nothing behind.** An `insert` whose anchor is not a child of the parent used
  to fail after its body was written, leaving one parentless block for each top-level block of the body;
  it is now refused before anything is written, and so is a move of a node into its own subtree.
- **Order.** Listings (profiles, views, `backlinks`, `check-links`, `track --reverse`) are sorted by id,
  and the links of a block are listed by their position in its text.
- `aperas show` prints a block's links in id order, as the mirror stores them.
- **A link in an inserted body is stored.** A path-based wikilink (a relative link with no `#id/`,
  such as `[x](../design/y.md)`) in the body that `aperas insert` writes is now resolved and stored as
  a link, as `ingest` and `update` always did; before, the inserted block kept the text and no stored
  link, and `check-links` reported the difference. A link to a title that has no node
  (`[[NotYetThere]]`) now creates a placeholder node in `insert` too, so that the three commands agree;
  `insert` used to leave it dangling.

### The service

- The lock reads `starting` until the service answers a ping, and `ready` only then. A start that
  fails says why at once, from `service.log`, where it used to report "did not become ready in time"
  after five seconds.
- `aperas service start` waits up to 180 s for a service that is starting (`APERAS_READY_TIMEOUT_MS`
  overrides it), and a second `service start` joins the start under way instead of beginning another.
  A lock whose process is alive is a running service, however busy; only a dead process's lock is
  cleared.
- **No graph, no service.** `aperas service start`, `restart` and `serve` refuse, before they create
  or stop anything, when the graph root they resolve is not a directory (no `aperas.config.json`
  above the current directory and no root variable, or a configuration that names a missing
  directory). The message gives the path, how it was found, and says to run `aperas init`. An
  installed package used to bind a service to a path four directories above its own install.
- The HTTP port is bound before the service marks itself ready. A port in use ends the start, with the
  reason in `service.log` and in the text of the command, and exit status 1.
- **The load rule.** The service starts only if it read the whole mirror. An id carried by more than
  one document, or a document the engine refused, stops the start (or a `reload`). The message of the
  command names at most 20 of the ids and their count; `service.log` names all the files and the ids.
  `--start-anyway` on `service start`, `service restart` and `reload` accepts the
  load: the service works on the unaffected parts, and copies each document it skipped to
  `<file>.rejected-<UTC stamp>.json` next to its file before anything can be flushed over it.
- A character split between two chunks of a message on the service's socket was decoded as U+FFFD, in
  the client's reading of a response and in the service's reading of a request, and could be stored in
  the graph. Both sides now decode the stream whole.
- Each of the three graphs of the shell (the content, the thread-scoped nodes and the views) is flushed
  on its own interval, and a write to a thread node alone now reaches `Apeiron/.state/`.

### Packaging

- The package declares `engines` (`node` >=22, the only version it is run on) and lists its `files`
  (`aperas.js`, `web`, `skills`, `README.md`, `LICENSE`, `CHANGELOG.md`), so it ships this changelog
  and no compiled Python from the skills. It also carries `repository`, `homepage` and `bugs`. The
  build fails if a name of `files` is missing.
- The dependencies of the webapp were updated for security advisories: `dompurify`, `mermaid`,
  `lodash-es`, `solid-js` and `vite` (and `seroval` and `source-map-js` with them). `npm audit` now
  reports three low advisories, on `katex` and `remark-math` (with `micromark-extension-math`), which
  wait for upstream: the fix is a major step or a downgrade.

### Removed

- The verbs `aperas link` and `aperas unlink` (manual links; links are the wikilinks of the text) and
  `aperas migrate-frontmatter`.

### Known limits and open issues

- `aperas insert <block> --after <artifact>` (a move with no body) takes the block out of its document
  into the artifact's folder without a refusal. It is allowed by the schema and kept open for a
  decision.
- The link-integrity check is slow on a large graph: about 4 s of a 4.4 s load, dump and check cycle,
  and about 3.6 s of the start (the service is busy but not yet ready during that time).
- The folder scan skips every name that starts with a dot, so `ingest` builds no folder for
  `.threads/` and a thread artifact ingested into a new graph is reached by its id and not by its path.
- A relative-path link in the `description` of a folder is not stored: `./x.md` resolves as a sibling
  of the folder, and what such a link should mean is undecided.
- The webapp's build holds two copies of `katex` (two chunks of about 259 kB each): the app's own,
  0.16, which carries the three low advisories, and the one that `mermaid` brings, 0.18. Moving the
  app to 0.18 is a major step and was not made.
- The cost of a write on a working service (one `insert` keeps the service busy for a moment around
  it) is an open issue.
- A long run of the new engine on a real graph over days has not been measured; the figures above are
  from scripted runs and from the start of the service.
- `npm run verify` runs the `commit` suite (1,077 tests in 68 files, about 30 s of its 60 s budget).
  The other suites are `essential`, `models`, `service`, `tools`, `cutover`, `differential` and `demand`
  (`npm run verify -- --help` lists them with their budgets). The `differential` suite needs a graph in
  the `AperasKG` directory beside the checkout, and `demand` a copy of this project's own mirror.
