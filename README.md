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

- **Use the released package.** `npm install -g aperas`, then `aperas init` in an empty directory. On
  Linux x64 the command `aperas` is a Rust binary (about 2 ms a command); on any other platform it is the
  Node CLI (about 150 ms). See [`monorepo/packages/cli/README.md`](monorepo/packages/cli/README.md), the README that the package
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
- **Rust** (`cargo`), to build the client binary `aperas` of a checkout (the package on Linux x64 ships it built).
- **Python 3**, only for the scripts in `monorepo/scripts/` and for the suites that run them.

Tested with Node 22.22.1, npm 9.2.0 and Python 3.14.4 on Linux.

## Set up a checkout

```sh
git clone git@github.com:bixycler/Aperas.git      # or https://github.com/bixycler/Aperas.git
cd Aperas/monorepo
npm install
npm run aperas -- --help
npm run aperas -- --version      # aperas 0.5.2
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
in it, through [the two commands](#the-two-commands) below (or, without them, from `Aperas/monorepo` with
`APERAS_CWD` set to the new directory):

```sh
mkdir /path/to/my-project && cd /path/to/my-project
aperas init --name "My project"
# or, without the commands, from Aperas/monorepo:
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

### The two commands

A checkout has two commands, both of which keep the caller's directory in `APERAS_CWD` and so act on the
project of the directory they were called from.

- **`aperas`** is the Rust binary of `monorepo/packages/client`. It talks to the service that runs the built
  copy of the code (`monorepo/.built/current/`), so a command takes about 2 ms. It needs `cargo`. From
  `monorepo/`, `npm run refresh:built` builds the bundle, the webapp and the binary into `.built/current/`,
  and a symbolic link puts the binary on your `PATH`:

  ```sh
  mkdir -p ~/.local/bin
  ln -s /path/to/Aperas/monorepo/.built/current/aperas ~/.local/bin/aperas
  ```

  The binary looks for `aperas.js` beside the path it runs from, links followed, then in `../dist/` of that
  directory (the layout of the npm package). It serves the content verbs
  itself and runs `init`, `identity`, `skill install`, `service`, `serve` and `migrate` through Node.
- **`aperas-src`** runs the checkout's source (`packages/cli/src/aperas.ts` through `tsx`), so every edit is
  live on the next command. Save these lines as `~/.local/bin/aperas-src` (with the path of your own
  checkout) and make the file executable:

  ```sh
  #!/bin/sh
  here=$(pwd)
  cd /path/to/Aperas/monorepo && exec env -u LD_LIBRARY_PATH APERAS_CWD="${APERAS_CWD:-$here}" node_modules/.bin/tsx packages/cli/src/aperas.ts "$@"
  ```

  `here=$(pwd)` records the directory it was called from before the `cd` into `monorepo/`, where the relative
  paths to `tsx` and the source hold, and hands it on as `APERAS_CWD`, set for that one exec only (an
  `APERAS_CWD` that you set yourself is kept). `exec` replaces the shell with the node process, so stdin,
  signals and the exit status pass through. `env -u LD_LIBRARY_PATH` matters on a host that exports a
  `LD_LIBRARY_PATH` of its own libraries, which makes node fail at start with an OpenSSL error.

`npm run aperas -- <verb>` is the other way in to the source, and it always starts in `monorepo/`: it does not
read where it was called from. To act on another directory, set `APERAS_CWD` by hand
(`APERAS_CWD=/path/to/my-project npm run aperas -- service status`). A change reaches the service only by
`npm run refresh:built` and a restart of the service.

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

The service also answers an HTTP API, version 1, with a Bearer secret for scripts and a unix socket; the
section "The HTTP API" of `monorepo/packages/cli/README.md` (shipped as the README of the package) gives the
port, the secret, the bind and the scopes, and `monorepo/packages/cli/openapi.yaml` describes every route.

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
`aperas.graph.json` in its `Apeiron/` directory, and `tree` without one. A wrapper that changes
directory hands the caller's directory on as `APERAS_CWD` before it does (see [The two commands](#the-two-commands)), so the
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
npm run verify                        # the commit, graphops, processes, caches and client suites in turn: run before a commit
npm run verify -- --suite essential   # a few seconds: run after every change
npm run verify -- --group links       # one group of test files
npm run verify -- --help              # the suites, their budgets and the groups
```

| suite | budget | for |
|---|---|---|
| `essential` | 5 s | after every change |
| `commit` | 60 s | before a commit (the default) |
| `models` | 30 s | when the engine, lookups, mirror or write layer change |
| `graphops` | 60 s | with `commit`, before a commit: what the commands do to the graph |
| `processes` | 30 s | with `commit`: `init`, the no-graph answers and how a command starts |
| `caches` | 25 s | when the caches or the search option of the service change |
| `client` | 60 s | when the Rust client changes: `cargo build` and `cargo test`, and the client against a live service |
| `compare` | 120 s | when the client or a printed line changes: the client against the Node CLI, byte for byte |
| `service` | 29 s | when the start, the stop, the restart or the settings of the service change |
| `servicestate` | 26 s | when the status, the locks or the start of the service change |
| `tools` | 30 s | when the test runner changes |
| `cutover` | 40 s | when the cutover scripts, a service start or the migration scripts change |
| `differential` | 40 s | when `scripts/differential/` changes (needs the graph in `AperasKG` beside the checkout; see [its README](monorepo/scripts/differential/README.md)) |
| `release` | 90 s | when the packaging, the launcher or the postinstall changes: the tarballs packed, installed into scratch prefixes and run |
| `demand` | none | everything above plus the corpus checks on a copy of the real mirror; on request only |

A test is a standalone `<name>.test.ts` file in a group directory under
`monorepo/packages/cli/src/tests/`, named in a suite under `suites/`.

## Build the package

```sh
npm run build:aperas
```

writes `monorepo/packages/cli/dist/`, the payload of the package `aperas`: one bundled `aperas.js`, the
built webapp in `web/`, the skills and agent definitions, `README.md`, `LICENSE` and `CHANGELOG.md`. The
packages themselves are made from `monorepo/` by

```sh
npm run pack:release -- --out <directory>
```

which builds the client binary (`cargo build --release`), builds the payload again, and writes two
tarballs and publishes nothing: `aperas-linux-x64-<version>.tgz` (the binary only; `os` linux, `cpu` x64) and
`aperas-<version>.tgz` (a launcher script `bin/aperas`, `install.js`, the payload in `dist/` and the
documents; the launcher runs the Node CLI, and the `postinstall` replaces it with the binary of the platform
package when that is installed). It fails when the versions of the packages and of the crate differ. Linux
x64 is the only platform with a package; the platforms are listed in `monorepo/packages/cli/buildPlan.mjs`.
`npm run verify -- --suite release` packs, installs both tarballs into a scratch prefix and runs them.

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
