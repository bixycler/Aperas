# Aperas

Aperas is a local-first knowledge graph for documentation that has to stay true: every claim is a
node in a graph, linked to the evidence it rests on, and the Markdown files you read are projections
that the graph regenerates, never the place a change is made. It is worked through a command-line tool,
`aperas`, a long-lived service that holds the graph in memory, and a small webapp; a set of skills
teaches an AI agent the same discipline. The graph is stored as JSON-LD files (the mirror) that are
meant to live in git.

Aperas is early and evolving. The release notes are in [`CHANGELOG.md`](CHANGELOG.md).

## AperasKG: the documentation and a live graph

[`AperasKG`](https://github.com/bixycler/AperasKG) is a separate repository with two roles. It is the
documentation of Aperas: the design, plan, issues, discussion and history of the project, written as
Markdown under its `artifacts/`. It is also an instance of the graph Aperas describes: its `Apeiron/`
is a mirror that the project's own service serves, so the documentation is read and edited with the
tool it documents. To start reading, open `artifacts/design/` (what is settled) and
`artifacts/planning/` (what is next).

The checkout's project, `aperas.config.json` at the root of the repository, names its `Apeiron/` and
`artifacts/` through the `AperasKG` entry in the repository, a symlink to `../AperasKG`, a directory
beside the checkout; see [A graph for the checkout](#a-graph-for-the-checkout).

## Where the engine is going

The engine is a JavaScript module that holds the graph in memory, behind a written interface, and
the shell (the mirror, the load and the flush) reaches it only through that interface. When better
performance is required, the plan is to rewrite the engine in Rust and load it into the service as a
native Node addon (NAPI-RS), not as WebAssembly, replacing the engine behind the same interface. No
date is set. The direction is under
[Directions](https://github.com/bixycler/AperasKG/blob/main/artifacts/planning/core.md#id/BlockNode:00DB0G1190001)
in the plan, the rules that keep the interface replaceable are in
[the engine's interface](https://github.com/bixycler/AperasKG/blob/main/artifacts/design/core.md#id/BlockNode:00DB164NTR001),
and why WebAssembly was left is in the
[history](https://github.com/bixycler/AperasKG/blob/main/artifacts/history/core.md#id/BlockNode:00DB0FZA6R001).

## Two ways to use it

- **Use the released package.** `npm install -g aperas`, then `aperas init` in an empty directory.
  See [`monorepo/packages/cli/README.md`](monorepo/packages/cli/README.md), the README that the package
  ships.
- **Work on Aperas from a checkout** (below): run the TypeScript source directly, run the tests, build
  the bundle.

## Upgrading from 0.2.x or 0.3.x

The mirror's format changed in 0.3.0, and the layout of a project and the stored form of links and paths
changed in 0.4.0. A graph written by 0.2.x or 0.3.x must be migrated once, with the scripts in
`monorepo/scripts/` and then `aperas migrate`, with the service stopped; the steps are in
[`CHANGELOG.md`](CHANGELOG.md).

## Prerequisites

- **Node.js** 22 or later, with npm. The package declares `"engines": { "node": ">=22" }`, and 22 is
  the only version the project is run on.
- **git**.
- **Python 3**, only for the scripts in `monorepo/scripts/` and for the suites that run them.

Tested with Node 22.22.1, npm 9.2.0 and Python 3.14.4 on Linux.

## Set up a checkout

```sh
git clone git@github.com:bixycler/Aperas.git      # or https://github.com/bixycler/Aperas.git
cd Aperas/monorepo
npm install
npm run aperas -- --help
npm run aperas -- --version      # aperas 0.4.0
```

`npm run aperas -- <verb> <args>` runs `packages/cli/src/aperas.ts` through `tsx`, so every edit to
`packages/core` or `packages/cli` is live on the next command. A service that is already running holds
the code it started with: pick up a change with `aperas service restart`.

### A graph for the checkout

The checkout is a project of its own: `aperas.config.json` at the root of the repository names one
graph, `AperasKG/Apeiron` and `AperasKG/artifacts`, through the repository's `AperasKG` entry, a symlink
to `../AperasKG`, which a fresh clone does not have. A command run from `Aperas/monorepo` (or from any
directory of the checkout) walks up to that config and finds the checkout's project there. To work on
Aperas with the project's own documentation, clone
[AperasKG](https://github.com/bixycler/AperasKG) beside the checkout (from `Aperas/monorepo`); the symlink
then leads to it:

```sh
git clone git@github.com:bixycler/AperasKG.git ../../AperasKG      # or https://github.com/bixycler/AperasKG.git
```

To start with an empty graph of your own instead, make a project directory anywhere and run `aperas init`
in it, through [the shim](#the-shim) below (or, without the shim, from `Aperas/monorepo` with `APERAS_CWD`
set to the new directory):

```sh
mkdir /path/to/my-project && cd /path/to/my-project
aperas init --name "My project"
# or, without the shim, from Aperas/monorepo:
APERAS_CWD=/path/to/my-project npm run aperas -- init --name "My project"
```

`aperas init` writes `aperas.config.json` (with the `projectId`, the `name`, the graph and, as hints,
`//httpPort`, `//runtimeDir` and `//threadSizeCap`: rename a key, dropping the `//`, to turn it on), an empty
`Apeiron/`, an `artifacts/` tree with the empty Coder and Grapher threads, and a `.gitignore` for
`Apeiron/.state/` and `artifacts/.threads/`. A project that will run beside another service needs its own
`httpPort` and, to keep its lock and socket apart, its own `runtimeDir`: turn those two hints on and
change the port. Without a graph, `aperas service start`, `restart` and `serve` create nothing: they refuse,
give the path they resolved and how they found it, and say to run `aperas init`. An installed `aperas` (the
package, not this checkout's source) does the same for every command that needs a graph, `service status` and
`service stop` included, when it finds no `aperas.config.json` above the caller's directory (`APERAS_CWD`,
else the working directory); so does a run from this checkout's source. `--version`, `--help`, `init`,
`skill install` and `identity` need no graph and run.

### The shim

So that a bare `aperas` runs the checkout's source from any directory, save these lines as
`~/.local/bin/aperas` (with the path of your own checkout), make the file executable and make sure
`~/.local/bin` is on your `PATH`:

```sh
#!/bin/sh
here=$(pwd)
cd /path/to/Aperas/monorepo && exec env -u LD_LIBRARY_PATH APERAS_CWD="${APERAS_CWD:-$here}" node_modules/.bin/tsx packages/cli/src/aperas.ts "$@"
```

```sh
mkdir -p ~/.local/bin
chmod +x ~/.local/bin/aperas
```

Each part has a job:

- `here=$(pwd)` and `cd /path/to/Aperas/monorepo`: `node_modules/.bin/tsx` and `packages/cli/src/aperas.ts` are
  relative paths into the workspace, so the shim stands in `monorepo/` before it runs them. The `cd` would hide
  the directory the shim was called from, so the shim records it first and hands it on as `APERAS_CWD`, set for
  that one exec only and never exported into your shell. An `APERAS_CWD` that you set yourself is kept. The CLI
  starts from that directory and walks up to the nearest `aperas.config.json`, so the command acts on the
  project of the directory it was called from, whichever that is, and `aperas init` can be run through the shim.
- `exec` replaces the shell with the node process, so stdin (`insert` and `update` read piped Markdown),
  signals and the exit status pass straight through.
- `env -u LD_LIBRARY_PATH` unsets `LD_LIBRARY_PATH` for the node process only. It matters on a host that exports
  a `LD_LIBRARY_PATH` of its own libraries, which makes node fail at start with an OpenSSL error.
- `"$@"` forwards every argument unchanged.

`npm run aperas -- <verb>` is the other way in, and it always starts in `monorepo/`: it does not read where it
was called from. To act on another directory, set `APERAS_CWD` by hand
(`APERAS_CWD=/path/to/my-project npm run aperas -- service status`).

### A first command

From `Aperas/monorepo`, in the checkout's project (for a project of your own, run the commands from its
directory and write the file under its `artifacts/`):

```sh
aperas service start
aperas service status       # ready, the pid, the port, the project id, the graphs and the code the service runs
printf '# Hello\n\nFirst paragraph.\n' > ../AperasKG/artifacts/hello.md
aperas track hello.md
aperas ingest
aperas tree hello.md
aperas serve
```

`track` registers the file, `ingest` parses it into blocks, `tree` prints them, and `serve` prints the
address of the webapp (`http://127.0.0.1:2736` by default). In a checkout the service serves the webapp
from `monorepo/packages/web/dist`, which `npm run build:web` (from `monorepo/`) builds; until then the
address answers 404.

## Where the graph is found

Every command that needs a graph starts from the caller's directory, which is `APERAS_CWD` when it is set
and not empty and the working directory otherwise, and walks up from there to the nearest
`aperas.config.json` (the nearest wins, so a nested project overrides its parent). There is no other way to
name a graph and no fallback: a command that finds no config refuses and says where it looked. The config
holds `projectId` (required, a domain name such as `aperas.prj`: it identifies the project and names the
default run directory `<projectId>-aperas-<uid>`), the optional `name` (the webapp's title; the `projectId`
when absent), `graphs` (the project's mirrors, each a record `{ "apeiron": ..., "artifacts": ... }` with its
paths relative to the config; a plain path with `Apeiron/` and `artifacts/` directly under it, or one record,
stands for a list of one), the optional `default`, the settings `httpPort`, `runtimeDir` and `threadSizeCap`
(the size past which a thread reports a warning). The id of a mirror's graph is the `graphId` of the
`aperas.graph.json` in its `Apeiron/` directory, and `tree` without one. A shim or a wrapper that changes
directory hands the caller's directory on as `APERAS_CWD` before it does (see [The shim](#the-shim)), so the
walk-up starts from where the caller was; a caller outside the project sets `APERAS_CWD` by hand.

The service binds to the graph it was started in for its whole life. To change graph, run
`aperas service restart` from the other graph's directory. The service exits by itself after 30 idle
minutes, flushing what it holds. When the walk-up finds no config, or the config names a mirror directory
that does not exist, `service start`, `restart` and `serve` refuse and say to run `aperas init`; when it finds no
config, so does every other command that needs a graph.

```sh
aperas service start      # a no-op if one is running
aperas service stop
aperas service restart
aperas service status     # look only: starts, stops and clears nothing
```

`aperas service status` prints a state word and its details; the exit status says which: `ready` 0,
`starting` 1 (a process lives and its lock says it is starting), `busy` 1 (a process lives and does not
answer), `stopped` 3. `--json` prints the same as one line. It also shows the fingerprint of the code
the service runs, and says when the code on disk is newer. `aperas --version` (or `-v`) prints the
version and does not touch the service.

## An isolated instance, for experiments

One service runs for each runtime directory (`$XDG_RUNTIME_DIR/<projectId>-aperas-<uid>`: its lock, socket and
token) and each HTTP port (default 2736). To try something without touching your real service, make a scratch
project, a directory with a config of its own, and give it a free port and a runtime directory of its own:

```sh
mkdir /path/to/scratch-project && cd /path/to/scratch-project
aperas init --project-id scratch.prj          # run from a directory with no config above it
# edit aperas.config.json: rename "//httpPort" to "httpPort" and give it a free port,
# and rename "//runtimeDir" to "runtimeDir"
APERAS_CWD=/path/to/scratch-project aperas service start
```

`APERAS_CWD` names the project for that one command. A command run without it reaches the project of the
directory it is run from: the scratch project from inside it or below it, and from anywhere else another project, or,
with no config above it, a refusal. From outside the scratch project, set `APERAS_CWD` on every command that talks to
the scratch service.

## Tests

From `monorepo/`:

```sh
npm run verify                        # the commit suite: run before a commit
npm run verify -- --suite essential   # a few seconds: run after every change
npm run verify -- --group links       # one group of test files
npm run verify -- --help              # the suites, their budgets and the groups
```

| suite | budget | for |
|---|---|---|
| `essential` | 5 s | after every change |
| `commit` | 60 s | before a commit (the default) |
| `models` | 30 s | when the engine, lookups, mirror or write layer change |
| `service` | 40 s | when the service, the lock, the settings or the handshake change |
| `tools` | 30 s | when the test runner changes |
| `cutover` | 40 s | when the cutover scripts, a service start or the migration scripts change |
| `differential` | 40 s | when `scripts/differential/` changes (needs the graph in `AperasKG` beside the checkout; see [its README](monorepo/scripts/differential/README.md)) |
| `demand` | none | everything above plus the corpus checks on a copy of the real mirror; on request only |

A test is a standalone `<name>.test.ts` file in a group directory under
`monorepo/packages/cli/src/tests/`, named in a suite under `suites/`.

## Build the package

```sh
npm run build:aperas
```

writes `monorepo/packages/cli/dist/`: one bundled `aperas.js`, the built webapp in `web/`, the skills,
`README.md`, `LICENSE`, `CHANGELOG.md` and a `package.json` for the package `aperas` (with its
`engines` and an explicit `files` list). That directory is what is published; `npm pack --dry-run` in
it lists what the package holds.

## Layout

```
monorepo/                    npm workspace (private; the published package is built from it)
  packages/core/             the engine (in memory) and the shell (the mirror, the load and the flush)
  packages/cli/              the aperas command, the service and the tests (src/tests/); build.mjs
  packages/web/              the webapp (SolidJS, Vite)
  scripts/                   one-time migration of the mirror, the cutover rehearsal and smoke
                             script (Python 3 and shell); differential/ compares two engines
                             (its README says how)
skills/                      the agent skills; aperas, its three roles and kg-doc-ingest are bundled
AperasKG                     symlink to ../AperasKG, the graph of this project (a separate repository)
CHANGELOG.md  LICENSE
```

## License

[The Unlicense](LICENSE): public domain.
