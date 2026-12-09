/**
 * `aperas migrate` — brings the stored data of the project's graphs to the shape this code stores (`STORED_SHAPE`, `@aperas/core/storedShape`), once, offline: the one migration command of 0.4.0 (planning/core.md, piece 9 of Batch 18).
 * It reads the raw files with the service stopped, runs the steps in order (the roots of the graphs, the links of both graphs in the stored form, the drop of the stored `path`, `formerParent` on the tombstones that exist, the report of a parentless
 * artifact) and stamps the stored shape in the `aperas.graph.json` of each mirror last. A dry run (the default) says what it would do and changes nothing; `--apply` writes (`--backup <dir>` keeps the old files first). A second run says there is nothing to do.
 *
 * It takes the locks a service takes (the lock of the run directory and the lock beside each mirror) for the whole write, so a service cannot start on a mirror it is changing, and it refuses to run while one holds them. The files are written beside and renamed,
 * and read back with the strict load; a read-back that fails puts every file back as it was. It does not upgrade `aperas.config.json` and does not move the layout of the project: `monorepo/scripts/migrate-project-graphs.py` does that, first.
 */
import { existsSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { legacyRefusal } from '@aperas/core/legacyState';
import { resolveProjectConfig, resolveServiceSettings } from '@aperas/core/graphConfig';
import { closeDb } from '@aperas/core/shell/db';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { STATE_DIRECTORY } from '@aperas/core/graphConfig';
import { applyPlan, backUp, mirrorShapes, planMigration, type Plan } from '@aperas/core/shell/migrate/run';
import { migrationScriptPath } from './migrationScript';
import { claimLock, clearLock, clearMirrorLock, isProcessAlive, mirrorLockStanding, readLock, writeMirrorLock } from './service/serviceLock';
import { projectIdentityOf } from './service/serviceClient';

const USAGE = `Usage: aperas migrate [--apply] [--backup <dir>]

Brings the stored data of the project's graphs to stored shape ${STORED_SHAPE} (links in the form [title](aperas://id/<ID>), no stored path, formerParent on tombstones, the root of each graph marked) and stamps each mirror.
With no flag it is a dry run: it reports what it would change and changes nothing. Stop the service first for --apply.
  --apply          write the changes (one pass, files written beside and renamed, read back, put back on a failure)
  --backup <dir>   with --apply, copy the files that change (and each aperas.graph.json) under <dir>/<graph id>/ first; <dir> must be empty or new
The layout of the project (the threads and views graphs, the config) is migrated by monorepo/scripts/migrate-project-graphs.py, which runs before this command.`;

const SHOWN = 10;
const show = <T>(items: readonly T[], one: (t: T) => string): string[] => [...items.slice(0, SHOWN).map((i) => `    ${one(i)}`), ...(items.length > SHOWN ? [`    ... and ${items.length - SHOWN} more`] : [])];

function reportOf(plan: Plan, apply: boolean): string[] {
  const l = plan.links;
  const out: string[] = [];
  out.push(`${apply ? 'Migrated' : 'Dry run of'} ${plan.mirrors.length} graph(s), ${plan.documents} document(s) read raw:`);
  for (const m of plan.mirrors) out.push(`  ${m.graphId} (${m.apeiron}): stored shape ${m.shape} -> ${STORED_SHAPE}`);
  if (plan.loadWarnings.length > 0) {
    out.push(`${plan.loadWarnings.length} warning(s) at the load, which the files written are repaired of:`);
    out.push(...show(plan.loadWarnings, (w) => w));
  }
  out.push(`step 1, roots: ${plan.roots.marked.length} marked${plan.roots.graphsWithoutRoot.length > 0 ? `; no root to mark in ${plan.roots.graphsWithoutRoot.join(', ')}` : ''}`);
  out.push(`step 2, links: ${l.textsChanged} text(s) converted, ${l.descriptionsChanged} description(s), ${l.titlesRederived} title(s) re-derived; ${l.unresolved.length} reference(s) left as written; ${l.lost.length} Link record(s) lost, ${l.gained.length} gained`);
  if (l.unresolved.length > 0) out.push(...show(l.unresolved, (u) => `unresolved in ${u.owner}: ${u.code}`));
  if (l.lost.length > 0) out.push(...show(l.lost, (x) => `lost ${x}`));
  if (l.gained.length > 0) out.push(...show(l.gained, (x) => `gained ${x}`));
  if (l.linksWithoutReference.length > 0) out.push(`  ${l.linksWithoutReference.length} owner(s) hold a Link and no stored-form reference in their text (their Link records are kept as they were)`);
  const directions = new Map<string, number>();
  for (const c of l.crossGraph) directions.set(`${c.from} -> ${c.to}`, (directions.get(`${c.from} -> ${c.to}`) ?? 0) + 1);
  out.push(`  ${l.crossGraph.length} link(s) point into another graph and are kept as ids${directions.size > 0 ? ` (${[...directions].map(([d, n]) => `${n} ${d}`).join(', ')})` : ''}`);
  if (l.crossGraph.length > 0) out.push(...show(l.crossGraph.filter((c) => c.from === plan.project.defaultGraph), (c) => `${c.owner} (${c.from}) -> ${c.target} (${c.to})`));
  out.push(`step 3, stored path: dropped from ${plan.storedPaths.size} artifact(s) and folder(s); ${plan.pathDifferences.length} derived path(s) differ from the stored one`);
  if (plan.pathDifferences.length > 0) out.push(...show(plan.pathDifferences, (d) => `${d.id}: stored ${d.stored}, derived ${d.derived}`));
  out.push(`step 4, formerParent: ${plan.formerParents.set.length} set; ${plan.formerParents.underivable.length} tombstone(s) of an artifact or folder with no place to derive${plan.formerParents.underivable.length > 0 ? ': ' + plan.formerParents.underivable.slice(0, SHOWN).join(', ') : ''}`);
  out.push(`step 5, parentless: ${plan.parentless.length} live artifact(s) or folder(s) with no derivable path (reported, not changed)`);
  if (plan.parentless.length > 0) out.push(...show(plan.parentless, (p) => `${p.id} "${p.title}" (${p.graph}, stored path ${p.storedPath ?? 'none'}): ${p.why}`));
  out.push(`link integrity after the steps: ${plan.linkIntegrity.discrepancies} discrepancy(ies), ${plan.linkIntegrity.deadIdTargets} dead id target(s), ${plan.linkIntegrity.nonIdForms} reference(s) not in the id form`);
  out.push(`step 6, stamp: stored shape ${STORED_SHAPE} on ${plan.mirrors.length} mirror(s); ${plan.changes.length} file(s) change`);
  for (const c of plan.changes) out.push(`  ${c.before === null ? 'new  ' : 'write'} ${c.file}`);
  return out;
}

export async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); return; }
  const apply = argv.includes('--apply');
  let backup: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--apply') continue;
    if (a === '--backup') { backup = argv[++i]; if (backup === undefined || backup.startsWith('--')) throw new Error('--backup needs a directory'); continue; }
    throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  if (backup !== undefined && !apply) throw new Error('--backup is for --apply: a dry run writes nothing, so there is nothing to keep');

  const project = resolveProjectConfig();
  const legacy = legacyRefusal(project, migrationScriptPath());
  if (legacy !== null) throw new Error(`the layout of the project is older than this command reads: ${legacy}`);
  const mirrors = mirrorShapes(project);
  const newer = mirrors.filter((m) => m.shape > STORED_SHAPE);
  if (newer.length > 0) throw new Error(`${newer.map((m) => `${m.graphId} (${m.apeiron}) is of stored shape ${m.shape}`).join('; ')}, and this code stores shape ${STORED_SHAPE}: the mirror is newer than this command; run it from a newer version of aperas`);
  if (mirrors.every((m) => m.shape === STORED_SHAPE)) {
    console.log(`[aperas migrate] Nothing to do: every graph of the project (${mirrors.map((m) => m.graphId).join(', ')}) is of stored shape ${STORED_SHAPE}.`);
    return;
  }

  const held = readLock();
  const serviceLive = held !== null && typeof held.pid === 'number' && isProcessAlive(held.pid);
  if (apply && held !== null) throw new Error(serviceLive
    ? `a service (pid ${held.pid}, ${held.status}) holds the run directory ${resolveServiceSettings().runtimeDir.value}: stop it first (aperas service stop), then run this again`
    : `the run directory ${resolveServiceSettings().runtimeDir.value} holds a lock of a service that is gone (pid ${String(held.pid)}): run aperas service status, and remove the lock files once it says stopped`);

  const lockedMirrors: string[] = [];
  const made: string[] = []; // the directories this run made for its locks, removed again when they are empty
  let claimed = false;
  try {
    if (apply) {
      const identity = projectIdentityOf(project);
      const runDir = resolveServiceSettings().runtimeDir.value;
      for (let d = runDir; !existsSync(d) && dirname(d) !== d; d = dirname(d)) made.push(d); // deepest first
      if (claimLock(identity.projectId, identity.pairs, resolveServiceSettings().httpPort.value) === 'exists') throw new Error('a service claimed the run directory a moment ago: stop it first, then run this again');
      claimed = true;
      for (const m of mirrors) {
        const standing = mirrorLockStanding(m.apeiron);
        if (standing.kind === 'held') throw new Error(`another service (pid ${standing.pid}, run directory ${standing.runDir}) serves the mirror ${m.graphId} (${m.apeiron}): stop it first`);
        if (!existsSync(join(m.apeiron, STATE_DIRECTORY))) made.push(join(m.apeiron, STATE_DIRECTORY));
        writeMirrorLock(m.apeiron);
        lockedMirrors.push(m.apeiron);
      }
    } else if (serviceLive) {
      console.log(`[aperas migrate] Note: a service (pid ${held!.pid}) is running; this dry run reads the files as they stand and writes nothing.`);
    }
    const plan = planMigration(project);
    try {
      for (const line of reportOf(plan, apply)) console.log(line);
      if (!apply) {
        console.log(`[aperas migrate] Dry run: nothing was changed. Stop the service, then aperas migrate --apply (add --backup <dir> to keep the old files).`);
        return;
      }
      if (plan.links.lost.length > 0) throw new Error(`${plan.links.lost.length} Link record(s) would be lost; nothing was written`);
      if (plan.linkIntegrity.nonIdForms > 0 && plan.links.unresolved.length === 0) throw new Error('references not in the id form remain after the conversion; nothing was written');
      if (backup !== undefined) console.log(`[aperas migrate] Backup: ${backUp(plan, backup).length} file(s) copied to ${backup}`);
      const done = applyPlan(plan);
      console.log(`[aperas migrate] Wrote ${done.written.length} file(s), read them back, and stamped stored shape ${STORED_SHAPE} on ${done.stamped.length} mirror(s). The service may be started.`);
    } finally {
      closeDb(plan.db);
    }
  } finally {
    for (const dir of lockedMirrors) clearMirrorLock(dir);
    if (claimed) clearLock();
    for (const dir of made) { try { rmdirSync(dir); } catch { /* not empty, or not there */ } }
  }
}

if (process.argv[1]?.endsWith('kgMigrate.ts')) {
  main().catch((err) => {
    console.error('[aperas migrate] Failed:', err.message || err);
    process.exit(1);
  });
}
