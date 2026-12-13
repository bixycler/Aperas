# The scale bench

Builds synthetic Aperas projects of a stated size and measures what a service does with them: start, load, startup sweep, resident memory and heap, reads, writes with and without `--flush`, `project`, `check-links` and `reload`. It is how the limits of the in-memory engine were found (the heap near 100 MB of text, the 512 MiB string near 205 MB of text in one graph, memory about 14 MB per MB of text).

It is a bench, not a test: no suite of `npm run verify` names it, and it takes minutes at its larger sizes.

## What is here

| File | What it does |
|---|---|
| `gengraph.py` | Writes one seeded synthetic graph (`ArtifactNode`, `BlockNode`, `FolderNode` `.jsonld` and `aperas.graph.json`) in the engine's own mirror format; deterministic, a streaming writer (10 MB of text in about 2 s, 300 MB in about 17 s), Python 3 with no library. |
| `mkproject.py` | Builds a whole scratch project: `aperas init` (through `aperas-src`), N generated graphs, a generated threads graph, and a config with its own port and run directory. |
| `measure.py` | Starts a scratch service on that project, runs the checks, stops it and prints one JSON object. |
| `heapprobe.cjs` | A preload (`NODE_OPTIONS=--require`) that `measure.py` gives the scratch service only: samples memory every second. |
| `shape.py` | Prints the shape of a graph directory (blocks by kind, text length, blocks per artifact, depth, links, props); how the generator was calibrated. |
| `summary.py` | Prints the main fields of a `measure.py` result. |
| `guard.ts`, `common.py` | The guard and the disk check below. |

## How to run it

From `monorepo/`, with a directory on a disk (see below):

```bash
python3 bench/scale/mkproject.py /var/tmp/scale-30 --graphs 1 --text-mb 30 --port 52999
python3 bench/scale/measure.py /var/tmp/scale-30 > /var/tmp/scale-30.json   # add --heap-mb N to set APERAS_HEAP_MB for the scratch service
python3 bench/scale/summary.py /var/tmp/scale-30.json
```

`--graphs N --text-mb M` makes N graphs of M MB of text each (a project of 30 graphs of 10 MB is `--graphs 30 --text-mb 10`); `--thread-mb T` sizes the threads graph (default 5.6 MB, as the real one). `measure.py` takes `--aperas aperas-src` to measure the source instead of the built copy, `--limit-s` for the longest wait on a start, `--minfree-mb` for the memory a watchdog keeps free (it kills the scratch service below it), `--skip-ops` to stop after the start, and `--real-cwd <project>` to read the real service's status before and after (it is read, never touched).

Sizes are megabytes of block text (the `text` fields); the mirror on disk is about 2.5 to 2.7 times that, and a project in memory about 150 MB plus 14 MB per MB of text. The sizes the survey ran: 10, 30, 60, 100 and 150 MB in one graph, and 1, 3, 10 and 30 graphs of 10 MB.

## The synthetic mirrors go to a disk

Never to a RAM-backed directory: the scratchpad of an agent session and `/tmp` or `/run` on many systems are a `tmpfs`, whose files count against the memory the bench measures. Both drivers read the file system type of their directory and refuse `tmpfs` and `ramfs` (`--allow-ram` allows a small run). A project of 150 MB of text takes about 400 MB of disk and a service of that size about 6 GB of memory at `reload`: check the free memory first.

## The guard

Both drivers run `guard.ts` first, which calls `bindScratchProject` (`packages/cli/src/tests/support/scratchGuard.ts`). It refuses unless the project found from the directory is the scratch one and shares no config, `projectId`, mirror, run directory or port with this checkout's project. Every call of `measure.py` then sets `APERAS_CWD`, `XDG_CACHE_HOME` and `APERAS_RUNTIME_DIR` for the scratch directory, so the real service is never reached.

## The checks `measure.py` makes

- Before: the free memory, the disk size of each mirror, the real service's status (with `--real-cwd`).
- Start: the wall time of `aperas service start`, its exit status, and on a failure the tail of the service log and the status; the heap limit the service got, from the probe.
- After ready: resident memory (`VmRSS`, `VmHWM`), peak heap used and total, and the service's own account (`start`, `load`, `startupSweep`, `linkSweep`, `warmUp`, `tombstoneGc`).
- Operations: `show`, `service status`, `tree`, `unfold` of the largest artifact and of its heading, `project` of the largest artifact with `--flush`, `insert --flush` into the largest artifact and into the threads graph, `insert` without `--flush`, `flush`, `check-links` and `reload`, each with its wall time, size of output and status, and the flush line of the status after each write.
- After: resident and peak memory after the operations, whether the service died (and after which call), the stop, and the real service's status again.

## Calibration

The generator imitates a copy of the real mirror of 2026-12-12 (blocks by kind, text length lognormal with median 208 and p95 766 bytes, blocks per artifact lognormal with median 58, depth about 7, 23% of blocks holding a link at 1.6 links each, 28% of list items with the `orderedList` and `startIndex` props, 0.05% tombstoned leaves; `shape.py` prints these). A graph made at the real text size (4.4 MB, with a threads graph of 5.6 MB) is within 15% of the real service in every figure compared: start 4.12 s against 4.11, load 0.99 s against 0.89, startup sweep 2.41 s against 2.73, resident 297 MB against 307, flush 38 ms against about 37, `check-links` 2.31 s against 2.46. It does not imitate the text itself (pseudo-words) or the real distribution of links between artifacts. Calibrate again against a fresh copy of the real mirror after a change of the engine's format or a large change in the shape of the real graph.

## The service's heap

The service is started with `--max-old-space-size` set from the machine's memory (`APERAS_HEAP_MB` or `heapMb` of `aperas.config.json` override it; `aperas service status` shows the value). The bench takes the built-in value unless `--heap-mb` is given.
