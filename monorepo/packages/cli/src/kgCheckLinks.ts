/**
 * `kg:check-links` — standing link integrity checking sweep (`issues/linking.md` Shared Fix Direction)
 * Compares live block text against stored `.links` in the store.
 */

import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';
import type { LinkIntegrityReport, RepairLinkIntegrityResult } from '@aperas/core/shell/linkIntegrity';

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: 'Run a drift-style link integrity check comparing live block text against stored .links in the store, and listing stored links whose target names no node.',
      usage: 'aperas check-links [--repair|--fix] [--verbose] [--json] [--reload] [--full]',
      flags: [
        { name: '--repair, --fix', description: 'Automatically re-resolve and flush missing links for affected artifacts. Never changes a stored link whose target names no node.' },
        { name: '--verbose', description: 'Print full discrepancy details per node.' },
        { name: '--json', description: 'Output result as JSON.' },
        { name: '--full', description: 'Ignore the stored link status and sweep every graph, as a start with no status file does; the report is the same as the status gives.' },
        { name: '--reload', description: 'Reload the store from disk first before running the check.' },
      ],
    });
    return;
  }

  const repair = rawArgs.includes('--repair') || rawArgs.includes('--fix');
  const verbose = rawArgs.includes('--verbose');
  const asJson = rawArgs.includes('--json');
  const reload = rawArgs.includes('--reload');
  const full = rawArgs.includes('--full');

  await ensureServiceRunning();

  if (repair) {
    // Flushes unconditionally, not gated behind its own flag: the help text above already promises
    // "re-resolve and flush" — before this, `flush` wasn't even part of the request shape, so a
    // repair only ever marked the store dirty and left persisting it to the 10s timer (or whatever
    // op happened to flush next), the same "can't stage immediately" trap the skill's own discipline
    // warns about elsewhere. A one-shot corrective sweep should be flushable in the same call.
    const result = await request<RepairLinkIntegrityResult>({ op: 'checkLinks', repair: true, reload, flush: true, full });
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`[ApeironNgn check-links] Repair sweep completed.`);
    console.log(`  Discrepancies before: ${result.reportBefore.discrepancies.length}`);
    console.log(`  Repaired artifacts: ${result.repairedArtifacts.length}`);
    console.log(`  Discrepancies after: ${result.reportAfter.discrepancies.length}`);
    // Repair never touches these (it re-resolves only the blocks named in the discrepancies).
    console.log(`  Links whose target names no node (left as they are): ${result.reportAfter.unresolvedTargets.length}`);
    console.log(`  References to a missing or tombstoned id (left as they are): ${result.reportAfter.deadIdTargets.length}`);
    console.log(`  References not in the id form (left as they are): ${result.reportAfter.nonIdForms.length}`);
    console.log(`  Placeholders that nothing has replaced: ${result.reportAfter.placeholders.length}`);
    return;
  }

  const report = await request<LinkIntegrityReport>({ op: 'checkLinks', repair: false, reload, flush: false, full });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`[ApeironNgn check-links] Scanned ${report.totalLiveBlocks} live blocks (${report.blocksWithLinkText} with internal link text).`);

  const unresolved = report.unresolvedTargets;
  const { deadIdTargets, nonIdForms, placeholders } = report;
  if (report.discrepancies.length === 0 && unresolved.length === 0 && deadIdTargets.length === 0 && nonIdForms.length === 0 && placeholders.length === 0) {
    console.log(`[ApeironNgn check-links] Clean pass: 0 link integrity discrepancies found.`);
    return;
  }

  if (unresolved.length > 0) {
    console.warn(`[ApeironNgn check-links] WARNING: Found ${unresolved.length} stored link(s) whose target names no node (--repair leaves these alone):`);
    for (const u of unresolved) {
      console.warn(`  • Node ${u.blockId} (${u.artifactPath ?? 'unknown'}): ${u.kind}`);
      console.warn(`    Link: ${u.linkId}${u.linkText !== undefined ? ` "${u.linkText}"` : ''}`);
      console.warn(`    Target: ${u.targetId ?? '(none)'}`);
    }
  }

  if (deadIdTargets.length > 0) {
    console.warn(`[ApeironNgn check-links] WARNING: Found ${deadIdTargets.length} reference(s) to an id that names no live node (--repair leaves these alone):`);
    for (const d of deadIdTargets) {
      console.warn(`  • Node ${d.blockId} (${d.artifactPath ?? 'unknown'})${d.field === 'description' ? ' description' : ''}: ${d.kind}${d.linkText !== undefined ? ` "${d.linkText}"` : ''}`);
      console.warn(`    Target: aperas://id/${d.targetId}`);
    }
  }

  if (nonIdForms.length > 0) {
    console.warn(`[ApeironNgn check-links] WARNING: Found ${nonIdForms.length} reference(s) stored in a form other than aperas://id/<ID> (--repair leaves these alone):`);
    for (const n of nonIdForms) {
      console.warn(`  • Node ${n.blockId} (${n.artifactPath ?? 'unknown'})${n.field === 'description' ? ' description' : ''}${n.linkText !== undefined ? ` "${n.linkText}"` : ''}`);
      console.warn(`    Written as: ${n.code}`);
    }
  }

  if (placeholders.length > 0) {
    console.warn(`[ApeironNgn check-links] WARNING: Found ${placeholders.length} placeholder(s) that nothing has replaced (--repair leaves these alone):`);
    for (const p of placeholders) console.warn(`  • ${p.id} [${p.kind}] ${p.title}${p.artifactPath ? ` (${p.artifactPath})` : ''}`);
  }

  if (report.discrepancies.length === 0) return;

  console.warn(`[ApeironNgn check-links] WARNING: Found ${report.discrepancies.length} link integrity discrepancies:`);
  for (const disc of report.discrepancies) {
    console.warn(`  • Node ${disc.blockId} (${disc.artifactPath ?? 'unknown'}): ${disc.missingCodes.length} missing link(s)`);
    console.warn(`    Title: ${disc.blockTitle}`);
    console.warn(`    Missing codes: ${disc.missingCodes.join(', ')}`);
    if (verbose) {
      console.warn(`    Text snippet: ${disc.blockText}`);
      console.warn(`    Actual links: ${JSON.stringify(disc.resolvedLinks)}`);
    }
  }
}

if (process.argv[1]?.endsWith('kgCheckLinks.ts')) {
  main().catch((err) => {
    console.error('[ApeironNgn check-links] Failed:', err.message || err);
    process.exit(1);
  });
}
