// The memory and the time of the new engine in one process (planning/core.md, Batch 13, piece 6): the load, ten cycles of dump, sweeps and link integrity, and
// a loop of reloads, with `gc()` before every reading (the loop is `mem_common.ts`).
//
//   node --expose-gc --import tsx packages/cli/diagnostics/mem_new.ts <graph-root> <dump-dir> [cycles=10] [reloads=15]
//
// `<graph-root>` holds the migrated `Apeiron/` (and `Apeiron/.state/`) and `artifacts/`; the sweeps of artifacts and of folders read `artifacts/` through the config of the project
// the code finds, so this script makes a scratch project in a temporary directory (a config that names `<graph-root>/Apeiron` and `<graph-root>/artifacts`) and sets `APERAS_CWD`
// to it, and removes it at exit. The mapping is the default table with relative directories, so that the dump goes
// to `<dump-dir>` and never over the mirror. Reads `<graph-root>`, writes `<dump-dir>` and nothing else. The sweeps are those the service runs
// (`tombstoneVacuousContainers` and `sweepTombstones` at a boundary, `trackAllArtifacts` and `ingestFolderTree` for `track`/`ingest`); the reload is `openDb`,
// the swap and `closeDb` of the old handle, as `reloadStore` does. It lives outside `src/` and the bundle.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GraphSettings } from '@aperas/core/graphConfig';
import { closeDb, openDb, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { trackAllArtifacts } from '@aperas/core/shell/artifacts';
import { ingestFolderTree } from '@aperas/core/shell/folders';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { sweepTombstones, tombstoneVacuousContainers } from '@aperas/core/shell/node';
import { runSeries, type Adapter } from './mem_common';

const [rootArg, dumpArg, cyclesArg, reloadsArg] = process.argv.slice(2);
if (rootArg === undefined || dumpArg === undefined) {
  console.error('usage: mem_new.ts <graph-root> <dump-dir> [cycles] [reloads]');
  process.exit(2);
}
const root = resolve(rootArg);
const project = mkdtempSync(join(tmpdir(), 'mem-new-'));
writeFileSync(join(project, 'aperas.config.json'), JSON.stringify({ projectId: 'mem-new.test', graphs: [{ apeiron: resolve(root, 'Apeiron'), artifacts: resolve(root, 'artifacts') }] }), 'utf-8');
process.env.APERAS_CWD = project;
process.on('exit', () => { rmSync(project, { recursive: true, force: true }); });

// The form a mirror had before the project graphs, which the migrated copy of the real mirror has: the threads graph and the views graph in `Apeiron/.state/`.
const settings: GraphSettings[] = [
  { graph: 'tree', directory: 'Apeiron', flushIntervalMs: 10_000, role: 'default' },
  { graph: 'threads.tree', directory: 'Apeiron/.state', flushIntervalMs: 3_000, role: 'threads' },
  { graph: 'treeviews', directory: 'Apeiron/.state', flushIntervalMs: 3_000, role: 'views' },
];

const adapter: Adapter<Db> = {
  engine: 'new (js-apeironngn)',
  load: (r) => {
    const opened = openDb(r, settings);
    if (opened.load.errors.length > 0 || opened.load.rejected.length > 0) throw new Error(`the load was not in full: ${opened.load.errors.length} errors, ${opened.load.rejected.length} rejected`);
    return opened.db;
  },
  dump: (db, dir) => { dumpMirror(db.engine, dir, db.mapping); },
  sweeps: [
    { name: 'vacuous', run: (db) => tombstoneVacuousContainers(db) },
    { name: 'tombstone', run: (db) => sweepTombstones(db) },
    { name: 'artifact', run: (db) => { const r = trackAllArtifacts(db, false); return { tracked: r.results.filter((x) => x.tracked).length, results: r.results.length, ...r.sweep, pending: r.pendingRemovals.length }; } },
    { name: 'folder', run: (db) => { const r = ingestFolderTree(db, false); return { folders: r.folderCount, ...r.sweep, pending: r.pendingRemovals.length }; } },
  ],
  links: (db) => checkLinkIntegrity(db),
  release: (db) => { closeDb(db); },
};

await runSeries(adapter, { engine: adapter.engine, root, dumpDir: resolve(dumpArg), cycles: Number(cyclesArg ?? 10), reloads: Number(reloadsArg ?? 15) });
